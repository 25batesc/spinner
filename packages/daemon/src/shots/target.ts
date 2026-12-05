// What a `screenshot` call asks for, checked: the body's fields within their bounds, and the
// one target turned into an address the browser opens. A service goes to the session's own
// preview host through the proxy, as the hosts in the agent's prompt read; a file is
// resolved with `realpath` and refused outside the session directory and its worktrees; a
// URL is `http:` or `https:` only.
import { realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
    SHOT_LABEL_PATTERN,
    SHOT_PAIRS,
    SHOT_SCALES,
    SHOT_SCALE_DEFAULT,
    SHOT_SELECTOR_CHARS_MAX,
    SHOT_SIZE_DEFAULT,
    SHOT_TARGET_CHARS_MAX,
    SHOT_THEMES,
    SHOT_THEME_DEFAULT,
    is_site_path,
    parse_shot_size,
} from "@spinner/protocol";
import type {
    SessionSummary,
    ShotPair,
    ShotScale,
    ShotTarget,
    ShotTheme,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { session_logins } from "../preview-login/live.js";
import { PROXY_PORT_DEFAULT } from "../stack/runner.js";
import { service_url, session_spec_or_null } from "../views/session-view.js";
import { ShotRefused } from "./engine.js";

/** A checked body: one target and how to look at it, every default filled in. */
export interface ParsedShot {
    target: ShotTarget;
    width: number;
    height: number;
    scale: ShotScale;
    theme: ShotTheme;
    selector: string | null;
    wait: string | null;
    pair: ShotPair | null;
    label: string | null;
}

/** A target as the browser opens it and as the file's name says it. */
export interface ResolvedTarget {
    /** What the index line records: a file is relative to the session where it can be. */
    target: ShotTarget;
    url: string;
    /** The name's third part: the service, `file`, or the URL's host. */
    source: string;
    /** The name's fourth part when the call gave no label: the path or the file's name. */
    view: string;
    /** Sentences for the answer: a sign-in this step does not do. */
    notes: string[];
}

const SIZE_SENTENCE =
    "`size` must be `<width>x<height>` in CSS pixels, width 320 to 2560 and height 320 to " +
    "1600, such as 1440x900.";

const HTML_EXTENSIONS: readonly string[] = [".html", ".htm"];

/** A part of a file name: lower-case letters, digits and dashes, at most 40. */
function name_part(text: string, fallback: string): string {
    const slug = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
        .replace(/-+$/, "");
    return slug.length === 0 ? fallback : slug;
}

/** A body the route refuses with 400. The message is the sentence the agent reads. */
class BadBody extends Error {}

/** A string field: null when absent or empty. */
function text_field(body: Record<string, unknown>, key: string, chars_max: number): string | null {
    const value = body[key];
    if (value === undefined || value === null || value === "") {
        return null;
    }
    if (typeof value !== "string" || value.length > chars_max) {
        throw new BadBody(`\`${key}\` must be a text of at most ${chars_max} characters.`);
    }
    return value;
}

/** The one value of `known` the body gives for `key`, `fallback` when absent. */
function choice<T extends string | number, F extends T | null>(
    body: Record<string, unknown>,
    key: string,
    known: readonly T[],
    fallback: F,
): T | F {
    const value = body[key];
    if (value === undefined || value === null || value === "") {
        return fallback;
    }
    const found = known.find((entry) => entry === value);
    if (found === undefined) {
        const list = known.map((entry) => `\`${entry}\``).join(" or ");
        throw new BadBody(`\`${key}\` must be ${list}.`);
    }
    return found;
}

/** The body of the route, checked; or one sentence that says what is wrong with it. */
export function parse_shot(input: unknown): ParsedShot | string {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return "The body must be a JSON object that names a `service`, a `file` or a `url`.";
    }
    try {
        // SAFETY: a non-null, non-array object; `checked` reads every field as `unknown`.
        return checked(input as Record<string, unknown>);
    } catch (error) {
        if (error instanceof BadBody) {
            return error.message;
        }
        throw error;
    }
}

function checked(body: Record<string, unknown>): ParsedShot {
    const service = text_field(body, "service", SHOT_TARGET_CHARS_MAX);
    const path = text_field(body, "path", SHOT_TARGET_CHARS_MAX);
    const target = target_of(
        service,
        path,
        text_field(body, "file", SHOT_TARGET_CHARS_MAX),
        text_field(body, "url", SHOT_TARGET_CHARS_MAX),
    );
    if (path !== null && service === null) {
        throw new BadBody("`path` goes with `service`; a `url` carries its own path.");
    }
    if (path !== null && !is_site_path(path)) {
        throw new BadBody("`path` must be a path on the service's host, such as /settings.");
    }
    const size = text_field(body, "size", SHOT_TARGET_CHARS_MAX) ?? SHOT_SIZE_DEFAULT;
    const window = parse_shot_size(size);
    if (window === null) {
        throw new BadBody(SIZE_SENTENCE);
    }
    const label = text_field(body, "label", SHOT_TARGET_CHARS_MAX);
    if (label !== null && !SHOT_LABEL_PATTERN.test(label)) {
        throw new BadBody("`label` must be 1 to 40 characters of a-z, 0-9 and `-`.");
    }
    return {
        target,
        ...window,
        scale: choice(body, "scale", SHOT_SCALES, SHOT_SCALE_DEFAULT),
        theme: choice(body, "theme", SHOT_THEMES, SHOT_THEME_DEFAULT),
        selector: text_field(body, "selector", SHOT_SELECTOR_CHARS_MAX),
        wait: text_field(body, "wait", SHOT_SELECTOR_CHARS_MAX),
        pair: choice(body, "pair", SHOT_PAIRS, null),
        label,
    };
}

/** The one target a body names; two targets, or none, are refused. */
function target_of(
    service: string | null,
    path: string | null,
    file: string | null,
    url: string | null,
): ShotTarget {
    if (service !== null && file === null && url === null) {
        return { kind: "service", service, path: path ?? "/" };
    }
    if (file !== null && service === null && url === null) {
        return { kind: "file", file };
    }
    if (url !== null && service === null && file === null) {
        const refused = url_refusal(url);
        if (refused !== null) {
            throw new BadBody(refused);
        }
        return { kind: "url", url };
    }
    throw new BadBody(
        "Name exactly one of `service`, `file` and `url`: one call takes one picture.",
    );
}

/** Why `url` is not taken, or null: `http:` and `https:` only. */
function url_refusal(url: string): string | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return "`url` must be a whole address, such as http://127.0.0.1:5173/settings.";
    }
    if (parsed.protocol === "file:") {
        return "`url` takes http and https only; name a file of the session in `file`.";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "`url` takes http and https only.";
    }
    return null;
}

/** The address of a target, or a `ShotRefused` whose sentence says what to do. */
export function resolve_target(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    target: ShotTarget,
): ResolvedTarget {
    if (target.kind === "url") {
        const parsed = new URL(target.url);
        return {
            target,
            url: parsed.href,
            source: name_part(parsed.host, "host"),
            view: name_part(parsed.pathname, "root"),
            notes: [],
        };
    }
    if (target.kind === "file") {
        return resolve_file(summary, target.file);
    }
    return resolve_service(home, cwd, summary, target.service, target.path);
}

function resolve_service(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    service: string,
    path: string,
): ResolvedTarget {
    const spec = session_spec_or_null(summary);
    if (spec === null) {
        throw new ShotRefused(
            `This session has no stack, so it has no service ${service}; name a \`file\` or ` +
                "a `url` instead.",
            409,
        );
    }
    const with_host = Object.entries(spec.services)
        .filter(([, entry]) => entry.host !== undefined)
        .map(([name]) => name);
    const found = spec.services[service];
    const hosts = with_host.length === 0 ? "none" : with_host.join(", ");
    if (found === undefined) {
        throw new ShotRefused(
            `This session has no service ${service}; its services with a host are: ${hosts}.`,
            404,
        );
    }
    if (found.host === undefined) {
        throw new ShotRefused(
            `The service ${service} has no host, so it has no page; the services with a ` +
                `host are: ${hosts}.`,
            409,
        );
    }
    const host = summary.session.stack.hosts?.[service];
    if (summary.session.stack.state !== "up" || host === undefined) {
        throw new ShotRefused(
            "The stack is not up; bring it up with `stack` `up`, then take the picture again.",
            409,
        );
    }
    const base = service_url(host, spec.proxy?.http_port ?? PROXY_PORT_DEFAULT);
    const logins = session_logins(home, cwd, summary, spec);
    const notes = logins.ok && logins.logins[service] !== undefined
        ? [
              `The service ${service} needs a sign-in, which this tool does not do yet: the ` +
                  "picture shows what a signed-out visitor sees. Signed-in pictures come " +
                  "with the next step.",
          ]
        : [];
    return {
        target: { kind: "service", service, path },
        url: `${base}${path}`,
        source: name_part(service, "service"),
        view: name_part(path, "root"),
        notes,
    };
}

/** The session directory and each of its worktrees, links resolved; a missing one is left out. */
function session_roots(summary: SessionSummary): string[] {
    const candidates = [summary.path];
    for (const repo of Object.values(summary.session.repos ?? {})) {
        if (repo.worktree !== undefined) {
            candidates.push(resolve(summary.path, repo.worktree));
        }
    }
    const roots: string[] = [];
    for (const candidate of candidates) {
        try {
            roots.push(realpathSync(candidate));
        } catch {
            // A worktree that was removed holds no file to show.
        }
    }
    return roots;
}

function resolve_file(summary: SessionSummary, file: string): ResolvedTarget {
    const asked = isAbsolute(file) ? file : join(summary.path, file);
    let real: string;
    try {
        real = realpathSync(asked);
    } catch {
        throw new ShotRefused(
            `There is no file ${file}; \`file\` is relative to the session directory, or ` +
                "absolute inside it or one of its worktrees.",
            404,
        );
    }
    const roots = session_roots(summary);
    if (!roots.some((root) => real.startsWith(`${root}${sep}`))) {
        throw new ShotRefused(
            `The file ${file} is outside this session; \`file\` takes a file of the session ` +
                "directory or of one of its worktrees. For a page a server serves, name its " +
                "`url`.",
            400,
        );
    }
    if (!statSync(real).isFile() || !HTML_EXTENSIONS.includes(extname(real).toLowerCase())) {
        throw new ShotRefused(
            `${file} is not an HTML file; \`file\` takes a .html page. For anything a ` +
                "server serves, name its `url`.",
            400,
        );
    }
    const session_root = roots[0] ?? summary.path;
    const inside = real.startsWith(`${session_root}${sep}`);
    const stem = real.slice(real.lastIndexOf(sep) + 1).replace(/\.html?$/i, "");
    return {
        target: {
            kind: "file",
            file: inside ? relative(session_root, real).split(sep).join("/") : real,
        },
        url: pathToFileURL(real).href,
        source: "file",
        view: name_part(stem, "page"),
        notes: [],
    };
}

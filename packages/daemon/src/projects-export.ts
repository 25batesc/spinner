// `GET /projects/:name/export`: a project of this machine as ONE file a person can send.
// The file is the project's own `spinner.yaml`, comments kept, with what ties it to this
// machine written so another machine can fill it: each repo's git URL beside its path,
// `${REPO_<KEY>}` and `$HOME` in place of paths inside commands, and the small files the
// spec names beside itself under `files:`. What could not be made portable is listed, so
// the author sees what is left. Nothing is written and nothing runs.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { LineCounter, isMap, isNode, isScalar, parseDocument, type Document } from "yaml";
import {
    SPEC_FILES_MAX,
    SPEC_FILE_BYTES_MAX,
    file_path_problem,
    repo_variable,
    spec_path_text,
    spec_strings,
} from "@spinner/protocol";
import type { ProjectExportResponse, SpecPath, StackSpec } from "@spinner/protocol";
import { checkout_origin, repo_url_key } from "./git/clones.js";
import type { SpinnerHome } from "./home.js";
import { find_project } from "./projects.js";
import { load_spec } from "./stack/spec.js";

/** A path that starts at the root or at the home directory, inside a longer text. */
const ABSOLUTE_PATH = /(?<![\w$}./~-])~?\/[\w.@%+-]+(?:\/[\w.@%+-]+)*/g;

/** A string of the file that the other machine reads as it is, and where it sits. */
interface MachineString {
    path: SpecPath;
    text: string;
}

export function export_project(
    home: SpinnerHome,
    name: string,
    user_home: string,
    log: (line: string) => void,
): ProjectExportResponse {
    const project = find_project(home, name, log);
    const { spec } = load_spec(project.path);
    const document = parseDocument(readFileSync(project.path, "utf8"));
    const warnings: string[] = [];
    write_repos(document, spec, user_home, warnings);
    write_portable_strings(document, spec, user_home);
    write_files(document, dirname(project.path), warnings);
    const text = document.toString({ lineWidth: 0 });
    warnings.push(...machine_path_warnings(text));
    log(`projects: exported ${name} (${warnings.length} warnings)`);
    return { file_name: `${name}.spinner.yaml`, text, warnings };
}

/** Each repo gets its `url` from `origin`, and its path as a hint that starts at `~`. */
function write_repos(
    document: Document,
    spec: StackSpec,
    user_home: string,
    warnings: string[],
): void {
    for (const [key, repo] of Object.entries(spec.repos)) {
        document.setIn(["repos", key, "path"], with_tilde(repo.path, user_home));
        const origin = checkout_origin(repo.path);
        if (origin !== null) {
            document.setIn(["repos", key, "url"], origin);
        } else if (repo.url === undefined) {
            warnings.push(
                `repos.${key}: ${repo.path} has no origin, so the file has no url for it; ` +
                    "import can neither find nor clone that repo.",
            );
        }
    }
}

function with_tilde(path: string, user_home: string): string {
    if (path === user_home) {
        return "~";
    }
    return path.startsWith(`${user_home}/`) ? `~${path.slice(user_home.length)}` : path;
}

/**
 * Inside the strings that expand `${REPO_<KEY>}`: a repo's path becomes its variable, and
 * in a command the home directory becomes `$HOME`, which the shell fills. An `env` value is
 * not run by a shell, so the home directory stays there and is reported.
 */
function write_portable_strings(document: Document, spec: StackSpec, user_home: string): void {
    // The longest path first: one repo may sit inside another.
    const repos = Object.entries(spec.repos)
        .map(([key, repo]) => ({ variable: `\${${repo_variable(key)}}`, path: repo.path }))
        .sort((left, right) => right.path.length - left.path.length);
    for (const item of spec_strings(document.toJS())) {
        let text = item.text;
        for (const repo of repos) {
            text = replace_path(text, repo.path, repo.variable);
        }
        if (item.command) {
            text = replace_path(text, user_home, "$HOME");
        }
        const node = document.getIn(item.path, true);
        if (text !== item.text && isScalar(node)) {
            node.value = text;
        }
    }
}

/** Replaces `path` where it is a whole path or the start of one, not inside another name. */
function replace_path(text: string, path: string, by: string): string {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return text.replace(new RegExp(`(?<![\\w./-])${escaped}(?![\\w.-])`, "g"), () => by);
}

/**
 * `files:` gets the text files the spec names beside itself: each `dockerfile`, the seed
 * dump, and the entries the file already carries, read again from the disk.
 */
function write_files(document: Document, dir: string, warnings: string[]): void {
    const named = named_files(document.toJS() as StackSpec);
    const carried = document.get("files");
    const kept = isMap(carried) ? carried.items.map((pair) => String(pair.key)) : [];
    const paths = [...new Set([...kept, ...named.map((item) => item.text)])];
    let written = kept.length;
    for (const path of paths) {
        const source = named.find((item) => item.text === path);
        const reason = file_refusal(dir, path, written, kept.includes(path));
        if (reason === "absent") {
            continue;
        }
        if (reason !== null) {
            const from = source === undefined ? "files" : spec_path_text(source.path);
            warnings.push(`${from}: ${path} ${reason}; the file does not carry it.`);
            continue;
        }
        document.setIn(["files", path], readFileSync(join(dir, path), "utf8"));
        written += kept.includes(path) ? 0 : 1;
    }
}

/** Why a named file is left out, `absent` for a carried entry with no file, or null. */
function file_refusal(dir: string, path: string, written: number, kept: boolean): string | null {
    if (path.startsWith("/") || path.startsWith("~") || file_path_problem(path) !== null) {
        return "is outside the project directory";
    }
    const file = join(dir, path);
    if (!existsSync(file) || !statSync(file).isFile()) {
        return kept ? "absent" : "does not exist";
    }
    if (path.endsWith(".gz")) {
        return "is not text";
    }
    if (statSync(file).size > SPEC_FILE_BYTES_MAX) {
        return `is larger than ${SPEC_FILE_BYTES_MAX} bytes`;
    }
    if (!kept && written >= SPEC_FILES_MAX) {
        return `would be file ${written + 1}, and the file carries at most ${SPEC_FILES_MAX}`;
    }
    return null;
}

/** The files the spec names by path: each service's `dockerfile` and the seed dump. */
function named_files(spec: StackSpec): MachineString[] {
    const named: MachineString[] = [];
    for (const [name, service] of Object.entries(spec.services)) {
        if (service.dockerfile !== undefined) {
            named.push({ path: ["services", name, "dockerfile"], text: service.dockerfile });
        }
    }
    const dump = spec.database?.seed?.dump;
    if (dump !== undefined) {
        named.push({ path: ["database", "seed", "dump"], text: dump });
    }
    return named;
}

/**
 * One sentence per absolute path the other machine would read as written, with its line:
 * in the commands that run on the host, in a host service's environment, in the host side
 * of a volume and in a repo's URL. A container's own paths (`/app`) are not this machine's
 * and are not listed; a named file outside the project directory has its own warning.
 */
function machine_path_warnings(text: string): string[] {
    const lines = new LineCounter();
    const document = parseDocument(text, { lineCounter: lines });
    const warnings: string[] = [];
    for (const item of machine_strings(document.toJS() as StackSpec)) {
        const node = document.getIn(item.path, true);
        const start = isNode(node) ? (node.range?.[0] ?? 0) : 0;
        const line = lines.linePos(start).line;
        for (const match of new Set(item.text.match(ABSOLUTE_PATH) ?? [])) {
            warnings.push(
                `line ${line}: ${spec_path_text(item.path)} names ${match}, a path of this ` +
                    "machine; the other machine needs the same path, or an edit.",
            );
        }
    }
    return warnings;
}

function machine_strings(spec: StackSpec): MachineString[] {
    const on_host = (path: SpecPath): boolean =>
        path[0] !== "services" || spec.services[String(path[1])]?.runtime === "host";
    const strings: MachineString[] = spec_strings(spec).filter((item) => on_host(item.path));
    for (const [name, service] of Object.entries(spec.services)) {
        (service.volumes ?? []).forEach((volume, index) => {
            const source = volume.split(":")[0] ?? "";
            strings.push({ path: ["services", name, "volumes", index], text: source });
        });
    }
    for (const [key, repo] of Object.entries(spec.repos)) {
        if (repo.url !== undefined && repo_url_key(repo.url).startsWith("/")) {
            strings.push({ path: ["repos", key, "url"], text: repo_url_key(repo.url) });
        }
    }
    return strings;
}

// The project library routes (docs/DAEMON_API.md, "Project library"): read-only views over
// a project's library folder, mounted under both `/sessions/:dir/library` (the session's
// worktree, main checkout fallback, or private folder) and `/projects/:name/library` (the
// main checkout or private folder, for the project's page). HTML files and their sibling
// assets run under `/library/site/:token/*` with the same sandboxed isolation (`site.ts`)
// that session HTML artifacts use, with a domain-separated capability token.
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Context, Hono } from "hono";
import {
    SESSION_FILE_PATH_CHARS_MAX,
    type ErrorResponse,
    type LibraryResponse,
    type SessionFileDownloadResponse,
    type SessionFileResponse,
} from "@spinner/protocol";
import { CodeRefusal } from "../code/worktree-code.js";
import { reveal_in_file_manager, type FileHooks } from "../files/routes.js";
import { FileRefusal, inline_type } from "../files/session-files.js";
import { site_token, site_token_matches } from "../files/site-key.js";
import {
    parse_byte_range,
    site_headers,
    site_policy,
    SITE_FILE_BYTES_MAX,
    stream_file,
} from "../files/site.js";
import type { SpinnerHome } from "../home.js";
import { find_session } from "../store/session-store.js";
import { session_spec_or_null } from "../views/session-view.js";
import {
    download_library_file,
    guard_library_path,
    list_library,
    project_library_target,
    raw_library_file,
    read_library_file,
    session_library_target,
    stat_library_site_file,
    type LibraryTarget,
} from "./project-library.js";

export interface LibraryRouteDeps {
    home: SpinnerHome;
    cwd: string;
    log: (line: string) => void;
    files?: FileHooks | undefined;
    site_key: Buffer;
}

export function mount_library_routes(app: Hono, deps: LibraryRouteDeps): void {
    mount_target_routes(
        app,
        "/sessions/:dir/library",
        deps,
        (c) => {
            const dir = c.req.param("dir") ?? "";
            const summary = find_session(deps.home, dir);
            if (summary === null) {
                throw new CodeRefusal(`no session ${dir}`, 404);
            }
            const fallback = session_spec_or_null(summary);
            return session_library_target(deps.home, deps.cwd, summary, deps.log, fallback);
        },
        (c) => `library/${c.req.param("dir") ?? ""}`,
        (c, token) =>
            `/sessions/${encodeURIComponent(c.req.param("dir") ?? "")}/library/site/${token}/`,
    );

    mount_target_routes(
        app,
        "/projects/:name/library",
        deps,
        (c) => project_library_target(deps.home, c.req.param("name") ?? "", deps.log),
        (c) => `project-library/${c.req.param("name") ?? ""}`,
        (c, token) =>
            `/projects/${encodeURIComponent(c.req.param("name") ?? "")}/library/site/${token}/`,
    );
}

function mount_target_routes(
    app: Hono,
    root: string,
    deps: LibraryRouteDeps,
    target_of: (c: Context) => LibraryTarget,
    scope_of: (c: Context) => string,
    site_path_prefix: (c: Context, token: string) => string,
): void {
    const reveal = deps.files?.reveal ?? reveal_in_file_manager;
    const downloads = deps.files?.downloads_dir ?? join(homedir(), "Downloads");

    app.get(root, (c) =>
        refusing(c, async () => {
            const listed = await list_library(target_of(c));
            const body: LibraryResponse = {
                ...listed,
                site_token: site_token(deps.site_key, scope_of(c)),
            };
            return c.json(body);
        }),
    );

    app.get(`${root}/text`, (c) =>
        refusing(c, async () => {
            const body: SessionFileResponse = await read_library_file(
                target_of(c),
                c.req.query("path") ?? "",
            );
            return c.json(body);
        }),
    );

    app.get(`${root}/raw`, (c) =>
        refusing(c, async () => {
            const { absolute, bytes } = await raw_library_file(
                target_of(c),
                c.req.query("path") ?? "",
            );
            const type = inline_type(absolute);
            const name = encodeURIComponent(basename(absolute));
            const shown = type === null ? "attachment" : "inline";
            return c.body(bytes, 200, {
                "content-type": type ?? "application/octet-stream",
                "content-disposition": `${shown}; filename*=UTF-8''${name}`,
                "x-content-type-options": "nosniff",
                "cache-control": "no-store",
            });
        }),
    );

    app.on(["GET", "HEAD"], `${root}/site/:token/*`, (c) =>
        refusing(c, async () => {
            const token = c.req.param("token") ?? "";
            const path_prefix = site_path_prefix(c, token);
            const inside = path_under_prefix(path_prefix, c.req.url);
            if (!site_token_matches(deps.site_key, scope_of(c), token)) {
                throw new CodeRefusal(`no file ${inside}`, 404);
            }
            const file = await stat_library_site_file(target_of(c), inside);
            const prefix = origin_prefix(c.req.url, path_prefix);
            return library_site_response(c, inside, file, prefix);
        }),
    );

    app.post(`${root}/reveal`, async (c) => {
        const text = await c.req.text();
        return refusing(c, async () => {
            const { absolute } = guard_library_path(target_of(c), parse_path(text));
            await reveal(absolute);
            return c.json({ ok: true });
        });
    });

    app.post(`${root}/download`, async (c) => {
        const text = await c.req.text();
        return refusing(c, async () => {
            const saved = await download_library_file(target_of(c), parse_path(text), downloads);
            const body: SessionFileDownloadResponse = { saved };
            return c.json(body, 201);
        });
    });
}

function path_under_prefix(prefix: string, request_url: string): string {
    const pathname = new URL(request_url).pathname;
    if (!pathname.startsWith(prefix)) {
        throw new CodeRefusal("the site path is not in the project library", 400);
    }
    const rest = pathname.slice(prefix.length);
    if (rest === "" || rest.length > SESSION_FILE_PATH_CHARS_MAX) {
        throw new CodeRefusal("the site path is not in the project library", 400);
    }
    try {
        return decodeURIComponent(rest);
    } catch {
        throw new CodeRefusal("the site path is not in the project library", 400);
    }
}

function origin_prefix(request_url: string, path_prefix: string): string {
    const url = new URL(request_url);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || /[\s;,]/.test(url.host)) {
        throw new CodeRefusal("the site host is not one the page can use", 400);
    }
    return `${url.origin}${path_prefix}`;
}

function library_site_response(
    c: Context,
    inside: string,
    file: { absolute: string; size: number },
    prefix: string,
): Response {
    if (c.req.method === "HEAD") {
        return new Response(null, {
            status: 200,
            headers: site_headers(inside, file.absolute, prefix, file.size, {}),
        });
    }
    const range = c.req.header("range");
    if (range === undefined) {
        if (file.size > SITE_FILE_BYTES_MAX) {
            const limit = `${SITE_FILE_BYTES_MAX / (1024 * 1024)} MB`;
            throw new CodeRefusal(
                `${inside} is larger than ${limit}; request a range, or reveal or download it`,
                413,
            );
        }
        const body = file.size === 0 ? null : stream_file(file.absolute, 0, file.size - 1);
        return new Response(body, {
            status: 200,
            headers: site_headers(inside, file.absolute, prefix, file.size, {}),
        });
    }
    try {
        const slice = parse_byte_range(range, file.size);
        const length = slice.end - slice.start + 1;
        return new Response(stream_file(file.absolute, slice.start, slice.end), {
            status: 206,
            headers: site_headers(inside, file.absolute, prefix, length, {
                "content-range": `bytes ${slice.start}-${slice.end}/${file.size}`,
            }),
        });
    } catch (failure) {
        if (failure instanceof FileRefusal && failure.status === 416) {
            return new Response(null, {
                status: 416,
                headers: {
                    "content-range": `bytes */${file.size}`,
                    "x-content-type-options": "nosniff",
                    "cache-control": "no-store",
                    "accept-ranges": "bytes",
                    "content-security-policy": site_policy(inside, prefix),
                },
            });
        }
        throw failure;
    }
}

async function refusing(c: Context, work: () => Response | Promise<Response>): Promise<Response> {
    try {
        return await work();
    } catch (failure) {
        if (failure instanceof CodeRefusal) {
            return c.json(error_body(failure.message), failure.status);
        }
        throw failure;
    }
}

function parse_path(text: string): string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text) as unknown;
    } catch {
        throw new CodeRefusal("request body must be a JSON object", 400);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new CodeRefusal("request body must be a JSON object", 400);
    }
    const path = (parsed as Record<string, unknown>)["path"];
    if (typeof path !== "string") {
        throw new CodeRefusal("`path` must be a path relative to the project library", 400);
    }
    return path;
}

function error_body(error: string): ErrorResponse {
    return { error };
}

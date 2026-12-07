// The code routes (docs/DAEMON_API.md "Session code"): the Library's `Code` root, read-only.
// `GET /sessions/:dir/code` names the repos that have a worktree; `GET …/code/:repo/tree`
// lists one directory; `GET …/code/:repo/file` reads a file as its source and `GET
// …/code/:repo/image` serves an image; `GET …/code/:repo/changed` is what the session changed
// against its base; `POST …/code/resolve` says which strings of a text name a place in a
// repo; `POST …/code/open` opens a file in VS Code on the machine the daemon runs on. No
// route writes into a worktree, and no file is ever served as a page.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Context, Hono } from "hono";
import {
    CODE_RESOLVE_MAX,
    type CodeChangedResponse,
    type CodeFileResponse,
    type CodeOpenRequest,
    type CodeReposResponse,
    type CodeResolveResponse,
    type CodeTreeResponse,
    type ErrorResponse,
    type SessionSummary,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { find_session } from "../store/session-store.js";
import { find_editor, open_in_editor, type CodeHooks } from "./editor.js";
import {
    changed_code_files,
    code_image,
    code_repos,
    code_worktree,
    CodeRefusal,
    guard_code_path,
    list_code_dir,
    read_code_file,
    resolve_code_refs,
} from "./worktree-code.js";

export interface CodeRouteDeps {
    home: SpinnerHome;
    code?: CodeHooks | undefined;
}

/** The longest body of a resolve or an open: the candidates at their longest, as JSON. */
const BODY_CHARS_MAX = 512 * 1024;
/** A candidate longer than this is not a path. */
const CANDIDATE_CHARS_MAX = 1200;

export function mount_code_routes(app: Hono, deps: CodeRouteDeps): void {
    app.get("/sessions/:dir/code", (c) =>
        guarded(c, deps, (summary) => {
            const body: CodeReposResponse = {
                repos: code_repos(summary),
                vscode: find_editor(deps.code) !== null,
            };
            return c.json(body);
        }),
    );

    app.get("/sessions/:dir/code/:repo/tree", (c) =>
        guarded(c, deps, async (summary) => {
            const worktree = code_worktree(summary, c.req.param("repo"));
            const path = c.req.query("path") ?? "";
            const body: CodeTreeResponse = await list_code_dir(worktree, path);
            return c.json(body);
        }),
    );

    app.get("/sessions/:dir/code/:repo/file", (c) =>
        guarded(c, deps, async (summary) => {
            const worktree = code_worktree(summary, c.req.param("repo"));
            const path = c.req.query("path") ?? "";
            const body: CodeFileResponse = await read_code_file(worktree, path);
            return c.json(body);
        }),
    );

    app.get("/sessions/:dir/code/:repo/image", (c) =>
        guarded(c, deps, async (summary) => {
            const worktree = code_worktree(summary, c.req.param("repo"));
            const image = await code_image(worktree, c.req.query("path") ?? "");
            // Only a raster image is served, and never as a page: the type is fixed by the
            // extension, and the browser may not guess another.
            const name = encodeURIComponent(basename(image.absolute));
            return c.body(readFileSync(image.absolute), 200, {
                "content-type": image.type,
                "content-disposition": `inline; filename*=UTF-8''${name}`,
                "x-content-type-options": "nosniff",
                "cache-control": "no-store",
            });
        }),
    );

    app.get("/sessions/:dir/code/:repo/changed", (c) =>
        guarded(c, deps, async (summary) => {
            const worktree = code_worktree(summary, c.req.param("repo"));
            const body: CodeChangedResponse = await changed_code_files(worktree);
            return c.json(body);
        }),
    );

    app.post("/sessions/:dir/code/resolve", async (c) => {
        const text = await c.req.text();
        return guarded(c, deps, async (summary) => {
            const body: CodeResolveResponse = {
                found: await resolve_code_refs(summary, parse_candidates(text)),
            };
            return c.json(body);
        });
    });

    app.post("/sessions/:dir/code/open", async (c) => {
        const text = await c.req.text();
        return guarded(c, deps, async (summary) => {
            const request = parse_open(text);
            const worktree = code_worktree(summary, request.repo);
            const { absolute } = guard_code_path(worktree, request.path);
            const editor = find_editor(deps.code);
            if (editor === null) {
                const why = "VS Code is not on this machine: no `code` on PATH and no application";
                throw new CodeRefusal(why, 409);
            }
            await open_in_editor(editor, absolute, request.line ?? null);
            return c.json({ ok: true });
        });
    });
}

/** Runs a route on the session; a `CodeRefusal` becomes its status and its sentence. */
async function guarded(
    c: Context,
    deps: CodeRouteDeps,
    work: (summary: SessionSummary) => Response | Promise<Response>,
): Promise<Response> {
    const dir = c.req.param("dir") ?? "";
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        return c.json(error_body(`no session ${dir}`), 404);
    }
    try {
        return await work(summary);
    } catch (failure) {
        if (failure instanceof CodeRefusal) {
            return c.json(error_body(failure.message), failure.status);
        }
        throw failure;
    }
}

function parse_object(text: string): Record<string, unknown> {
    if (text.length > BODY_CHARS_MAX) {
        throw new CodeRefusal("the request body is too large", 413);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text) as unknown;
    } catch {
        throw new CodeRefusal("request body must be a JSON object", 400);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new CodeRefusal("request body must be a JSON object", 400);
    }
    return parsed as Record<string, unknown>;
}

function parse_candidates(text: string): string[] {
    const candidates = parse_object(text)["candidates"];
    const strings = Array.isArray(candidates)
        && candidates.every((item): item is string => typeof item === "string");
    if (!strings) {
        throw new CodeRefusal("`candidates` must be a list of strings", 400);
    }
    if (candidates.length > CODE_RESOLVE_MAX) {
        throw new CodeRefusal(`\`candidates\` holds more than ${CODE_RESOLVE_MAX} strings`, 400);
    }
    return candidates.filter((item) => item.length <= CANDIDATE_CHARS_MAX);
}

function parse_open(text: string): CodeOpenRequest {
    const { repo, path, line } = parse_object(text);
    if (typeof repo !== "string" || typeof path !== "string") {
        throw new CodeRefusal("`repo` and `path` must name a place in a repo", 400);
    }
    if (line === undefined || line === null) {
        return { repo, path };
    }
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1) {
        throw new CodeRefusal("`line` must be a line number, from 1", 400);
    }
    return { repo, path, line };
}

function error_body(error: string): ErrorResponse {
    return { error };
}

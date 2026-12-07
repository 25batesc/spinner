// The code routes (docs/DAEMON_API.md "Session code"): the Library's `Code` root, read-only.
// `GET /sessions/:dir/code` names the repos that have a worktree; `GET …/code/:repo/tree`
// lists one directory; `GET …/code/:repo/file` reads a file as its source and `GET
// …/code/:repo/image` serves an image; `GET …/code/:repo/changed` is what the session changed
// against its base and `GET …/code/:repo/diff` the diff of one file against it; `POST
// …/code/resolve` says which strings of a text name a place in a repo; `POST …/code/open`
// opens a file in VS Code on the machine the daemon runs on. The project's page reads the
// primary checkout of each repo of a project through the same tree, file, image and open
// routes under `/projects/:name/code` (`mount_checkout_routes` mounts them for both roots),
// and `GET /projects/:name/code` names the repos with what is checked out in each. No route
// writes into a checkout, and no file is ever served as a page.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Context, Hono } from "hono";
import {
    CODE_RESOLVE_MAX,
    type CodeChangedResponse,
    type CodeDiffResponse,
    type CodeFileResponse,
    type CodeOpenRequest,
    type CodeReposResponse,
    type CodeResolveResponse,
    type CodeTreeResponse,
    type ErrorResponse,
    type ProjectCodeResponse,
    type SessionSummary,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { find_session } from "../store/session-store.js";
import { find_editor, open_in_editor, type CodeHooks } from "./editor.js";
import { project_checkout, project_code_repos } from "./project-code.js";
import {
    changed_code_files,
    code_image,
    code_repos,
    code_worktree,
    CodeRefusal,
    diff_code_file,
    guard_code_path,
    list_code_dir,
    read_code_file,
    resolve_code_refs,
    type CodeWorktree,
} from "./worktree-code.js";

export interface CodeRouteDeps {
    home: SpinnerHome;
    log: (line: string) => void;
    code?: CodeHooks | undefined;
}

/** The longest body of a resolve or an open: the candidates at their longest, as JSON. */
const BODY_CHARS_MAX = 512 * 1024;
/** A candidate longer than this is not a path. */
const CANDIDATE_CHARS_MAX = 1200;

export function mount_code_routes(app: Hono, deps: CodeRouteDeps): void {
    const session_of = (c: Context): SessionSummary => {
        const dir = c.req.param("dir") ?? "";
        const summary = find_session(deps.home, dir);
        if (summary === null) {
            throw new CodeRefusal(`no session ${dir}`, 404);
        }
        return summary;
    };

    app.get("/sessions/:dir/code", (c) =>
        refusing(c, () => {
            const body: CodeReposResponse = {
                repos: code_repos(session_of(c)),
                vscode: find_editor(deps.code) !== null,
            };
            return c.json(body);
        }),
    );

    app.get("/sessions/:dir/code/:repo/changed", (c) =>
        refusing(c, async () => {
            const worktree = code_worktree(session_of(c), c.req.param("repo"));
            const body: CodeChangedResponse = await changed_code_files(worktree);
            return c.json(body);
        }),
    );

    app.get("/sessions/:dir/code/:repo/diff", (c) =>
        refusing(c, async () => {
            const worktree = code_worktree(session_of(c), c.req.param("repo"));
            const path = c.req.query("path") ?? "";
            const body: CodeDiffResponse = await diff_code_file(worktree, path);
            return c.json(body);
        }),
    );

    app.post("/sessions/:dir/code/resolve", async (c) => {
        const text = await c.req.text();
        return refusing(c, async () => {
            const body: CodeResolveResponse = {
                found: await resolve_code_refs(session_of(c), parse_candidates(text)),
            };
            return c.json(body);
        });
    });

    mount_checkout_routes(app, "/sessions/:dir/code", deps, (c, repo) =>
        code_worktree(session_of(c), repo));

    app.get("/projects/:name/code", (c) =>
        refusing(c, async () => {
            const body: ProjectCodeResponse = {
                repos: await project_code_repos(deps.home, c.req.param("name"), deps.log),
                vscode: find_editor(deps.code) !== null,
            };
            return c.json(body);
        }),
    );

    mount_checkout_routes(app, "/projects/:name/code", deps, (c, repo) =>
        project_checkout(deps.home, c.req.param("name") ?? "", repo, deps.log));
}

/**
 * The routes that read one checkout, under `root`: the tree of a directory, a file, an
 * image, and Open in VS Code. `checkout_of` names the checkout of a repo of the request (a
 * session's worktree, a project's primary checkout) or refuses; everything after it is the
 * same for both.
 */
function mount_checkout_routes(
    app: Hono,
    root: string,
    deps: CodeRouteDeps,
    checkout_of: (c: Context, repo: string) => CodeWorktree,
): void {
    const named = (c: Context): CodeWorktree => checkout_of(c, c.req.param("repo") ?? "");

    app.get(`${root}/:repo/tree`, (c) =>
        refusing(c, async () => {
            const path = c.req.query("path") ?? "";
            const body: CodeTreeResponse = await list_code_dir(named(c), path);
            return c.json(body);
        }),
    );

    app.get(`${root}/:repo/file`, (c) =>
        refusing(c, async () => {
            const path = c.req.query("path") ?? "";
            const body: CodeFileResponse = await read_code_file(named(c), path);
            return c.json(body);
        }),
    );

    app.get(`${root}/:repo/image`, (c) =>
        refusing(c, async () => {
            const image = await code_image(named(c), c.req.query("path") ?? "");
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

    app.post(`${root}/open`, async (c) => {
        const text = await c.req.text();
        return refusing(c, async () => {
            const request = parse_open(text);
            const { absolute } = guard_code_path(checkout_of(c, request.repo), request.path);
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

/** Runs a route; a `CodeRefusal` becomes its status and its sentence. */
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

// The comment routes (s054, docs/DAEMON_API.md "Preview comments"; doc comments on a
// session file since the Files view; code comments on lines of a repo worktree since the
// Library's `Code` root):
// `POST /sessions/:dir/attachments` saves a PNG under `artifacts/comments/`, `GET
// .../attachments/:name` serves it back, `POST|GET /sessions/:dir/comments` create and list
// the threads, and `.../comments/:id/reply|suggest-resolve|resolve` move them. A new comment
// and the operator's reply go to the comment's agent at once (`deliver_message`), the
// screenshot as an image; the agent answers with the extension's `comment_*` tools, which
// call the same routes with its name as `author`. Every change mirrors the comments that wait
// on the operator into `session.yaml` and re-derives `needs_human`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import {
    ATTACHMENT_BYTES_MAX,
    COMMENT_MESSAGES_MAX,
    COMMENT_QUOTE_CHARS_MAX,
    COMMENTS_MAX,
    comment_prompt_text,
    comment_reply_text,
    library_inside,
    redact,
    type AttachmentResponse,
    quote_line,
    type CodeAnchor,
    type Comment,
    type CommentAnchor,
    type CommentResponse,
    type CommentsResponse,
    type ErrorResponse,
    type LibraryAnchor,
    type SessionSummary,
} from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";
import type { SpinnerHome } from "../home.js";
import { derive_stage } from "../pipeline/derive-stage.js";
import { config_for } from "../pipeline/poller.js";
import { facts_from_session } from "../pipeline/tracker.js";
import { code_worktree, CodeRefusal, read_code_lines } from "../code/worktree-code.js";
import { FileRefusal, read_session_file } from "../files/session-files.js";
import { read_library_file, session_library_target } from "../library/project-library.js";
import { find_session, write_session } from "../store/session-store.js";
import { session_spec_or_null } from "../views/session-view.js";
import {
    attachment_path,
    list_comments,
    next_comment_id,
    parse_attachment,
    parse_comment_reply,
    parse_new_comment,
    read_comment,
    redact_anchor,
    save_attachment,
    session_comments,
    write_comment,
} from "./comments.js";
import type { AgentManager } from "./manager.js";

/** The JSON body of an attachment: base64 is 4/3 of the bytes, plus the wrapper. */
const ATTACHMENT_BODY_MAX = Math.ceil((ATTACHMENT_BYTES_MAX * 4) / 3) + 4096;

export const OPERATOR = "operator";

export interface CommentRouteDeps {
    home: SpinnerHome;
    agents: AgentManager;
    bus: EventBus;
    /** Publishes the session's view after `session.yaml` changed. */
    refresh: (dir: string) => Promise<void>;
    log: (line: string) => void;
    /** Directory `find_spec` searches when a session names no project. */
    cwd: string;
    /** Where the secret values come from; `process.env` when absent. */
    env?: Readonly<Record<string, string | undefined>>;
    now?: () => Date;
}

export function mount_comment_routes(app: Hono, deps: CommentRouteDeps): void {
    const now = deps.now ?? (() => new Date());
    const env = deps.env ?? process.env;

    app.post("/sessions/:dir/attachments", async (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const too_large = error_body(`the image is larger than ${ATTACHMENT_BYTES_MAX} bytes`);
        if (Number(c.req.header("content-length") ?? "0") > ATTACHMENT_BODY_MAX) {
            return c.json(too_large, 413);
        }
        const text = await c.req.text();
        if (text.length > ATTACHMENT_BODY_MAX) {
            return c.json(too_large, 413);
        }
        const png = parse_attachment(parse_json(text));
        if (typeof png === "string") {
            return c.json(error_body(png), 400);
        }
        const body: AttachmentResponse = save_attachment(summary, png, now());
        return c.json(body, 201);
    });

    app.get("/sessions/:dir/attachments/:name", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const path = attachment_path(summary, c.req.param("name"));
        if (path === null) {
            return c.json(error_body(`no attachment ${c.req.param("name")}`), 404);
        }
        return c.body(readFileSync(path), 200, {
            "content-type": "image/png",
            "cache-control": "private, max-age=86400",
        });
    });

    app.get("/sessions/:dir/comments", (c) => {
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        const body: CommentsResponse = { comments: list_comments(summary) };
        return c.json(body);
    });

    app.post("/sessions/:dir/comments", async (c) => {
        const request = parse_new_comment(await json_body(c));
        if (typeof request === "string") {
            return c.json(error_body(request), 400);
        }
        const summary = find_session(deps.home, c.req.param("dir"));
        if (summary === null) {
            return c.json(error_body(`no session ${c.req.param("dir")}`), 404);
        }
        if (summary.session.agents?.[request.agent] === undefined) {
            return c.json(error_body(`agent ${request.agent} is not in ${summary.dir}`), 404);
        }
        if (list_comments(summary).length >= COMMENTS_MAX) {
            return c.json(error_body(`${summary.dir} holds ${COMMENTS_MAX} comments`), 409);
        }
        const placed = request.anchor.kind === "code"
            ? await place_code_anchor(summary, request.anchor)
            : request.anchor.kind === "library"
                ? await place_library_anchor(deps, summary, request.anchor)
                : place_anchor(summary, request.anchor);
        if ("error" in placed) {
            return c.json(error_body(placed.error), placed.status);
        }
        const anchor = redact_anchor(placed.anchor, env);
        const created = now().toISOString();
        const comment: Comment = {
            id: next_comment_id(summary),
            agent: request.agent,
            anchor,
            messages: [{ author: OPERATOR, text: redact(request.text, env), created }],
            state: "open",
            waiting_on: "agent",
            created,
            updated: created,
        };
        write_comment(summary, comment);
        deps.agents.operator_spoke(summary.dir, comment.agent);
        const delivered = await deps.agents.deliver_message(
            summary.dir,
            comment.agent,
            comment_prompt_text(comment, placed.absolute),
            placed.image === null ? [] : [placed.image],
        );
        deps.log(`${summary.dir}: comment ${comment.id} to ${comment.agent}: ${delivered}`);
        await changed(deps, summary, comment, OPERATOR);
        const body: CommentResponse = { comment, delivered };
        return c.json(body, 201);
    });

    app.post("/sessions/:dir/comments/:id/reply", (c) => answer(c, deps, env, now, "reply"));
    app.post("/sessions/:dir/comments/:id/suggest-resolve", (c) =>
        answer(c, deps, env, now, "suggest"),
    );

    app.post("/sessions/:dir/comments/:id/resolve", async (c) => {
        const found = find_comment(c, deps);
        if ("error" in found) {
            return c.json(error_body(found.error), found.status);
        }
        const { summary, comment } = found;
        if (comment.state === "resolved") {
            const body: CommentResponse = { comment };
            return c.json(body);
        }
        const resolved: Comment = {
            ...comment,
            state: "resolved",
            waiting_on: "operator",
            updated: now().toISOString(),
        };
        write_comment(summary, resolved);
        await changed(deps, summary, resolved, OPERATOR);
        const body: CommentResponse = { comment: resolved };
        return c.json(body);
    });
}

/**
 * A reply (either side) or the agent's suggestion. The operator's reply goes to the agent
 * and makes the comment wait on it; an agent's message makes it wait on the operator.
 */
async function answer(
    c: Context,
    deps: CommentRouteDeps,
    env: Readonly<Record<string, string | undefined>>,
    now: () => Date,
    kind: "reply" | "suggest",
): Promise<Response> {
    const request = parse_comment_reply(await json_body(c));
    if (typeof request === "string") {
        return c.json(error_body(request), 400);
    }
    const found = find_comment(c, deps);
    if ("error" in found) {
        return c.json(error_body(found.error), found.status);
    }
    const { summary, comment } = found;
    const by_operator = request.author === OPERATOR;
    if (!by_operator && summary.session.agents?.[request.author] === undefined) {
        return c.json(error_body(`author ${request.author} is not in ${summary.dir}`), 400);
    }
    if (kind === "suggest" && by_operator) {
        return c.json(error_body("the operator resolves; only an agent suggests"), 400);
    }
    if (comment.state === "resolved") {
        return c.json(error_body(`comment ${comment.id} is resolved`), 409);
    }
    if (comment.messages.length >= COMMENT_MESSAGES_MAX) {
        const full = `comment ${comment.id} holds ${COMMENT_MESSAGES_MAX} messages`;
        return c.json(error_body(full), 409);
    }
    const created = now().toISOString();
    const message = { author: request.author, text: redact(request.text, env), created };
    const next: Comment = {
        ...comment,
        messages: [...comment.messages, message],
        state: kind === "suggest" ? "suggested" : by_operator ? "open" : comment.state,
        waiting_on: by_operator ? "agent" : "operator",
        updated: created,
    };
    write_comment(summary, next);
    let delivered: string | undefined;
    if (by_operator) {
        const text = comment_reply_text(next, message);
        deps.agents.operator_spoke(summary.dir, next.agent);
        delivered = await deps.agents.deliver_message(summary.dir, next.agent, text, []);
    }
    await changed(deps, summary, next, request.author);
    const body: CommentResponse =
        delivered === undefined ? { comment: next } : { comment: next, delivered };
    return c.json(body);
}

/** A checked anchor, the absolute path its message names, and the image that goes with it. */
type Placed =
    | { anchor: CommentAnchor; absolute: string | null; image: string | null }
    | { error: string; status: 400 | 404 };

/**
 * Checks what an anchor points at. A preview's screenshot must be an attachment of the
 * session. A doc's path must be a text file the Files view lists; its `line` is filled from
 * the file as it is now.
 */
function place_anchor(
    summary: SessionSummary,
    anchor: Exclude<CommentAnchor, CodeAnchor | LibraryAnchor>,
): Placed {
    if (anchor.kind === "preview") {
        if (anchor.screenshot === null) {
            return { anchor, absolute: null, image: null };
        }
        if (!exists_under(summary, anchor.screenshot)) {
            return { error: `no attachment ${anchor.screenshot}`, status: 400 };
        }
        const screenshot = join(summary.path, anchor.screenshot);
        return { anchor, absolute: screenshot, image: screenshot };
    }
    try {
        const file = read_session_file(summary.path, anchor.path);
        const line = quote_line(file.text, anchor.quote);
        return { anchor: { ...anchor, line }, absolute: file.absolute, image: null };
    } catch (failure) {
        if (failure instanceof FileRefusal) {
            return { error: failure.message, status: failure.status === 404 ? 404 : 400 };
        }
        throw failure;
    }
}

/**
 * Checks a code anchor against the worktree as it is now: the file must be one the `Code`
 * root shows, and the lines must be in it. The quote is the daemon's own read of those
 * lines, and the anchor names the version they are of: the commit, and whether the file
 * differed from it.
 */
async function place_code_anchor(summary: SessionSummary, anchor: CodeAnchor): Promise<Placed> {
    try {
        const worktree = code_worktree(summary, anchor.repo);
        const { file, lines } = await read_code_lines(worktree, anchor.path);
        if (anchor.last > lines.length) {
            const shown = file.cut ? "the part of it that is shown has" : "it has";
            const where = `${anchor.path}:${anchor.first}-${anchor.last}`;
            const error = `${where} is past the file: ${shown} ${lines.length} lines`;
            return { error, status: 400 };
        }
        const quote = lines.slice(anchor.first - 1, anchor.last).join("\n")
            .slice(0, COMMENT_QUOTE_CHARS_MAX);
        const placed = { ...anchor, quote, commit: file.commit, dirty: file.dirty };
        return { anchor: placed, absolute: file.absolute, image: null };
    } catch (failure) {
        if (failure instanceof CodeRefusal) {
            return { error: failure.message, status: failure.status === 404 ? 404 : 400 };
        }
        throw failure;
    }
}

/**
 * Checks a library anchor against the session's project library: the session must have a
 * library (a worktree or a private folder, never the main checkout), the repo must match,
 * and the path must name a listed text document inside the library folder.
 */
async function place_library_anchor(
    deps: CommentRouteDeps,
    summary: SessionSummary,
    anchor: LibraryAnchor,
): Promise<Placed> {
    try {
        const fallback = session_spec_or_null(summary);
        const target = session_library_target(deps.home, deps.cwd, summary, deps.log, fallback);
        if (target.source === "main") {
            const error =
                `${summary.dir} has no worktree of ${target.place.repo ?? "the repo"}; ` +
                "a library comment needs a worktree to edit";
            return { error, status: 400 };
        }
        if (target.place.repo !== anchor.repo) {
            return { error: "the comment's repo does not match the project library", status: 400 };
        }
        const inside = library_inside(target.place, anchor.path);
        if (inside === null || inside === "") {
            return { error: `${anchor.path} is not inside the project library`, status: 400 };
        }
        const file = await read_library_file(target, inside);
        const line = quote_line(file.text, anchor.quote);
        return { anchor: { ...anchor, line }, absolute: file.absolute, image: null };
    } catch (failure) {
        if (failure instanceof CodeRefusal) {
            return { error: failure.message, status: failure.status === 404 ? 404 : 400 };
        }
        throw failure;
    }
}

type Found =
    | { summary: SessionSummary; comment: Comment }
    | { error: string; status: 404 };

function find_comment(c: Context, deps: CommentRouteDeps): Found {
    const dir = c.req.param("dir") ?? "";
    const id = c.req.param("id") ?? "";
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        return { error: `no session ${dir}`, status: 404 };
    }
    const comment = read_comment(summary, id);
    if (comment === null) {
        return { error: `no comment ${id} in ${summary.dir}`, status: 404 };
    }
    return { summary, comment };
}

/**
 * After a write: mirror the comments waiting on the operator into `session.yaml`, re-derive
 * `stage` and `needs_human`, publish the view, and send `comment.updated`.
 */
async function changed(
    deps: CommentRouteDeps,
    summary: SessionSummary,
    comment: Comment,
    author: string,
): Promise<void> {
    const fresh = find_session(deps.home, summary.dir) ?? summary;
    const session = fresh.session;
    const waiting = session_comments(list_comments(fresh));
    if (waiting === undefined) {
        delete session.comments;
    } else {
        session.comments = waiting;
    }
    const config = config_for(session, deps.home, deps.cwd, deps.log);
    const result = derive_stage(facts_from_session(session, config, new Date()));
    session.stage = result.stage;
    session.needs_human = result.needs_human;
    write_session(fresh);
    deps.bus.publish({
        type: "comment.updated",
        ts: new Date().toISOString(),
        session: fresh.dir,
        id: comment.id,
        state: comment.state,
        waiting_on: comment.waiting_on,
        author,
    });
    await deps.refresh(fresh.dir);
}

function exists_under(summary: SessionSummary, relative: string): boolean {
    const name = relative.split("/").pop() ?? "";
    return attachment_path(summary, name) !== null;
}

async function json_body(c: Context): Promise<unknown> {
    return parse_json(await c.req.text());
}

function parse_json(text: string): unknown {
    if (text.trim().length === 0) {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}

function error_body(error: string): ErrorResponse {
    return { error };
}

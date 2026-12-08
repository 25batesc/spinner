// Preview comments (dogfood #52, session s054): the operator freezes a preview in the desktop
// app, marks a part of the page, writes one sentence and sends it to an agent. Each comment
// is a thread the daemon keeps under the session, `artifacts/comments/<id>.json`, with its
// screenshot beside it; never in a repo worktree. The anchor is a union: a comment on a
// passage of a session file (the Files view, 2026-11-23), a comment on lines of the
// session's code (the Library's `Code` root, 2026-12-07) and a comment on a passage of a
// document of the project library (its `Project` root, 2026-12-08) share the type, the
// routes and the agent tools. The states are few: the agent suggests, the operator resolves.
// This file holds the types and the pure text helpers that the daemon (the prompt,
// `needs_human`) and the UI (the listing) must agree on; it uses no `node:` module.

import { CODE_ANCHOR_NEAR_LINES, code_lines_label } from "./code.js";
import type { PreviewRect } from "./desktop-bridge.js";

/**
 * `draft`: saved for a later review send; `suggested`: the agent asked to resolve it; only
 * the operator resolves.
 */
export type CommentState = "draft" | "open" | "suggested" | "resolved";

export const COMMENT_STATES: readonly CommentState[] = ["draft", "open", "suggested", "resolved"];

/** Who has to answer next. A draft waits on nobody (`none`); a resolved comment keeps the last. */
export type CommentWaitingOn = "operator" | "agent" | "none";

/** Where a comment points: a part of a running preview. */
export interface PreviewAnchor {
    kind: "preview";
    /** The stack service, as the preview tab names it. */
    service: string;
    /** The page's URL when the operator froze it; secret-looking query values are redacted. */
    url: string;
    /** A CSS selector of the picked element; null for a dragged rectangle or the whole page. */
    selector: string | null;
    /** The picked element's visible text, cut at `COMMENT_ELEMENT_TEXT_MAX`; else null. */
    text: string | null;
    /** The React component that rendered the element, from the fiber; null without React. */
    component: string | null;
    /**
     * Where the component is written, `file:line[:column]`. React 18 and older give the
     * source file from `_debugSource`; React 19 has no `_debugSource`, so this is the dev
     * server's module URL and line from `_debugStack`, which can differ from the source line.
     * Null when the page has neither.
     */
    source: string | null;
    /** CSS pixels in the page viewport; null for the whole page. */
    rect: PreviewRect | null;
    /** The PNG, relative to the session directory; null when the capture failed. */
    screenshot: string | null;
    /** The page's console errors since the previous freeze of this preview, oldest first. */
    console_errors: string[];
}

/** Where a comment points: a passage of a session file, or the whole file. */
export interface DocAnchor {
    kind: "doc";
    /** The file's path, relative to the session directory (`files.ts`). */
    path: string;
    /** The text the operator selected, cut at `COMMENT_QUOTE_CHARS_MAX`; `""` is the file. */
    quote: string;
    /** The nearest heading above the selection, as the page shows it; null above the first. */
    heading: string | null;
    /**
     * The 1-based line of the file where the quote starts, when the daemon found the quote's
     * first words in the source at the time of the comment; else null. The rendered text of
     * a Markdown file differs from its source, so this is a hint for the agent, not a key.
     */
    line: number | null;
}

/**
 * Where a comment points: lines of a file in a repo worktree of the session (the Library's
 * `Code` root). A line number is only true for a version of the file, so the anchor names
 * that version: the commit, and whether the file differed from it.
 */
export interface CodeAnchor {
    kind: "code";
    /** The repo's key in `session.yaml`. */
    repo: string;
    /** The file's path in the repo, with `/` between the parts. */
    path: string;
    /** The first and the last line, 1-based, as the file was when the comment was made. */
    first: number;
    last: number;
    /** Those lines as the daemon read them, cut at `COMMENT_QUOTE_CHARS_MAX`. */
    quote: string;
    /** The commit the worktree's HEAD was at; null in a repository with no commit. */
    commit: string | null;
    /** True when the file had uncommitted changes then, so the commit alone lacks the lines. */
    dirty: boolean;
}

/**
 * Where a comment points: a passage of a document of the project library (`library.ts`),
 * or the whole document. A `doc` anchor's path is relative to the session directory, where
 * a private library is not; a `code` anchor names lines, and a passage of a rendered
 * document has none. So this anchor names the repo and the path the agent edits.
 */
export interface LibraryAnchor {
    kind: "library";
    /** The repo whose worktree of the session holds the document; null in a private library. */
    repo: string | null;
    /** The document's path in that repo (`docs/design.md`), or in the private folder. */
    path: string;
    /** The text the operator selected, cut at `COMMENT_QUOTE_CHARS_MAX`; `""` is the file. */
    quote: string;
    /** The nearest heading above the selection, as the page shows it; null above the first. */
    heading: string | null;
    /** The 1-based line where the quote starts, as `DocAnchor.line`: a hint, not a key. */
    line: number | null;
}

export type CommentAnchor = PreviewAnchor | DocAnchor | CodeAnchor | LibraryAnchor;

export interface CommentMessage {
    /** `operator` or an agent name. */
    author: string;
    text: string;
    /** ISO 8601. */
    created: string;
}

/** One thread, as `artifacts/comments/<id>.json` holds it and the routes return it. */
export interface Comment {
    /** `c<n>`, numbered per session from 1. */
    id: string;
    /** The agent the comment was sent to; its replies and the operator's go between the two. */
    agent: string;
    anchor: CommentAnchor;
    /** The first message is the comment; the rest are replies, oldest first. */
    messages: CommentMessage[];
    state: CommentState;
    waiting_on: CommentWaitingOn;
    /** ISO 8601 of the first message. */
    created: string;
    /** ISO 8601 of the last change. */
    updated: string;
}

/** `GET /sessions/:dir/comments`: every comment, newest first. */
export interface CommentsResponse {
    comments: Comment[];
}

/**
 * `POST /sessions/:dir/comments`: a new comment from the operator, delivered to `agent` at
 * once unless `draft` is true. A draft waits on disk until sent together with a review.
 */
export interface NewCommentRequest {
    agent: string;
    text: string;
    anchor: CommentAnchor;
    /** True stores the comment as a draft (`state: "draft"`) and delivers nothing. */
    draft?: boolean;
}

/** `PUT /sessions/:dir/comments/:id`: replaces the text of a draft comment. */
export interface EditCommentDraftRequest {
    text: string;
}

/** `DELETE /sessions/:dir/comments/:id`: removes a draft comment that nothing has read. */
export interface DeleteCommentResponse {
    deleted: string;
}

/**
 * `POST /sessions/:dir/comments/send`: sends stored drafts to their agents as one message per
 * agent, chunked at `COMMENT_SEND_BATCH_MAX`. Absent `ids` sends every draft of the session.
 */
export interface SendCommentDraftsRequest {
    /** Optional note from the operator, at most `COMMENT_SEND_NOTE_MAX` characters. */
    note?: string;
    /** Optional draft ids to send (for example one file's); absent sends every draft. */
    ids?: string[];
}

/** One message delivered by `POST /sessions/:dir/comments/send`. */
export interface CommentSendDelivery {
    agent: string;
    /** The ids in this message, in document order. */
    ids: string[];
    /** `started`, `queued` or `stopped`, as `CommentResponse.delivered`. */
    delivered: string;
}

/** `POST /sessions/:dir/comments/send`: the comments opened and each delivery's outcome. */
export interface SendCommentDraftsResponse {
    comments: Comment[];
    deliveries: CommentSendDelivery[];
}

/** `POST /sessions/:dir/comments/:id/reply` and `/suggest-resolve`. */
export interface CommentReplyRequest {
    text: string;
    /** `operator` (the default) or the agent's name; the extension's tools send the agent. */
    author?: string;
}

export interface CommentResponse {
    comment: Comment;
    /**
     * What happened to the message for the agent: pi's disposition (`started`, `queued`), or
     * `stopped` when the agent does not run (the text waits for its next prompt). Absent when
     * nothing went to the agent (an agent's own reply, a resolve).
     */
    delivered?: string;
}

/** `POST /sessions/:dir/attachments`: a PNG as base64, without a `data:` prefix. */
export interface AttachmentRequest {
    data: string;
    mime: "image/png";
}

export interface AttachmentResponse {
    /** The file name, for `GET /sessions/:dir/attachments/:name`. */
    name: string;
    /** Relative to the session directory: `artifacts/comments/<name>`. */
    path: string;
}

/** The directory of the records and the screenshots, relative to the session directory. */
export const COMMENTS_DIR = "artifacts/comments";
/** A comment's or a reply's text is at most this long. */
export const COMMENT_TEXT_MAX = 4000;
/** The optional note sent with a batch of drafts is at most this long. */
export const COMMENT_SEND_NOTE_MAX = 500;
/** At most this many drafts go in one message to an agent; the rest go as further messages. */
export const COMMENT_SEND_BATCH_MAX = 30;
/** A session holds at most this many comments; the next create is a 409. */
export const COMMENTS_MAX = 500;
/** A thread holds at most this many messages; the next reply is a 409. */
export const COMMENT_MESSAGES_MAX = 100;
/** A decoded attachment is at most this many bytes. A 2x full-page PNG is a few MB. */
export const ATTACHMENT_BYTES_MAX = 8 * 1024 * 1024;
/** A doc comment's selected text, and a code comment's lines, are cut at this many characters. */
export const COMMENT_QUOTE_CHARS_MAX = 600;
/** A doc comment's heading is cut at this many characters. */
export const COMMENT_HEADING_CHARS_MAX = 200;
/** A picked element's text is cut at this many characters. */
export const COMMENT_ELEMENT_TEXT_MAX = 200;
/** At most this many console errors go with one comment; the newest are kept. */
export const CONSOLE_ERRORS_MAX = 20;
/** One console error is cut at this many characters. */
export const CONSOLE_ERROR_CHARS_MAX = 500;
/** An attachment name: what the daemon generates, and nothing that leaves the directory. */
export const ATTACHMENT_NAME_PATTERN = /^shot-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.png$/;
/** A comment id. */
export const COMMENT_ID_PATTERN = /^c[1-9][0-9]{0,5}$/;

/** Query parameter names whose values a comment record must not keep. */
const SECRET_QUERY_NAME = /token|secret|passw|api[-_]?key|auth|session|signature|^sig$|^code$/i;

/**
 * `url` with the values of secret-looking query parameters replaced by `[redacted]`. A URL
 * that does not parse is returned unchanged; the daemon's `redact` still runs over it.
 */
export function redact_url(url: string): string {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return url;
    }
    let changed = false;
    for (const name of [...new Set(parsed.searchParams.keys())]) {
        if (SECRET_QUERY_NAME.test(name)) {
            parsed.searchParams.set(name, "[redacted]");
            changed = true;
        }
    }
    return changed ? parsed.toString() : url;
}

/** The path and query of a URL, for a short label; the URL itself when it does not parse. */
function url_path(url: string): string {
    try {
        const parsed = new URL(url);
        return `${parsed.pathname}${parsed.search}`;
    } catch {
        return url;
    }
}

/**
 * `admin /refunds?tab=2 · RefundQueue`, `egm/x.md · Overview` for a doc,
 * `web src/domain/tile.ts:12-20` for lines of code, or `web docs/design.md · Goals` for a
 * document of the project library.
 */
export function comment_where(anchor: CommentAnchor): string {
    if (anchor.kind === "code") {
        return `${anchor.repo} ${anchor.path}:${code_lines_label(anchor.first, anchor.last)}`;
    }
    if (anchor.kind === "library") {
        const file = `${anchor.repo ?? "project library"} ${anchor.path}`;
        return anchor.heading === null ? file : `${file} · ${anchor.heading}`;
    }
    if (anchor.kind === "doc") {
        return anchor.heading === null ? anchor.path : `${anchor.path} · ${anchor.heading}`;
    }
    const component = anchor.component === null ? "" : ` · ${anchor.component}`;
    return `${anchor.service} ${url_path(anchor.url)}${component}`;
}

function rect_text(rect: PreviewRect): string {
    return `x ${rect.x}, y ${rect.y}, ${rect.width}×${rect.height} CSS px`;
}

/** A shorter start of a quote would match by chance. */
const QUOTE_NEEDLE_CHARS_MIN = 4;

/**
 * The 1-based line of `source` where `quote` starts, or null. The search uses the first line
 * of the quote, then a shorter start of it, because a selection in rendered Markdown loses
 * the marks of the source (`**`, a link's target) after a few words.
 */
export function quote_line(source: string, quote: string): number | null {
    const first = quote.split("\n").map((line) => line.trim()).find((line) => line !== "");
    if (first === undefined) {
        return null;
    }
    for (const length of [80, 40, 20]) {
        const needle = first.slice(0, length);
        const at = needle.length < QUOTE_NEEDLE_CHARS_MIN ? -1 : source.indexOf(needle);
        if (at >= 0) {
            return source.slice(0, at).split("\n").length;
        }
    }
    return null;
}

/**
 * `Preview comment`, `Doc comment`, `Code comment` or `Library comment`: how the texts for
 * the agent and the operator name one.
 */
export function comment_noun(kind: CommentAnchor["kind"]): string {
    if (kind === "code") {
        return "Code comment";
    }
    if (kind === "library") {
        return "Library comment";
    }
    return kind === "doc" ? "Doc comment" : "Preview comment";
}

/**
 * Where a code comment's lines are in the file as it is now, or null when the code has
 * changed since. `lines` are the file's lines. The rule: the first line of the quote that
 * is not blank is looked for, whole and without its indentation, at most
 * `CODE_ANCHOR_NEAR_LINES` lines above or below where it was; the nearest match wins, and
 * the comment keeps its number of lines. A quote that was cut inside that line matches the
 * line's start.
 */
export function code_anchor_place(
    lines: readonly string[],
    anchor: Pick<CodeAnchor, "first" | "last" | "quote">,
): { first: number; last: number } | null {
    const quoted = anchor.quote.split("\n");
    const skipped = quoted.findIndex((line) => line.trim() !== "");
    if (skipped < 0) {
        return null;
    }
    const needle = (quoted[skipped] ?? "").trim();
    const cut = skipped === quoted.length - 1 && anchor.quote.length >= COMMENT_QUOTE_CHARS_MAX;
    const matches = (line: string): boolean =>
        cut ? line.trim().startsWith(needle) : line.trim() === needle;
    const was = anchor.first + skipped;
    for (let distance = 0; distance <= CODE_ANCHOR_NEAR_LINES; distance += 1) {
        for (const at of distance === 0 ? [was] : [was - distance, was + distance]) {
            if (at >= 1 && at <= lines.length && matches(lines[at - 1] ?? "")) {
                const first = Math.max(1, at - skipped);
                const last = Math.min(lines.length, first + (anchor.last - anchor.first));
                return { first, last };
            }
        }
    }
    return null;
}

/** The place of a code comment: the repo, the file, the lines and the version they are of. */
function code_place_lines(anchor: CodeAnchor, absolute: string | null): string[] {
    const lines = code_lines_label(anchor.first, anchor.last);
    const version = anchor.commit === null ? "no commit yet" : `commit ${anchor.commit}`;
    const dirty = anchor.dirty ? ", and the file had uncommitted changes" : "";
    return [
        `- repo: ${anchor.repo}`,
        `- file: ${absolute ?? anchor.path}`,
        `- lines: ${anchor.path}:${lines} (as of ${version}${dirty})`,
        `- the selected lines: ${JSON.stringify(anchor.quote)}`,
    ];
}

/** The repo and the path in it, so the agent edits that file in its own worktree. */
function library_place_lines(anchor: DocAnchor | LibraryAnchor): string[] {
    if (anchor.kind === "doc") {
        return [];
    }
    return anchor.repo === null
        ? ["- project library: private, in Spinner's home"]
        : [`- repo: ${anchor.repo}`, `- path: ${anchor.path}`];
}

/**
 * The structured place, one `- key: value` line each, for the agent's message. `absolute` is
 * the absolute path of the screenshot, or of the file for a doc, a code or a library
 * comment; null without one.
 */
function place_lines(anchor: CommentAnchor, absolute: string | null): string[] {
    if (anchor.kind === "code") {
        return code_place_lines(anchor, absolute);
    }
    if (anchor.kind === "doc" || anchor.kind === "library") {
        const lines = [...library_place_lines(anchor), `- file: ${absolute ?? anchor.path}`];
        if (anchor.line !== null) {
            lines.push(`- line: ${anchor.line}`);
        }
        if (anchor.heading !== null) {
            lines.push(`- under the heading: ${anchor.heading}`);
        }
        lines.push(
            anchor.quote === ""
                ? "- about: the whole file"
                : `- the selected text: ${JSON.stringify(anchor.quote)}`,
        );
        return lines;
    }
    const screenshot_path = absolute;
    const lines = [`- service: ${anchor.service}`, `- url: ${anchor.url}`];
    if (anchor.selector !== null) {
        lines.push(`- selector: ${anchor.selector}`);
    }
    if (anchor.text !== null && anchor.text !== "") {
        lines.push(`- element text: ${JSON.stringify(anchor.text)}`);
    }
    if (anchor.component !== null) {
        lines.push(`- component: ${anchor.component}`);
    }
    if (anchor.source !== null) {
        lines.push(`- source: ${anchor.source}`);
    }
    lines.push(`- area: ${anchor.rect === null ? "the whole page" : rect_text(anchor.rect)}`);
    if (screenshot_path !== null) {
        lines.push(`- screenshot: ${screenshot_path} (attached as an image)`);
    }
    if (anchor.console_errors.length === 0) {
        lines.push("- console errors since the previous freeze: none");
    } else {
        const count = anchor.console_errors.length;
        lines.push(`- console errors since the previous freeze (${count}):`);
        for (const error of anchor.console_errors) {
            lines.push(`  - ${error.replace(/\s+/g, " ").trim()}`);
        }
    }
    return lines;
}

/**
 * The message a new comment sends to its agent: the operator's text, the place, and what to
 * do. `absolute` is the absolute path of the PNG, or of the file for a doc comment; null
 * without one.
 */
export function comment_prompt_text(comment: Comment, absolute: string | null): string {
    const first = comment.messages[0];
    if (first === undefined) {
        throw new Error(`comment ${comment.id} has no message`);
    }
    return [
        `${comment_noun(comment.anchor.kind)} ${comment.id} from ${first.author} on ` +
            `${comment_where(comment.anchor)}:`,
        "",
        first.text,
        "",
        "Where:",
        ...place_lines(comment.anchor, absolute),
        "",
        `Answer with comment_reply ${comment.id}. When the change is made, ` +
            `comment_suggest_resolve ${comment.id}; the operator resolves.`,
    ].join("\n");
}

/** The message an operator's reply sends to the comment's agent. */
export function comment_reply_text(comment: Comment, reply: CommentMessage): string {
    return (
        `${reply.author} replied on ${comment_noun(comment.anchor.kind).toLowerCase()} ` +
        `${comment.id} ` +
        `(${comment_where(comment.anchor)}):\n\n${reply.text}\n\n` +
        `Read the thread with comments_list; answer with comment_reply ${comment.id}.`
    );
}

/**
 * A comment waiting on the operator, as `session.yaml` keeps it (`comments.waiting`) so the
 * stage derivation can name it without reading the records.
 */
export interface CommentWaiting {
    id: string;
    /** `comment_where` of the anchor. */
    where: string;
    /**
     * `doc` for a session file, `code` for lines of code, `library` for a document of the
     * project library; absent for a preview comment.
     */
    kind?: "doc" | "code" | "library";
}

/** The `needs_human` line while comments wait on the operator; the first is the oldest. */
export function comments_needs_human(waiting: readonly CommentWaiting[]): string {
    const first = waiting[0];
    if (first === undefined) {
        throw new Error("comments_needs_human needs at least one waiting comment");
    }
    const more = waiting.length > 1 ? ` and ${waiting.length - 1} more` : "";
    const noun = comment_noun(first.kind ?? "preview").toLowerCase();
    return `answer ${noun} ${first.id} on ${first.where}${more}`;
}

/** One draft paired with the absolute path its place lines name when sent. */
export interface ReviewDraftItem {
    comment: Comment;
    absolute: string | null;
}

/** Options for `comments_review_prompt_text`, used when a note or chunking applies. */
export interface ReviewPromptOptions {
    note?: string;
    part?: number;
    total_parts?: number;
    total_count?: number;
}

/** The file key that groups comments on the same file together in document order. */
function comment_file_key(anchor: CommentAnchor): string {
    if (anchor.kind === "doc") {
        return `0:${anchor.path}`;
    }
    if (anchor.kind === "library") {
        return `1:${anchor.repo ?? ""}:${anchor.path}`;
    }
    if (anchor.kind === "code") {
        return `2:${anchor.repo}:${anchor.path}`;
    }
    return `3:${anchor.service}:${anchor.url}`;
}

/** Primary position inside a file: whole-file comments first, then line number, then end. */
function comment_place_rank(anchor: CommentAnchor): number {
    if (anchor.kind === "code") {
        return anchor.first;
    }
    if (anchor.kind === "doc" || anchor.kind === "library") {
        if (anchor.line !== null) {
            return anchor.line;
        }
        return anchor.quote === "" ? 0 : Number.MAX_SAFE_INTEGER;
    }
    return Number.MAX_SAFE_INTEGER;
}

/** Secondary position inside a file: heading for doc/library, last line for code. */
function comment_sub_place(anchor: CommentAnchor): string {
    if (anchor.kind === "code") {
        return String(anchor.last).padStart(8, "0");
    }
    if (anchor.kind === "doc" || anchor.kind === "library") {
        return anchor.heading ?? "";
    }
    return "";
}

function compare_strings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function comment_id_number(id: string): number {
    return Number(id.slice(1)) || 0;
}

/**
 * Orders draft comments in document order: grouped by file, then by place in the file (the
 * line or heading), then oldest first, then by id.
 */
export function sort_draft_comments(comments: readonly Comment[]): Comment[] {
    return [...comments].sort((a, b) => (
        compare_strings(comment_file_key(a.anchor), comment_file_key(b.anchor))
        || comment_place_rank(a.anchor) - comment_place_rank(b.anchor)
        || compare_strings(comment_sub_place(a.anchor), comment_sub_place(b.anchor))
        || compare_strings(a.created, b.created)
        || comment_id_number(a.id) - comment_id_number(b.id)
    ));
}

/**
 * One compact message carrying a batch of review drafts to one agent in document order.
 * The opening line counts them and asks the agent to read them together before changing
 * anything; the reply/suggest-resolve rule is stated once at the end to save tokens.
 */
export function comments_review_prompt_text(
    items: readonly ReviewDraftItem[],
    options: ReviewPromptOptions = {},
): string {
    if (items.length === 0) {
        throw new Error("comments_review_prompt_text needs at least one comment");
    }
    const total_parts = options.total_parts ?? 1;
    const part = options.part ?? 1;
    const total_count = options.total_count ?? items.length;
    const count = items.length;
    const noun = count === 1 ? "comment" : "comments";
    const head = total_parts > 1
        ? `Review (part ${part} of ${total_parts}, ${count} of ${total_count} comments) ` +
            "from operator. Read all of them together before changing anything."
        : count === 1
            ? "Review: 1 comment from operator. Read it before changing anything."
            : `Review: ${count} ${noun} from operator. Read all of them together before ` +
                "changing anything.";
    const sections: string[] = [head];
    const note = options.note?.trim() ?? "";
    if (note !== "") {
        sections.push(`Note: ${note}`);
    }
    items.forEach(({ comment, absolute }, index) => {
        const first = comment.messages[0];
        if (first === undefined) {
            throw new Error(`comment ${comment.id} has no message`);
        }
        const label = `${index + 1}. ${comment_noun(comment.anchor.kind)} ${comment.id} ` +
            `on ${comment_where(comment.anchor)}:`;
        sections.push(
            [label, ...place_lines(comment.anchor, absolute), "", first.text].join("\n"),
        );
    });
    sections.push(
        "Answer each with comment_reply <id>. When a change is made, " +
            "comment_suggest_resolve <id>; the operator resolves.",
    );
    return sections.join("\n\n");
}

/** The comments that wait on the operator, oldest first: open or suggested, never draft. */
export function comments_waiting_on_operator(comments: readonly Comment[]): Comment[] {
    return comments
        .filter(
            (comment) =>
                comment.state !== "resolved"
                && comment.state !== "draft"
                && comment.waiting_on === "operator",
        )
        .sort((a, b) => a.created.localeCompare(b.created));
}

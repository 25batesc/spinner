// The pure half of the Library's `Code` root (`SessionCode.tsx`): the tree of a worktree from
// the directories read so far, the marks of what the session changed, the reader's lines and
// the lines he selects, where a comment's thread stands among the lines of the file as it
// is now, and the address of a place in the code. Nothing here touches the DOM or the network.
import {
    CODE_DIFF_LINES_MAX,
    code_anchor_place,
    code_lines_label,
    type CodeChange,
    type CodeChangedFile,
    type CodeDiff,
    type CodeEntry,
    type CodeFileResponse,
    type CodeRepo,
    type Comment,
    type SessionView,
} from "@spinner/protocol";

import { sizeLabel } from "./session-files.ts";

/** One directory as the daemon listed it, or why it could not be read. */
export type LoadedDir = { entries: CodeEntry[]; more: number } | { error: string };

/** One row of the tree, in the order it is drawn. */
export interface CodeRow {
    path: string;
    name: string;
    kind: "file" | "dir" | "note";
    depth: number;
    /** True for a directory whose entries show. */
    open: boolean;
    /** How the session changed a file; null for an unchanged one, a directory and a note. */
    change: CodeChange | null;
    /** The changed files a directory holds, at any depth. */
    changedUnder: number;
}

/** The session's changes of one repo, by file and counted by directory. */
export interface ChangeMarks {
    files: ReadonlyMap<string, CodeChange>;
    dirs: ReadonlyMap<string, number>;
}

/** A place in the session's code: a file, a directory, or a repo's root (`path` `""`). */
export interface CodeTarget {
    repo: string;
    path: string;
    kind: "file" | "dir";
    first: number | null;
    last: number | null;
}

/** The lines he selected: where the selection started and where it is now. */
export interface LineSelection {
    anchor: number;
    focus: number;
}

export interface LineRange {
    first: number;
    last: number;
}

/** A comment on the open file, and where its lines are now; null when the code changed. */
export interface PlacedThread {
    comment: Comment;
    place: LineRange | null;
}

/** A source past this many characters is shown without colours: the page stays quick. */
export const HIGHLIGHT_CHARS_MAX = 200_000;

function parentOf(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash < 0 ? "" : path.slice(0, slash);
}

/** The directories above `path`, from the top down: what the tree opens to show it. */
export function dirsAbove(path: string): string[] {
    const parts = path === "" ? [] : path.split("/");
    return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * The marks of the changed list. A deleted file is absent from the tree, so it marks no
 * row; it still counts in the directory it was in, whose title says what left.
 */
export function changeMarks(files: readonly CodeChangedFile[]): ChangeMarks {
    const marked = new Map<string, CodeChange>();
    const dirs = new Map<string, number>();
    for (const file of files) {
        marked.set(file.path, file.change);
        for (let up = parentOf(file.path); up !== ""; up = parentOf(up)) {
            dirs.set(up, (dirs.get(up) ?? 0) + 1);
        }
    }
    return { files: marked, dirs };
}

/** What the pointer reads on a changed row's mark. */
export function changeTitle(row: CodeRow): string {
    if (row.kind === "dir") {
        const noun = row.changedUnder === 1 ? "file" : "files";
        return `${row.changedUnder} ${noun} in it changed in this session`;
    }
    return row.change === "added" ? "Added in this session" : "Changed in this session";
}

/**
 * The rows of the tree: the root's entries, and under each open directory the entries read
 * for it. A directory that is open and not read yet has no rows; one that could not be read
 * has a note with the reason, and one cut at its bound a note with how many more it holds.
 */
export function codeRows(
    dirs: Readonly<Record<string, LoadedDir>>,
    open: Readonly<Record<string, boolean>>,
    marks: ChangeMarks,
): CodeRow[] {
    const rows: CodeRow[] = [];
    const note = (path: string, name: string, depth: number): CodeRow =>
        ({ path, name, kind: "note", depth, open: false, change: null, changedUnder: 0 });
    const walk = (dir: string, depth: number): void => {
        const loaded = dirs[dir];
        if (loaded === undefined) {
            return;
        }
        if ("error" in loaded) {
            rows.push(note(`${dir}#error`, loaded.error, depth));
            return;
        }
        for (const entry of loaded.entries) {
            const isOpen = entry.kind === "dir" && open[entry.path] === true;
            rows.push({
                path: entry.path,
                name: entry.name,
                kind: entry.kind,
                depth,
                open: isOpen,
                change: entry.kind === "file" ? (marks.files.get(entry.path) ?? null) : null,
                changedUnder: entry.kind === "dir" ? (marks.dirs.get(entry.path) ?? 0) : 0,
            });
            if (isOpen) {
                walk(entry.path, depth + 1);
            }
        }
        if (loaded.more > 0) {
            rows.push(note(`${dir}#more`, `${loaded.more.toLocaleString("en-US")} more`, depth));
        }
    };
    walk("", 0);
    return rows;
}

const NAMES = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * The rows of `changed only`: the files the session added or changed and the directories
 * above them, every directory open. It needs no listing: the changed list names the paths.
 */
export function changedRows(files: readonly CodeChangedFile[]): CodeRow[] {
    const present = files.filter((file) => file.change !== "deleted");
    const marks = changeMarks(present);
    const children = new Map<string, Map<string, "file" | "dir">>();
    for (const file of present) {
        let child = file.path;
        let kind: "file" | "dir" = "file";
        for (let up = parentOf(child); ; up = parentOf(up)) {
            const siblings = children.get(up) ?? new Map<string, "file" | "dir">();
            siblings.set(child, kind);
            children.set(up, siblings);
            if (up === "") {
                break;
            }
            child = up;
            kind = "dir";
        }
    }
    const rows: CodeRow[] = [];
    const walk = (dir: string, depth: number): void => {
        const siblings = [...(children.get(dir) ?? new Map<string, "file" | "dir">())];
        siblings.sort(([a, aKind], [b, bKind]) =>
            aKind === bKind ? NAMES.compare(a, b) : aKind === "dir" ? -1 : 1);
        for (const [path, kind] of siblings) {
            rows.push({
                path,
                name: path.slice(path.lastIndexOf("/") + 1),
                kind,
                depth,
                open: kind === "dir",
                change: kind === "file" ? (marks.files.get(path) ?? null) : null,
                changedUnder: kind === "dir" ? (marks.dirs.get(path) ?? 0) : 0,
            });
            if (kind === "dir") {
                walk(path, depth + 1);
            }
        }
    };
    walk("", 0);
    return rows;
}

/** `3 changed`, with what left: the line beside the `changed only` toggle. */
export function changedSummary(files: readonly CodeChangedFile[], truncated: boolean): string {
    const deleted = files.filter((file) => file.change === "deleted").length;
    const present = files.length - deleted;
    const count = `${present.toLocaleString("en-US")}${truncated ? "+" : ""} changed`;
    return deleted === 0 ? count : `${count}, ${deleted} deleted`;
}

/** The highlight.js language of a file, by its extension; null shows it as plain text. */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
    ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
    js: "typescript", jsx: "typescript", mjs: "typescript", cjs: "typescript",
    json: "json", jsonc: "json",
    md: "markdown", markdown: "markdown",
    py: "python",
    sh: "bash", bash: "bash", zsh: "bash",
    css: "css",
    sql: "sql",
    html: "xml", htm: "xml", xml: "xml", svg: "xml",
    yaml: "yaml", yml: "yaml",
    diff: "diff", patch: "diff",
};

export function languageOf(path: string): string | null {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    const extension = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
    return LANGUAGE_BY_EXTENSION[extension] ?? null;
}

/** The lines of a source. A last line break ends the last line; it starts no empty one. */
export function sourceLines(text: string): string[] {
    const lines = text.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines;
}

const SPAN = /<span class="[^"]*">|<\/span>|\n/g;

/**
 * highlight.js output cut into one piece of HTML per line. A token that runs over a line
 * break (a block comment, a template string) is closed at the end of the line and opened
 * again on the next, so every line is whole markup by itself.
 */
export function splitHighlighted(html: string): string[] {
    const lines: string[] = [];
    const open: string[] = [];
    let line = "";
    let at = 0;
    for (const match of html.matchAll(SPAN)) {
        line += html.slice(at, match.index);
        at = match.index + match[0].length;
        if (match[0] === "\n") {
            lines.push(line + "</span>".repeat(open.length));
            line = open.join("");
        } else {
            if (match[0] === "</span>") {
                open.pop();
            } else {
                open.push(match[0]);
            }
            line += match[0];
        }
    }
    lines.push(line + html.slice(at) + "</span>".repeat(open.length));
    if (lines.length > 1 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines;
}

export function rangeOf(selection: LineSelection): LineRange {
    return {
        first: Math.min(selection.anchor, selection.focus),
        last: Math.max(selection.anchor, selection.focus),
    };
}

/**
 * The selection after a press on line `line`: a plain press starts at that line, and a press
 * with Shift reaches from where the selection started.
 */
export function pressLine(
    selection: LineSelection | null,
    line: number,
    shift: boolean,
): LineSelection {
    return shift && selection !== null
        ? { anchor: selection.anchor, focus: line }
        : { anchor: line, focus: line };
}

/**
 * What an arrow key does on the focused line `from`, in a file of `count` lines: the focus
 * moves one line, and with Shift the selection reaches to it from where it started (or from
 * the focused line when nothing was selected). Without Shift nothing is selected: he is
 * moving, not choosing.
 */
export function stepLine(
    selection: LineSelection | null,
    from: number,
    step: -1 | 1,
    shift: boolean,
    count: number,
): { focus: number; selection: LineSelection | null } {
    const focus = Math.min(Math.max(1, from + step), Math.max(1, count));
    return { focus, selection: shift ? { anchor: selection?.anchor ?? from, focus } : null };
}

/** `tile.ts:12-20`: what the composer says the comment is on. */
export function selectionLabel(path: string, range: LineRange): string {
    const name = path.slice(path.lastIndexOf("/") + 1);
    return `${name}:${code_lines_label(range.first, range.last)}`;
}

/** The one line a file that is not all shown gets: what is shown, and how large it is. */
export function fileNote(file: CodeFileResponse, lines: number): string {
    const size = sizeLabel(file.bytes);
    if (file.kind === "binary") {
        return `A binary file of ${size}. Open it in VS Code to see more.`;
    }
    if (file.kind === "text" && file.cut) {
        const shown = lines.toLocaleString("en-US");
        return `The first ${shown} lines are shown; the file is ${size}. VS Code has the rest.`;
    }
    return "";
}

/** `1.2 KB · 30 lines · at 0a1b2c3, with uncommitted changes`. */
export function fileFacts(
    file: CodeFileResponse,
    lines: number,
    change: CodeChange | null,
): string {
    const commit = file.commit === null ? "no commit yet" : `at ${file.commit.slice(0, 7)}`;
    const facts = [sizeLabel(file.bytes)];
    if (file.kind === "text") {
        facts.push(`${lines.toLocaleString("en-US")}${file.cut ? "+" : ""} lines`);
    }
    facts.push(file.dirty ? `${commit}, with uncommitted changes` : commit);
    if (change !== null) {
        facts.push(change === "added" ? "added in this session" : "changed in this session");
    }
    return facts.join(" · ");
}

/** The comments on one file of one repo, oldest first. */
export function commentsOnCode(
    comments: readonly Comment[],
    repo: string,
    path: string,
): Comment[] {
    return comments
        .filter((comment) => comment.anchor.kind === "code"
            && comment.anchor.repo === repo && comment.anchor.path === path)
        .sort((a, b) => a.created.localeCompare(b.created));
}

/**
 * Each comment with its place in the file as it is now (`code_anchor_place`). The order is
 * the one they stand in: the threads whose code has changed first, at the top of the file,
 * then by line, and the older first among those of one line.
 */
export function placeThreads(
    comments: readonly Comment[],
    lines: readonly string[],
): PlacedThread[] {
    const placed: PlacedThread[] = [];
    for (const comment of comments) {
        if (comment.anchor.kind === "code") {
            placed.push({ comment, place: code_anchor_place(lines, comment.anchor) });
        }
    }
    return placed.sort((a, b) => (a.place?.last ?? 0) - (b.place?.last ?? 0));
}

/** What stands in the reader under a line: a thread, or the box a new comment is written in. */
export type BlockItem =
    | { kind: "thread"; thread: PlacedThread }
    | { kind: "composer"; range: LineRange };

/** The threads that stand under one line. `after` 0 is the top of the file, above line 1. */
export interface CodeBlock {
    after: number;
    items: BlockItem[];
}

/**
 * Where each thread stands among the `count` lines of the reader: under the last line of its
 * range, and at the top of the file once its lines are not found (`code_anchor_place`).
 * The box of a new comment stands under the last selected line, after the threads that are
 * there, which is where its thread will stand. `threads` is in the order of `placeThreads`.
 */
export function codeBlocks(
    threads: readonly PlacedThread[],
    composing: LineRange | null,
    count: number,
): CodeBlock[] {
    const blocks = new Map<number, BlockItem[]>();
    const put = (line: number, item: BlockItem): void => {
        const after = Math.min(Math.max(0, line), count);
        blocks.set(after, [...(blocks.get(after) ?? []), item]);
    };
    for (const thread of threads) {
        put(thread.place?.last ?? 0, { kind: "thread", thread });
    }
    if (composing !== null) {
        put(composing.last, { kind: "composer", range: composing });
    }
    return [...blocks.entries()]
        .sort(([a], [b]) => a - b)
        .map(([after, items]) => ({ after, items }));
}

/** A run of lines of the reader, or the block that stands between two runs. */
export type ReaderPart =
    | { kind: "lines"; first: number; last: number }
    | { kind: "block"; block: CodeBlock };

/** The reader from top to bottom: the `count` lines, cut where a block stands. */
export function readerParts(count: number, blocks: readonly CodeBlock[]): ReaderPart[] {
    const parts: ReaderPart[] = [];
    let next = 1;
    for (const block of blocks) {
        if (block.after >= next) {
            parts.push({ kind: "lines", first: next, last: block.after });
            next = block.after + 1;
        }
        parts.push({ kind: "block", block });
    }
    if (next <= count) {
        parts.push({ kind: "lines", first: next, last: count });
    }
    return parts;
}

/** The ids of the threads in the order they stand in the file, from the top. */
export function threadOrder(blocks: readonly CodeBlock[]): string[] {
    const ids: string[] = [];
    for (const block of blocks) {
        for (const item of block.items) {
            if (item.kind === "thread") {
                ids.push(item.thread.comment.id);
            }
        }
    }
    return ids;
}

/**
 * The thread `previous` and `next` of the head go to: the one before or after `current` in
 * `order`, around the ends. From no thread, `next` is the first and `previous` the last.
 */
export function stepThread(
    order: readonly string[],
    current: string | null,
    step: -1 | 1,
): string | null {
    if (order.length === 0) {
        return null;
    }
    const at = current === null ? -1 : order.indexOf(current);
    const from = at < 0 && step < 0 ? 0 : at;
    return order[(from + step + order.length) % order.length] ?? null;
}

/** `2 comments`, `2 comments, 1 resolved` or `1 resolved`; `""` for a file without one. */
export function commentCount(threads: readonly PlacedThread[]): string {
    const resolved = threads.filter((thread) => thread.comment.state === "resolved").length;
    const open = threads.length - resolved;
    const said = [
        open === 0 ? "" : `${open} ${open === 1 ? "comment" : "comments"}`,
        resolved === 0 ? "" : `${resolved} resolved`,
    ];
    return said.filter((part) => part !== "").join(", ");
}

/** The characters of its first message a folded thread shows. */
const FOLDED_CHARS_MAX = 60;

/** `c3 resolved: Rock should cost 2…`: the one line of a resolved thread, where it stood. */
export function foldedLine(comment: Comment): string {
    const text = (comment.messages[0]?.text ?? "").replace(/\s+/g, " ").trim();
    const shown = text.length > FOLDED_CHARS_MAX
        ? `${text.slice(0, FOLDED_CHARS_MAX).trimEnd()}…`
        : text;
    return `${comment.id} resolved: ${shown}`;
}

/** The comment each line carries a mark for: the lines of the threads that are not resolved. */
export function markedLines(threads: readonly PlacedThread[]): Map<number, string> {
    const marked = new Map<number, string>();
    for (const thread of threads) {
        if (thread.place === null || thread.comment.state === "resolved") {
            continue;
        }
        for (let line = thread.place.first; line <= thread.place.last; line += 1) {
            marked.set(line, thread.comment.id);
        }
    }
    return marked;
}

/** The one line a diff that is not all lines gets; `""` for a diff that is whole. */
export function diffNote(diff: CodeDiff): string {
    if (diff.binary) {
        return "A binary file: git compares no lines of it.";
    }
    if (diff.lines.length === 0) {
        return "This file does not differ from the session's base.";
    }
    const shown = CODE_DIFF_LINES_MAX.toLocaleString("en-US");
    return diff.truncated ? `The first ${shown} lines of the diff are shown.` : "";
}

/** What a thread says in place of its lines once they are not found near where they were. */
export const CODE_CHANGED = "the code has changed since";

/** Where a thread says it is: its lines now, or that they are gone. */
export function threadPlace(thread: PlacedThread): string {
    return thread.place === null
        ? CODE_CHANGED
        : `lines ${code_lines_label(thread.place.first, thread.place.last)}`;
}

/** The count of unresolved comments on each file of `repo`, by path. */
export function openCodeCounts(comments: readonly Comment[], repo: string): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const comment of comments) {
        const anchor = comment.anchor;
        if (anchor.kind === "code" && anchor.repo === repo && comment.state !== "resolved") {
            counts[anchor.path] = (counts[anchor.path] ?? 0) + 1;
        }
    }
    return counts;
}

/** The session's repos that have a worktree, as the view knows them: the `Code` root's entries. */
export function codeReposOf(view: SessionView): CodeRepo[] {
    const repos: CodeRepo[] = [];
    for (const [key, repo] of Object.entries(view.summary.session.repos ?? {})) {
        if (repo.worktree !== undefined) {
            repos.push({ key, worktree: repo.worktree });
        }
    }
    return repos;
}

/**
 * What says the worktrees changed, from the session's own events: the branch, the change,
 * and each repo's counts of uncommitted files and of commits (the daemon's sync round
 * writes them, and `session.updated` carries them). The tree, the changed list and the
 * links are read again when it moves; there is no timer.
 */
export function worktreeState(view: SessionView): string {
    const session = view.summary.session;
    const repos = Object.entries(session.repos ?? {}).map(([key, repo]) => {
        const sync = repo.sync;
        return `${key}:${sync?.dirty ?? ""}:${sync?.ahead ?? ""}:${sync?.commits ?? ""}`
            + `:${sync?.base_behind ?? ""}:${sync?.library_behind ?? ""}`;
    });
    return [session.branch, session.change?.id ?? "", ...repos].join("|");
}

/**
 * The first line a scrolled reader shows: the first of `count` lines whose bottom edge is
 * below `top`, the top edge of what shows. `bottomOf` reads the bottom edge of a line; the
 * lines are in order, so a search by halves reads at most 15 of 20 000. The blocks between
 * the lines need no account: a line under a block is lower by it.
 */
export function lineInView(
    count: number,
    top: number,
    bottomOf: (line: number) => number,
): number {
    let low = 1;
    let high = Math.max(1, count);
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (bottomOf(middle) > top) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    return low;
}

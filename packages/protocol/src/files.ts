// Session files (the operator's ask of 2026-11-23): the Files view shows the session
// directory as a tree, the way mdview shows a folder. He reads a file, comments on it for an
// agent, edits it, reveals it in the file manager and copies it to his Downloads folder. The
// file routes serve only what the tree lists: never a run directory, a log or a pi
// transcript, and never a repo worktree. The session's code has its own root, read-only,
// with its own routes and its own rule for what is listed (`code.ts`, 2026-12-07): nothing
// here reaches into a worktree, and no file route writes there. This file holds the types,
// the limits and the visibility rule that the daemon and the UI must agree on; it uses no
// `node:` module.

/** One entry of the tree. Directories come with their entries; the UI nests them by path. */
export interface SessionFileEntry {
    /** Relative to the session directory, with `/` between the parts. */
    path: string;
    kind: "file" | "dir";
    /** The file's size; 0 for a directory. */
    bytes: number;
    /** ISO 8601 modification time. */
    mtime: string;
}

/** `GET /sessions/:dir/files`: every listed entry, sorted by path. */
export interface SessionFilesResponse {
    /** The absolute path of the session directory. */
    root: string;
    entries: SessionFileEntry[];
    /** True when the walk stopped at `SESSION_FILES_MAX`; the tree is not whole. */
    truncated: boolean;
}

/** `GET /sessions/:dir/files/text?path=`: a text file. */
export interface SessionFileResponse {
    path: string;
    /** The absolute path, for the header and the clipboard. */
    absolute: string;
    text: string;
    bytes: number;
    /** ISO 8601; a save sends it back so the daemon can refuse a stale write. */
    mtime: string;
    /** False for a file Spinner itself writes (`SESSION_FILES_READ_ONLY`). */
    editable: boolean;
}

/**
 * Body of `PUT /sessions/:dir/files/text`. `mtime` is the one the read gave: when the file
 * changed since, the daemon answers 409 and writes nothing, so an agent's edit is not lost.
 */
export interface SessionFileSaveRequest {
    path: string;
    text: string;
    mtime: string;
}

/** Body of `POST /sessions/:dir/files/reveal` and `.../download`. `""` is the session dir. */
export interface SessionFileActionRequest {
    path: string;
}

/** `POST /sessions/:dir/files/download`: where the copy went. */
export interface SessionFileDownloadResponse {
    /** The absolute path of the copy in the operator's Downloads folder. */
    saved: string;
}

/** The walk lists at most this many entries; past it `truncated` is true. */
export const SESSION_FILES_MAX = 3000;
/**
 * The top-level folder under which the Files view shows a session's documents of the plans
 * library (`<home>/plans/<session>/`, removed on 2026-11-23). The lead of an older planning
 * session still writes its documents there, outside the session directory. The folder is
 * shown only when that directory exists and the session has no folder of this name itself.
 */
export const SESSION_FILES_PLANS_ROOT = "plans";
/** The walk goes at most this many directories deep. */
export const SESSION_FILES_DEPTH_MAX = 8;
/** A text file past this size is not read into the page; reveal or download it. */
export const SESSION_FILE_TEXT_BYTES_MAX = 2 * 1024 * 1024;
/** A relative path is at most this long. */
export const SESSION_FILE_PATH_CHARS_MAX = 1024;
/** One path of a move, a rename, a trash or an untrash is at most this many paths. */
export const SESSION_FILE_BATCH_MAX = 200;
/** A file or folder name is at most this many bytes (what `rename(2)` takes). */
export const SESSION_FILE_NAME_BYTES_MAX = 255;

/**
 * Top-level directories that are machinery, not documents: the repo checkouts, the subagent
 * run directories and the logs.
 */
export const SESSION_FILES_HIDDEN_ROOTS: readonly string[] = [
    "worktrees",
    "egm-runs",
    "log",
    "diff",
];

/** Directory names never listed, at any depth. */
export const SESSION_FILES_HIDDEN_NAMES: readonly string[] = ["node_modules", "__pycache__"];

/** Files Spinner writes itself. An edit from the page would race its writer. */
export const SESSION_FILES_READ_ONLY: readonly string[] = ["session.yaml", "MISSION.md"];

/**
 * True when the tree lists `path` (relative, `/` separated) and the routes serve it. Hidden:
 * a name that starts with a dot, the machine directories, and each agent's pi transcripts
 * (`agents/<name>/pi`).
 */
export function session_file_listed(path: string): boolean {
    const parts = path.split("/");
    if (parts.some((part) => part === "" || part.startsWith("."))) {
        return false;
    }
    if (parts.some((part) => SESSION_FILES_HIDDEN_NAMES.includes(part))) {
        return false;
    }
    if (SESSION_FILES_HIDDEN_ROOTS.includes(parts[0] ?? "")) {
        return false;
    }
    return !(parts[0] === "agents" && parts[2] === "pi");
}

/**
 * Files Spinner writes or reads by a fixed name (`session-store.ts` `SESSION_FILES`).
 * A move, a rename or a trash of one of these is refused.
 */
export const SESSION_FILE_FIXED_FILES: readonly string[] = [
    "MISSION.md",
    "AGENTS.md",
    "session.yaml",
];

/**
 * Directories Spinner reads or writes by name, including everything under them.
 * `agents` holds each brief (`agents/harness.ts`); `inbox` is agent mail
 * (`agents/inbox.ts`); `threads` is the review render; `skills` is the harness
 * skills directory; `stack` is the stack runner; `artifacts/comments` and
 * `artifacts/uploads` are the comment store and the chat uploads. `worktrees`,
 * `egm-runs`, `log` and `diff` are the machine directories the daemon names
 * (`SESSION_FILES_HIDDEN_ROOTS`, and `log` in the lifecycle tests).
 */
export const SESSION_FILE_FIXED_DIRS: readonly string[] = [
    "agents",
    "inbox",
    "threads",
    "skills",
    "stack",
    "artifacts/comments",
    "artifacts/uploads",
    "worktrees",
    "egm-runs",
    "log",
    "diff",
];

/**
 * Top-level folders agents write into by name. The folder itself cannot be moved,
 * renamed or trashed; its contents can, except a directory in `SESSION_FILE_FIXED_DIRS`.
 */
export const SESSION_FILE_FIXED_TOP: readonly string[] = ["artifacts", "design"];

/** One path of a move: where it was, and where it is now, both relative. */
export interface SessionFileMoved {
    from: string;
    to: string;
}

/** `POST …/files/move`: each path in `from` moves into the folder `to` (`""` is the root). */
export interface SessionFileMoveRequest {
    from: string[];
    to: string;
}

/** `POST …/files/move`. */
export interface SessionFileMoveResponse {
    ok: true;
    moved: SessionFileMoved[];
}

/** `POST …/files/rename`: the same folder, a new name. */
export interface SessionFileRenameRequest {
    path: string;
    name: string;
}

/** `POST …/files/rename`. `path` is the file's path after the rename. */
export interface SessionFileRenameResponse {
    ok: true;
    path: string;
}

/** `POST …/files/folder`: one new folder. The parent must already exist. */
export interface SessionFileFolderRequest {
    path: string;
}

/** `POST …/files/folder`. */
export interface SessionFileFolderResponse {
    ok: true;
    path: string;
}

/** `POST …/files/trash`: each path moves into `.trash`, and nothing is deleted. */
export interface SessionFileTrashRequest {
    paths: string[];
}

/** `POST …/files/trash`. `to` is the path under `.trash` the file went to. */
export interface SessionFileTrashResponse {
    ok: true;
    trashed: SessionFileMoved[];
}

/**
 * `POST …/files/untrash`. `from` is the path under `.trash` a trash returned as `to`,
 * and `to` is the path that stamp recorded. The page sends those pairs back, reversed.
 */
export interface SessionFileUntrashRequest {
    items: SessionFileMoved[];
}

/** `POST …/files/untrash`. `to` is the path the file was put back to. */
export interface SessionFileUntrashResponse {
    ok: true;
    restored: SessionFileMoved[];
}

/**
 * The path a trash location puts back: the part of `.trash/<stamp>/<path>` after the stamp.
 * Null when `from` is not that shape, so a restore cannot be aimed somewhere else.
 */
export function session_file_trash_restore(from: string): string | null {
    if (
        from.length > SESSION_FILE_PATH_CHARS_MAX
        || from.includes("\\")
        || from.includes("\0")
    ) {
        return null;
    }
    const parts = from.split("/");
    const stamp = parts[1] ?? "";
    if (parts.length < 3 || parts[0] !== ".trash" || stamp === "" || stamp.startsWith(".")) {
        return null;
    }
    if (parts.some((part) => part === "" || part === "." || part === "..")) {
        return null;
    }
    return parts.slice(2).join("/");
}

/** `POST …/files/put`: a new file, `data` the bytes as base64. Never overwrites. */
export interface SessionFilePutRequest {
    folder: string;
    name: string;
    data: string;
}

/** `POST …/files/put`. */
export interface SessionFilePutResponse {
    ok: true;
    path: string;
}

function under(path: string, dir: string): boolean {
    return path === dir || path.startsWith(`${dir}/`);
}

/** Why `name` cannot be stored, or null. Shared by the daemon and the page. */
export function session_file_name_refusal(name: string): string | null {
    if (name === "" || name.includes("/") || name.includes("\\") || name.includes("\0")) {
        return "a name cannot be empty or contain / or \\";
    }
    if (name.startsWith(".")) {
        return "a name cannot start with a dot";
    }
    if (new TextEncoder().encode(name).length > SESSION_FILE_NAME_BYTES_MAX) {
        return `a name cannot be longer than ${SESSION_FILE_NAME_BYTES_MAX} bytes`;
    }
    return null;
}

/**
 * True when `path` is a file or folder Spinner keeps by name: it cannot be moved, renamed
 * or trashed. The folders `artifacts` and `design` themselves are fixed; a file inside
 * them is not, unless it sits under a directory in `SESSION_FILE_FIXED_DIRS`.
 */
export function session_file_fixed(path: string): boolean {
    if (SESSION_FILE_FIXED_FILES.includes(path) || SESSION_FILE_FIXED_TOP.includes(path)) {
        return true;
    }
    return SESSION_FILE_FIXED_DIRS.some((dir) => under(path, dir));
}

/**
 * True when a move or a dropped file must not land in `folder`. The folders agents write
 * into by name (`artifacts`, `design`) are open; the directories Spinner owns are not.
 */
export function session_file_sealed(folder: string): boolean {
    if (folder === "") {
        return false;
    }
    if (SESSION_FILE_FIXED_FILES.includes(folder)) {
        return true;
    }
    return SESSION_FILE_FIXED_DIRS.some((dir) => under(folder, dir));
}

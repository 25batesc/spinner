// The session's code in the Library (a trial; the operator, 2026-12-07: "we might need to
// expand the library to view the repo code as well"). The Library gains a second root,
// `Code`: one entry per repo of the session that has a worktree, shown read-only as it is on
// disk now. Spinner shows the code and takes comments on its lines; an editor edits. This
// file holds the types, the bounds and the rules the daemon and the UI must agree on: which
// names are never listed, how a path in a text names a place in a repo, and where a
// comment's lines are once the file has changed. It uses no `node:` module.

/** One directory lists at most this many entries, directories first; the rest are counted. */
export const CODE_DIR_ENTRIES_MAX = 2000;
/** A file is shown up to this many bytes. */
export const CODE_FILE_BYTES_MAX = 512 * 1024;
/** A file is shown up to this many lines. */
export const CODE_FILE_LINES_MAX = 20_000;
/** One git command of a code route runs at most this long. */
export const CODE_GIT_TIMEOUT_MS = 5000;
/** One resolve request names at most this many candidates. */
export const CODE_RESOLVE_MAX = 200;
/** The changed list holds at most this many files; past it `truncated` is true. */
export const CODE_CHANGED_MAX = 5000;
/** A path in a repo is at most this long. */
export const CODE_PATH_CHARS_MAX = 1024;
/**
 * A comment stays at its lines while the first line of its quote is found at most this many
 * lines above or below where it was.
 */
export const CODE_ANCHOR_NEAR_LINES = 40;

/** A project's page lists at most this many repos of its spec under `Code`. */
export const CODE_PROJECT_REPOS_MAX = 100;

/** A repo of the session that has a worktree. */
export interface CodeRepo {
    /** The repo's key in `session.yaml`. */
    key: string;
    /** The worktree, relative to the session directory: `worktrees/<key>`. */
    worktree: string;
}

/** `GET /sessions/:dir/code`. */
export interface CodeReposResponse {
    repos: CodeRepo[];
    /** True when the daemon's machine can open a file in VS Code (`POST …/code/open`). */
    vscode: boolean;
}

/**
 * A repo of a project's spec, with what is checked out in its primary checkout on this
 * machine. The project's page shows that checkout as it is on disk, read-only: it is not a
 * session's work, so it takes no comment and has no changed list.
 */
export interface ProjectCodeRepo {
    /** The repo's key in the spec. */
    key: string;
    /** The primary checkout's absolute path. */
    path: string;
    /** False when `path` holds no git checkout on this machine. */
    cloned: boolean;
    /** The branch that is checked out; null for a detached HEAD, and when not cloned. */
    branch: string | null;
    /** The commit HEAD is at; null in a repository with no commit, and when not cloned. */
    commit: string | null;
}

/**
 * `GET /projects/:name/code`. The tree, a file, an image and `open` of a repo are the
 * session's routes under `/projects/:name/code` in place of `/sessions/:dir/code`.
 */
export interface ProjectCodeResponse {
    /** In the order of the spec, at most `CODE_PROJECT_REPOS_MAX`. */
    repos: ProjectCodeRepo[];
    /** True when the daemon's machine can open a file in VS Code. */
    vscode: boolean;
}

export interface CodeEntry {
    name: string;
    /** Relative to the worktree, with `/` between the parts. */
    path: string;
    kind: "file" | "dir";
    /** The file's size; 0 for a directory. */
    bytes: number;
}

/** `GET /sessions/:dir/code/:repo/tree?path=`: the entries of one directory. */
export interface CodeTreeResponse {
    repo: string;
    /** The directory; `""` is the worktree's root. */
    path: string;
    /** Directories first, then by name. */
    entries: CodeEntry[];
    /** How many entries past `CODE_DIR_ENTRIES_MAX` are not in `entries`. */
    more: number;
}

/** `GET /sessions/:dir/code/:repo/file?path=`. */
export interface CodeFileResponse {
    repo: string;
    path: string;
    /** The absolute path, for the header and the clipboard. */
    absolute: string;
    /** `binary` and `image` carry no text. An image loads from `…/code/:repo/image`. */
    kind: "text" | "binary" | "image";
    text: string;
    /** The file's whole size. */
    bytes: number;
    /** True when `text` stops at `CODE_FILE_BYTES_MAX` or `CODE_FILE_LINES_MAX`. */
    cut: boolean;
    /** The commit the worktree's HEAD is at; null in a repository with no commit. */
    commit: string | null;
    /** True when the file differs from that commit (uncommitted work, or a new file). */
    dirty: boolean;
}

/** How a file differs from the session's base. A deleted file is absent from the tree. */
export type CodeChange = "added" | "modified" | "deleted";

export interface CodeChangedFile {
    path: string;
    change: CodeChange;
}

/** `GET /sessions/:dir/code/:repo/changed`: the worktree against the session's base. */
export interface CodeChangedResponse {
    repo: string;
    /** The commit the worktree is compared with; null when the base is not known here. */
    base: string | null;
    files: CodeChangedFile[];
    /** True when the list stopped at `CODE_CHANGED_MAX`. */
    truncated: boolean;
}

/** The diff of one file holds at most this many lines; past it `truncated` is true. */
export const CODE_DIFF_LINES_MAX = 5000;

/**
 * One line of the diff of a file. `hunk` is git's `@@ -12,7 +12,9 @@` header and `note` is
 * its `\ No newline at end of file`; neither is a line of the file.
 */
export interface CodeDiffLine {
    kind: "hunk" | "context" | "added" | "removed" | "note";
    /** The line without its sign; the whole header for a hunk. */
    text: string;
    /** The line's number in the file as it is now; null for a removed line, a hunk, a note. */
    line: number | null;
}

/** The diff of one file, read from git's unified diff. */
export interface CodeDiff {
    lines: CodeDiffLine[];
    /** True when git compared the file as binary: it has no lines. */
    binary: boolean;
    /** True when `lines` stops at `CODE_DIFF_LINES_MAX`. */
    truncated: boolean;
}

/**
 * `GET /sessions/:dir/code/:repo/diff?path=`: one file against the commit the changed list
 * compares with (`CodeChangedResponse.base`), uncommitted work included. A file that does
 * not differ has no lines.
 */
export interface CodeDiffResponse extends CodeDiff {
    repo: string;
    path: string;
    /** The commit the file is compared with; null when the base is not known here. */
    base: string | null;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Reads git's unified diff of one file: the lines of its hunks, each with its number in the
 * file as it is now. The header before the first hunk is left out; `Binary files … differ`
 * there says the file is binary. At most `CODE_DIFF_LINES_MAX` lines are kept.
 */
export function parse_code_diff(text: string): CodeDiff {
    const raw = text.split("\n");
    if (raw[raw.length - 1] === "") {
        raw.pop();
    }
    const lines: CodeDiffLine[] = [];
    let binary = false;
    let next: number | null = null;
    let truncated = false;
    for (const line of raw) {
        const hunk = HUNK.exec(line);
        if (hunk === null && next === null) {
            binary = binary || /^Binary files .* differ$/.test(line);
            continue;
        }
        if (lines.length === CODE_DIFF_LINES_MAX) {
            truncated = true;
            break;
        }
        if (hunk !== null) {
            next = Number(hunk[1]);
            lines.push({ kind: "hunk", text: line, line: null });
        } else if (line.startsWith("-")) {
            lines.push({ kind: "removed", text: line.slice(1), line: null });
        } else if (line.startsWith("\\")) {
            lines.push({ kind: "note", text: line.slice(1).trim(), line: null });
        } else if (next !== null) {
            const kind = line.startsWith("+") ? "added" : "context";
            lines.push({ kind, text: line.slice(1), line: next });
            next += 1;
        }
    }
    return { lines, binary, truncated };
}

/** Body of `POST /sessions/:dir/code/resolve`: strings that may name a place in a repo. */
export interface CodeResolveRequest {
    candidates: string[];
}

/** A candidate that names a file or a directory git would commit. */
export interface CodeResolved {
    /** The candidate, as it was sent. */
    candidate: string;
    repo: string;
    path: string;
    kind: "file" | "dir";
    /** The lines the candidate names (`path:12-20`); null without a line. */
    first: number | null;
    last: number | null;
}

/** `POST /sessions/:dir/code/resolve`. A candidate that names nothing is not in `found`. */
export interface CodeResolveResponse {
    found: CodeResolved[];
}

/** Body of `POST /sessions/:dir/code/open`: `path` `""` is the worktree's root. */
export interface CodeOpenRequest {
    repo: string;
    path: string;
    /** The 1-based line VS Code goes to; absent for the top. */
    line?: number;
}

/** File names that are shown although they start with `.env`: they hold no values. */
const ENV_EXAMPLES: readonly string[] = [".env.example", ".env.sample"];

/**
 * True for a name that can hold a secret. Such a file is never listed and never served,
 * whether git tracks it or not: `.env` and `.env.*` (except the two examples), `.npmrc`,
 * `.netrc`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `id_ed25519*` and `credentials*.json`.
 */
export function code_name_secret(name: string): boolean {
    const lower = name.toLowerCase();
    if (lower === ".env" || lower.startsWith(".env.")) {
        return !ENV_EXAMPLES.includes(lower);
    }
    if (lower === ".npmrc" || lower === ".netrc") {
        return true;
    }
    if (lower.endsWith(".pem") || lower.endsWith(".key") || lower.endsWith(".p12")) {
        return true;
    }
    if (lower.startsWith("id_rsa") || lower.startsWith("id_ed25519")) {
        return true;
    }
    return lower.startsWith("credentials") && lower.endsWith(".json");
}

/**
 * Why `path` (relative to the worktree) is never listed and never served, or null. The rule
 * holds for every part of the path, so a directory with such a name hides what is in it.
 * `seed_files` are the files the project's spec copies into the worktree from the primary
 * checkout (docs/stacks/worktree-dependencies.md): they carry what the operator keeps there.
 */
export function code_path_hidden(path: string, seed_files: readonly string[]): string | null {
    const parts = path.split("/");
    if (parts.includes(".git")) {
        return "it is inside .git";
    }
    if (parts.some(code_name_secret)) {
        return "its name is on the list of files that can hold secrets";
    }
    const seeded = seed_files.some((seed) => path === seed || path.startsWith(`${seed}/`));
    return seeded ? "the project copies it in from the primary checkout (seed_files)" : null;
}

/** A place a text names: a path, the repo when the text names one, and the lines. */
export interface CodeRef {
    /** The repo's key; null for a bare path, which is looked for in every repo. */
    repo: string | null;
    path: string;
    first: number | null;
    last: number | null;
}

/** `path:12`, `path:12-20`, `path#L12`, `path#L12-20` and `path#L12-L20`. */
const LINE_SUFFIX = /(?::(\d{1,6})(?:-(\d{1,6}))?|#L(\d{1,6})(?:-L?(\d{1,6}))?)$/;

/**
 * Reads a candidate: `repo:path` and `worktrees/<repo>/path` name the repo, and a line
 * suffix names the lines. Null for a string that cannot be a relative path (empty, absolute,
 * with `..`, a space or a scheme). Whether the path exists is the daemon's answer.
 */
export function parse_code_ref(candidate: string): CodeRef | null {
    let rest = candidate.trim().replace(/^\.\//, "");
    if (rest === "" || rest.length > CODE_PATH_CHARS_MAX) {
        return null;
    }
    let first: number | null = null;
    let last: number | null = null;
    const lines = LINE_SUFFIX.exec(rest);
    if (lines !== null) {
        first = Number(lines[1] ?? lines[3]);
        last = Number(lines[2] ?? lines[4] ?? first);
        rest = rest.slice(0, lines.index);
        if (first < 1 || last < first) {
            return null;
        }
    }
    let repo: string | null = null;
    const named = /^([A-Za-z0-9][\w.-]*):(?!\/)(.+)$/.exec(rest);
    const under = /^worktrees\/([^/]+)(?:\/(.*))?$/.exec(rest);
    if (named !== null) {
        repo = named[1] ?? null;
        rest = named[2] ?? "";
    } else if (under !== null) {
        repo = under[1] ?? null;
        rest = under[2] ?? "";
    }
    rest = rest.replace(/\/+$/, "");
    const parts = rest === "" ? [] : rest.split("/");
    const bad = rest.startsWith("/") || /[\s\\:\0]/.test(rest)
        || parts.some((part) => part === "" || part === "." || part === "..");
    if (bad || (rest === "" && repo === null)) {
        return null;
    }
    return { repo, path: rest, first, last };
}

/** `12` for one line, `12-20` for more. */
export function code_lines_label(first: number, last: number): string {
    return first === last ? `${first}` : `${first}-${last}`;
}

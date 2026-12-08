// A session file that an agent names in the chat is a link to the Files view (the operator's
// ask of 2026-11-30: "Still waiting for your review: … artifacts/specs/x.md" with no way to
// open it). The rule is pure and needs no request: a path counts when it is under the
// session directory by its absolute form, or when it is relative and starts where the lead's
// brief tells an agent to write documents. A repo path (`packages/ui/src/App.tsx`) is not a
// session file and stays text.
import {
    SESSION_FILES_PLANS_ROOT,
    code_path_hidden,
    session_file_listed,
} from "@spinner/protocol";

/**
 * The first segment of a relative path that names a session file. The lead's brief puts a
 * document under `artifacts/`; `egm/` and `design/` hold the documents of older sessions;
 * `inbox/` and `threads/` are what agents and GitHub wrote for each other.
 */
export const SESSION_LINK_ROOTS: readonly string[] = [
    "artifacts", "egm", "design", "inbox", "threads",
];

/** Files at the top of a session that a message can name with no directory. */
const SESSION_LINK_FILES: readonly string[] = ["MISSION.md"];

/** Upper bound on a path a message names; a longer run of characters is not a path. */
export const FILE_LINK_CHARS_MAX = 300;

/**
 * A run of path characters with at least one `/` or a known top-level file, ending in an
 * extension. It may start with `/` or `~/`. The rule below decides whether it is a session
 * file; this only finds candidates in plain text.
 */
const CANDIDATE = /(?:~?\/)?[\w.@+-]+(?:\/[\w.@+-]+)*\.[A-Za-z0-9]{1,8}/g;

/** What sentence punctuation leaves on the end of a path: `…spec.md.` or `…spec.md),`. */
const TRAILING = /[.,;:!?)\]]+$/;

/**
 * The session-relative path that `token` names, or null. `sessionPath` is the absolute path
 * of the session directory; `home` is the operator's home directory when known, so `~/…`
 * resolves.
 */
export function sessionFileOf(token: string, sessionPath: string): string | null {
    const path = token.trim().replace(/^[`'"]+|[`'"]+$/g, "");
    if (path.length === 0 || path.length > FILE_LINK_CHARS_MAX) {
        return null;
    }
    const root = sessionPath.replace(/\/+$/, "");
    const plans = plansLibraryOf(root);
    let relative: string;
    if (root !== "" && path.startsWith(`${root}/`)) {
        relative = path.slice(root.length + 1);
    } else if (plans !== null && path.startsWith(`${plans}/`)) {
        relative = `${SESSION_FILES_PLANS_ROOT}/${path.slice(plans.length + 1)}`;
    } else if (path.startsWith("/") || path.startsWith("~")) {
        return null;
    } else {
        relative = path.replace(/^\.\//, "");
        const first = relative.split("/")[0] ?? "";
        const named = relative.includes("/")
            ? SESSION_LINK_ROOTS.includes(first)
            : SESSION_LINK_FILES.includes(relative);
        if (!named) {
            return null;
        }
    }
    const parts = relative.split("/");
    if (parts.some((part) => part === "..")) {
        return null;
    }
    // A file, not a directory: the last segment has an extension.
    if (!/\.[A-Za-z0-9]{1,8}$/.test(parts[parts.length - 1] ?? "")) {
        return null;
    }
    return session_file_listed(relative) ? relative : null;
}

/**
 * `<home>/plans/<session>` for the session directory `<home>/sessions/<session>`: where the
 * lead of an older planning session writes its documents. The Files view shows that
 * directory as the folder `plans` (`SESSION_FILES_PLANS_ROOT`). Null for another shape.
 */
function plansLibraryOf(sessionRoot: string): string | null {
    const match = /^(.*)\/sessions\/([^/]+)$/.exec(sessionRoot);
    return match === null ? null : `${match[1]}/plans/${match[2]}`;
}

/** What a file card says: the file's name, and the folder it is in (empty at the top). */
export function fileCardParts(file: string): { name: string; folder: string } {
    const slash = file.lastIndexOf("/");
    return slash < 0
        ? { name: file, folder: "" }
        : { name: file.slice(slash + 1), folder: file.slice(0, slash) };
}

/**
 * The path inside a private project library that `token` names, or null. Matches only an
 * absolute path under `libraryPath`, with a file extension, no `..`, no dotfiles, and no
 * name hidden by `code_path_hidden`.
 */
export function privateLibraryFileOf(token: string, libraryPath: string): string | null {
    const root = libraryPath.replace(/\/+$/, "");
    if (root === "") {
        return null;
    }
    const path = token.trim().replace(/^[`'"]+|[`'"]+$/g, "");
    if (path.length === 0 || path.length > FILE_LINK_CHARS_MAX || !path.startsWith(`${root}/`)) {
        return null;
    }
    const inside = path.slice(root.length + 1);
    const parts = inside.split("/");
    const bad = (part: string) => part === "" || part === "." || part === ".."
        || part.startsWith(".");
    if (parts.some(bad)) {
        return null;
    }
    if (!/\.[A-Za-z0-9]{1,8}$/.test(parts[parts.length - 1] ?? "")) {
        return null;
    }
    return code_path_hidden(inside, []) === null ? inside : null;
}

/** One piece of a text: plain, a session file, or a private library file. */
export type FilePiece = { text: string; file: string | null; library?: string | null };

/**
 * `text` cut into the runs that name a session file (or a file in `libraryPath`) and the
 * text between them, in order. Punctuation that ends a sentence stays outside the link.
 */
export function filePieces(
    text: string,
    sessionPath: string,
    libraryPath?: string,
): FilePiece[] {
    const pieces: FilePiece[] = [];
    let at = 0;
    for (const match of text.matchAll(CANDIDATE)) {
        const found = match[0].replace(TRAILING, "");
        const file = sessionFileOf(found, sessionPath);
        const library = file === null && libraryPath !== undefined
            ? privateLibraryFileOf(found, libraryPath)
            : null;
        if (file === null && library === null) {
            continue;
        }
        const start = match.index;
        if (start > at) {
            pieces.push({ text: text.slice(at, start), file: null });
        }
        pieces.push(library === null
            ? { text: found, file }
            : { text: found, file: null, library });
        at = start + found.length;
    }
    if (at < text.length) {
        pieces.push({ text: text.slice(at), file: null });
    }
    return pieces;
}

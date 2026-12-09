// The project library (the operator, 2026-12-08: "it makes sense most of the game direction
// and infra and game bible documentation should be in a shared project library"). What
// another tool would need to do good work on a repo is project knowledge, and it lives in a
// folder: a folder of one repo of the project, or a private folder in Spinner's home for a
// project whose repo is not the person's to put notes in. The library is a view over that
// folder, not a store of its own. The mapping is the `library` key of the project's spec;
// nothing in the repo names it. This file holds the check of the key, the types and the
// rules the daemon and the UI must agree on; it uses no `node:` module.
import { code_path_hidden } from "./code.js";
import type { SessionFileEntry } from "./files.js";
import type { SpecProblem } from "./stack-share.js";
import type { StackLibrary } from "./stack-spec.js";

/** The library lists at most this many files and folders; past it `truncated` is true. */
export const LIBRARY_ENTRIES_MAX = 2000;
/** A private library is read at most this many folders deep. */
export const LIBRARY_DEPTH_MAX = 8;
/** The `path` of a library in a repo is at most this long. */
export const LIBRARY_PATH_CHARS_MAX = 200;
/** Each file list in `LibraryPublishPreviewResponse` is capped at this many paths. */
export const LIBRARY_PUBLISH_FILES_MAX = 200;

/** Where a project's library is. */
export interface LibraryPlace {
    /** The repo the library is a folder of; null for a private library. */
    repo: string | null;
    /** The folder in that repo (`docs`); `""` for a private library. */
    path: string;
}

/**
 * `SessionView.library`: the project library as one session sees it. `worktree`: the folder
 * in the session's own worktree of the repo, with the agents' uncommitted work. `main`: the
 * session has no worktree of that repo, so the folder of the project's main checkout shows.
 * `private`: the one folder in Spinner's home that every session of the project shares.
 */
export interface SessionLibrary extends LibraryPlace {
    source: "worktree" | "main" | "private";
    /**
     * The folder as an agent of the session writes to it: relative to the session
     * directory in a worktree (`worktrees/web/docs`), absolute for a private library. Null
     * for `main`: an agent does not write into the main checkout.
     */
    agent_path: string | null;
}

/**
 * `GET /sessions/:dir/library` and `GET /projects/:name/library`: every file and folder of
 * the library, sorted by path, each path relative to the library's folder. A folder that
 * is not there yet lists nothing.
 */
export interface LibraryResponse {
    /** The absolute path of the folder that is listed. */
    root: string;
    entries: SessionFileEntry[];
    /** True when the list stopped at `LIBRARY_ENTRIES_MAX`. */
    truncated: boolean;
    /** Capability token for the library's sandboxed site route; absent without a site key. */
    site_token?: string;
}

/** Body of `POST /projects/:name/library/publish/preview` and `…/library/publish`. */
export interface LibraryPublishRequest {
    /** The repo key in the project's spec. */
    repo: string;
    /** The relative folder inside `repo` to publish into (for example `docs`). */
    path: string;
}

/**
 * `POST /projects/:name/library/publish/preview`: what publishing the private library into
 * `path` of `repo` would change against `origin/<base>`, without touching any checkout.
 */
export interface LibraryPublishPreviewResponse {
    /** The repo key in the project's spec. */
    repo: string;
    /** `owner/name` read from the repo's `origin` remote, or null when not on github.com. */
    full_name: string | null;
    /** The repo's base branch. */
    base: string;
    /** Normalized relative folder inside the repo (no trailing slash). */
    path: string;
    /** Relative paths under `path` that will be added, sorted, capped at 200. */
    add: string[];
    /** Relative paths under `path` that will be updated, sorted, capped at 200. */
    update: string[];
    /** Relative paths under `path` that will be removed, sorted, capped at 200. */
    remove: string[];
    /** Exact count of files to add. */
    add_count: number;
    /** Exact count of files to update. */
    update_count: number;
    /** Exact count of files to remove. */
    remove_count: number;
    /** Private library entries skipped by hidden, secret, or symlink guards, capped at 200. */
    skipped_hidden: string[];
    /**
     * Added or updated UTF-8 text files mentioning Spinner or `.spinner/`, capped at 200.
     * Advisory warning only: never blocks publishing.
     */
    spinner_mentions: string[];
    /** Plain sentences explaining why publish is currently blocked; empty when ready. */
    blockers: string[];
    /** True when `add_count + update_count + remove_count === 0`. */
    unchanged: boolean;
}

/** `POST /projects/:name/library/publish`: either already up to date, or one opened PR. */
export type LibraryPublishResponse =
    | {
        unchanged: true;
        repo: string;
        base: string;
        path: string;
    }
    | {
        unchanged: false;
        repo: string;
        base: string;
        path: string;
        branch: string;
        url: string;
        added: number;
        updated: number;
        removed: number;
    };

/** `spec.library` as a place; null for a spec without the key. */
export function library_place(library: StackLibrary | undefined): LibraryPlace | null {
    if (library === undefined) {
        return null;
    }
    return library === "private"
        ? { repo: null, path: "" }
        : { repo: library.repo, path: library.path.replace(/\/+$/, "") };
}

/** `docs/ of web`, or `private, in Spinner's home`: the one line of a project's page. */
export function library_where(place: LibraryPlace): string {
    return place.repo === null
        ? "private, in Spinner's home"
        : `${place.path}/ of ${place.repo}`;
}

/**
 * `path` (in the library's repo) as a path inside the library's folder, or null when it is
 * not inside it. The folder itself is `""`. In a private library every path is inside.
 */
export function library_inside(place: LibraryPlace, path: string): string | null {
    if (place.repo === null) {
        return path;
    }
    if (path === place.path) {
        return "";
    }
    return path.startsWith(`${place.path}/`) ? path.slice(place.path.length + 1) : null;
}

/** A path inside the library's folder as a path in its repo; the same for a private one. */
export function library_repo_path(place: LibraryPlace, inside: string): string {
    if (place.repo === null) {
        return inside;
    }
    return inside === "" ? place.path : `${place.path}/${inside}`;
}

/**
 * What is wrong with the `library` key of a parsed spec whose `repos` is a mapping; empty
 * for a spec without the key. `private`, or a `repo` of the spec with a relative `path`
 * that names a folder below the repo's root.
 */
export function library_problems(value: unknown): SpecProblem[] {
    const record = value as Record<string, unknown>;
    const library = record["library"];
    if (library === undefined || library === "private") {
        return [];
    }
    if (typeof library !== "object" || library === null || Array.isArray(library)) {
        const message = "library must be `private` or a mapping with `repo` and `path`.";
        return [{ path: ["library"], message }];
    }
    const { repo, path } = library as Record<string, unknown>;
    const repos = (record["repos"] ?? {}) as Record<string, unknown>;
    const problems: SpecProblem[] = [];
    if (!(typeof repo === "string" && repo in repos)) {
        const message = `library.repo "${String(repo)}" is not under repos.`;
        problems.push({ path: ["library", "repo"], message });
    }
    const reason = library_path_problem(path);
    if (reason !== null) {
        problems.push({ path: ["library", "path"], message: `library.path ${reason}.` });
    }
    return problems;
}

/** Why a `library.path` is refused, or null: a relative folder below the repo's root. */
function library_path_problem(path: unknown): string | null {
    if (typeof path !== "string" || path.trim() === "") {
        return "must name a folder of the repo, for example `docs`";
    }
    if (path.length > LIBRARY_PATH_CHARS_MAX) {
        return `has ${path.length} characters; at most ${LIBRARY_PATH_CHARS_MAX}`;
    }
    if (path.startsWith("/") || path.startsWith("~") || path.includes("\\")) {
        return "must be relative to the repo";
    }
    const parts = path.replace(/\/+$/, "").split("/");
    if (parts.some((part) => part === "..")) {
        return "must not hold `..`";
    }
    if (parts.some((part) => part === "" || part === ".")) {
        return "must name a folder below the repo's root, without `.` or an empty part";
    }
    return parts.includes(".git") ? "must not be inside `.git`" : null;
}

/** Normalizes a publish target folder by trimming whitespace and trailing slashes. */
export function normalize_library_publish_path(path: string): string {
    return path.trim().replace(/\/+$/, "");
}

/**
 * Why a publish target folder is refused, or null: the same rules as `library.path` plus no
 * hidden dot-segments, no NUL bytes, and no secret-named path segments.
 */
export function library_publish_path_problem(path: unknown): string | null {
    if (typeof path !== "string") {
        return library_path_problem(path);
    }
    const trimmed = path.trim();
    const base_problem = library_path_problem(trimmed);
    if (base_problem !== null) {
        return base_problem;
    }
    if (trimmed.includes("\0")) {
        return "must not contain a NUL character";
    }
    const normalized = normalize_library_publish_path(trimmed);
    const parts = normalized.split("/");
    if (parts.some((part) => part.startsWith("."))) {
        return "must not contain a hidden folder";
    }
    if (code_path_hidden(normalized, []) !== null) {
        return "must not name a hidden or secret path";
    }
    return null;
}

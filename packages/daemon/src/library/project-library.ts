// The project library (docs/DESIGN.md, "The project library"): a view over a folder that
// holds what outlives a session, either a folder of one repo of the project (`worktree` in
// a session, or `main` checkout when the session has no worktree of that repo or on the
// project's page) or a private folder under Spinner's home (`<home>/library/<project>/`).
// Every read goes through the same path and secret guards as the `Code` root
// (`code/worktree-code.ts`), plus the boundary check that no symbolic link leaves the
// library's folder. Nothing here edits a document; `ensure_private_library` makes the
// private folder when a session or an agent first needs it.
import assert from "node:assert/strict";
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    statSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import {
    LIBRARY_ENTRIES_MAX,
    SESSION_FILE_TEXT_BYTES_MAX,
    code_path_hidden,
    library_inside,
    library_place,
    library_repo_path,
    type LibraryPlace,
    type LibraryResponse,
    type SessionFileEntry,
    type SessionFileResponse,
    type SessionLibrary,
    type SessionSummary,
    type StackSpec,
} from "@spinner/protocol";
import { project_checkout } from "../code/project-code.js";
import {
    CodeRefusal,
    code_repos,
    code_worktree,
    deleted_under,
    guard_code_path,
    listed_under,
    type CodeWorktree,
} from "../code/worktree-code.js";
import type { SpinnerHome } from "../home.js";
import { find_project, ProjectRefusal } from "../projects.js";
import { load_spec, project_spec_path, read_spec_file } from "../stack/spec.js";

type Log = (line: string) => void;

/** The bytes a read looks at to tell a text file from a binary one. */
const BINARY_PROBE_BYTES = 8192;
/** A copy to the Downloads folder tries `name (1)` up to this number before it gives up. */
const DOWNLOAD_NAMES_MAX = 200;

/** The private library folder of a project: `<home>/library/<project>`. */
export function private_library_dir(home: SpinnerHome, project: string): string {
    return join(home.root, "library", project);
}

/** Creates `<home>/library/<project>` when absent, so the path in an agent's prompt exists. */
export function ensure_private_library(home: SpinnerHome, project: string): string {
    const dir = private_library_dir(home, project);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function project_spec_or_fallback(
    home: SpinnerHome,
    cwd: string,
    project: string,
    fallback: StackSpec | null,
): StackSpec | null {
    const spec_path = project_spec_path(project, home, cwd);
    if (spec_path !== null) {
        const read = read_spec_file(spec_path);
        return read.ok ? read.spec : null;
    }
    return fallback;
}

/**
 * The library configured on `project`, read from the project's live spec so adding or
 * editing `library:` reaches existing sessions. Falls back to `fallback` (the session's
 * own spec copy) only when no project spec is found under `home` or `cwd`.
 */
export function project_library_place(
    home: SpinnerHome,
    cwd: string,
    project: string,
    fallback: StackSpec | null = null,
): LibraryPlace | null {
    const spec = project_spec_or_fallback(home, cwd, project, fallback);
    return spec === null ? null : library_place(spec.library);
}

/**
 * `SessionView.library`: where the project library is as this session sees it, or null
 * when the session has no project or its project has no `library` key.
 */
export function session_library_view(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    fallback: StackSpec | null = null,
): SessionLibrary | null {
    const project = summary.session.project;
    if (project === undefined) {
        return null;
    }
    const place = project_library_place(home, cwd, project, fallback);
    if (place === null) {
        return null;
    }
    if (place.repo === null) {
        return {
            repo: null,
            path: "",
            source: "private",
            agent_path: private_library_dir(home, project),
        };
    }
    const repo = code_repos(summary).find((entry) => entry.key === place.repo);
    if (repo !== undefined) {
        return {
            repo: place.repo,
            path: place.path,
            source: "worktree",
            agent_path: `${repo.worktree}/${place.path}`,
        };
    }
    return { repo: place.repo, path: place.path, source: "main", agent_path: null };
}

/** Makes the private folder if this session's project has a private library. */
export function ensure_session_private_library(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    fallback: StackSpec | null = null,
): void {
    const view = session_library_view(home, cwd, summary, fallback);
    if (view?.source === "private" && summary.session.project !== undefined) {
        ensure_private_library(home, summary.session.project);
    }
}

/** One resolved library folder that routes list and read through `worktree-code.ts`. */
export interface LibraryTarget {
    place: LibraryPlace;
    source: "worktree" | "main" | "private";
    worktree: CodeWorktree;
    /** The folder inside `worktree` (`place.path` in a repo, `""` for a private library). */
    folder: string;
    /** The absolute path of the library folder itself. */
    root: string;
}

function private_target(home: SpinnerHome, project: string): LibraryTarget {
    const raw = private_library_dir(home, project);
    const root = existsSync(raw) ? realpathSync(raw) : raw;
    return {
        place: { repo: null, path: "" },
        source: "private",
        worktree: { repo: "library", root, seed_files: [], base: "", plain: true },
        folder: "",
        root,
    };
}

/** Resolves a session's project library; 404 when the session has none. */
export function session_library_target(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    log: Log,
    fallback: StackSpec | null = null,
): LibraryTarget {
    const project = summary.session.project;
    if (project === undefined) {
        throw new CodeRefusal(`${summary.dir} has no project library`, 404);
    }
    const spec = project_spec_or_fallback(home, cwd, project, fallback);
    const place = spec === null ? null : library_place(spec.library);
    if (place === null) {
        throw new CodeRefusal(`the project ${project} has no library`, 404);
    }
    if (place.repo === null) {
        return private_target(home, project);
    }
    const has_worktree = code_repos(summary).some((entry) => entry.key === place.repo);
    const base_worktree = has_worktree
        ? code_worktree(summary, place.repo)
        : project_checkout(home, project, place.repo, log);
    const spec_seeds = spec?.repos[place.repo]?.seed_files ?? [];
    const seed_files = [...new Set([...base_worktree.seed_files, ...spec_seeds])];
    const worktree: CodeWorktree = { ...base_worktree, seed_files };
    return {
        place,
        source: has_worktree ? "worktree" : "main",
        worktree,
        folder: place.path,
        root: join(worktree.root, place.path),
    };
}

/** Resolves a project's library (main checkout or private folder); 404 when it has none. */
export function project_library_target(
    home: SpinnerHome,
    name: string,
    log: Log,
): LibraryTarget {
    let spec: StackSpec;
    try {
        spec = load_spec(find_project(home, name, log).path).spec;
    } catch (failure) {
        if (failure instanceof ProjectRefusal) {
            throw new CodeRefusal(failure.message, 404);
        }
        throw failure;
    }
    const place = library_place(spec.library);
    if (place === null) {
        throw new CodeRefusal(`the project ${name} has no library`, 404);
    }
    if (place.repo === null) {
        return private_target(home, name);
    }
    const worktree = project_checkout(home, name, place.repo, log);
    return {
        place,
        source: "main",
        worktree,
        folder: place.path,
        root: join(worktree.root, place.path),
    };
}

/** A path checked to stay inside the library folder and pass the Code root's rules. */
interface GuardedLibraryPath {
    absolute: string;
    /** Path relative to `target.worktree.root`, with links resolved. */
    repo_path: string;
    /** Path relative to the library folder (`""` for the folder itself). */
    inside: string;
}

/**
 * Refuses a path that leaves the library folder (directly or through a symbolic link) or
 * names a hidden/secret file. `""` names the library folder itself (for `reveal`).
 */
export function guard_library_path(target: LibraryTarget, inside: string): GuardedLibraryPath {
    if (inside === "") {
        if (!existsSync(target.root)) {
            throw new CodeRefusal("the project library folder does not exist yet", 404);
        }
        if (target.folder === "") {
            return { absolute: target.root, repo_path: "", inside: "" };
        }
        const guarded = guard_code_path(target.worktree, target.folder);
        if (library_inside(target.place, guarded.real) !== "") {
            throw new CodeRefusal("the library folder leaves its repo", 400);
        }
        return { absolute: guarded.absolute, repo_path: guarded.real, inside: "" };
    }
    if (isAbsolute(inside) || inside.includes("\\") || inside.includes("\0")) {
        throw new CodeRefusal(`${inside} must be relative to the project library`, 400);
    }
    if (inside.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new CodeRefusal(`${inside} leaves the project library`, 400);
    }
    if (!existsSync(target.root)) {
        throw new CodeRefusal(`no file ${inside} in the project library`, 404);
    }
    const repo_path = library_repo_path(target.place, inside);
    const guarded = guard_code_path(target.worktree, repo_path);
    const real_inside = library_inside(target.place, guarded.real);
    if (real_inside === null || real_inside === "") {
        throw new CodeRefusal(`${inside} is a link that leaves the project library`, 400);
    }
    return { absolute: guarded.absolute, repo_path: guarded.real, inside: real_inside };
}

/** A guarded path that is a listed file (not a directory, not gitignored, not a dotfile). */
async function guard_library_file(
    target: LibraryTarget,
    inside: string,
): Promise<GuardedLibraryPath> {
    const guarded = guard_library_path(target, inside);
    if (guarded.inside === "" || !lstatSync(guarded.absolute).isFile()) {
        const label = inside === "" ? "the project library" : inside;
        throw new CodeRefusal(`${label} is not a file`, 400);
    }
    const listed = await listed_under(target.worktree, [guarded.repo_path]);
    if (!listed.includes(guarded.repo_path)) {
        const why = target.worktree.plain === true
            ? "its name starts with a dot"
            : "git ignores it";
        throw new CodeRefusal(`${inside} is not shown: ${why}`, 404);
    }
    return guarded;
}

/**
 * Every listed file and its ancestor directories under the library folder, sorted by path.
 * A folder that does not exist yet answers an empty list. Hidden/secret names, deleted
 * tracked files, gitignored files and symbolic links are omitted.
 */
export async function list_library(target: LibraryTarget): Promise<LibraryResponse> {
    if (!existsSync(target.root)) {
        return { root: target.root, entries: [], truncated: false };
    }
    const folder_stat = lstatSync(target.root, { throwIfNoEntry: false });
    if (folder_stat === undefined || !folder_stat.isDirectory()) {
        return { root: target.root, entries: [], truncated: false };
    }
    if (target.folder !== "") {
        guard_library_path(target, "");
    }
    const under = target.folder === "" ? [] : [target.folder];
    const [listed, deleted] = await Promise.all([
        listed_under(target.worktree, under),
        deleted_under(target.worktree, under),
    ]);
    const gone = new Set(deleted);
    const map = new Map<string, SessionFileEntry>();
    let truncated = listed.length >= LIBRARY_ENTRIES_MAX && target.worktree.plain === true;
    for (const file of listed) {
        if (gone.has(file) || code_path_hidden(file, target.worktree.seed_files) !== null) {
            continue;
        }
        const inside = library_inside(target.place, file);
        if (inside === null || inside === "") {
            continue;
        }
        const stat = lstatSync(join(target.worktree.root, file), { throwIfNoEntry: false });
        if (stat === undefined || !stat.isFile()) {
            continue;
        }
        if (map.size >= LIBRARY_ENTRIES_MAX) {
            truncated = true;
            break;
        }
        const mtime = stat.mtime.toISOString();
        map.set(inside, { path: inside, kind: "file", bytes: stat.size, mtime });
        add_ancestor_dirs(map, target.root, inside, mtime);
    }
    const entries = [...map.values()]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .slice(0, LIBRARY_ENTRIES_MAX);
    assert.ok(entries.length <= LIBRARY_ENTRIES_MAX, "library listing passed its bound");
    return { root: target.root, entries, truncated: truncated || map.size > LIBRARY_ENTRIES_MAX };
}

function add_ancestor_dirs(
    map: Map<string, SessionFileEntry>,
    root: string,
    inside: string,
    fallback_mtime: string,
): void {
    for (let up = dirname(inside); up !== "." && up !== ""; up = dirname(up)) {
        if (map.has(up)) {
            continue;
        }
        let mtime = fallback_mtime;
        try {
            mtime = statSync(join(root, up)).mtime.toISOString();
        } catch {
            // Keep the child's time when the directory moved between the listing and stat.
        }
        map.set(up, { path: up, kind: "dir", bytes: 0, mtime });
    }
}

/** Reads a text document of the library (`editable: false` always). */
export async function read_library_file(
    target: LibraryTarget,
    inside: string,
): Promise<SessionFileResponse> {
    const guarded = await guard_library_file(target, inside);
    const stat = statSync(guarded.absolute);
    if (stat.size > SESSION_FILE_TEXT_BYTES_MAX) {
        const limit = `${SESSION_FILE_TEXT_BYTES_MAX / (1024 * 1024)} MB`;
        throw new CodeRefusal(`${inside} is larger than ${limit}; reveal or download it`, 413);
    }
    const bytes = readFileSync(guarded.absolute);
    if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
        throw new CodeRefusal(`${inside} is not a text file; reveal or download it`, 415);
    }
    return {
        path: inside,
        absolute: guarded.absolute,
        text: bytes.toString("utf8"),
        bytes: stat.size,
        mtime: stat.mtime.toISOString(),
        editable: false,
    };
}

/** Raw bytes of a library file for `GET …/library/raw`. */
export async function raw_library_file(target: LibraryTarget, inside: string) {
    const guarded = await guard_library_file(target, inside);
    return { absolute: guarded.absolute, bytes: readFileSync(guarded.absolute) };
}

/** Path and size for the sandboxed site route (`GET …/library/site/:token/*`). */
export async function stat_library_site_file(
    target: LibraryTarget,
    inside: string,
): Promise<{ absolute: string; size: number }> {
    const guarded = await guard_library_file(target, inside);
    const stat = statSync(guarded.absolute);
    return { absolute: guarded.absolute, size: stat.size };
}

/** Copies a library file to `downloads`, never overwriting an existing file. */
export async function download_library_file(
    target: LibraryTarget,
    inside: string,
    downloads: string,
): Promise<string> {
    const guarded = await guard_library_file(target, inside);
    mkdirSync(downloads, { recursive: true });
    const extension = extname(guarded.absolute);
    const stem = basename(guarded.absolute, extension);
    for (let attempt = 0; attempt < DOWNLOAD_NAMES_MAX; attempt += 1) {
        const name = attempt === 0 ? `${stem}${extension}` : `${stem} (${attempt})${extension}`;
        const copy = join(downloads, name);
        if (!existsSync(copy)) {
            copyFileSync(guarded.absolute, copy);
            return copy;
        }
    }
    const full = `${downloads} already holds ${DOWNLOAD_NAMES_MAX} copies of ${inside}`;
    throw new CodeRefusal(full, 409);
}

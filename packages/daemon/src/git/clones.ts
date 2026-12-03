// Finds the clones of a git URL on this machine without running anything: a clone's
// `origin` is read from `.git/config`. Import uses it to offer the repos a person already
// has, at the path the project file hints and in a bounded walk of the home directory.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** Levels below the root the walk reads: `~/code/acme/web` is level 3. */
export const CLONE_SEARCH_DEPTH_MAX = 3;

/** Directories the walk opens. A home directory with more is searched in part. */
export const CLONE_SEARCH_DIRS_MAX = 4000;

/** Wall-clock bound of one walk. */
export const CLONE_SEARCH_MS_MAX = 2000;

/** Never entered: macOS keeps application data there, and installs are not clones. */
const SKIPPED_DIRS = new Set(["Library", "node_modules"]);

/** `scheme://[user@]host[:port][/path]`. */
const URL_WITH_SCHEME = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]*)(?::\d+)?(\/.*)?$/i;

export interface CloneSearchBounds {
    depth_max: number;
    dirs_max: number;
    ms_max: number;
}

export const CLONE_SEARCH_BOUNDS: CloneSearchBounds = {
    depth_max: CLONE_SEARCH_DEPTH_MAX,
    dirs_max: CLONE_SEARCH_DIRS_MAX,
    ms_max: CLONE_SEARCH_MS_MAX,
};

/**
 * One text for every way of writing the same repository, so `git@host:org/repo.git`,
 * `https://host/org/repo` and `ssh://git@host/org/repo` compare equal: the host in lower
 * case, then the path, without a user, a port, `.git` or a trailing slash. A local path
 * (with or without `file://`) is the path alone.
 */
export function repo_url_key(url: string): string {
    const trimmed = url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
    const with_scheme = URL_WITH_SCHEME.exec(trimmed);
    if (with_scheme !== null) {
        const host = (with_scheme[1] ?? "").toLowerCase();
        const path = with_scheme[2] ?? "";
        return host === "" ? path : `${host}${path}`;
    }
    const scp = /^(?:[^@/]*@)?([^/:]+):(?!\/)(.*)$/.exec(trimmed);
    if (scp !== null) {
        return `${(scp[1] ?? "").toLowerCase()}/${scp[2] ?? ""}`;
    }
    return trimmed;
}

export function same_repo_url(left: string, right: string): boolean {
    return repo_url_key(left) === repo_url_key(right);
}

/**
 * The `origin` URL of the clone at `dir`, from `.git/config`; null when `dir` is no clone
 * (a linked worktree has a `.git` file and is not one) or has no `origin`.
 */
export function clone_origin(dir: string): string | null {
    return origin_in_config(join(dir, ".git", "config"));
}

function origin_in_config(config: string): string | null {
    if (!existsSync(config)) {
        return null;
    }
    let in_origin = false;
    for (const line of readFileSync(config, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("[")) {
            in_origin = /^\[remote\s+"origin"\]$/.test(trimmed);
            continue;
        }
        const url = /^url\s*=\s*(.+)$/.exec(trimmed);
        if (in_origin && url?.[1] !== undefined) {
            return url[1].trim();
        }
    }
    return null;
}

/**
 * The `origin` of a checkout a person or a spec names: a clone's, or, for a linked worktree
 * (its `.git` is a file), the origin of the repository it belongs to.
 */
export function checkout_origin(dir: string): string | null {
    const dot_git = join(dir, ".git");
    if (!existsSync(dot_git) || statSync(dot_git).isDirectory()) {
        return clone_origin(dir);
    }
    const git_dir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot_git, "utf8"))?.[1]?.trim();
    if (git_dir === undefined) {
        return null;
    }
    const common_file = join(resolve(dir, git_dir), "commondir");
    const common = existsSync(common_file)
        ? resolve(dir, git_dir, readFileSync(common_file, "utf8").trim())
        : resolve(dir, git_dir);
    return origin_in_config(join(common, "config"));
}

/** True when `dir` holds a clone: a `.git` directory with a config. */
export function is_clone(dir: string): boolean {
    return existsSync(join(dir, ".git", "config"));
}

/**
 * Walks `root` breadth-first, names in order, and returns the clones whose `origin` is one
 * of `urls`, by URL key. Only `.git/config` is read. A clone is not entered; dot
 * directories, `Library` and `node_modules` are skipped. The walk stops at the bounds.
 */
export function find_clones(
    root: string,
    urls: readonly string[],
    bounds: CloneSearchBounds = CLONE_SEARCH_BOUNDS,
    now: () => number = Date.now,
): Map<string, string[]> {
    const found = new Map<string, string[]>(urls.map((url) => [repo_url_key(url), []]));
    const deadline = now() + bounds.ms_max;
    let level = [root];
    let opened = 0;
    for (let depth = 0; depth <= bounds.depth_max && level.length > 0; depth += 1) {
        const next: string[] = [];
        for (const dir of level) {
            if (opened >= bounds.dirs_max || now() > deadline) {
                return found;
            }
            opened += 1;
            const origin = clone_origin(dir);
            if (origin !== null) {
                found.get(repo_url_key(origin))?.push(dir);
            }
            if (!is_clone(dir)) {
                next.push(...child_dirs(dir));
            }
        }
        level = next;
    }
    return found;
}

function child_dirs(dir: string): string[] {
    try {
        return readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .filter((name) => !name.startsWith(".") && !SKIPPED_DIRS.has(name))
            .sort()
            .map((name) => join(dir, name));
    } catch {
        // A directory the person may not read holds no clone they can use.
        return [];
    }
}

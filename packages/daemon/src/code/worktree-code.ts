// The session's code for the Library's `Code` root (`@spinner/protocol` `code.ts`): the repo
// worktrees, read-only, as they are on disk now. Git says what is listed: the files it
// tracks and the untracked files it does not ignore, so a file an agent just made shows and
// `node_modules`, build output and ignored files do not. On top of that a fixed list of
// names is never listed and never served (`code_path_hidden`). Every function here takes a
// worktree and a path relative to it; a path that leaves the worktree through `..`, an
// absolute form or a symbolic link is refused before any read. Nothing here writes. The
// project's page reads the primary checkout of a repo through the same functions.
import assert from "node:assert/strict";
import { closeSync, existsSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import {
    CODE_CHANGED_MAX,
    CODE_DIR_ENTRIES_MAX,
    CODE_FILE_BYTES_MAX,
    CODE_FILE_LINES_MAX,
    CODE_GIT_TIMEOUT_MS,
    CODE_PATH_CHARS_MAX,
    CODE_RESOLVE_MAX,
    code_path_hidden,
    parse_code_diff,
    parse_code_ref,
    type CodeChange,
    type CodeChangedFile,
    type CodeChangedResponse,
    type CodeDiffResponse,
    type CodeEntry,
    type CodeFileResponse,
    type CodeRepo,
    type CodeResolved,
    type CodeTreeResponse,
    type SessionSummary,
} from "@spinner/protocol";
import { run } from "../stack/shell.js";
import { plain_files } from "./plain-files.js";
import { session_spec_or_null } from "../views/session-view.js";

/** Why a code route refuses, with the HTTP status the route answers. */
export class CodeRefusal extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 504,
    ) {
        super(message);
    }
}

/**
 * One checkout that is shown, checked to be a directory on disk: a repo worktree of a
 * session, or the primary checkout of a project's repo (`project-code.ts`).
 */
export interface CodeWorktree {
    repo: string;
    /** The checkout's absolute path, with links resolved. */
    root: string;
    /** Files the project's spec copies in from the primary checkout; never shown. */
    seed_files: readonly string[];
    /** The branch the session's work is compared with. */
    base: string;
    /**
     * True for a folder that no git repository holds (a project's private library,
     * `library/project-library.ts`): every file under it whose name does not start with
     * a dot is listed, and no git command runs there.
     */
    plain?: boolean;
}

/** The bytes a read looks at to tell a text file from a binary one. */
const BINARY_PROBE_BYTES = 8192;
/** An image of a repo is shown up to this size. */
export const CODE_IMAGE_BYTES_MAX = 8 * 1024 * 1024;
/** `a2.ts` before `a10.ts`, and case does not matter: the order of the Library's own tree. */
const NAMES = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** The session's repos that have a worktree on disk, in the order of `session.yaml`. */
export function code_repos(summary: SessionSummary): CodeRepo[] {
    const repos: CodeRepo[] = [];
    for (const [key, repo] of Object.entries(summary.session.repos ?? {})) {
        const worktree = repo.worktree;
        if (worktree === undefined || isAbsolute(worktree) || worktree.split("/").includes("..")) {
            continue;
        }
        if (existsSync(join(summary.path, worktree, ".git"))) {
            repos.push({ key, worktree });
        }
    }
    return repos;
}

/** The worktree of `repo`, or a 404 when the session has no such repo with a worktree. */
export function code_worktree(summary: SessionSummary, repo: string): CodeWorktree {
    const found = code_repos(summary).find((entry) => entry.key === repo);
    if (found === undefined) {
        throw new CodeRefusal(`${summary.dir} has no worktree of a repo ${repo}`, 404);
    }
    let spec = null;
    try {
        spec = session_spec_or_null(summary);
    } catch {
        // A spec that does not load names no seed files; the secret names still hold.
    }
    const repo_spec = spec?.repos?.[repo];
    return {
        repo,
        root: realpathSync(join(summary.path, found.worktree)),
        seed_files: repo_spec?.seed_files ?? [],
        base: repo_spec?.base ?? summary.session.base,
    };
}

/**
 * One git command in the worktree, bounded by `CODE_GIT_TIMEOUT_MS`. Pathspecs are literal,
 * so a `*` in a path names that file. Null when git exits with a code that is not in
 * `accepted` (`git diff --no-index` exits 1 when the files differ); a 504 when it ran past
 * the bound.
 */
async function git(
    worktree: CodeWorktree,
    args: string[],
    accepted: readonly number[] = [0],
): Promise<string | null> {
    if (worktree.plain === true) {
        return null;
    }
    const result = await run("git", ["--literal-pathspecs", "-C", worktree.root, ...args], {
        timeout_ms: CODE_GIT_TIMEOUT_MS,
        // A read must not take the index lock from an agent's own git command.
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    if (result.killed) {
        const seconds = CODE_GIT_TIMEOUT_MS / 1000;
        throw new CodeRefusal(`git did not answer in ${seconds} s in ${worktree.repo}`, 504);
    }
    return accepted.includes(result.code) ? String(result.stdout) : null;
}

/** The branch that is checked out (null for a detached HEAD) and the commit HEAD is at. */
export async function checkout_head(
    worktree: CodeWorktree,
): Promise<{ branch: string | null; commit: string | null }> {
    const [branch, commit] = await Promise.all([
        git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
        git(worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    ]);
    const said = (out: string | null): string | null =>
        out === null || out.trim() === "" ? null : out.trim();
    return { branch: said(branch), commit: said(commit) };
}

/** The paths of a `-z` listing. */
function z_paths(out: string | null): string[] {
    return out === null ? [] : out.split("\0").filter((path) => path !== "");
}

/** Tracked files deleted on disk under `paths`, so a listing does not show them. */
export async function deleted_under(worktree: CodeWorktree, paths: string[]): Promise<string[]> {
    return z_paths(await git(worktree, ["ls-files", "--deleted", "-z", "--", ...paths]));
}

/** What git would let him commit under `paths`: tracked, and untracked but not ignored. */
export async function listed_under(worktree: CodeWorktree, paths: string[]): Promise<string[]> {
    if (worktree.plain === true) {
        return plain_files(worktree.root, paths);
    }
    const args = ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--"];
    return z_paths(await git(worktree, [...args, ...paths]));
}

/** A path checked against the worktree: where it is on disk, and its real relative path. */
interface Guarded {
    absolute: string;
    /** Relative to the worktree with links resolved; `""` is the root. */
    real: string;
}

/**
 * Refuses a path that is not inside the worktree or that is never shown: 400 for an absolute
 * path, a `..` or a link whose real path is outside; 403 for a hidden name, also when a
 * link points at one; 404 when nothing is there. `""` is the worktree's root.
 */
export function guard_code_path(worktree: CodeWorktree, path: string): Guarded {
    if (path.length > CODE_PATH_CHARS_MAX) {
        throw new CodeRefusal("`path` is too long to be a path in the repo", 400);
    }
    if (path === "") {
        return { absolute: worktree.root, real: "" };
    }
    if (isAbsolute(path) || path.includes("\\") || path.includes("\0")) {
        throw new CodeRefusal(`${path} must be a path relative to the repo ${worktree.repo}`, 400);
    }
    if (path.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new CodeRefusal(`${path} leaves the worktree of ${worktree.repo}`, 400);
    }
    const hidden = code_path_hidden(path, worktree.seed_files);
    if (hidden !== null) {
        throw new CodeRefusal(`${path} is not shown: ${hidden}`, 403);
    }
    let absolute: string;
    try {
        absolute = realpathSync(join(worktree.root, path));
    } catch {
        throw new CodeRefusal(`no file ${path} in ${worktree.repo}`, 404);
    }
    if (!absolute.startsWith(`${worktree.root}${sep}`)) {
        const why = `${path} is a link that leaves the worktree of ${worktree.repo}`;
        throw new CodeRefusal(why, 400);
    }
    const real = relative(worktree.root, absolute).split(sep).join("/");
    const real_hidden = code_path_hidden(real, worktree.seed_files);
    if (real_hidden !== null) {
        throw new CodeRefusal(`${path} is not shown: ${real_hidden}`, 403);
    }
    return { absolute, real };
}

/** A guarded path that is a file git lists; 404 for an ignored file, 400 for a directory. */
async function guard_code_file(worktree: CodeWorktree, path: string): Promise<Guarded> {
    const guarded = guard_code_path(worktree, path);
    if (guarded.real === "" || !lstatSync(guarded.absolute).isFile()) {
        throw new CodeRefusal(`${path === "" ? worktree.repo : path} is not a file`, 400);
    }
    if (!(await listed_under(worktree, [guarded.real])).includes(guarded.real)) {
        const why = worktree.plain === true ? "its name starts with a dot" : "git ignores it";
        throw new CodeRefusal(`${path} is not shown: ${why}`, 404);
    }
    return guarded;
}

/**
 * The entries of one directory: directories first, then by name, at most
 * `CODE_DIR_ENTRIES_MAX`. A directory shows when it holds a listed file at any depth, and
 * one that holds none (`node_modules`) is a 404. A tracked file that was deleted, a hidden
 * name and a symbolic link are not listed.
 */
export async function list_code_dir(
    worktree: CodeWorktree,
    path: string,
): Promise<CodeTreeResponse> {
    const guarded = guard_code_path(worktree, path);
    if (!lstatSync(guarded.absolute).isDirectory()) {
        throw new CodeRefusal(`${path} is not a directory`, 400);
    }
    const under = guarded.real === "" ? [] : [guarded.real];
    const [listed, deleted] = await Promise.all([
        listed_under(worktree, under),
        git(worktree, ["ls-files", "--deleted", "-z", "--", ...under]).then(z_paths),
    ]);
    const gone = new Set(deleted);
    const prefix = guarded.real === "" ? "" : `${guarded.real}/`;
    const kinds = new Map<string, "file" | "dir">();
    for (const file of listed) {
        const hidden = gone.has(file) || code_path_hidden(file, worktree.seed_files) !== null;
        if (hidden || !file.startsWith(prefix)) {
            continue;
        }
        const rest = file.slice(prefix.length);
        const slash = rest.indexOf("/");
        kinds.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? "file" : "dir");
    }
    if (kinds.size === 0 && guarded.real !== "") {
        throw new CodeRefusal(`${path} is not shown: git lists no file in it`, 404);
    }
    const names = [...kinds.keys()].sort((a, b) =>
        kinds.get(a) === kinds.get(b) ? NAMES.compare(a, b) : kinds.get(a) === "dir" ? -1 : 1);
    const entries: CodeEntry[] = [];
    for (const name of names.slice(0, CODE_DIR_ENTRIES_MAX)) {
        const entry = entry_of(worktree, `${prefix}${name}`, name, kinds.get(name) ?? "file");
        if (entry !== null) {
            entries.push(entry);
        }
    }
    assert.ok(entries.length <= CODE_DIR_ENTRIES_MAX, "a directory listing passed its bound");
    return {
        repo: worktree.repo,
        path: guarded.real,
        entries,
        more: Math.max(0, names.length - CODE_DIR_ENTRIES_MAX),
    };
}

/** One entry; null for a link, or a file that left between the listing and the read. */
function entry_of(
    worktree: CodeWorktree,
    path: string,
    name: string,
    kind: "file" | "dir",
): CodeEntry | null {
    try {
        const stat = lstatSync(join(worktree.root, path));
        if (kind === "dir") {
            return stat.isDirectory() ? { name, path, kind, bytes: 0 } : null;
        }
        return stat.isFile() ? { name, path, kind, bytes: stat.size } : null;
    } catch {
        return null;
    }
}

/** The content type of an image the reader shows; null for every other file. */
export function code_image_type(path: string): string | null {
    switch (extname(path).toLowerCase()) {
        case ".png":
            return "image/png";
        case ".jpg":
        case ".jpeg":
            return "image/jpeg";
        case ".gif":
            return "image/gif";
        case ".webp":
            return "image/webp";
        default:
            return null;
    }
}

/** The first `length` bytes of a file. */
function read_head(absolute: string, length: number): Buffer {
    const buffer = Buffer.alloc(length);
    const file = openSync(absolute, "r");
    try {
        const read = readSync(file, buffer, 0, length, 0);
        return buffer.subarray(0, read);
    } finally {
        closeSync(file);
    }
}

/** The commit the worktree's HEAD is at, and whether `path` differs from it. */
async function version_of(
    worktree: CodeWorktree,
    path: string,
): Promise<{ commit: string | null; dirty: boolean }> {
    const [head, status] = await Promise.all([
        git(worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]),
        git(worktree, ["status", "--porcelain", "--", path]),
    ]);
    const commit = head === null || head.trim() === "" ? null : head.trim();
    return { commit, dirty: status !== null && status.trim() !== "" };
}

/**
 * A file as its source. Text is cut at `CODE_FILE_BYTES_MAX` and `CODE_FILE_LINES_MAX`; a
 * file with a NUL byte in its first `BINARY_PROBE_BYTES` is `binary` and an image is
 * `image`, both without text. HTML and SVG are text like any other source.
 */
export async function read_code_file(
    worktree: CodeWorktree,
    path: string,
): Promise<CodeFileResponse> {
    const guarded = await guard_code_file(worktree, path);
    const bytes = lstatSync(guarded.absolute).size;
    const version = await version_of(worktree, guarded.real);
    const file = { repo: worktree.repo, path, absolute: guarded.absolute, bytes, ...version };
    if (code_image_type(path) !== null) {
        return { ...file, kind: "image", text: "", cut: false };
    }
    const head = read_head(guarded.absolute, Math.min(bytes, CODE_FILE_BYTES_MAX));
    if (head.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
        return { ...file, kind: "binary", text: "", cut: false };
    }
    let text = head.toString("utf8");
    let cut = bytes > CODE_FILE_BYTES_MAX;
    if (cut && text.includes("\n")) {
        // The last line stops in the middle, perhaps inside a character: it is left out.
        text = text.slice(0, text.lastIndexOf("\n") + 1);
    }
    const lines = text.split("\n");
    if (lines.length > CODE_FILE_LINES_MAX) {
        text = `${lines.slice(0, CODE_FILE_LINES_MAX).join("\n")}\n`;
        cut = true;
    }
    return { ...file, kind: "text", text, cut };
}

/** The whole text of a file a comment is made on; a 415 for a file that is not text. */
export async function read_code_lines(
    worktree: CodeWorktree,
    path: string,
): Promise<{ file: CodeFileResponse; lines: string[] }> {
    const file = await read_code_file(worktree, path);
    if (file.kind !== "text") {
        throw new CodeRefusal(`${path} is not a text file; a comment needs lines`, 415);
    }
    const lines = file.text.split("\n");
    if (lines[lines.length - 1] === "") {
        lines.pop();
    }
    return { file, lines };
}

/** An image's path and type for the reader; a 415 for a file that is not one. */
export async function code_image(
    worktree: CodeWorktree,
    path: string,
): Promise<{ absolute: string; type: string }> {
    const type = code_image_type(path);
    if (type === null) {
        throw new CodeRefusal(`${path} is not an image the reader shows`, 415);
    }
    const guarded = await guard_code_file(worktree, path);
    if (lstatSync(guarded.absolute).size > CODE_IMAGE_BYTES_MAX) {
        const limit = `${CODE_IMAGE_BYTES_MAX / (1024 * 1024)} MB`;
        throw new CodeRefusal(`${path} is larger than ${limit}; open it in VS Code`, 413);
    }
    return { absolute: guarded.absolute, type };
}

/** The commit the session's work started from: where HEAD left the base. Null when unknown. */
async function base_commit(worktree: CodeWorktree): Promise<string | null> {
    for (const ref of [`refs/remotes/origin/${worktree.base}`, `refs/heads/${worktree.base}`]) {
        const out = await git(worktree, ["merge-base", "HEAD", ref]);
        if (out !== null && out.trim() !== "") {
            return out.trim();
        }
    }
    return null;
}

const CHANGE_BY_STATUS: Partial<Record<string, CodeChange>> = { A: "added", D: "deleted" };

/**
 * What the session changed in this worktree: the files that differ from the commit its
 * branch left the base at, uncommitted work included, and the untracked files git does not
 * ignore. A rename is its old path deleted and its new path added. Without a known base the
 * comparison is with HEAD, so only uncommitted work shows. At most `CODE_CHANGED_MAX` files.
 */
export async function changed_code_files(worktree: CodeWorktree): Promise<CodeChangedResponse> {
    const base = await base_commit(worktree);
    const [diff, untracked] = await Promise.all([
        git(worktree, ["diff", "--name-status", "--no-renames", "-z", base ?? "HEAD", "--"]),
        git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]).then(z_paths),
    ]);
    const changes = new Map<string, CodeChange>();
    const fields = z_paths(diff);
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const status = (fields[index] ?? "").charAt(0);
        changes.set(fields[index + 1] ?? "", CHANGE_BY_STATUS[status] ?? "modified");
    }
    for (const path of untracked) {
        changes.set(path, "added");
    }
    const files: CodeChangedFile[] = [];
    for (const path of [...changes.keys()].sort()) {
        if (code_path_hidden(path, worktree.seed_files) === null) {
            files.push({ path, change: changes.get(path) ?? "modified" });
        }
    }
    return {
        repo: worktree.repo,
        base,
        files: files.slice(0, CODE_CHANGED_MAX),
        truncated: files.length > CODE_CHANGED_MAX,
    };
}

/**
 * The diff of one file against the commit the changed list compares with (`base_commit`,
 * else HEAD), uncommitted work included: git's unified diff, read by `parse_code_diff` and
 * cut at `CODE_DIFF_LINES_MAX` lines. A file git does not track yet is compared with
 * nothing, so every line of it is added. The path is guarded as a read of the file is.
 */
export async function diff_code_file(
    worktree: CodeWorktree,
    path: string,
): Promise<CodeDiffResponse> {
    const guarded = await guard_code_file(worktree, path);
    const base = await base_commit(worktree);
    const options = ["diff", "--no-color", "--no-ext-diff", "--no-renames", "--unified=3"];
    const untracked = await git(worktree, [
        "ls-files", "--others", "--exclude-standard", "-z", "--", guarded.real,
    ]).then(z_paths);
    const out = untracked.includes(guarded.real)
        ? await git(worktree, [...options, "--no-index", "--", "/dev/null", guarded.real], [0, 1])
        : await git(worktree, [...options, base ?? "HEAD", "--", guarded.real]);
    return { repo: worktree.repo, path, base, ...parse_code_diff(out ?? "") };
}

/** True when `path` is a regular file or a real directory of the worktree, not a link. */
function is_kind(worktree: CodeWorktree, path: string, kind: "file" | "dir"): boolean {
    try {
        const stat = lstatSync(join(worktree.root, path));
        return kind === "dir" ? stat.isDirectory() : stat.isFile();
    } catch {
        return false;
    }
}

/**
 * Which of `candidates` name a file or a directory git would commit, in which repo, and at
 * which lines. `repo:path` and `worktrees/<repo>/path` name the repo, as does an absolute
 * path under the session directory; a bare path is the first repo that has it. One git
 * command per repo answers for all of them. A hidden name is "not there".
 */
export async function resolve_code_refs(
    summary: SessionSummary,
    candidates: readonly string[],
): Promise<CodeResolved[]> {
    assert.ok(candidates.length <= CODE_RESOLVE_MAX, "more candidates than the bound");
    const repos = code_repos(summary).map((repo) => code_worktree(summary, repo.key));
    const refs = candidates.map((candidate) => {
        const inside = candidate.startsWith(`${summary.path}/`)
            ? candidate.slice(summary.path.length + 1)
            : candidate;
        return { candidate, ref: parse_code_ref(inside) };
    });
    const listed = new Map<string, { files: Set<string>; dirs: Set<string> }>();
    for (const worktree of repos) {
        const asked = new Set<string>();
        for (const { ref } of refs) {
            const named = ref !== null && (ref.repo === null || ref.repo === worktree.repo);
            const shown = named && code_path_hidden(ref.path, worktree.seed_files) === null;
            if (shown && ref.path !== "") {
                asked.add(ref.path);
            }
        }
        const files = new Set(asked.size === 0 ? [] : await listed_under(worktree, [...asked]));
        const dirs = new Set<string>();
        for (const file of files) {
            for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
                dirs.add(file.slice(0, at));
            }
        }
        listed.set(worktree.repo, { files, dirs });
    }
    const found: CodeResolved[] = [];
    for (const { candidate, ref } of refs) {
        if (ref === null) {
            continue;
        }
        const named = repos.filter((repo) => ref.repo === null || ref.repo === repo.repo);
        for (const worktree of named) {
            const sets = listed.get(worktree.repo);
            const kind = ref.path === "" || sets?.dirs.has(ref.path) === true
                ? "dir"
                : sets?.files.has(ref.path) === true ? "file" : null;
            if (kind === null || (ref.path !== "" && !is_kind(worktree, ref.path, kind))) {
                continue;
            }
            // Lines are of a file: a directory that a text names with `:12` has none.
            const file = kind === "file";
            found.push({
                candidate,
                repo: worktree.repo,
                path: ref.path,
                kind,
                first: file ? ref.first : null,
                last: file ? ref.last : null,
            });
            break;
        }
    }
    return found;
}

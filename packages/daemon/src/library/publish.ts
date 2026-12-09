// One-way publish of a private project library (`<home>/library/<project>/`) into a folder
// of one of the project's repos. Preview reads `origin/<base>` with `git ls-tree` and blob
// hashes without touching any working tree. Publish creates a temporary worktree on a fresh
// branch starting at `origin/<base>`, applies the diff, commits with a tool-neutral message,
// pushes and opens one pull request through `github_write`, and always removes the temporary
// worktree and local branch in `finally`. The main checkout and session worktrees are never
// touched.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    rmdirSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import {
    LIBRARY_DEPTH_MAX,
    LIBRARY_ENTRIES_MAX,
    LIBRARY_PUBLISH_FILES_MAX,
    code_path_hidden,
    library_publish_path_problem,
    normalize_library_publish_path,
    type LibraryPublishPreviewResponse,
    type LibraryPublishRequest,
    type LibraryPublishResponse,
    type StackSpec,
} from "@spinner/protocol";
import type { AgentManager } from "../agents/manager.js";
import { CodeRefusal } from "../code/worktree-code.js";
import type { SpinnerHome } from "../home.js";
import { pipeline_config_from_spec } from "../pipeline/config.js";
import {
    git_within_limit,
    github_write,
    is_write_allowed,
    repo_from_remote,
    type GithubWriter,
    type GitRunner,
} from "../pipeline/github-write.js";
import { pr_url_from_output } from "../pipeline/pr.js";
import { find_project, ProjectRefusal } from "../projects.js";
import { mid_turn_blockers } from "../projects-rename.js";
import { load_spec } from "../stack/spec.js";
import { list_sessions } from "../store/session-store.js";
import { private_library_dir } from "./project-library.js";

/** Maximum file size scanned for Spinner mentions (512 KiB). */
const MENTION_BYTES_MAX = 512 * 1024;
/** Maximum changed file paths listed in the generated pull request body. */
const PR_BODY_PATHS_MAX = 50;
const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });

/** A refusal from preview or publish, optionally carrying blocker sentences. */
export class PublishRefusal extends CodeRefusal {
    constructor(
        message: string,
        status: 400 | 404 | 409,
        readonly blockers?: readonly string[],
    ) {
        super(message, status);
    }
}

export interface LibraryPublishDeps {
    home: SpinnerHome;
    log: (line: string) => void;
    writer: GithubWriter;
    agents?: AgentManager | undefined;
    publishing: Set<string>;
    now?: (() => Date) | undefined;
}

interface PublishTarget {
    project: string;
    spec: StackSpec;
    repo: string;
    repo_root: string;
    base: string;
    folder: string;
    seed_files: readonly string[];
    private_root: string;
}

interface PrivateWalk {
    real_root: string | null;
    eligible: Map<string, string>;
    skipped_hidden: string[];
}

interface ComputedDiff {
    full_name: string | null;
    write_repos: readonly string[];
    real_private_root: string | null;
    eligible: Map<string, string>;
    add: string[];
    update: string[];
    remove: string[];
    skipped_hidden: string[];
    spinner_mentions: string[];
    blockers: string[];
}

function first_line(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.split("\n")[0]?.trim() || text;
}

function sorted(items: Iterable<string>): string[] {
    return [...items].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function has_dot_segment(path: string): boolean {
    return path.split("/").some((part) => part.startsWith("."));
}

/** Validates the project, private library mode, repo key, clone presence, and folder path. */
function resolve_publish_target(
    deps: LibraryPublishDeps,
    project_name: string,
    input: LibraryPublishRequest,
): PublishTarget {
    let spec: StackSpec;
    try {
        spec = load_spec(find_project(deps.home, project_name, deps.log).path).spec;
    } catch (failure) {
        if (failure instanceof ProjectRefusal) {
            throw new PublishRefusal(failure.message, 404);
        }
        throw failure;
    }
    if (spec.library !== "private") {
        const message = spec.library === undefined
            ? `The project ${project_name} has no private library.`
            : `The project ${project_name} already keeps its library in a repo; only a private `
                + "library can be published.";
        throw new PublishRefusal(message, 409);
    }
    if (Object.keys(spec.repos).length === 0) {
        throw new PublishRefusal(`The project ${project_name} has no repos to publish to.`, 409);
    }
    const repo_spec = spec.repos[input.repo];
    if (repo_spec === undefined) {
        throw new PublishRefusal(
            `The project ${project_name} has no repo "${input.repo}".`,
            400,
        );
    }
    const path_problem = library_publish_path_problem(input.path);
    if (path_problem !== null) {
        throw new PublishRefusal(`path ${path_problem}.`, 400);
    }
    const folder = normalize_library_publish_path(input.path);
    if (!existsSync(join(repo_spec.path, ".git"))) {
        throw new PublishRefusal(
            `The repo ${input.repo} of ${project_name} is not cloned on this machine.`,
            409,
        );
    }
    return {
        project: project_name,
        spec,
        repo: input.repo,
        repo_root: realpathSync(repo_spec.path),
        base: repo_spec.base ?? spec.base,
        folder,
        seed_files: repo_spec.seed_files ?? [],
        private_root: private_library_dir(deps.home, project_name),
    };
}

/**
 * Walks `<home>/library/<project>/` using the same hidden, secret, and no-symlink rules as
 * `project-library.ts`, returning eligible regular files and skipped hidden/link entries.
 */
function walk_private_library(
    private_root: string,
    folder: string,
    seed_files: readonly string[],
): PrivateWalk {
    if (!existsSync(private_root)) {
        return { real_root: null, eligible: new Map(), skipped_hidden: [] };
    }
    const root_stat = lstatSync(private_root, { throwIfNoEntry: false });
    if (root_stat === undefined || !root_stat.isDirectory()) {
        return { real_root: null, eligible: new Map(), skipped_hidden: [] };
    }
    const real_root = realpathSync(private_root);
    const eligible = new Map<string, string>();
    const skipped: string[] = [];
    const queue: string[] = [""];
    for (let index = 0; index < queue.length && eligible.size < LIBRARY_ENTRIES_MAX; index += 1) {
        const dir = queue[index] ?? "";
        const depth = dir === "" ? 0 : dir.split("/").length;
        const abs_dir = dir === "" ? real_root : join(real_root, dir);
        let entries;
        try {
            entries = readdirSync(abs_dir, { withFileTypes: true })
                .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        } catch {
            continue;
        }
        for (const child of entries) {
            if (eligible.size >= LIBRARY_ENTRIES_MAX) {
                break;
            }
            const rel = dir === "" ? child.name : `${dir}/${child.name}`;
            if (child.isSymbolicLink() || child.name.startsWith(".")) {
                skipped.push(rel);
                continue;
            }
            if (
                code_path_hidden(rel, []) !== null
                || code_path_hidden(`${folder}/${rel}`, seed_files) !== null
            ) {
                skipped.push(rel);
                continue;
            }
            if (child.isFile()) {
                const candidate = join(real_root, rel);
                let real_file: string;
                try {
                    real_file = realpathSync(candidate);
                } catch {
                    skipped.push(rel);
                    continue;
                }
                if (!real_file.startsWith(`${real_root}${sep}`)) {
                    skipped.push(rel);
                    continue;
                }
                eligible.set(rel, real_file);
            } else if (child.isDirectory() && depth + 1 < LIBRARY_DEPTH_MAX) {
                queue.push(rel);
            }
        }
    }
    return { real_root, eligible, skipped_hidden: sorted(skipped) };
}

/** Reads non-hidden blob paths and object hashes under `<folder>/` on `origin/<base>`. */
async function read_remote_tree(
    git: GitRunner,
    target: PublishTarget,
): Promise<Map<string, string>> {
    const ref = `origin/${target.base}`;
    const raw = await git(target.repo_root, ["ls-tree", "-r", "-z", ref, "--", target.folder]);
    const remote = new Map<string, string>();
    const prefix = `${target.folder}/`;
    for (const record of raw.split("\0")) {
        if (record === "") {
            continue;
        }
        const tab = record.indexOf("\t");
        if (tab < 0) {
            continue;
        }
        const meta = record.slice(0, tab).split(" ");
        const type = meta[1];
        const oid = meta[2];
        const repo_path = record.slice(tab + 1);
        if (type !== "blob" || oid === undefined) {
            continue;
        }
        if (repo_path === target.folder) {
            throw new PublishRefusal(
                `\`${target.folder}\` on ${target.base} is a file, not a folder.`,
                409,
            );
        }
        if (!repo_path.startsWith(prefix)) {
            continue;
        }
        const rel = repo_path.slice(prefix.length);
        if (
            rel === ""
            || has_dot_segment(rel)
            || code_path_hidden(rel, []) !== null
            || code_path_hidden(repo_path, target.seed_files) !== null
        ) {
            continue;
        }
        remote.set(rel, oid);
    }
    return remote;
}

/** Computes the git blob hash (SHA-1 or SHA-256 to match `remote_oid`) of `bytes`. */
function git_blob_hash(bytes: Buffer, remote_oid: string): string {
    const algorithm = remote_oid.length === 64 ? "sha256" : "sha1";
    return createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** True when `bytes` is UTF-8 text (<= 512 KiB, no NUL) mentioning Spinner or `.spinner/`. */
function mentions_spinner(bytes: Buffer): boolean {
    if (bytes.length > MENTION_BYTES_MAX || bytes.includes(0)) {
        return false;
    }
    let text: string;
    try {
        text = UTF8_STRICT.decode(bytes);
    } catch {
        return false;
    }
    return /spinner/i.test(text);
}

async function fetch_base(git: GitRunner, target: PublishTarget): Promise<void> {
    try {
        await git(target.repo_root, ["fetch", "--quiet", "origin", target.base]);
    } catch (error) {
        throw new PublishRefusal(
            `Could not fetch ${target.base} from origin in ${target.repo}: ${first_line(error)}.`,
            409,
        );
    }
    try {
        await git(target.repo_root, [
            "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${target.base}`,
        ]);
    } catch {
        throw new PublishRefusal(
            `Remote branch origin/${target.base} was not found in ${target.repo}.`,
            409,
        );
    }
}

async function origin_full_name(git: GitRunner, repo_root: string): Promise<string | null> {
    try {
        const url = await git(repo_root, ["remote", "get-url", "origin"]);
        const parsed = repo_from_remote(url);
        if (parsed !== null) {
            return parsed;
        }
    } catch {
        // Fall through to the raw config value when `get-url` fails or rewrites via insteadOf.
    }
    try {
        const raw = await git(repo_root, ["config", "--get", "remote.origin.url"]);
        return repo_from_remote(raw);
    } catch {
        return null;
    }
}

function collect_blockers(
    deps: LibraryPublishDeps,
    target: PublishTarget,
    full_name: string | null,
    write_repos: readonly string[],
): string[] {
    const blockers: string[] = [];
    if (deps.agents !== undefined) {
        const sessions = list_sessions(deps.home).sessions
            .filter((summary) => summary.session.project === target.project);
        for (const summary of sessions) {
            blockers.push(...mid_turn_blockers(deps.agents, summary));
        }
    }
    if (full_name === null) {
        blockers.push(
            `The origin remote of ${target.repo} is not a github.com repository, so a pull `
                + "request cannot be opened.",
        );
    } else if (!is_write_allowed(full_name, write_repos)) {
        blockers.push(
            `${full_name} is not in pipeline.github.write_repos; add it to ${target.project}'s `
                + "spinner.yaml to allow publishing.",
        );
    }
    return blockers;
}

async function compute_diff(
    deps: LibraryPublishDeps,
    git: GitRunner,
    target: PublishTarget,
): Promise<ComputedDiff> {
    await fetch_base(git, target);
    const [full_name, remote] = await Promise.all([
        origin_full_name(git, target.repo_root),
        read_remote_tree(git, target),
    ]);
    const write_repos = pipeline_config_from_spec(target.spec).github.write_repos;
    const blockers = collect_blockers(deps, target, full_name, write_repos);
    const walk = walk_private_library(target.private_root, target.folder, target.seed_files);
    const add: string[] = [];
    const update: string[] = [];
    const remove: string[] = [];
    const mentions: string[] = [];
    for (const [rel, abs] of walk.eligible) {
        const bytes = readFileSync(abs);
        const remote_oid = remote.get(rel);
        if (remote_oid === undefined) {
            add.push(rel);
            if (mentions_spinner(bytes)) {
                mentions.push(rel);
            }
        } else if (git_blob_hash(bytes, remote_oid) !== remote_oid) {
            update.push(rel);
            if (mentions_spinner(bytes)) {
                mentions.push(rel);
            }
        }
    }
    for (const rel of remote.keys()) {
        if (!walk.eligible.has(rel)) {
            remove.push(rel);
        }
    }
    return {
        full_name,
        write_repos,
        real_private_root: walk.real_root,
        eligible: walk.eligible,
        add: sorted(add),
        update: sorted(update),
        remove: sorted(remove),
        skipped_hidden: walk.skipped_hidden,
        spinner_mentions: sorted(mentions),
        blockers,
    };
}

/** `POST /projects/:name/library/publish/preview`: compares private library to `origin/<base>`. */
export async function preview_library_publish(
    deps: LibraryPublishDeps,
    project_name: string,
    input: LibraryPublishRequest,
): Promise<LibraryPublishPreviewResponse> {
    const target = resolve_publish_target(deps, project_name, input);
    const git = git_within_limit(deps.writer.git);
    const diff = await compute_diff(deps, git, target);
    const total = diff.add.length + diff.update.length + diff.remove.length;
    return {
        repo: target.repo,
        full_name: diff.full_name,
        base: target.base,
        path: target.folder,
        add: diff.add.slice(0, LIBRARY_PUBLISH_FILES_MAX),
        update: diff.update.slice(0, LIBRARY_PUBLISH_FILES_MAX),
        remove: diff.remove.slice(0, LIBRARY_PUBLISH_FILES_MAX),
        add_count: diff.add.length,
        update_count: diff.update.length,
        remove_count: diff.remove.length,
        skipped_hidden: diff.skipped_hidden.slice(0, LIBRARY_PUBLISH_FILES_MAX),
        spinner_mentions: diff.spinner_mentions.slice(0, LIBRARY_PUBLISH_FILES_MAX),
        blockers: diff.blockers,
        unchanged: total === 0,
    };
}

function format_branch(now: Date): string {
    const pad = (n: number): string => String(n).padStart(2, "0");
    const day = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
    const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
    const suffix = randomBytes(2).toString("hex");
    return `docs/library-${day}-${time}-${suffix}`;
}

/** Tool-neutral pull request body listing counts and up to 50 changed paths. */
function build_pr_body(
    folder: string,
    add: readonly string[],
    update: readonly string[],
    remove: readonly string[],
): string {
    const parts: string[] = [];
    if (add.length > 0) {
        parts.push(`added ${add.length}`);
    }
    if (update.length > 0) {
        parts.push(`updated ${update.length}`);
    }
    if (remove.length > 0) {
        parts.push(`removed ${remove.length}`);
    }
    const total = add.length + update.length + remove.length;
    const noun = total === 1 ? "file" : "files";
    const joined = parts.join(", ");
    const heading = `${joined.charAt(0).toUpperCase()}${joined.slice(1)} ${noun} under `
        + `\`${folder}/\`.`;
    const changed = [
        ...add.map((rel) => `- Added \`${folder}/${rel}\``),
        ...update.map((rel) => `- Updated \`${folder}/${rel}\``),
        ...remove.map((rel) => `- Removed \`${folder}/${rel}\``),
    ];
    const shown = changed.slice(0, PR_BODY_PATHS_MAX);
    const extra = changed.length - shown.length;
    const lines = [heading, "", ...shown];
    if (extra > 0) {
        lines.push(`- and ${extra} more`);
    }
    return `${lines.join("\n")}\n`;
}

/** Removes empty directories strictly inside `stop_dir`, never pruning `stop_dir` itself. */
function prune_empty_parents(file_dir: string, stop_dir: string): void {
    let current = file_dir;
    while (current !== stop_dir && current.startsWith(`${stop_dir}${sep}`)) {
        try {
            if (readdirSync(current).length > 0) {
                break;
            }
            rmdirSync(current);
        } catch {
            break;
        }
        current = dirname(current);
    }
}

function apply_changes(temp_wt: string, target: PublishTarget, diff: ComputedDiff): void {
    const target_dir = join(temp_wt, target.folder);
    for (const rel of diff.remove) {
        const dest = join(target_dir, rel);
        assert.ok(dest.startsWith(`${target_dir}${sep}`), "remove target left publish folder");
        rmSync(dest, { force: true });
        prune_empty_parents(dirname(dest), target_dir);
    }
    const copy_list = [...diff.add, ...diff.update];
    if (copy_list.length === 0) {
        return;
    }
    assert.ok(diff.real_private_root !== null, "private library root must exist to copy files");
    const root_prefix = `${diff.real_private_root}${sep}`;
    for (const rel of copy_list) {
        const source = diff.eligible.get(rel);
        assert.ok(source !== undefined, `missing private library source for ${rel}`);
        assert.ok(code_path_hidden(rel, []) === null, `hidden path reached copy: ${rel}`);
        const real_source = realpathSync(source);
        assert.ok(real_source.startsWith(root_prefix), `symlink escaped private library: ${rel}`);
        assert.ok(lstatSync(real_source).isFile(), `non-file reached copy: ${rel}`);
        const dest = join(target_dir, rel);
        assert.ok(dest.startsWith(`${target_dir}${sep}`), "copy target left publish folder");
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(real_source, dest);
    }
}

function extract_pr_url(stdout: string): string {
    try {
        return pr_url_from_output(stdout);
    } catch {
        const line = stdout
            .split("\n")
            .map((entry) => entry.trim())
            .find((entry) => entry.startsWith("https://"));
        if (line !== undefined) {
            return line;
        }
        throw new PublishRefusal(
            `Pull request command returned no URL: ${first_line(stdout) || "(empty output)"}.`,
            409,
        );
    }
}

async function cleanup_worktree(
    git: GitRunner,
    repo_root: string,
    temp_base: string,
    temp_wt: string,
    branch: string,
    worktree_added: boolean,
    branch_created: boolean,
    log: (line: string) => void,
): Promise<void> {
    if (worktree_added) {
        try {
            await git(repo_root, ["worktree", "remove", "--force", temp_wt]);
        } catch (error) {
            log(`library publish: failed to remove temporary worktree: ${first_line(error)}`);
        }
    }
    rmSync(temp_base, { recursive: true, force: true });
    if (branch_created) {
        try {
            await git(repo_root, ["branch", "-D", branch]);
        } catch (error) {
            const detail = first_line(error);
            log(`library publish: failed to delete temporary branch ${branch}: ${detail}`);
        }
    }
}

async function run_worktree_publish(
    deps: LibraryPublishDeps,
    git: GitRunner,
    target: PublishTarget,
    diff: ComputedDiff,
    full_name: string,
): Promise<LibraryPublishResponse> {
    const branch = format_branch((deps.now ?? (() => new Date()))());
    assert.notEqual(branch, target.base, "publish branch must differ from base branch");
    const temp_base = mkdtempSync(join(tmpdir(), "spinner-publish-"));
    const temp_wt = join(temp_base, "worktree");
    const body_file = join(temp_base, "pr-body.md");
    let worktree_added = false;
    let branch_created = false;
    try {
        await git(target.repo_root, [
            "worktree", "add", "-b", branch, temp_wt, `origin/${target.base}`,
        ]);
        worktree_added = true;
        branch_created = true;
        apply_changes(temp_wt, target, diff);
        await git(temp_wt, ["add", "-A", "--", target.folder]);
        const status = await git(temp_wt, ["status", "--porcelain", "--", target.folder]);
        if (status.trim() === "") {
            return {
                unchanged: true, repo: target.repo, base: target.base, path: target.folder,
            };
        }
        const title = `Update ${target.folder} documentation`;
        await git(temp_wt, ["commit", "--quiet", "-m", title]);
        await github_write(deps.writer, diff.write_repos, full_name, {
            kind: "git_push",
            cwd: temp_wt,
            args: ["push", "--set-upstream", "origin", branch],
        });
        const body = build_pr_body(target.folder, diff.add, diff.update, diff.remove);
        writeFileSync(body_file, body);
        const stdout = await github_write(deps.writer, diff.write_repos, full_name, {
            kind: "gh",
            args: [
                "pr", "create", "--repo", full_name, "--base", target.base,
                "--head", branch, "--title", title, "--body-file", body_file,
            ],
        });
        return {
            unchanged: false,
            repo: target.repo,
            base: target.base,
            path: target.folder,
            branch,
            url: extract_pr_url(stdout),
            added: diff.add.length,
            updated: diff.update.length,
            removed: diff.remove.length,
        };
    } catch (error) {
        if (error instanceof CodeRefusal || error instanceof assert.AssertionError) {
            throw error;
        }
        throw new PublishRefusal(
            `Could not publish library to ${target.repo}: ${first_line(error)}.`,
            409,
        );
    } finally {
        await cleanup_worktree(
            git, target.repo_root, temp_base, temp_wt, branch,
            worktree_added, branch_created, deps.log,
        );
    }
}

/**
 * `POST /projects/:name/library/publish`: copies the private library into a temporary
 * worktree, commits with a tool-neutral message, pushes a fresh branch, and opens one PR.
 */
export async function publish_library(
    deps: LibraryPublishDeps,
    project_name: string,
    input: LibraryPublishRequest,
): Promise<LibraryPublishResponse> {
    if (deps.publishing.has(project_name)) {
        throw new PublishRefusal(
            `A publish for ${project_name} is already running; wait for it to finish.`,
            409,
        );
    }
    const target = resolve_publish_target(deps, project_name, input);
    // Acquire the per-project lock synchronously before the first await.
    deps.publishing.add(project_name);
    try {
        const git = git_within_limit(deps.writer.git);
        const diff = await compute_diff(deps, git, target);
        if (diff.blockers.length > 0) {
            throw new PublishRefusal(diff.blockers.join(" "), 409, diff.blockers);
        }
        if (diff.add.length + diff.update.length + diff.remove.length === 0) {
            return { unchanged: true, repo: target.repo, base: target.base, path: target.folder };
        }
        assert.ok(diff.full_name !== null, "full_name must be present when blockers are empty");
        return await run_worktree_publish(deps, git, target, diff, diff.full_name);
    } finally {
        deps.publishing.delete(project_name);
    }
}

// `POST /sessions/:dir/repos/:repo/update`: fetch `origin/<base>` and bring one worktree of
// one session up to date with it. Branches already pushed to `origin` merge the base (so
// Spinner never force-pushes); branches never pushed rebase onto it. Conflicts abort back to
// the exact pre-update HEAD and status and answer 409 with the conflicting files.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Hono } from "hono";
import {
    LEAD_NAME,
    UPDATE_CONFLICTS_MAX,
    type ErrorResponse,
    type RepoSync,
    type RepoUpdateConflict,
    type RepoUpdateResponse,
    type SessionSummary,
    type SessionView,
} from "@spinner/protocol";
import type { AgentManager } from "../agents/manager.js";
import type { SpinnerHome } from "../home.js";
import type { JobRunner } from "../jobs/jobs.js";
import { mid_turn_blockers } from "../projects-rename.js";
import { find_session, read_session } from "../store/session-store.js";
import { git_within_limit, type GitRunner } from "./github-write.js";
import { repo_base } from "./pr.js";
import {
    ahead_behind,
    behind_base,
    clone_of_worktree,
    commits_on_base,
    current_branch,
    dirty_count,
    fetch_key,
    library_behind_base,
    library_folder_for_repo,
    remote_ref,
    write_sync,
    type BaseFetchState,
} from "./sync.js";

export type UpdateStrategy = "merge" | "rebase";

/** Maximum character length of the one-line notice queued for the lead's next prompt. */
export const UPDATE_NOTICE_CHARS_MAX = 120;

/**
 * Chooses how `update` integrates `origin/<base>` into a session branch. Kept in one
 * function because a pushed branch merges today so Spinner never force-pushes, while a
 * never-pushed branch rebases.
 */
export function choose_update_strategy(has_upstream: boolean): UpdateStrategy {
    return has_upstream ? "merge" : "rebase";
}

/**
 * One-line notice queued for the lead's next prompt after a clean update (at most
 * `UPDATE_NOTICE_CHARS_MAX` characters). Starts with `Spinner: ` so the chat renders it as
 * a Spinner notice rather than the operator's words.
 */
export function update_lead_notice(
    base: string,
    repo: string,
    kind: UpdateStrategy,
    commits: number,
    library_changed: number,
): string {
    const noun = commits === 1 ? "commit" : "commits";
    const action = kind === "merge"
        ? `${base} was merged into ${repo} (${commits} ${noun})`
        : `${repo} was rebased onto ${base} (${commits} ${noun})`;
    const suffix = library_changed > 0 ? "; its library documents changed." : ".";
    const full = `Spinner: ${action}${suffix}`;
    if (full.length <= UPDATE_NOTICE_CHARS_MAX) {
        return full;
    }
    const compact = `Spinner: ${action}${library_changed > 0 ? "; library changed." : "."}`;
    if (compact.length <= UPDATE_NOTICE_CHARS_MAX) {
        return compact;
    }
    return `${compact.slice(0, UPDATE_NOTICE_CHARS_MAX - 1)}…`;
}

/** A refusal from `update_session_repo` (404 or 409); conflicts carry the file list. */
export class RepoUpdateRefusal extends Error {
    constructor(
        message: string,
        readonly status: 404 | 409 | 500 = 409,
        readonly conflict?: RepoUpdateConflict,
    ) {
        super(message);
    }
}

export interface RepoUpdateDeps {
    home: SpinnerHome;
    cwd: string;
    git: GitRunner;
    agents: AgentManager;
    jobs: JobRunner;
    /** Sessions currently running an update; checked synchronously before any `await`. */
    updating: Set<string>;
    /** Shared with the worktree syncer so a manual fetch resets its 5-minute schedule. */
    base_fetch: BaseFetchState;
    view: (summary: SessionSummary) => SessionView;
    refresh: (dir: string) => Promise<void>;
    now: () => Date;
    log: (line: string) => void;
}

/**
 * Fetches `origin/<base>` and merges or rebases it into `repo`'s worktree for session `dir`.
 * Synchronous pre-checks acquire a per-session hold before the first `await` so no second
 * update, daemon job, or agent turn can start on the session while git runs.
 */
export async function update_session_repo(
    deps: RepoUpdateDeps,
    dir: string,
    repo: string,
): Promise<RepoUpdateResponse> {
    const summary = find_session(deps.home, dir);
    if (summary === null) {
        throw new RepoUpdateRefusal(`no session ${dir}`, 404);
    }
    const entry = summary.session.repos[repo];
    if (entry?.worktree === undefined) {
        throw new RepoUpdateRefusal(`${dir} has no worktree for repo ${repo}`, 404);
    }
    const worktree = join(summary.path, entry.worktree);
    if (!existsSync(worktree)) {
        throw new RepoUpdateRefusal(`worktree for ${repo} does not exist`, 404);
    }

    assert_session_idle(deps, summary);

    // Acquire holds synchronously before the first `await`.
    deps.updating.add(summary.dir);
    const release_jobs = deps.jobs.hold_session(summary.dir, "update");
    try {
        return await run_update(deps, summary, repo, worktree);
    } finally {
        release_jobs();
        deps.updating.delete(summary.dir);
    }
}

/** Synchronous guard: refuses when an update, an agent turn, or a job runs on the session. */
function assert_session_idle(deps: RepoUpdateDeps, summary: SessionSummary): void {
    if (deps.updating.has(summary.dir)) {
        throw new RepoUpdateRefusal(
            `An update is already running for "${summary.session.title}"; wait for it to end.`,
            409,
        );
    }
    const [first_blocker] = mid_turn_blockers(deps.agents, summary);
    if (first_blocker !== undefined) {
        throw new RepoUpdateRefusal(first_blocker, 409);
    }
    const running = deps.jobs.recent().find(
        (job) => job.state === "running" && job.session === summary.dir,
    );
    if (running !== undefined) {
        const what = running.plugin === undefined
            ? `The job ${running.action} (${running.id})`
            : `The job "${running.plugin.title}" (${running.id})`;
        throw new RepoUpdateRefusal(
            `${what} runs for "${summary.session.title}"; wait for it to end.`,
            409,
        );
    }
}

async function run_update(
    deps: RepoUpdateDeps,
    summary: SessionSummary,
    repo: string,
    worktree: string,
): Promise<RepoUpdateResponse> {
    const git = deps.git;
    if (await git_op_in_progress(git, worktree)) {
        throw new RepoUpdateRefusal(
            `The worktree of ${repo} already has a merge or rebase in progress; finish or ` +
            "abort it first.",
            409,
        );
    }
    const dirty = await dirty_count(git, worktree);
    if (dirty > 0) {
        const noun = dirty === 1 ? "file has" : "files have";
        throw new RepoUpdateRefusal(
            `The worktree of ${repo} has uncommitted changes (${dirty} tracked ${noun} ` +
            "changes); commit or discard them before updating.",
            409,
        );
    }
    const branch = await current_branch(git, worktree);
    if (branch === null) {
        throw new RepoUpdateRefusal(
            `The worktree of ${repo} is on a detached HEAD; check out a branch before updating.`,
            409,
        );
    }
    const base = repo_base(summary, repo);
    const head_before = (await git(worktree, ["rev-parse", "HEAD"])).trim();
    const status_before = await git(worktree, ["status", "--porcelain=v2"]);

    const fetched_at = await fetch_base_now(deps, worktree, repo, base);
    const behind = (await behind_base(git, worktree, base)) ?? 0;
    const lib = library_folder_for_repo(deps.home, deps.cwd, summary, repo);
    const library_changed = behind === 0 || lib === null
        ? 0
        : await library_behind_base(git, worktree, base, lib.path, lib.seed_files);

    if (behind === 0) {
        const updated_view = await persist_after_update(
            deps, summary, repo, worktree, base, fetched_at,
        );
        return {
            session: updated_view, repo, base, kind: "up_to_date", commits: 0, library_changed: 0,
        };
    }

    const strategy = await detect_strategy(git, summary, repo, worktree, branch);
    await apply_update(git, worktree, repo, base, strategy, head_before, status_before);

    const updated_view = await persist_after_update(
        deps, summary, repo, worktree, base, fetched_at,
    );
    queue_lead_notice(deps, summary, base, repo, strategy, behind, library_changed);
    deps.log(`update ${summary.dir} ${repo}: ${strategy}d ${behind} commit(s) from ${base}`);
    return {
        session: updated_view, repo, base, kind: strategy, commits: behind, library_changed,
    };
}

async function fetch_base_now(
    deps: RepoUpdateDeps,
    worktree: string,
    repo: string,
    base: string,
): Promise<string> {
    const { common_dir, clone_dir } = await clone_of_worktree(deps.git, worktree);
    try {
        await deps.git(clone_dir, ["fetch", "--quiet", "origin", base]);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new RepoUpdateRefusal(
            `Could not fetch ${base} for ${repo}: ${first_line(message)}.`,
            409,
        );
    }
    const ref = await remote_ref(deps.git, worktree, base);
    if (ref === null) {
        throw new RepoUpdateRefusal(
            `Remote branch origin/${base} was not found for ${repo}.`,
            409,
        );
    }
    const now = deps.now();
    const iso = now.toISOString();
    deps.base_fetch.record_fetched(fetch_key(common_dir, base), iso, now.getTime());
    return iso;
}

async function detect_strategy(
    git: GitRunner,
    summary: SessionSummary,
    repo: string,
    worktree: string,
    branch: string,
): Promise<UpdateStrategy> {
    let remote = await remote_ref(git, worktree, branch);
    if (remote === null && summary.session.repos[repo]?.pr != null) {
        try {
            await git(worktree, ["fetch", "--quiet", "origin", branch]);
            remote = await remote_ref(git, worktree, branch);
        } catch {
            remote = null;
        }
    }
    return choose_update_strategy(remote !== null);
}

async function apply_update(
    git: GitRunner,
    worktree: string,
    repo: string,
    base: string,
    strategy: UpdateStrategy,
    head_before: string,
    status_before: string,
): Promise<void> {
    const args = strategy === "merge"
        ? ["merge", "--no-edit", `origin/${base}`]
        : ["rebase", `origin/${base}`];
    try {
        await git(worktree, args);
        return;
    } catch (error) {
        const conflicts = await unmerged_paths(git, worktree);
        await abort_if_in_progress(git, worktree, strategy);
        const head_after = (await git(worktree, ["rev-parse", "HEAD"])).trim();
        const status_after = await git(worktree, ["status", "--porcelain=v2"]);
        if (head_after !== head_before || status_after !== status_before) {
            throw new RepoUpdateRefusal(
                `Aborting the ${strategy} of ${base} into ${repo} did not restore the ` +
                "worktree; inspect the worktree before trying again.",
                500,
            );
        }
        if (conflicts.length > 0) {
            const named = conflicts.slice(0, UPDATE_CONFLICTS_MAX);
            const sentence = conflict_sentence(strategy, base, repo, named, conflicts.length);
            const payload: RepoUpdateConflict = {
                error: sentence,
                conflicts: named,
                conflicts_total: conflicts.length,
                base,
                kind: strategy,
            };
            throw new RepoUpdateRefusal(sentence, 409, payload);
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new RepoUpdateRefusal(
            `Could not update ${repo} from ${base}: ${first_line(message)}.`,
            409,
        );
    }
}

async function persist_after_update(
    deps: RepoUpdateDeps,
    summary: SessionSummary,
    repo: string,
    worktree: string,
    base: string,
    fetched_at: string,
): Promise<SessionView> {
    const git = deps.git;
    const dirty = await dirty_count(git, worktree);
    const branch = await current_branch(git, worktree);
    const remote = branch === null ? null : await remote_ref(git, worktree, branch);
    const counts = remote === null
        ? { ahead: 0, behind: 0 }
        : await ahead_behind(git, worktree, remote);
    const commits = await commits_on_base(git, worktree, base);
    const prev = summary.session.repos[repo]?.sync;
    const next: RepoSync = {
        dirty,
        ahead: counts.ahead,
        behind: counts.behind,
        upstream: remote !== null,
        commits,
        error: null,
        base,
        base_behind: 0,
        library_behind: 0,
        base_fetched: fetched_at,
    };
    if (prev?.pushed !== undefined) {
        next.pushed = prev.pushed;
    }
    write_sync(deps.home, summary.dir, { [repo]: next });
    await deps.refresh(summary.dir);
    const fresh = read_session(deps.home, summary.dir);
    assert.ok(fresh.ok, `session ${summary.dir} must read back after update`);
    return deps.view(fresh.summary);
}

function queue_lead_notice(
    deps: RepoUpdateDeps,
    summary: SessionSummary,
    base: string,
    repo: string,
    kind: UpdateStrategy,
    commits: number,
    library_changed: number,
): void {
    const has_lead = summary.session.agents[LEAD_NAME] !== undefined
        || deps.agents.has(summary.dir, LEAD_NAME);
    if (!has_lead) {
        return;
    }
    const line = update_lead_notice(base, repo, kind, commits, library_changed);
    deps.agents.queue_for_next_prompt(summary.dir, LEAD_NAME, line);
}

async function git_dir_of(git: GitRunner, worktree: string): Promise<string> {
    const raw = (await git(worktree, ["rev-parse", "--git-dir"])).trim();
    return resolve(worktree, raw);
}

async function git_op_in_progress(git: GitRunner, worktree: string): Promise<boolean> {
    const dir = await git_dir_of(git, worktree);
    return (
        existsSync(join(dir, "MERGE_HEAD")) ||
        existsSync(join(dir, "REBASE_HEAD")) ||
        existsSync(join(dir, "rebase-merge")) ||
        existsSync(join(dir, "rebase-apply"))
    );
}

async function abort_if_in_progress(
    git: GitRunner,
    worktree: string,
    strategy: UpdateStrategy,
): Promise<void> {
    const dir = await git_dir_of(git, worktree);
    if (strategy === "merge" && existsSync(join(dir, "MERGE_HEAD"))) {
        await git(worktree, ["merge", "--abort"]);
    } else if (
        strategy === "rebase" &&
        (existsSync(join(dir, "rebase-merge")) ||
            existsSync(join(dir, "rebase-apply")) ||
            existsSync(join(dir, "REBASE_HEAD")))
    ) {
        await git(worktree, ["rebase", "--abort"]);
    }
}

async function unmerged_paths(git: GitRunner, worktree: string): Promise<string[]> {
    try {
        const out = await git(worktree, [
            "-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=U",
        ]);
        const seen = new Set<string>();
        for (const raw of out.split("\n")) {
            const path = raw.trim();
            if (path.length > 0) {
                seen.add(path);
            }
        }
        return [...seen].sort();
    } catch {
        return [];
    }
}

function conflict_sentence(
    kind: UpdateStrategy,
    base: string,
    repo: string,
    named: readonly string[],
    total: number,
): string {
    const verb = kind === "merge" ? "Merging" : "Rebasing";
    const prep = kind === "merge" ? "into" : "onto";
    const subject = kind === "merge" ? `${base} ${prep} ${repo}` : `${repo} ${prep} ${base}`;
    const rest = total > named.length
        ? ` and ${total - named.length} more (${total} files)`
        : "";
    return `${verb} ${subject} conflicted in ${named.join(", ")}${rest}. Nothing was changed.`;
}

function first_line(text: string): string {
    return text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? text;
}

/** Mounts `POST /sessions/:dir/repos/:repo/update` on the daemon Hono app. */
export function mount_repo_update_routes(app: Hono, given: RepoUpdateDeps): void {
    // Every git command of an update has the limit: the fetch can hang on a remote.
    const deps: RepoUpdateDeps = { ...given, git: git_within_limit(given.git) };
    app.post("/sessions/:dir/repos/:repo/update", async (c) => {
        const dir = c.req.param("dir");
        const repo = c.req.param("repo");
        try {
            const body = await update_session_repo(deps, dir, repo);
            return c.json(body);
        } catch (error) {
            if (error instanceof RepoUpdateRefusal) {
                if (error.conflict !== undefined) {
                    return c.json(error.conflict, 409);
                }
                const body: ErrorResponse = { error: error.message };
                return c.json(body, error.status);
            }
            throw error;
        }
    });
}

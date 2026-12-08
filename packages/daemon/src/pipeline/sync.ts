// Worktree sync (dogfooding, 2026-11-09): once a session's branch exists on the remote, the
// local worktree must never hold work the remote lacks. Every `SYNC_SECONDS_DEFAULT` the
// daemon reads each worktree's state (uncommitted changes, commits ahead of and behind the
// upstream, commits and project-library documents behind `origin/<base>`) into
// `session.repos.<key>.sync`, and pushes the commits ahead with a plain `git push` (never a
// force). A scheduled base fetch runs at most once per `BASE_FETCH_MINUTES` per repo clone
// that a live session has a worktree of. Agents stay unable to push themselves; the daemon
// does it.
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
    code_path_hidden,
    type RepoSync,
    type Session,
    type SessionSummary,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { project_library_place } from "../library/project-library.js";
import { list_sessions, read_session, write_session } from "../store/session-store.js";
import { session_spec_or_null } from "../views/session-view.js";
import { git_within_limit, type GitRunner } from "./github-write.js";
import { repo_base } from "./pr.js";

/** Seconds between two sync rounds. A round is a few local git calls per worktree. */
export const SYNC_SECONDS_DEFAULT = 15;

/** Minutes between scheduled `git fetch origin <base>` calls per repo clone. */
export const BASE_FETCH_MINUTES = 5;
export const BASE_FETCH_MS_DEFAULT = BASE_FETCH_MINUTES * 60_000;

/**
 * Test-only override for the base-fetch interval in ms, for proofs with local bare remotes.
 * Read from the daemon's environment and from nowhere else: not a user setting.
 */
export const BASE_FETCH_MS_ENV = "SPINNER_TEST_BASE_FETCH_MS";

/** Upper bound on worktrees one round looks at; past it the rest wait for the next round. */
const WORKTREES_PER_ROUND_MAX = 200;

/** Upper bound on distinct repo clones one round fetches the base of. */
const BASE_FETCH_REPOS_MAX = 50;

/** Base-fetch interval from the environment, or undefined when unset or not a positive int. */
export function base_fetch_ms_of(env: NodeJS.ProcessEnv): number | undefined {
    const value = Number(env[BASE_FETCH_MS_ENV] ?? "");
    return Number.isInteger(value) && value > 0 ? value : undefined;
}

export interface FetchTarget {
    key: string;
    clone_dir: string;
    base: string;
}

interface FetchEntry {
    last_attempt_ms: number;
    last_fetched: string | undefined;
    failed_logged: boolean;
}

/**
 * Remembers when each repo clone's base was last attempted and fetched, and whether a fetch
 * failure has already been logged so an offline or remoteless repo writes one log line until
 * it works again.
 */
export class BaseFetchState {
    private readonly entries = new Map<string, FetchEntry>();

    last_fetched(key: string): string | undefined {
        return this.entries.get(key)?.last_fetched;
    }

    /** Records a fetch that ran outside the scheduled loop (for example in `update`). */
    record_fetched(key: string, iso: string, now_ms: number): void {
        this.entries.set(key, {
            last_attempt_ms: now_ms,
            last_fetched: iso,
            failed_logged: false,
        });
    }

    /** Fetches every due target, bounded by `BASE_FETCH_REPOS_MAX` per round. */
    async fetch_due(
        targets: readonly FetchTarget[],
        git: GitRunner,
        now: Date,
        interval_ms: number,
        log: (line: string) => void,
    ): Promise<number> {
        const active = new Set(targets.map((target) => target.key));
        for (const key of this.entries.keys()) {
            if (!active.has(key)) {
                this.entries.delete(key);
            }
        }
        const now_ms = now.getTime();
        let fetched = 0;
        for (const target of targets) {
            if (fetched >= BASE_FETCH_REPOS_MAX) {
                break;
            }
            const prev = this.entries.get(target.key);
            if (prev !== undefined && now_ms - prev.last_attempt_ms < interval_ms) {
                continue;
            }
            fetched += 1;
            const entry: FetchEntry = prev ?? {
                last_attempt_ms: now_ms,
                last_fetched: undefined,
                failed_logged: false,
            };
            entry.last_attempt_ms = now_ms;
            this.entries.set(target.key, entry);
            try {
                await git_within_limit(git)(
                    target.clone_dir, ["fetch", "--quiet", "origin", target.base],
                );
                entry.last_fetched = now.toISOString();
                entry.failed_logged = false;
            } catch (error) {
                if (!entry.failed_logged) {
                    entry.failed_logged = true;
                    const detail = error instanceof Error ? error.message : String(error);
                    log(`sync fetch ${target.clone_dir} (${target.base}): ${first_line(detail)}`);
                }
            }
        }
        return fetched;
    }
}

export interface SyncOptions {
    git: GitRunner;
    /** Pushes commits ahead when the branch has an upstream. False in a read-only daemon. */
    push: boolean;
    cwd?: string;
    now?: () => Date;
    log?: (line: string) => void;
    /** Shared across rounds by `start_syncer`; a one-shot call creates a fresh state. */
    base_fetch?: BaseFetchState;
    /** Milliseconds between scheduled fetches per repo clone; defaults to 5 minutes. */
    base_fetch_ms?: number;
    /** Sessions to skip this round (for example while `update` holds the worktree). */
    skip_session?: (dir: string) => boolean;
}

export interface SyncReport {
    /** Sessions whose `sync` facts changed and were written. */
    changed: string[];
    pushed: Array<{ dir: string; repo: string; commits: number }>;
    errors: Array<{ dir: string; repo: string; error: string }>;
}

interface WorktreeItem {
    entry: SessionSummary;
    repo: string;
    worktree: string;
    base: string;
    fetch_key: string;
}

/** One round over every session: scheduled base fetch, state of each worktree, push ahead. */
export async function sync_once(home: SpinnerHome, options: SyncOptions): Promise<SyncReport> {
    const report: SyncReport = { changed: [], pushed: [], errors: [] };
    const log = options.log ?? (() => {});
    const now = (options.now ?? (() => new Date()))();
    const cwd = options.cwd ?? process.cwd();
    const state = options.base_fetch ?? new BaseFetchState();
    const interval_ms = options.base_fetch_ms ?? BASE_FETCH_MS_DEFAULT;
    const listed = list_sessions(home);
    const { items, targets } = await collect_worktrees(listed.sessions, options);

    await state.fetch_due(targets, options.git, now, interval_ms, log);

    const by_session = new Map<string, Record<string, RepoSync>>();
    for (const item of items) {
        const spec = item.entry.session.repos[item.repo];
        if (spec === undefined) {
            continue;
        }
        const next = await sync_worktree(
            item.worktree, item.entry.session, item.repo, options, report, item.entry,
        );
        next.commits = await commits_on_base(options.git, item.worktree, item.base);
        next.base = item.base;
        const fetched_at = newest_iso(state.last_fetched(item.fetch_key), spec.sync?.base_fetched);
        await attach_base_facts(home, cwd, item, options.git, fetched_at, next);
        if (!same_sync(spec.sync, next)) {
            const updates = by_session.get(item.entry.dir) ?? {};
            updates[item.repo] = next;
            by_session.set(item.entry.dir, updates);
        }
    }
    for (const [dir, updates] of by_session) {
        if (options.skip_session?.(dir) === true) {
            continue;
        }
        if (Object.keys(updates).length > 0 && write_sync(home, dir, updates)) {
            report.changed.push(dir);
        }
    }
    return report;
}

async function collect_worktrees(
    sessions: readonly SessionSummary[],
    options: SyncOptions,
): Promise<{ items: WorktreeItem[]; targets: FetchTarget[] }> {
    const items: WorktreeItem[] = [];
    const target_map = new Map<string, FetchTarget>();
    for (const entry of sessions) {
        if (options.skip_session?.(entry.dir) === true) {
            continue;
        }
        for (const [repo, spec] of Object.entries(entry.session.repos)) {
            if (spec.worktree === undefined) {
                continue;
            }
            const worktree = join(entry.path, spec.worktree);
            if (!existsSync(worktree)) {
                continue;
            }
            if (items.length >= WORKTREES_PER_ROUND_MAX) {
                return { items, targets: [...target_map.values()] };
            }
            const base = repo_base(entry, repo);
            const { common_dir, clone_dir } = await clone_of_worktree(options.git, worktree);
            const key = fetch_key(common_dir, base);
            if (!target_map.has(key)) {
                target_map.set(key, { key, clone_dir, base });
            }
            items.push({ entry, repo, worktree, base, fetch_key: key });
        }
    }
    return { items, targets: [...target_map.values()] };
}

/**
 * Populates `base_behind`, `library_behind` and `base_fetched` when the repo's base has been
 * fetched at least once and `refs/remotes/origin/<base>` exists. A repo whose base could
 * never be fetched leaves all three undefined so the UI shows nothing.
 */
async function attach_base_facts(
    home: SpinnerHome,
    cwd: string,
    item: WorktreeItem,
    git: GitRunner,
    fetched_at: string | undefined,
    facts: RepoSync,
): Promise<void> {
    if (fetched_at === undefined) {
        return;
    }
    const behind = await behind_base(git, item.worktree, item.base);
    if (behind === null) {
        return;
    }
    facts.base_behind = behind;
    facts.base_fetched = fetched_at;
    if (behind === 0) {
        facts.library_behind = 0;
        return;
    }
    const lib = library_folder_for_repo(home, cwd, item.entry, item.repo);
    facts.library_behind = lib === null
        ? 0
        : await library_behind_base(git, item.worktree, item.base, lib.path, lib.seed_files);
}

/**
 * Stores the sync facts into the session as it is on disk now, not as the round listed it:
 * the git calls of a round take time, and a change may have been started meanwhile. False
 * when the session is gone.
 */
export function write_sync(
    home: SpinnerHome,
    dir: string,
    updates: Record<string, RepoSync>,
): boolean {
    const fresh = read_session(home, dir);
    if (!fresh.ok) {
        return false;
    }
    for (const [repo, facts] of Object.entries(updates)) {
        const entry = fresh.summary.session.repos[repo];
        if (entry !== undefined) {
            entry.sync = facts;
        }
    }
    write_session(fresh.summary);
    return true;
}

/** Resolves the shared git common directory and primary clone directory for a worktree. */
export async function clone_of_worktree(
    git: GitRunner,
    worktree: string,
): Promise<{ common_dir: string; clone_dir: string }> {
    try {
        const raw = (await git(worktree, ["rev-parse", "--git-common-dir"])).trim();
        const abs = resolve(worktree, raw);
        const common_dir = existsSync(abs) ? realpathSync(abs) : abs;
        const clone_dir = basename(common_dir) === ".git" ? dirname(common_dir) : worktree;
        return { common_dir, clone_dir };
    } catch {
        const canonical = existsSync(worktree) ? realpathSync(worktree) : worktree;
        return { common_dir: canonical, clone_dir: canonical };
    }
}

export function fetch_key(common_dir: string, base: string): string {
    return `${common_dir}\0${base}`;
}

/** Commits on `origin/<base>` that HEAD lacks, or null when `origin/<base>` is not known. */
export async function behind_base(
    git: GitRunner,
    worktree: string,
    base: string,
): Promise<number | null> {
    const ref = await remote_ref(git, worktree, base);
    if (ref === null) {
        return null;
    }
    try {
        const out = await git(worktree, ["rev-list", "--count", `HEAD..${ref}`]);
        const count = Number.parseInt(out.trim(), 10);
        return Number.isInteger(count) && count >= 0 ? count : 0;
    } catch {
        return null;
    }
}

/** Project library folder in `repo`, or null when the project has no library in `repo`. */
export function library_folder_for_repo(
    home: SpinnerHome,
    cwd: string,
    summary: SessionSummary,
    repo: string,
): { path: string; seed_files: readonly string[] } | null {
    const project = summary.session.project;
    if (project === undefined) {
        return null;
    }
    const spec = session_spec_or_null(summary);
    const place = project_library_place(home, cwd, project, spec);
    if (place === null || place.repo !== repo || place.path === "") {
        return null;
    }
    return { path: place.path, seed_files: spec?.repos[repo]?.seed_files ?? [] };
}

/**
 * Files under `library_path` that differ on `origin/<base>` since the merge base with HEAD.
 * Hidden and secret paths are excluded to match `list_library`.
 */
export async function library_behind_base(
    git: GitRunner,
    worktree: string,
    base: string,
    library_path: string,
    seed_files: readonly string[],
): Promise<number> {
    const ref = await remote_ref(git, worktree, base);
    if (ref === null) {
        return 0;
    }
    try {
        const out = await git(worktree, [
            "-c", "core.quotepath=false",
            "diff", "--name-only", `HEAD...${ref}`, "--", library_path,
        ]);
        let count = 0;
        for (const raw of out.split("\n")) {
            const path = raw.trim();
            if (path.length > 0 && code_path_hidden(path, seed_files) === null) {
                count += 1;
            }
        }
        return count;
    } catch {
        return 0;
    }
}

/** Commits on HEAD that the base lacks: `origin/<base>` when it is known here, else `<base>`. */
export async function commits_on_base(
    git: GitRunner,
    worktree: string,
    base: string,
): Promise<number> {
    const ref = (await remote_ref(git, worktree, base)) ?? base;
    try {
        const out = await git(worktree, ["rev-list", "--count", `${ref}..HEAD`]);
        const count = Number.parseInt(out.trim(), 10);
        return Number.isInteger(count) && count >= 0 ? count : 0;
    } catch {
        // No such base in this repository (a hand-written session): no count.
        return 0;
    }
}

/** The facts of one worktree, after the push it may need. Errors land in the facts. */
async function sync_worktree(
    worktree: string,
    session: Session,
    repo: string,
    options: SyncOptions,
    report: SyncReport,
    entry: SessionSummary,
): Promise<RepoSync> {
    const log = options.log ?? (() => {});
    const dirty = await dirty_count(options.git, worktree);
    // The remote branch of the same name is what `git push origin HEAD` writes to, so it is
    // what the worktree is compared with. The branch's configured upstream can be another
    // branch (a branch made from `origin/<other>` tracks that one): comparing with it showed
    // commits as unpushed for ever and pushed again every round.
    const branch = await current_branch(options.git, worktree);
    let remote = branch === null ? null : await remote_ref(options.git, worktree, branch);
    const pr = session.repos[repo]?.pr;
    // A worktree whose pull request exists but whose remote branch is not fetched yet (a
    // round's new worktree) gets it from the remote.
    if (remote === null && branch !== null && pr != null && options.push) {
        try {
            await options.git(worktree, ["fetch", "origin", branch]);
            remote = await remote_ref(options.git, worktree, branch);
        } catch {
            remote = null;
        }
    }
    const upstream = remote !== null;
    const facts: RepoSync = { dirty, ahead: 0, behind: 0, upstream, error: null };
    if (remote === null || branch === null) {
        return facts;
    }
    const counts = await ahead_behind(options.git, worktree, remote);
    facts.ahead = counts.ahead;
    facts.behind = counts.behind;
    if (facts.ahead === 0 || !options.push) {
        return facts;
    }
    try {
        await options.git(worktree, ["push", "origin", "HEAD"]);
        log(`sync ${entry.dir} ${repo}: pushed ${facts.ahead} commit(s)`);
        report.pushed.push({ dir: entry.dir, repo, commits: facts.ahead });
        facts.ahead = 0;
        facts.pushed = (options.now ?? (() => new Date()))().toISOString();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        facts.error = first_line(message);
        report.errors.push({ dir: entry.dir, repo, error: facts.error });
        log(`sync ${entry.dir} ${repo}: push failed: ${facts.error}`);
        // The remote moved: fetch it, so `behind` says by how much. A round fetches only
        // here, not every 15 s for every worktree.
        try {
            await options.git(worktree, ["fetch", "origin", branch]);
            const fresh = await ahead_behind(options.git, worktree, remote);
            facts.ahead = fresh.ahead;
            facts.behind = fresh.behind;
        } catch {
            // Offline: the counts from before the push stand.
        }
    }
    return facts;
}

/** Tracked files with changes, staged or not. Untracked files do not count: installs. */
export async function dirty_count(git: GitRunner, worktree: string): Promise<number> {
    const out = await git(worktree, ["status", "--porcelain", "--untracked-files=no"]);
    return out.split("\n").filter((line) => line.trim().length > 0).length;
}

/** The checked-out branch; null on a detached HEAD. */
export async function current_branch(git: GitRunner, worktree: string): Promise<string | null> {
    const name = (await git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    return name.length === 0 || name === "HEAD" ? null : name;
}

/** `refs/remotes/origin/<branch>` when the remote branch is known here, else null. */
export async function remote_ref(
    git: GitRunner,
    worktree: string,
    branch: string,
): Promise<string | null> {
    const ref = `refs/remotes/origin/${branch}`;
    try {
        await git(worktree, ["rev-parse", "--verify", "--quiet", ref]);
        return ref;
    } catch {
        return null;
    }
}

/** `git rev-list --left-right --count <remote>...HEAD` prints `<behind>\t<ahead>`. */
export async function ahead_behind(
    git: GitRunner,
    worktree: string,
    remote: string,
): Promise<{ ahead: number; behind: number }> {
    const out = await git(worktree, ["rev-list", "--left-right", "--count", `${remote}...HEAD`]);
    const [behind_text, ahead_text] = out.trim().split(/\s+/);
    const behind = Number.parseInt(behind_text ?? "0", 10);
    const ahead = Number.parseInt(ahead_text ?? "0", 10);
    assert.ok(Number.isInteger(behind) && behind >= 0, `rev-list behind: ${out}`);
    assert.ok(Number.isInteger(ahead) && ahead >= 0, `rev-list ahead: ${out}`);
    return { ahead, behind };
}

/** Equal facts apart from the push stamp, so a round that changes nothing writes nothing. */
export function same_sync(a: RepoSync | undefined, b: RepoSync): boolean {
    if (a === undefined) {
        return false;
    }
    return (
        a.dirty === b.dirty &&
        a.ahead === b.ahead &&
        a.behind === b.behind &&
        a.upstream === b.upstream &&
        (a.commits ?? 0) === (b.commits ?? 0) &&
        (a.error ?? null) === (b.error ?? null) &&
        (b.pushed === undefined || a.pushed === b.pushed) &&
        (a.base ?? null) === (b.base ?? null) &&
        (a.base_behind ?? null) === (b.base_behind ?? null) &&
        (a.library_behind ?? null) === (b.library_behind ?? null) &&
        (a.base_fetched ?? null) === (b.base_fetched ?? null)
    );
}

function newest_iso(a: string | undefined, b: string | undefined): string | undefined {
    if (a === undefined) {
        return b;
    }
    if (b === undefined) {
        return a;
    }
    return a >= b ? a : b;
}

function first_line(text: string): string {
    return text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? text;
}

export interface Syncer {
    round(): Promise<SyncReport>;
    stop(): void;
}

/** Rounds every `interval_ms`, one at a time; `round()` runs one now. */
export function start_syncer(
    home: SpinnerHome,
    options: SyncOptions,
    interval_ms: number,
    on_round: (report: SyncReport) => void,
): Syncer {
    assert.ok(interval_ms >= 1000, "sync interval must be at least one second");
    const base_fetch = options.base_fetch ?? new BaseFetchState();
    const round_options: SyncOptions = { ...options, base_fetch };
    let stopped = false;
    let timer: NodeJS.Timeout | null = null;
    let chain: Promise<unknown> = Promise.resolve();
    const run = (): Promise<SyncReport> => {
        const next = chain.then(() => sync_once(home, round_options));
        chain = next.catch(() => undefined);
        return next;
    };
    const round = async (): Promise<void> => {
        try {
            const report = await run();
            if (!stopped) {
                on_round(report);
            }
        } catch (error) {
            (options.log ?? (() => {}))(`sync: ${error instanceof Error ? error.message : error}`);
        }
        if (!stopped) {
            timer = setTimeout(() => void round(), interval_ms);
        }
    };
    void round();
    return {
        round: run,
        stop: () => {
            stopped = true;
            if (timer !== null) {
                clearTimeout(timer);
            }
        },
    };
}

// Where a plan reads the project's infrastructure file from. A protected environment is
// planned from the repo's base branch as the remote has it now: the plugin fetches that one
// branch first, and reads the file with `git show` at the remote's commit: never a
// session's uncommitted or unmerged work, and never a commit that only this machine has.
// An unprotected environment is planned from the base branch as this machine has it, or,
// when a session's agent asks, from that session's worktree as the file is on disk; it
// fetches nothing. The plan records which.
import { execFile } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import type { PluginSpecRepo } from "@spinner/protocol";
import { child_env } from "./cli.js";
import { TEMPLATE_BYTES_MAX } from "./template.js";

/** One `git` command may take this long; all but the fetch read a local repository. */
const GIT_MS = 20_000;
/** The fetch of one branch may take this long; past it the plan is refused. */
const FETCH_MS_DEFAULT = 30_000;
const FETCH_MS_MIN = 100;
const FETCH_MS_MAX = 120_000;
/** The variable that sets it: for the tests and the proof, which use a remote that hangs. */
export const FETCH_ENV = "SPINNER_AWS_FETCH_MS";
/**
 * What `git` is handed besides the variables of `aws`: the agent that holds the
 * operator's SSH key, without which a fetch over SSH cannot sign in.
 */
export const GIT_ENV: readonly string[] = ["SSH_AUTH_SOCK"];
/** The remote a protected plan reads: the one a clone has. */
const REMOTE = "origin";
/** Bytes of output kept from one call: a template, and room to say it is too large. */
const OUTPUT_BYTES_MAX = 4 * TEMPLATE_BYTES_MAX;

interface GitResult {
    ok: boolean;
    stdout: string;
    stderr: string;
    /** True when the command was stopped at its time bound. */
    timed_out: boolean;
}

export type RunGit = (
    dir: string,
    args: readonly string[],
    timeout_ms?: number,
) => Promise<GitResult>;

/** The bound of a fetch as the environment states it, within its limits. */
export function fetch_ms(env: Readonly<Record<string, string>>): number {
    const stated = Number.parseInt(env[FETCH_ENV] ?? "", 10);
    return Number.isFinite(stated)
        ? Math.min(FETCH_MS_MAX, Math.max(FETCH_MS_MIN, stated))
        : FETCH_MS_DEFAULT;
}

/**
 * `git -C <dir>` with the given environment. It never throws: a failure is a result. Git
 * never asks for a credential here: with `GIT_TERMINAL_PROMPT=0` a remote that wants a
 * password fails, and the daemon has no terminal to ask on.
 */
export function git_runner(env: Readonly<Record<string, string>>): RunGit {
    const own = Object.fromEntries(GIT_ENV.flatMap((name) =>
        env[name] === undefined ? [] : [[name, env[name]]]));
    const child = { ...child_env(env), ...own, GIT_TERMINAL_PROMPT: "0" };
    return (dir, args, timeout_ms = GIT_MS) => new Promise((resolve) => {
        const options = { env: child, timeout: timeout_ms, maxBuffer: OUTPUT_BYTES_MAX };
        const started = execFile("git", ["-C", dir, ...args], options,
            (error, stdout, stderr) => {
                const timed_out = error !== null && error.killed === true;
                resolve({ ok: error === null, stdout, stderr, timed_out });
            });
        // A child of git (a remote helper, ssh) can outlive a git that was stopped and
        // hold its pipes open; the answer does not wait for it.
        started.once("exit", (_code, signal) => {
            if (signal !== null) {
                resolve({ ok: false, stdout: "", stderr: "", timed_out: true });
            }
        });
    });
}

/** How the fetch of a repo's base branch ended: where the remote is, or why it failed. */
export type BaseFetch =
    | { ok: true; commit: string; time: string }
    | { ok: false; why: string };

/** The line of git's own words that says why: the first `fatal:` or `error:`, else the last. */
function git_reason(stderr: string): string {
    const lines = stderr.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines.at(-1) ?? "no reason given";
}

/**
 * Fetches the repo's base branch from its remote into the remote-tracking ref, and
 * nothing else: no tag, no submodule, and no change to the working tree, the index or a
 * local branch. Bounded by `timeout_ms`. A protected plan needs it: "on the remote" is
 * then what the remote has now, not what the last fetch of the checkout saw. `log` gets
 * the command before it runs, for the job's log.
 */
export async function fetch_base(
    git: RunGit,
    repo: PluginSpecRepo,
    timeout_ms: number,
    log: (line: string) => void,
): Promise<BaseFetch> {
    const { base } = repo;
    const tracking = `refs/remotes/${REMOTE}/${base}`;
    const args = ["fetch", "--no-tags", "--no-recurse-submodules", REMOTE,
        `+refs/heads/${base}:${tracking}`];
    log(`git ${args.join(" ")}`);
    const needs = "A protected environment is planned only from what is on the remote now.";
    const url = await git(repo.path, ["remote", "get-url", REMOTE]);
    if (!url.ok) {
        return { ok: false, why: `The repo ${repo.key} has no remote ${REMOTE} at ` +
            `${repo.path}, so ${base} could not be fetched. ${needs}` };
    }
    const fetched = await git(repo.path, args, timeout_ms);
    if (!fetched.ok) {
        const reason = fetched.timed_out
            ? `no answer in ${Math.round(timeout_ms / 100) / 10} s`
            : git_reason(fetched.stderr);
        return { ok: false, why: `The fetch of ${base} of ${repo.key} from ` +
            `${REMOTE} failed (${reason}). ${needs} Check the network and the remote, then ` +
            "plan again." };
    }
    const tip = await git(repo.path, ["rev-parse", "--verify", "--quiet", `${tracking}^{commit}`]);
    return { ok: true, commit: tip.stdout.trim(), time: new Date().toISOString() };
}

/** A template as it was read, or the sentence that says why it was not. */
export type TemplateRead =
    | { ok: true; text: string; commit: string; source: "base" | "worktree" }
    | { ok: false; why: string };

function refused(why: string): TemplateRead {
    return { ok: false, why };
}

function short(commit: string): string {
    return commit.slice(0, 7);
}

/**
 * The template at the tip of the repo's base branch. `on_remote`: the local commit must be
 * reachable from `origin/<base>`, so a commit that was not pushed or not merged is refused,
 * and the file is read at the commit `origin/<base>` is at, as `fetch_base` left it.
 */
export async function read_from_base(
    git: RunGit,
    repo: PluginSpecRepo,
    path: string,
    on_remote: boolean,
): Promise<TemplateRead> {
    const { base } = repo;
    const local = await git(repo.path, ["rev-parse", "--verify", "--quiet",
        `refs/heads/${base}^{commit}`]);
    const remote = await git(repo.path, ["rev-parse", "--verify", "--quiet",
        `refs/remotes/origin/${base}^{commit}`]);
    const commit = (local.ok ? local.stdout : remote.stdout).trim();
    if (commit === "") {
        return refused(`The repo ${repo.key} has no branch ${base} at ${repo.path}.`);
    }
    if (on_remote) {
        if (!remote.ok) {
            return refused(`The repo ${repo.key} has no origin/${base}. A protected ` +
                "environment is planned only from a commit that is on the remote.");
        }
        const pushed = await git(repo.path, ["merge-base", "--is-ancestor", commit,
            `refs/remotes/origin/${base}`]);
        if (!pushed.ok) {
            return refused(`${base} of ${repo.key} is at ${short(commit)}, which is not on ` +
                `origin/${base}. A protected environment is planned only from a commit ` +
                "that is on the remote: push it, or merge the pull request, then plan again.");
        }
    }
    // The remote's commit holds the local one, and what was pushed since this machine's
    // branch last moved: that is what a protected plan reads.
    const read_at = on_remote ? remote.stdout.trim() : commit;
    const shown = await git(repo.path, ["show", `${read_at}:${path}`]);
    if (!shown.ok) {
        return refused(`${repo.key} has no ${path} on ${base} at ${short(read_at)}.`);
    }
    return { ok: true, text: shown.stdout, commit: read_at, source: "base" };
}

/**
 * The template as it is on disk in a session's worktree: committed or not. The commit is
 * the worktree's HEAD, which the plan records beside the hash of what was read.
 */
export async function read_from_worktree(
    git: RunGit,
    worktree: string,
    path: string,
): Promise<TemplateRead> {
    const file = join(worktree, path);
    let text: string;
    try {
        // A link out of the worktree is not the worktree's file.
        if (!realpathSync(file).startsWith(`${realpathSync(worktree)}${sep}`)) {
            return refused(`${path} is not a file inside the session's worktree.`);
        }
        if (statSync(file).size > OUTPUT_BYTES_MAX) {
            return refused(`${path} is too large to be a template.`);
        }
        text = readFileSync(file, "utf8");
    } catch {
        return refused(`The session's worktree has no ${path}.`);
    }
    const head = await git(worktree, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    return { ok: true, text, commit: head.stdout.trim(), source: "worktree" };
}

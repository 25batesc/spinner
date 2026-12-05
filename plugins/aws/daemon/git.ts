// Where a plan reads the project's infrastructure file from. A protected environment is
// planned from the repo's base branch at a commit that is on the remote, read with
// `git show`: never a session's uncommitted or unmerged work, and never a commit that only
// this machine has. An unprotected environment is planned from the base branch as this
// machine has it, or, when a session's agent asks, from that session's worktree as the
// file is on disk. The plan records which. Nothing here fetches: "on the remote" is what
// the last fetch of the checkout knows, which errs toward refusing.
import { execFile } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import type { PluginSpecRepo } from "@spinner/protocol";
import { child_env } from "./cli.js";
import { TEMPLATE_BYTES_MAX } from "./template.js";

/** One `git` command may take this long; these read a local repository. */
const GIT_MS = 20_000;
/** Bytes of output kept from one call: a template, and room to say it is too large. */
const OUTPUT_BYTES_MAX = 4 * TEMPLATE_BYTES_MAX;

interface GitResult {
    ok: boolean;
    stdout: string;
    stderr: string;
}

export type RunGit = (dir: string, args: readonly string[]) => Promise<GitResult>;

/** `git -C <dir>` with the given environment. It never throws: a failure is a result. */
export function git_runner(env: Readonly<Record<string, string>>): RunGit {
    return (dir, args) => new Promise((resolve) => {
        const options = { env: child_env(env), timeout: GIT_MS, maxBuffer: OUTPUT_BYTES_MAX };
        execFile("git", ["-C", dir, ...args], options, (error, stdout, stderr) => {
            resolve({ ok: error === null, stdout, stderr });
        });
    });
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
 * The template at the tip of the repo's base branch. `on_remote`: the commit must be
 * reachable from `origin/<base>`, so a commit that was not pushed or not merged is refused.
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
    const shown = await git(repo.path, ["show", `${commit}:${path}`]);
    if (!shown.ok) {
        return refused(`${repo.key} has no ${path} on ${base} at ${short(commit)}.`);
    }
    return { ok: true, text: shown.stdout, commit, source: "base" };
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

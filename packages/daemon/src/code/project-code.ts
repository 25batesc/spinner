// The project's main checkout for the project's page (the operator, 2026-12-07, asked
// whether he wants the project's main checkout on the project's page: "yes"). Each repo of
// a project's spec has a primary checkout on this machine; this file names it as a
// `CodeWorktree`, so the routes read it with the functions that read a session's worktree
// (`worktree-code.ts`): what git would commit, never a name that can hold a secret, never a
// `seed_files` entry (in a primary checkout those are the operator's real files), nothing
// under `.git`, and no way out of the checkout. It is the checkout as it is on disk, with
// the branch that happens to be checked out there. Nothing here writes.
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
    CODE_PROJECT_REPOS_MAX,
    type ProjectCodeRepo,
    type StackSpec,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { find_project, ProjectRefusal } from "../projects.js";
import { load_spec } from "../stack/spec.js";
import { checkout_head, CodeRefusal, type CodeWorktree } from "./worktree-code.js";

type Log = (line: string) => void;

/** The spec of the project `name`, or a 404. */
function project_spec(home: SpinnerHome, name: string, log: Log): StackSpec {
    try {
        return load_spec(find_project(home, name, log).path).spec;
    } catch (failure) {
        if (failure instanceof ProjectRefusal) {
            throw new CodeRefusal(failure.message, 404);
        }
        throw failure;
    }
}

function checkout_of(spec: StackSpec, repo: string): CodeWorktree | null {
    const repo_spec = spec.repos[repo];
    if (repo_spec === undefined || !existsSync(join(repo_spec.path, ".git"))) {
        return null;
    }
    return {
        repo,
        root: realpathSync(repo_spec.path),
        seed_files: repo_spec.seed_files ?? [],
        base: repo_spec.base ?? spec.base,
    };
}

/** The primary checkout of `repo`; a 404 for an unknown project or repo, or one not cloned. */
export function project_checkout(
    home: SpinnerHome,
    name: string,
    repo: string,
    log: Log,
): CodeWorktree {
    const spec = project_spec(home, name, log);
    if (spec.repos[repo] === undefined) {
        throw new CodeRefusal(`the project ${name} has no repo ${repo}`, 404);
    }
    const checkout = checkout_of(spec, repo);
    if (checkout === null) {
        throw new CodeRefusal(`${repo} of ${name} is not cloned on this machine`, 404);
    }
    return checkout;
}

/** The repos of the spec, each with the branch and the commit of its primary checkout. */
export async function project_code_repos(
    home: SpinnerHome,
    name: string,
    log: Log,
): Promise<ProjectCodeRepo[]> {
    const spec = project_spec(home, name, log);
    const keys = Object.keys(spec.repos).slice(0, CODE_PROJECT_REPOS_MAX);
    return Promise.all(keys.map(async (key) => {
        const checkout = checkout_of(spec, key);
        const path = spec.repos[key]?.path ?? "";
        if (checkout === null) {
            return { key, path, cloned: false, branch: null, commit: null };
        }
        return { key, path, cloned: true, ...(await checkout_head(checkout)) };
    }));
}

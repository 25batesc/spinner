// The pure half of the project's main checkout on the project's page (`ProjectCode.tsx`,
// the `Code` section of `ProjectsProject.tsx`): the rows of the section, what the reader's
// head says of the checkout, the addresses, and the live sessions a change can be asked
// for in. The checkout is shown as it is on disk; it is not a session's work, so nothing
// here knows a comment. No React, no DOM.
import type { ProjectCodeRepo, Session } from "@spinner/protocol";

import type { CodeTarget } from "./code-view.ts";
import { formatRoute } from "./route.ts";

/** One row of the `Code` section: a repo of the spec and what is checked out in it. */
export interface ProjectCodeRow {
    key: string;
    /** The primary checkout's path. */
    path: string;
    /** `main at 0a1b2c3`, or that the repo is not cloned. */
    checkout: string;
    /** The address that opens the checkout's root; null for a repo that is not cloned. */
    href: string | null;
}

/** What a session of the project is linked as: where to ask for a change. */
export interface SessionLink {
    dir: string;
    title: string;
    href: string;
}

/** What `sessionLinks` reads of a live session (a `SessionSummary` is one). */
export interface LiveSession {
    dir: string;
    session: Pick<Session, "title" | "project" | "repos">;
}

/** The sessions the line under the head names; a project has a few live ones at most. */
export const SESSION_LINKS_MAX = 5;

/** The address of a place in the main checkout of a project's repo. */
export function projectCodeHash(project: string, target: CodeTarget): string {
    return formatRoute({ show: "page", page: { tab: "projects", project, code: target } });
}

/** `main at 0a1b2c3`, `detached at 0a1b2c3`, or `main, no commit yet`. */
export function checkoutLabel(repo: ProjectCodeRepo): string {
    const branch = repo.branch ?? "detached";
    return repo.commit === null
        ? `${branch}, no commit yet`
        : `${branch} at ${repo.commit.slice(0, 7)}`;
}

/** The rows of the `Code` section, in the order of the spec. */
export function projectCodeRows(
    project: string,
    repos: readonly ProjectCodeRepo[],
): ProjectCodeRow[] {
    return repos.map((repo) => ({
        key: repo.key,
        path: repo.path,
        checkout: repo.cloned ? checkoutLabel(repo) : "not cloned on this machine",
        href: repo.cloned
            ? projectCodeHash(project, {
                repo: repo.key, path: "", kind: "dir", first: null, last: null,
            })
            : null,
    }));
}

/**
 * What the reader's head says first, so the main checkout is never taken for a session's
 * work: `main checkout · branch main`. The commit follows with the facts of the open file.
 */
export function checkoutLead(repo: ProjectCodeRepo | undefined): string {
    if (repo === undefined) {
        return "main checkout";
    }
    return `main checkout · ${repo.branch === null ? "detached HEAD" : `branch ${repo.branch}`}`;
}

/**
 * The live sessions of `project` that have a worktree of the repo of `target`, each with
 * the address of the same place in its Library, at most `SESSION_LINKS_MAX`.
 */
export function sessionLinks(
    sessions: readonly LiveSession[],
    project: string,
    target: CodeTarget,
): SessionLink[] {
    return sessions
        .filter((summary) => summary.session.project === project
            && summary.session.repos?.[target.repo]?.worktree !== undefined)
        .slice(0, SESSION_LINKS_MAX)
        .map((summary) => ({
            dir: summary.dir,
            title: summary.session.title,
            href: formatRoute({
                show: "session", dir: summary.dir, open: { kind: "code", target },
            }),
        }));
}

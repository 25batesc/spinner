// Goal: the project's page lists the main checkout of each repo with what is checked out
// there, names the address of a place in it, and links the live sessions a change can be
// asked for in. Method: the pure functions, with repos and sessions built by hand.
import { describe, expect, it } from "vitest";

import type { ProjectCodeRepo } from "@spinner/protocol";

import type { CodeTarget } from "./code-view.ts";
import {
    SESSION_LINKS_MAX,
    checkoutLabel,
    checkoutLead,
    projectCodeHash,
    projectCodeRows,
    sessionLinks,
    type LiveSession,
} from "./project-code.ts";
import { parseRoute } from "./route.ts";

const COMMIT = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";
const SERVER: ProjectCodeRepo = {
    key: "server", path: "/code/arena/server", cloned: true, branch: "main", commit: COMMIT,
};
const WEB: ProjectCodeRepo = {
    key: "web", path: "/code/arena/web", cloned: false, branch: null, commit: null,
};
const FILE: CodeTarget = {
    repo: "server", path: "src/domain/tile.ts", kind: "file", first: 12, last: 20,
};

function live(dir: string, project: string, repos: string[]): LiveSession {
    return {
        dir,
        session: {
            title: `Title of ${dir}`,
            project,
            repos: Object.fromEntries(repos.map((key) => [
                key, { path: `/code/${key}`, worktree: `worktrees/${key}`, changed: false },
            ])),
        },
    };
}

describe("the rows of a project's Code section", () => {
    it("names each repo, its checkout, and the branch and short commit there", () => {
        expect(projectCodeRows("arena", [SERVER, WEB])).toEqual([
            {
                key: "server", path: "/code/arena/server", checkout: "main at 0a1b2c3",
                href: "#/projects/arena/code/server/",
            },
            {
                key: "web", path: "/code/arena/web", checkout: "not cloned on this machine",
                href: null,
            },
        ]);
    });

    it("says a detached HEAD and a repository without a commit", () => {
        expect(checkoutLabel({ ...SERVER, branch: null })).toBe("detached at 0a1b2c3");
        expect(checkoutLabel({ ...SERVER, commit: null })).toBe("main, no commit yet");
    });

    it("says in the reader's head that this is the main checkout, and its branch", () => {
        expect(checkoutLead(SERVER)).toBe("main checkout · branch main");
        expect(checkoutLead({ ...SERVER, branch: null })).toBe("main checkout · detached HEAD");
        // Before the repos are read the head still says what it is not: a session's work.
        expect(checkoutLead(undefined)).toBe("main checkout");
    });
});

describe("the addresses of a project's code", () => {
    it("writes a place as a session's code address is written, and reads it back", () => {
        const hash = projectCodeHash("my shop", FILE);
        expect(hash).toBe("#/projects/my%20shop/code/server/src/domain/tile.ts:12-20");
        expect(parseRoute(hash)).toEqual({
            show: "page", page: { tab: "projects", project: "my shop", code: FILE },
        });
    });

    it("links the same place in each live session of the project that has the repo", () => {
        const sessions = [
            live("s1-fog", "arena", ["server", "web"]),
            live("s2-docs", "arena", ["web"]),
            live("s3-other", "atlas", ["server"]),
            live("s4-none", "arena", []),
        ];
        expect(sessionLinks(sessions, "arena", FILE)).toEqual([{
            dir: "s1-fog", title: "Title of s1-fog",
            href: "#/s/s1-fog/code/server/src/domain/tile.ts:12-20",
        }]);
        expect(sessionLinks(sessions, "webshop", FILE)).toEqual([]);
    });

    it("links at most a handful of sessions", () => {
        const many = Array.from({ length: 9 }, (_, index) =>
            live(`s${index}`, "arena", ["server"]));
        expect(sessionLinks(many, "arena", FILE)).toHaveLength(SESSION_LINKS_MAX);
    });
});

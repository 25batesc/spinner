import { describe, expect, it } from "vitest";

import type { RepoSync, SessionView } from "@spinner/protocol";

import {
    codeBehindLine,
    conflictPrompt,
    isRepoUpdateConflict,
    libraryBehindLine,
    repoBehindInfo,
} from "./repo-behind.ts";

function viewWith(sync: RepoSync | undefined): SessionView {
    const web: { path: string; worktree: string; changed: boolean; sync?: RepoSync } = {
        path: "/tmp/web",
        worktree: "worktrees/web",
        changed: false,
    };
    if (sync !== undefined) {
        web.sync = sync;
    }
    return {
        summary: {
            dir: "s1-test",
            path: "/tmp/s1-test",
            session: {
                version: 1,
                id: "s1",
                slug: "test",
                title: "Test",
                created: "2026-12-08T00:00:00Z",
                stage: "building",
                needs_human: null,
                branch: "feat/test",
                base: "main",
                repos: { web },
                stack: { state: "none" },
                agents: {},
            },
        },
        board: null,
        stack: { state: "none", project: null, database: null, services: [], observed: null },
        agents_running: [],
    };
}

describe("repoBehindInfo", () => {
    it("returns null when never fetched or up to date", () => {
        expect(repoBehindInfo(viewWith(undefined), "web")).toBeNull();
        expect(repoBehindInfo(viewWith({
            dirty: 0, ahead: 0, behind: 0, upstream: false, base_behind: 3, library_behind: 1,
        }), "web")).toBeNull();
        expect(repoBehindInfo(viewWith({
            dirty: 0, ahead: 0, behind: 0, upstream: false,
            base: "main", base_behind: 0, library_behind: 0, base_fetched: "2026-12-08T10:00:00Z",
        }), "web")).toBeNull();
    });

    it("returns counts and repo base when fetched and behind", () => {
        expect(repoBehindInfo(viewWith({
            dirty: 0, ahead: 0, behind: 0, upstream: true,
            base: "develop", base_behind: 3, library_behind: 2,
            base_fetched: "2026-12-08T10:00:00Z",
        }), "web")).toEqual({
            repo: "web", base: "develop", commits: 3, libraryDocs: 2,
        });
    });
});

describe("behind labels and conflict prompt", () => {
    it("formats singular and plural library and code lines", () => {
        expect(libraryBehindLine("main", 1)).toBe("main has a newer version of 1 document");
        expect(libraryBehindLine("main", 2)).toBe("main has newer versions of 2 documents");
        expect(codeBehindLine("develop", 1)).toBe("1 commit behind develop");
        expect(codeBehindLine("main", 3)).toBe("3 commits behind main");
    });

    it("builds a clear operator prompt for conflicts, including overflow count", () => {
        expect(conflictPrompt("web", "main", "merge", ["docs/a.md", "src/b.ts"], 2))
            .toBe("Update web onto main (merge origin/main) and resolve the conflicts in " +
                "docs/a.md, src/b.ts.");
        expect(conflictPrompt("web", "main", "rebase", ["a.ts", "b.ts"], 12))
            .toBe("Update web onto main (rebase origin/main) and resolve the conflicts in " +
                "a.ts, b.ts and 10 more.");
    });

    it("validates RepoUpdateConflict payloads", () => {
        expect(isRepoUpdateConflict({
            error: "Merging main into web conflicted in a.md. Nothing was changed.",
            conflicts: ["a.md"],
            conflicts_total: 1,
            base: "main",
            kind: "merge",
        })).toBe(true);
        expect(isRepoUpdateConflict({ error: "dirty" })).toBe(false);
    });
});

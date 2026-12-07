// Goal: an agent that lists the comments can act on a comment on lines of code without
// guessing: it reads the repo, the path with its lines, the file under the session's
// worktree, the version the lines are of, and the quoted lines. Method: the tool's own
// rendering of a comment built by hand, line by line.
import { describe, expect, it } from "vitest";
import type { Comment } from "@spinner/protocol";
import { render_comments } from "./tools-comments.js";

const CODE: Comment = {
    id: "c4",
    agent: "lead",
    anchor: {
        kind: "code",
        repo: "server",
        path: "src/domain/world/tile.ts",
        first: 12,
        last: 20,
        quote: "export function stepCost(tile: Tile): number {\n    return 1;\n}",
        commit: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567",
        dirty: true,
    },
    messages: [
        { author: "operator", text: "Rock should cost 2.", created: "2026-12-07T10:00:00Z" },
        { author: "lead", text: "Done in the\ntype.", created: "2026-12-07T10:05:00Z" },
    ],
    state: "suggested",
    waiting_on: "operator",
    created: "2026-12-07T10:00:00Z",
    updated: "2026-12-07T10:05:00Z",
};

describe("comments_list", () => {
    it("shows a comment on code with its repo, path and lines, file, version and quote", () => {
        expect(render_comments([CODE], false, "/home/s9").split("\n")).toEqual([
            "c4 · suggested · waits on operator · to lead",
            "  on server src/domain/world/tile.ts:12-20",
            "  repo: server",
            "  path: src/domain/world/tile.ts:12-20",
            "  file: /home/s9/worktrees/server/src/domain/world/tile.ts",
            "  as of: commit 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567, with uncommitted changes",
            '  selected lines: "export function stepCost(tile: Tile): number {\\n' +
                '    return 1;\\n}"',
            "  operator: Rock should cost 2.",
            "  lead: Done in the type.",
        ]);
    });

    it("says so when the repository had no commit, and names one line without a range", () => {
        const anchor = { ...CODE.anchor, last: 12, commit: null, dirty: false };
        const listed = render_comments([{ ...CODE, anchor }], true, "/home/s9");
        expect(listed).toContain("  path: src/domain/world/tile.ts:12\n");
        expect(listed).toContain("  as of: no commit yet\n");
    });
});

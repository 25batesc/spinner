// Goal: a path of a session repo that a text names is found as a candidate, a string that
// cannot be one is not, and a resolved candidate has the address of its place. Method: the
// pure functions on texts; whether a candidate exists is the daemon's answer.
import { describe, expect, it } from "vitest";

import type { CodeResolved } from "@spinner/protocol";

import { codeHref, codeLinkTitle, codePieces, inlineCandidate, targetOf } from "./code-links.ts";
import { parseRoute } from "./route.ts";

const SESSION = "/home/me/.spinner/sessions/s9-arena";

function candidates(text: string): string[] {
    const found: string[] = [];
    for (const piece of codePieces(text, SESSION)) {
        if (piece.candidate !== null) {
            found.push(piece.candidate);
        }
    }
    return found;
}

describe("the candidates of a text", () => {
    it("finds a path with a slash, its repo and its lines, and leaves the sentence's end", () => {
        expect(candidates("The model is in src/domain, see src/domain/world/tile.ts:12-20."))
            .toEqual(["src/domain", "src/domain/world/tile.ts:12-20"]);
        expect(candidates("(api:src/main.py#L7) and worktrees/web/src/App.tsx; done"))
            .toEqual(["api:src/main.py#L7", "worktrees/web/src/App.tsx"]);
        expect(candidates(`Wrote ${SESSION}/worktrees/web/src/a.ts today`))
            .toEqual([`${SESSION}/worktrees/web/src/a.ts`]);
    });

    it("keeps the text between the candidates, in order", () => {
        expect(codePieces("see src/a.ts, then b", SESSION)).toEqual([
            { text: "see ", candidate: null },
            { text: "src/a.ts", candidate: "src/a.ts" },
            { text: ", then b", candidate: null },
        ]);
    });

    it("takes no word without a slash, no address, and no path outside the session", () => {
        expect(candidates("README.md and package.json are plain words here")).toEqual([]);
        expect(candidates("at https://acme.example/src/domain today")).toEqual([]);
        expect(candidates("the file /etc/hosts and ~/notes/a.md")).toEqual([]);
        expect(candidates("a 3/4 chance")).toEqual(["3/4"]);
    });

    it("takes inline code as a whole: a path, or a file name with an extension", () => {
        expect(inlineCandidate("src/domain", SESSION)).toBe("src/domain");
        expect(inlineCandidate(" package.json ", SESSION)).toBe("package.json");
        expect(inlineCandidate("web:README.md:3", SESSION)).toBe("web:README.md:3");
        expect(inlineCandidate("tile.ts:12-20", SESSION)).toBe("tile.ts:12-20");
        expect(inlineCandidate("npm run build", SESSION)).toBeNull();
        expect(inlineCandidate("stepCost(tile)", SESSION)).toBeNull();
        expect(inlineCandidate("domain", SESSION)).toBeNull();
        expect(inlineCandidate("/etc/hosts", SESSION)).toBeNull();
    });
});

describe("a resolved candidate", () => {
    const file: CodeResolved = {
        candidate: "src/domain/world/tile.ts:12-20", repo: "web",
        path: "src/domain/world/tile.ts", kind: "file", first: 12, last: 20,
    };
    const dir: CodeResolved = {
        candidate: "src/domain", repo: "web", path: "src/domain", kind: "dir",
        first: null, last: null,
    };

    it("has the address of its place, which reads back to the same place", () => {
        const href = codeHref("s9-arena", targetOf(file));
        expect(href).toBe("#/s/s9-arena/code/web/src/domain/world/tile.ts:12-20");
        expect(parseRoute(href)).toEqual({
            show: "session", dir: "s9-arena", open: { kind: "code", target: targetOf(file) },
        });
        expect(codeHref("s9-arena", targetOf(dir))).toBe("#/s/s9-arena/code/web/src/domain/");
        expect(parseRoute("#/s/s9-arena/code/web/src/domain/")).toEqual({
            show: "session", dir: "s9-arena", open: { kind: "code", target: targetOf(dir) },
        });
    });

    it("says in its title where it opens", () => {
        expect(codeLinkTitle(targetOf(file))).toBe(
            "web · src/domain/world/tile.ts:12-20 · open in the Library");
        expect(codeLinkTitle(targetOf(dir))).toBe("web · src/domain · open in the Library");
        expect(codeLinkTitle({ ...targetOf(dir), path: "" })).toBe(
            "web · the repo · open in the Library");
    });
});

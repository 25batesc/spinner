// Goal: the daemon finds exactly the context files that a worktree under the session directory
// loses, and no file that pi loads itself. Method: build a directory tree in a temporary
// directory, with a session directory and repos beside it, and compare the list with the files
// on disk. No daemon and no pi run here; `agents.test.ts` holds the test through the manager.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INHERITED_CONTEXT_BYTES_MAX, inherited_context } from "./inherited-context.js";

let root: string;
let session: string;

function write(path: string, text: string): string {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    return path;
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "spinner-inherited-")));
    session = join(root, "home", "sessions", "s1-refunds");
    mkdirSync(session, { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe("inherited_context", () => {
    it("copies the file above a repo, one time for two repos, with its text", () => {
        const file = write(join(root, "acme", "AGENTS.md"), "# acme rules\n");
        mkdirSync(join(root, "acme", "backend"), { recursive: true });
        mkdirSync(join(root, "acme", "web"), { recursive: true });
        const found = inherited_context(session, [
            join(root, "acme", "backend"),
            join(root, "acme", "web"),
        ]);
        expect(found).toEqual([{ path: file, text: "# acme rules\n" }]);
    });

    it("leaves out a file that pi loads itself, and the repo's own file", () => {
        // `root` is above the session directory and above the repo: pi reads it for every agent.
        write(join(root, "AGENTS.md"), "# shared\n");
        // The repo's own file is in the worktree, which pi reads as the working directory.
        write(join(root, "acme", "backend", "AGENTS.md"), "# repo\n");
        expect(inherited_context(session, [join(root, "acme", "backend")])).toEqual([]);
    });

    it("lists the most general file first and reads CLAUDE.md when AGENTS.md is absent", () => {
        const general = write(join(root, "acme", "CLAUDE.md"), "# general\n");
        const specific = write(join(root, "acme", "payments", "AGENTS.md"), "# specific\n");
        mkdirSync(join(root, "acme", "payments", "api"), { recursive: true });
        const found = inherited_context(session, [join(root, "acme", "payments", "api")]);
        expect(found.map((file) => file.path)).toEqual([general, specific]);
    });

    it("skips a repo inside the session directory, and takes a path relative to it", () => {
        write(join(session, "scratch", "AGENTS.md"), "# inside\n");
        mkdirSync(join(session, "scratch", "repo"), { recursive: true });
        expect(inherited_context(session, ["scratch/repo"])).toEqual([]);
        const file = write(join(root, "acme", "AGENTS.md"), "# acme rules\n");
        mkdirSync(join(root, "acme", "backend"), { recursive: true });
        const found = inherited_context(session, ["../../../acme/backend"]);
        expect(found.map((entry) => entry.path)).toEqual([file]);
    });

    it("names a file over the bound without its text", () => {
        const file = write(
            join(root, "acme", "AGENTS.md"),
            "x".repeat(INHERITED_CONTEXT_BYTES_MAX + 1),
        );
        mkdirSync(join(root, "acme", "backend"), { recursive: true });
        expect(inherited_context(session, [join(root, "acme", "backend")])).toEqual([
            { path: file, text: null },
        ]);
    });

    it("finds nothing for a session with no repos", () => {
        expect(inherited_context(session, [])).toEqual([]);
    });
});

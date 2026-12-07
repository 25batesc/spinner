// Goal: the daemon and the UI agree on which names of a repo are never shown, on how a text
// names a place in a repo, and on where a comment's lines are after the file changed.
// Method: the pure rules, one case at a time.
import { describe, expect, it } from "vitest";
import {
    CODE_ANCHOR_NEAR_LINES,
    code_lines_label,
    code_name_secret,
    code_path_hidden,
    parse_code_ref,
} from "./code.js";
import { COMMENT_QUOTE_CHARS_MAX, code_anchor_place } from "./comments.js";

describe("the names that are never listed and never served", () => {
    it("holds the whole list, in one place", () => {
        const secret = [
            ".env", ".env.local", ".env.production", ".ENV", ".npmrc", ".netrc", "server.pem",
            "tls.key", "store.p12", "id_rsa", "id_rsa.pub", "id_ed25519", "id_ed25519.pub",
            "credentials.json", "credentials-prod.json",
        ];
        for (const name of secret) {
            expect(code_name_secret(name), name).toBe(true);
        }
        const shown = [
            ".env.example", ".env.sample", "env.ts", "keys.ts", "pem.md", "credentials.ts",
            "package.json", ".gitignore", "README.md", "key", "my.keys",
        ];
        for (const name of shown) {
            expect(code_name_secret(name), name).toBe(false);
        }
    });

    it("hides a secret name at any depth, what is under .git, and the seed files", () => {
        expect(code_path_hidden("src/domain/tile.ts", [])).toBeNull();
        expect(code_path_hidden("apps/api/.env", [])).toContain("secrets");
        expect(code_path_hidden("deploy/id_rsa.d/known", [])).toContain("secrets");
        expect(code_path_hidden(".git/config", [])).toContain(".git");
        expect(code_path_hidden("vendor/lib/.git/HEAD", [])).toContain(".git");
        expect(code_path_hidden(".gitignore", [])).toBeNull();
        const seeds = ["app/local.settings", "vendor/native"];
        expect(code_path_hidden("app/local.settings", seeds)).toContain("seed_files");
        expect(code_path_hidden("vendor/native/abi/binding.node", seeds)).toContain("seed_files");
        expect(code_path_hidden("vendor/native-notes.md", seeds)).toBeNull();
    });
});

describe("parse_code_ref", () => {
    it("reads a bare path, with and without lines", () => {
        expect(parse_code_ref("src/domain")).toEqual(
            { repo: null, path: "src/domain", first: null, last: null });
        expect(parse_code_ref("./src/domain/")).toEqual(
            { repo: null, path: "src/domain", first: null, last: null });
        expect(parse_code_ref("src/domain/world/tile.ts:12")).toEqual(
            { repo: null, path: "src/domain/world/tile.ts", first: 12, last: 12 });
        expect(parse_code_ref("src/domain/world/tile.ts:12-20")).toEqual(
            { repo: null, path: "src/domain/world/tile.ts", first: 12, last: 20 });
        expect(parse_code_ref("src/a.ts#L7")).toEqual(
            { repo: null, path: "src/a.ts", first: 7, last: 7 });
        expect(parse_code_ref("src/a.ts#L7-L9")).toEqual(
            { repo: null, path: "src/a.ts", first: 7, last: 9 });
    });

    it("reads the repo from `repo:path` and from `worktrees/<repo>/path`", () => {
        expect(parse_code_ref("api:src/main.py:3")).toEqual(
            { repo: "api", path: "src/main.py", first: 3, last: 3 });
        expect(parse_code_ref("worktrees/web/src/App.tsx")).toEqual(
            { repo: "web", path: "src/App.tsx", first: null, last: null });
        expect(parse_code_ref("worktrees/web")).toEqual(
            { repo: "web", path: "", first: null, last: null });
    });

    it("refuses what cannot be a relative path", () => {
        for (const text of [
            "", "/etc/hosts", "../outside.ts", "src/../../x", "https://acme.example/a.ts",
            "two words/a.ts", "a\\b.ts", "src//a.ts", "src/a.ts:20-12", "src/a.ts:0",
        ]) {
            expect(parse_code_ref(text), text).toBeNull();
        }
    });
});

describe("code_anchor_place", () => {
    const file = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
    const anchor = { first: 12, last: 14, quote: "line 12\nline 13\nline 14" };

    it("keeps a comment at its lines while the file is as it was", () => {
        expect(code_anchor_place(file, anchor)).toEqual({ first: 12, last: 14 });
        expect(code_lines_label(12, 14)).toBe("12-14");
        expect(code_lines_label(12, 12)).toBe("12");
    });

    it("follows the lines when lines were added or removed above them", () => {
        const added = ["new 1", "new 2", "new 3", ...file];
        expect(code_anchor_place(added, anchor)).toEqual({ first: 15, last: 17 });
        expect(code_anchor_place(file.slice(5), anchor)).toEqual({ first: 7, last: 9 });
        const far = [...Array.from({ length: CODE_ANCHOR_NEAR_LINES }, () => "pad"), ...file];
        expect(code_anchor_place(far, anchor)).toEqual({ first: 52, last: 54 });
    });

    it("says the code has changed when the quote's first line is gone or too far", () => {
        const beyond = [
            ...Array.from({ length: CODE_ANCHOR_NEAR_LINES + 1 }, () => "pad"), ...file,
        ];
        expect(code_anchor_place(beyond, anchor)).toBeNull();
        const edited = file.map((line) => (line === "line 12" ? "line twelve" : line));
        expect(code_anchor_place(edited, anchor)).toBeNull();
        expect(code_anchor_place(file, { first: 3, last: 3, quote: "  \n" })).toBeNull();
    });

    it("looks for the first line that is not blank, without its indentation", () => {
        const source = ["", "    if (ready) {", "        go();", "    }"];
        const moved = ["// note", "", "if (ready) {", "    go();", "}"];
        const blank = { first: 1, last: 4, quote: "\n    if (ready) {\n        go();\n    }" };
        expect(code_anchor_place(source, blank)).toEqual({ first: 1, last: 4 });
        expect(code_anchor_place(moved, blank)).toEqual({ first: 2, last: 5 });
    });

    it("matches the start of a line longer than the quote's bound", () => {
        const long = "x".repeat(COMMENT_QUOTE_CHARS_MAX + 50);
        const quote = long.slice(0, COMMENT_QUOTE_CHARS_MAX);
        expect(code_anchor_place(["a", long], { first: 2, last: 2, quote }))
            .toEqual({ first: 2, last: 2 });
    });
});

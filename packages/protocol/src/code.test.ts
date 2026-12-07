// Goal: the daemon and the UI agree on which names of a repo are never shown, on how a text
// names a place in a repo, on where a comment's lines are after the file changed, and on
// the lines of a file's diff. Method: the pure rules, one case at a time.
import { describe, expect, it } from "vitest";
import {
    CODE_ANCHOR_NEAR_LINES,
    CODE_DIFF_LINES_MAX,
    code_lines_label,
    code_name_secret,
    code_path_hidden,
    parse_code_diff,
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

describe("the lines of a file's diff, from git's output", () => {
    const HEADER = [
        "diff --git a/src/tile.ts b/src/tile.ts",
        "index 83db48f..bf2a7c5 100644",
        "--- a/src/tile.ts",
        "+++ b/src/tile.ts",
    ];
    const read = (lines: string[]) => parse_code_diff(`${lines.join("\n")}\n`);
    const shape = (lines: string[]) =>
        read(lines).lines.map((line) => `${line.kind} ${line.line ?? "-"} ${line.text}`);

    it("reads added, removed and context lines with the new file's line numbers", () => {
        expect(shape([
            ...HEADER,
            "@@ -11,5 +11,6 @@ export interface Tile {",
            " }",
            "",
            "-    return rock ? 3 : 1;",
            "+    // Rock costs two.",
            "+    return rock ? 2 : 1;",
            " }",
        ])).toEqual([
            "hunk - @@ -11,5 +11,6 @@ export interface Tile {",
            "context 11 }",
            // git writes an empty context line with its space; one without it is still a line.
            "context 12 ",
            "removed -     return rock ? 3 : 1;",
            "added 13     // Rock costs two.",
            "added 14     return rock ? 2 : 1;",
            "context 15 }",
        ]);
    });

    it("starts each hunk at its own line, and keeps a line that begins with a sign", () => {
        expect(shape([
            ...HEADER,
            "@@ -1 +1 @@",
            "---x;",
            "+++x;",
            "@@ -40,2 +40,3 @@",
            " const a = 1;",
            "+const b = 2;",
        ])).toEqual([
            "hunk - @@ -1 +1 @@",
            "removed - --x;",
            "added 1 ++x;",
            "hunk - @@ -40,2 +40,3 @@",
            "context 40 const a = 1;",
            "added 41 const b = 2;",
        ]);
    });

    it("keeps `No newline at end of file` as a note that is no line of the file", () => {
        expect(shape([
            ...HEADER,
            "@@ -1,2 +1,2 @@",
            " one",
            "-two",
            "\\ No newline at end of file",
            "+two!",
            "\\ No newline at end of file",
        ])).toEqual([
            "hunk - @@ -1,2 +1,2 @@",
            "context 1 one",
            "removed - two",
            "note - No newline at end of file",
            "added 2 two!",
            "note - No newline at end of file",
        ]);
    });

    it("reads a new file as added lines, and an unchanged file as no lines", () => {
        expect(shape([
            "diff --git a/src/fog.ts b/src/fog.ts",
            "new file mode 100644",
            "index 0000000..bf2a7c5",
            "--- /dev/null",
            "+++ b/src/fog.ts",
            "@@ -0,0 +1,2 @@",
            "+export const FOG = true;",
            "+export const MIST = false;",
        ])).toEqual([
            "hunk - @@ -0,0 +1,2 @@",
            "added 1 export const FOG = true;",
            "added 2 export const MIST = false;",
        ]);
        expect(parse_code_diff("")).toEqual({ lines: [], binary: false, truncated: false });
    });

    it("says a binary file is one, with no lines", () => {
        expect(read([
            "diff --git a/logo.png b/logo.png",
            "index 83db48f..bf2a7c5 100644",
            "Binary files a/logo.png and b/logo.png differ",
        ])).toEqual({ lines: [], binary: true, truncated: false });
        // The words inside a hunk are a line of the file, not git's verdict.
        const text = read([...HEADER, "@@ -1 +1 @@", "+Binary files a and b differ"]);
        expect([text.binary, text.lines.length]).toEqual([false, 2]);
    });

    it("stops at its bound and says so", () => {
        const added = Array.from({ length: CODE_DIFF_LINES_MAX + 10 }, (_, at) => `+line ${at}`);
        const cut = read([...HEADER, `@@ -0,0 +1,${added.length} @@`, ...added]);
        expect([cut.lines.length, cut.truncated]).toEqual([CODE_DIFF_LINES_MAX, true]);
        expect(cut.lines[CODE_DIFF_LINES_MAX - 1]).toEqual({
            kind: "added", text: `line ${CODE_DIFF_LINES_MAX - 2}`, line: CODE_DIFF_LINES_MAX - 1,
        });
        const whole = read([...HEADER, "@@ -0,0 +1,3 @@", ...added.slice(0, 3)]);
        expect([whole.lines.length, whole.truncated]).toEqual([4, false]);
    });
});

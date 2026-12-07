// Goal: the Library's `Code` root draws the tree, the changed marks, the reader's lines, a
// selection of lines and a thread's place from data alone. Method: the pure functions, with
// listings, a changed list and comments built by hand.
import { describe, expect, it } from "vitest";

import type { CodeChangedFile, CodeFileResponse, Comment } from "@spinner/protocol";

import {
    CODE_CHANGED,
    changedRows,
    changedSummary,
    changeMarks,
    changeTitle,
    codeRows,
    commentsOnCode,
    dirsAbove,
    fileFacts,
    fileNote,
    languageOf,
    lineInView,
    openCodeCounts,
    placeThreads,
    pressLine,
    rangeOf,
    selectionLabel,
    sourceLines,
    splitHighlighted,
    stepLine,
    threadPlace,
    type LoadedDir,
} from "./code-view.ts";

const CHANGED: CodeChangedFile[] = [
    { path: "src/domain/unit.ts", change: "added" },
    { path: "src/domain/world/legacy.ts", change: "deleted" },
    { path: "src/domain/world/tile.ts", change: "modified" },
    { path: "README.md", change: "modified" },
];

const dir = (path: string, names: string[], dirs: string[] = []): LoadedDir => ({
    entries: [
        ...dirs.map((name) => ({
            name, path: path === "" ? name : `${path}/${name}`, kind: "dir" as const, bytes: 0,
        })),
        ...names.map((name) => ({
            name, path: path === "" ? name : `${path}/${name}`, kind: "file" as const, bytes: 10,
        })),
    ],
    more: 0,
});

function comment(
    id: string, first: number, last: number, quote: string, state = "open", path = "src/a.ts",
): Comment {
    return {
        id,
        agent: "lead",
        anchor: {
            kind: "code", repo: "web", path, first, last, quote,
            commit: "0a1b2c3d", dirty: false,
        },
        messages: [{ author: "operator", text: "x", created: `2026-12-07T10:00:0${id.slice(1)}Z` }],
        state: state === "resolved" ? "resolved" : "open",
        waiting_on: "agent",
        created: `2026-12-07T10:00:0${id.slice(1)}Z`,
        updated: "2026-12-07T10:00:00Z",
    };
}

describe("the tree", () => {
    const dirs: Record<string, LoadedDir> = {
        "": dir("", ["README.md"], ["docs", "src"]),
        src: dir("src", [], ["application", "domain"]),
        "src/domain": { ...dir("src/domain", ["unit.ts"], ["world"]), more: 12 },
        docs: { error: "git did not answer in 5 s in web" },
    };

    it("shows the root, and under an open directory what was read for it", () => {
        const marks = changeMarks(CHANGED);
        const closed = codeRows(dirs, {}, marks);
        expect(closed.map((row) => row.path)).toEqual(["docs", "src", "README.md"]);
        const opened = { src: true, "src/domain": true, "src/domain/world": true };
        const open = codeRows(dirs, opened, marks);
        expect(open.map((row) => `${"  ".repeat(row.depth)}${row.kind} ${row.name}`)).toEqual([
            "dir docs",
            "dir src",
            "  dir application",
            "  dir domain",
            // Open and not read yet: no rows until its listing arrives.
            "    dir world",
            "    file unit.ts",
            "    note 12 more",
            "file README.md",
        ]);
        expect(open.find((row) => row.path === "src/domain")?.open).toBe(true);
        expect(open.find((row) => row.path === "src/application")?.open).toBe(false);
    });

    it("says why a directory could not be read, in its place", () => {
        const rows = codeRows(dirs, { docs: true }, changeMarks([]));
        expect(rows.slice(0, 2).map((row) => [row.kind, row.depth, row.name])).toEqual([
            ["dir", 0, "docs"], ["note", 1, "git did not answer in 5 s in web"],
        ]);
    });

    it("marks a changed file and every directory that holds one", () => {
        const rows = codeRows(dirs, { src: true, "src/domain": true }, changeMarks(CHANGED));
        const marked = rows.filter((row) => row.change !== null || row.changedUnder > 0);
        expect(marked.map((row) => [row.path, row.change, row.changedUnder])).toEqual([
            ["src", null, 3],
            ["src/domain", null, 3],
            ["src/domain/world", null, 2],
            ["src/domain/unit.ts", "added", 0],
            ["README.md", "modified", 0],
        ]);
        expect(marked.map(changeTitle)).toEqual([
            "3 files in it changed in this session",
            "3 files in it changed in this session",
            "2 files in it changed in this session",
            "Added in this session",
            "Changed in this session",
        ]);
    });

    it("shows the changed files alone, with no listing, and leaves out what was deleted", () => {
        const rows = changedRows(CHANGED);
        expect(rows.map((row) => `${"  ".repeat(row.depth)}${row.name}`)).toEqual([
            "src", "  domain", "    world", "      tile.ts", "    unit.ts", "README.md",
        ]);
        expect(rows.every((row) => row.kind === "file" || row.open)).toBe(true);
        expect(changedSummary(CHANGED, false)).toBe("3 changed, 1 deleted");
        expect(changedSummary(CHANGED.slice(0, 1), true)).toBe("1+ changed");
        expect(changedRows([])).toEqual([]);
    });

    it("names the directories a path is under", () => {
        expect(dirsAbove("src/domain/world/tile.ts"))
            .toEqual(["src", "src/domain", "src/domain/world"]);
        expect(dirsAbove("README.md")).toEqual([]);
        expect(dirsAbove("")).toEqual([]);
    });
});

describe("the reader's lines", () => {
    it("picks the language by the extension, and none for an unknown one", () => {
        expect(languageOf("src/a.ts")).toBe("typescript");
        expect(languageOf("src/App.TSX")).toBe("typescript");
        expect(languageOf("deploy/run.sh")).toBe("bash");
        expect(languageOf("page.html")).toBe("xml");
        expect(languageOf("Makefile")).toBeNull();
        expect(languageOf("main.rs")).toBeNull();
        expect(languageOf(".gitignore")).toBeNull();
    });

    it("counts a last line break as the end of the last line", () => {
        expect(sourceLines("a\nb\n")).toEqual(["a", "b"]);
        expect(sourceLines("a\n\nb")).toEqual(["a", "", "b"]);
        expect(sourceLines("")).toEqual([""]);
    });

    it("closes a token at the end of a line and opens it again on the next", () => {
        const html = '<span class="hljs-comment">/* one\n   two */</span>\n'
            + 'x = <span class="hljs-string">`a\n<span class="hljs-subst">${b}</span>`</span>;\n';
        expect(splitHighlighted(html)).toEqual([
            '<span class="hljs-comment">/* one</span>',
            '<span class="hljs-comment">   two */</span>',
            'x = <span class="hljs-string">`a</span>',
            '<span class="hljs-string"><span class="hljs-subst">${b}</span>`</span>;',
        ]);
        expect(splitHighlighted("plain &lt;b&gt;\n\nend")).toEqual(["plain &lt;b&gt;", "", "end"]);
    });

    it("says what is shown of a file that is cut, and of one that is not text", () => {
        const file: CodeFileResponse = {
            repo: "web", path: "big.txt", absolute: "/x/big.txt", kind: "text", text: "",
            bytes: 3 * 1024 * 1024, cut: true, commit: "0a1b2c3d4e5f", dirty: true,
        };
        expect(fileNote(file, 20_000)).toBe(
            "The first 20,000 lines are shown; the file is 3.0 MB. VS Code has the rest.");
        expect(fileNote({ ...file, cut: false }, 12)).toBe("");
        expect(fileNote({ ...file, kind: "binary", bytes: 812 }, 0)).toBe(
            "A binary file of 812 B. Open it in VS Code to see more.");
        expect(fileFacts(file, 20_000, "modified")).toBe(
            "3.0 MB · 20,000+ lines · at 0a1b2c3, with uncommitted changes · " +
                "changed in this session");
        expect(fileFacts({ ...file, cut: false, dirty: false, commit: null, bytes: 10 }, 2, null))
            .toBe("10 B · 2 lines · no commit yet");
    });

    it("finds the first line in view from the scroll position", () => {
        expect(lineInView(0, 18, 100)).toBe(1);
        expect(lineInView(18 * 11 + 5, 18, 100)).toBe(12);
        expect(lineInView(99_999, 18, 100)).toBe(100);
        expect(lineInView(500, 0, 100)).toBe(1);
    });
});

describe("a selection of lines", () => {
    it("starts at a press and reaches to a press with Shift", () => {
        const first = pressLine(null, 12, false);
        expect(first).toEqual({ anchor: 12, focus: 12 });
        expect(rangeOf(pressLine(first, 20, true))).toEqual({ first: 12, last: 20 });
        expect(rangeOf(pressLine(first, 4, true))).toEqual({ first: 4, last: 12 });
        expect(pressLine(first, 30, false)).toEqual({ anchor: 30, focus: 30 });
        expect(pressLine(null, 7, true)).toEqual({ anchor: 7, focus: 7 });
    });

    it("grows and shrinks with Shift and the arrows, and only moves without Shift", () => {
        let step = stepLine(null, 12, 1, true, 30);
        expect(step).toEqual({ focus: 13, selection: { anchor: 12, focus: 13 } });
        step = stepLine(step.selection, 13, 1, true, 30);
        expect(step.selection === null ? null : rangeOf(step.selection))
            .toEqual({ first: 12, last: 14 });
        step = stepLine(step.selection, 14, -1, true, 30);
        expect(step.selection === null ? null : rangeOf(step.selection))
            .toEqual({ first: 12, last: 13 });
        expect(stepLine(step.selection, 13, 1, false, 30)).toEqual({ focus: 14, selection: null });
        expect(stepLine(null, 30, 1, true, 30))
            .toEqual({ focus: 30, selection: { anchor: 30, focus: 30 } });
        expect(stepLine(null, 1, -1, false, 30)).toEqual({ focus: 1, selection: null });
    });

    it("names the selected lines for the comment box", () => {
        expect(selectionLabel("src/domain/world/tile.ts", { first: 12, last: 20 }))
            .toBe("tile.ts:12-20");
        expect(selectionLabel("README.md", { first: 3, last: 3 })).toBe("README.md:3");
    });
});

describe("a thread's place", () => {
    const lines = ["zero", "one", "two", "three", "four", "five"];
    const comments = [
        comment("c1", 5, 6, "four\nfive"),
        comment("c2", 2, 2, "gone"),
        comment("c3", 1, 1, "one"),
        comment("c4", 1, 1, "x", "open", "src/b.ts"),
    ];

    it("keeps the comments of one file of one repo", () => {
        expect(commentsOnCode(comments, "web", "src/a.ts").map((item) => item.id))
            .toEqual(["c1", "c2", "c3"]);
        expect(commentsOnCode(comments, "api", "src/a.ts")).toEqual([]);
        expect(openCodeCounts([...comments, comment("c5", 1, 1, "x", "resolved")], "web"))
            .toEqual({ "src/a.ts": 3, "src/b.ts": 1 });
    });

    it("puts a thread at its lines, follows them, and says when the code changed", () => {
        const placed = placeThreads(commentsOnCode(comments, "web", "src/a.ts"), lines);
        expect(placed.map((thread) => [thread.comment.id, threadPlace(thread)])).toEqual([
            // The thread whose lines are gone stands first, at the file's head.
            ["c2", CODE_CHANGED],
            // `one` was line 1 and is line 2 now.
            ["c3", "lines 2"],
            ["c1", "lines 5-6"],
        ]);
    });
});

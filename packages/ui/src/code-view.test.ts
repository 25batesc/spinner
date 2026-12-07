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
    codeBlocks,
    codeRows,
    commentCount,
    commentsOnCode,
    diffNote,
    dirsAbove,
    fileFacts,
    fileNote,
    foldedLine,
    languageOf,
    lineInView,
    markedLines,
    openCodeCounts,
    placeThreads,
    pressLine,
    rangeOf,
    readerParts,
    selectionLabel,
    sourceLines,
    splitHighlighted,
    stepLine,
    stepThread,
    threadOrder,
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

    it("finds the first line in view from where each line ends", () => {
        // 100 lines of 18 px; a block of 60 px stands under line 10.
        const bottomOf = (line: number) => line * 18 + (line > 10 ? 60 : 0);
        expect(lineInView(100, 0, bottomOf)).toBe(1);
        expect(lineInView(100, 18 * 4 + 5, bottomOf)).toBe(5);
        // Inside the block the line in view is the first under it.
        expect(lineInView(100, 18 * 10 + 30, bottomOf)).toBe(11);
        expect(lineInView(100, 60 + 18 * 20 + 5, bottomOf)).toBe(21);
        expect(lineInView(100, 99_999, bottomOf)).toBe(100);
        expect(lineInView(0, 50, bottomOf)).toBe(1);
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

describe("where a thread's block stands among the lines", () => {
    const lines = ["zero", "one", "two", "three", "four", "five"];
    const on = (comments: Comment[]) =>
        placeThreads(commentsOnCode(comments, "web", "src/a.ts"), lines);
    const stands = (comments: Comment[], composing: { first: number; last: number } | null) =>
        codeBlocks(on(comments), composing, lines.length).map((block) => [
            block.after,
            block.items.map((item) => (item.kind === "thread" ? item.thread.comment.id : "box")),
        ]);

    it("puts a thread under the last line of its range", () => {
        expect(stands([comment("c1", 3, 4, "two\nthree")], null)).toEqual([[4, ["c1"]]]);
    });

    it("moves it with its lines, and puts it at the top once they are not found", () => {
        // `one` was line 1 and is line 2 now; `gone` is nowhere.
        const comments = [comment("c1", 1, 1, "one"), comment("c2", 4, 5, "gone\nfour")];
        expect(stands(comments, null)).toEqual([[0, ["c2"]], [2, ["c1"]]]);
    });

    it("keeps every lost thread in the one block at the top, the older first", () => {
        const comments = [comment("c2", 5, 5, "lost"), comment("c1", 2, 2, "gone")];
        expect(stands(comments, null)).toEqual([[0, ["c1", "c2"]]]);
    });

    it("stands two threads on one range in one block, the older first", () => {
        const comments = [comment("c2", 3, 4, "two\nthree"), comment("c1", 3, 4, "two\nthree")];
        expect(stands(comments, null)).toEqual([[4, ["c1", "c2"]]]);
        // Two ranges that end on one line share its block too.
        expect(stands([...comments, comment("c3", 4, 4, "three")], null))
            .toEqual([[4, ["c1", "c2", "c3"]]]);
    });

    it("stands a thread at the last line after it, and a resolved one where it stood", () => {
        const comments = [
            comment("c1", 6, 6, "five"), comment("c2", 3, 3, "two", "resolved"),
        ];
        expect(stands(comments, null)).toEqual([[3, ["c2"]], [6, ["c1"]]]);
    });

    it("opens the box of a new comment under the selection, after the threads there", () => {
        const comments = [comment("c1", 3, 4, "two\nthree")];
        expect(stands(comments, { first: 2, last: 2 })).toEqual([[2, ["box"]], [4, ["c1"]]]);
        expect(stands(comments, { first: 4, last: 4 })).toEqual([[4, ["c1", "box"]]]);
        // A selection past the lines that show stands under the last of them.
        expect(stands([], { first: 6, last: 9 })).toEqual([[6, ["box"]]]);
    });

    it("cuts the lines of the reader where a block stands", () => {
        const comments = [
            comment("c1", 1, 1, "gone"), comment("c2", 3, 4, "two\nthree"),
            comment("c3", 6, 6, "five"),
        ];
        const parts = readerParts(lines.length, codeBlocks(on(comments), null, lines.length));
        expect(parts.map((part) => (part.kind === "lines"
            ? `${part.first}-${part.last}`
            : `block after ${part.block.after}`))).toEqual([
            "block after 0", "1-4", "block after 4", "5-6", "block after 6",
        ]);
        expect(readerParts(3, [])).toEqual([{ kind: "lines", first: 1, last: 3 }]);
        expect(readerParts(0, [])).toEqual([]);
    });
});

describe("the diff of a changed file", () => {
    it("marks the lines of the threads that are not resolved, by their number now", () => {
        const lines = ["zero", "one", "two", "three", "four", "five"];
        const comments = [
            comment("c1", 1, 1, "one"), comment("c2", 4, 5, "three\nfour"),
            comment("c3", 6, 6, "five", "resolved"), comment("c4", 3, 3, "gone"),
        ];
        const placed = placeThreads(commentsOnCode(comments, "web", "src/a.ts"), lines);
        const marked = markedLines(placed);
        // `one` is line 2 now; the resolved thread and the lost one mark nothing.
        expect([...marked]).toEqual([[2, "c1"], [4, "c2"], [5, "c2"]]);
    });

    it("says in one line when a diff is not all lines", () => {
        const added = { kind: "added" as const, text: "x", line: 1 };
        expect(diffNote({ lines: [added], binary: false, truncated: false })).toBe("");
        expect(diffNote({ lines: [], binary: true, truncated: false }))
            .toBe("A binary file: git compares no lines of it.");
        expect(diffNote({ lines: [], binary: false, truncated: false }))
            .toBe("This file does not differ from the session's base.");
        expect(diffNote({ lines: [added], binary: false, truncated: true }))
            .toBe("The first 5,000 lines of the diff are shown.");
    });
});

describe("the count of a file's comments and the steps to each", () => {
    const lines = ["zero", "one", "two", "three", "four", "five"];
    const placed = (comments: Comment[]) =>
        placeThreads(commentsOnCode(comments, "web", "src/a.ts"), lines);

    it("counts the open and the resolved threads, and says nothing for none", () => {
        expect(commentCount(placed([]))).toBe("");
        expect(commentCount(placed([comment("c1", 1, 1, "zero")]))).toBe("1 comment");
        const three = [
            comment("c1", 1, 1, "zero"), comment("c2", 2, 2, "one"),
            comment("c3", 3, 3, "two", "resolved"),
        ];
        expect(commentCount(placed(three))).toBe("2 comments, 1 resolved");
        expect(commentCount(placed([comment("c1", 1, 1, "zero", "resolved")])))
            .toBe("1 resolved");
    });

    it("steps through the threads in the order they stand, around the ends", () => {
        const comments = [
            comment("c1", 5, 5, "four"), comment("c2", 2, 2, "one"), comment("c3", 3, 3, "gone"),
        ];
        const order = threadOrder(codeBlocks(placed(comments), { first: 1, last: 1 }, 6));
        expect(order).toEqual(["c3", "c2", "c1"]);
        expect(stepThread(order, null, 1)).toBe("c3");
        expect(stepThread(order, "c3", 1)).toBe("c2");
        expect(stepThread(order, "c1", 1)).toBe("c3");
        expect(stepThread(order, null, -1)).toBe("c1");
        expect(stepThread(order, "c3", -1)).toBe("c1");
        // A thread that left the file since the last step counts as none.
        expect(stepThread(order, "c9", 1)).toBe("c3");
        expect(stepThread(order, "c9", -1)).toBe("c1");
        expect(stepThread([], null, 1)).toBeNull();
    });

    it("folds a resolved thread to one line of its first message", () => {
        const saying = (id: string, text: string): Comment => ({
            ...comment(id, 1, 1, "zero", "resolved"),
            messages: [{ author: "operator", text, created: "2026-12-07T10:00:00Z" }],
        });
        expect(foldedLine(saying("c3", "Rock should cost 2,\n  as the design says.")))
            .toBe("c3 resolved: Rock should cost 2, as the design says.");
        expect(foldedLine(saying("c4", "word ".repeat(40))))
            .toBe(`c4 resolved: ${"word ".repeat(12).trimEnd()}…`);
    });
});

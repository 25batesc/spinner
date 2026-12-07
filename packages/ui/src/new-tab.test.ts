// Goal: the New tab's page lists the closed panels, the session's pull requests and its
// artifact files, bounded, under one search, and each row says what it is. Method: the
// pure rules of `new-tab.ts` on built views and listings and on the fixture's Refund flow.
import { describe, expect, it } from "vitest";

import type { ChangePr, ChangeView, SessionFileEntry, SessionView } from "@spinner/protocol";

import { initialSessions, session, stackView, view } from "../fixture/data.ts";
import { closePanel, DEFAULT_TREE, EMPTY_NODE } from "./dock.ts";
import {
    entryName, entryPanel, fileEntries, holdsShells, newTabGroup, panelEntries, prEntries,
    searchEntries, searching, sectionRows, SECTION_ROWS, SECTION_ROWS_MAX, type NewTabEntry,
} from "./new-tab.ts";
import { EMPTY_PLUGIN } from "./plugin-stub.ts";
import { setUiPlugins } from "./plugins.ts";
import { terminalAddEntries } from "./terminal.ts";

function pull(number: number, partial: Partial<ChangePr> = {}): ChangePr {
    return {
        repo: "web", number, url: `https://github.com/acme/web/pull/${number}`, state: "open",
        ...partial,
    };
}

function change(id: string, prs: ChangePr[], partial: Partial<ChangeView> = {}): ChangeView {
    return {
        id, title: `Change ${id}`, branch: `feat/${id}`, current: false, state: "PR open",
        stage: "building", needs_human: null, prs, on: null,
        started: "2026-11-01T00:00:00Z", ended: null, ...partial,
    };
}

function made(changes: ChangeView[]): SessionView {
    const base = view(
        "s1", session({ id: "s1", slug: "x", title: "Checkout" }), stackView("s1", "none"),
    );
    return { ...base, changes };
}

function file(path: string, mtime: string): SessionFileEntry {
    return { path, kind: "file", bytes: 10, mtime };
}

const NO_TERMINALS = terminalAddEntries(new Set(), [], {});

describe("the group `⌘T` opens the New tab in", () => {
    const facts = { inSession: true, tree: DEFAULT_TREE, focus: null, last: null };

    it("is the group that holds the keyboard focus", () => {
        expect(newTabGroup({ ...facts, focus: "g-side" })).toBe("g-side");
        expect(newTabGroup({ ...facts, focus: "g-work", last: "g-side" })).toBe("g-work");
    });

    it("is the group that was last active when the focus is in no group", () => {
        expect(newTabGroup({ ...facts, last: "g-side" })).toBe("g-side");
    });

    it("is the first group when the dock knows no last one, or that one is gone", () => {
        expect(newTabGroup(facts)).toBe("g-work");
        expect(newTabGroup({ ...facts, last: "g-gone" })).toBe("g-work");
        expect(newTabGroup({ ...facts, focus: "g-gone", last: "g-side" })).toBe("g-side");
    });

    it("is none where no dock shows: on Home, on a page, and in a dock with no group", () => {
        expect(newTabGroup({ ...facts, inSession: false, focus: "g-side" })).toBeUndefined();
        expect(newTabGroup({ ...facts, tree: { root: EMPTY_NODE }, last: "g-side" }))
            .toBeUndefined();
    });
});

describe("the Panels section", () => {
    it("has Database, which no layout opens, and New terminal under the default layout", () => {
        expect(panelEntries(DEFAULT_TREE, [], NO_TERMINALS)).toEqual([
            { kind: "panel", panel: "database", label: "Database", fresh: false },
            { kind: "panel", panel: "terminal", label: "New terminal", fresh: true },
        ]);
    });

    it("lists each closed panel by its name, before the terminals", () => {
        const tree = closePanel(closePanel(DEFAULT_TREE, "services").tree, "prs").tree;
        expect(panelEntries(tree, [], NO_TERMINALS).map((entry) => entry.label)).toEqual([
            "Services", "PRs", "Database", "New terminal",
        ]);
    });

    it("leaves out a panel that is switched off", () => {
        const tree = closePanel(DEFAULT_TREE, "services").tree;
        expect(panelEntries(tree, ["services"], []).map((entry) => entry.panel))
            .toEqual(["database"]);
    });

    it("lists a plugin's session panel by its label, with no word from the plugin", () => {
        setUiPlugins([{
            ...EMPTY_PLUGIN,
            panels: [{ id: "hello", label: "Hello", Panel: () => null }],
        }]);
        const listed = panelEntries(DEFAULT_TREE, ["database"], []);
        const off = panelEntries(DEFAULT_TREE, ["database", "hello"], []);
        setUiPlugins([]);
        expect(listed).toEqual([{ kind: "panel", panel: "hello", label: "Hello", fresh: false }]);
        expect(entryName(listed[0] ?? { kind: "panel", panel: "", label: "", fresh: false }))
            .toBe("Open the Hello panel");
        expect(off).toEqual([]);
    });

    it("says what a closed Terminal panel holds, as the terminal rules do", () => {
        const tabs = [
            { id: "t1", where: "web", created: "2026-11-01T00:00:00Z", slot: "terminal" },
        ];
        const entries = terminalAddEntries(new Set(), tabs, {});
        const panels = panelEntries(DEFAULT_TREE, ["database"], entries);
        expect(panels.map((entry) => [entry.panel, entry.label, entry.fresh])).toEqual(
            entries.map((entry) => [entry.panel, entry.label, entry.fresh]),
        );
        expect(panels[0]?.fresh).toBe(false);
        expect(panels.at(-1)).toMatchObject({ label: "New terminal", fresh: true });
    });

    it("offers `end` on a closed Terminal panel that holds shells, and on no other row", () => {
        const tabs = [
            { id: "t1", where: "web", created: "2026-11-01T00:00:00Z", slot: "terminal-2" },
        ];
        const tree = closePanel(DEFAULT_TREE, "services").tree;
        const panels = panelEntries(tree, [], terminalAddEntries(new Set(), tabs, {}));
        expect(panels.map((entry) => [entry.label, holdsShells(entry)])).toEqual([
            ["Services", false],
            ["Database", false],
            ["Terminal 2 · web · 1", true],
            ["New terminal", false],
        ]);
    });
});

describe("the Pull requests section", () => {
    const session = made([
        change("c1", [pull(1, { state: "merged", last_activity: "2026-11-05T00:00:00Z" })]),
        change("c2", [pull(2, { last_activity: "2026-11-02T00:00:00Z" })]),
        change("c3", [pull(3, { state: "closed", last_activity: "2026-11-09T00:00:00Z" })]),
        change("c4", [
            pull(4, { last_activity: "2026-11-08T00:00:00Z", title: "Fourth" }),
            pull(5, { repo: "api", state: "draft", last_activity: "2026-11-03T00:00:00Z" }),
        ]),
    ]);

    it("puts the open ones first, the newest first, then merged, then closed", () => {
        expect(prEntries(session).map((entry) => [entry.row.ref, entry.change])).toEqual([
            ["web#4", "c4"], ["api#5", "c4"], ["web#2", "c2"], ["web#1", "c1"], ["web#3", "c3"],
        ]);
    });

    it("counts the fixture's Refund flow in full", () => {
        const refund = initialSessions().find((item) => item.summary.dir === "s17-refund-flow");
        const count = (refund?.changes ?? []).reduce((sum, item) => sum + item.prs.length, 0);
        expect(count).toBeGreaterThan(SECTION_ROWS);
        expect(refund === undefined ? [] : prEntries(refund)).toHaveLength(count);
    });
});

describe("the Files section", () => {
    it("holds the files under artifacts and plans, the last changed first", () => {
        const listing: SessionFileEntry[] = [
            file("MISSION.md", "2026-11-09T00:00:00Z"),
            file("artifacts/a.md", "2026-11-01T00:00:00Z"),
            { path: "artifacts/specs", kind: "dir", bytes: 0, mtime: "2026-11-08T00:00:00Z" },
            file("artifacts/specs/b.md", "2026-11-03T00:00:00Z"),
            file("plans/c.md", "2026-11-02T00:00:00Z"),
            file("design/d.md", "2026-11-07T00:00:00Z"),
            file("artifactsx/e.md", "2026-11-07T00:00:00Z"),
        ];
        expect(fileEntries(listing).map((entry) => [entry.name, entry.folder])).toEqual([
            ["b.md", "artifacts/specs"], ["c.md", "plans"], ["a.md", "artifacts"],
        ]);
    });
});

describe("the bounds of a section", () => {
    const many = Array.from({ length: 130 }, (_, index) => index);

    it("shows 5 rows and counts the rest in `n more`", () => {
        expect(sectionRows(many, false)).toEqual({
            rows: many.slice(0, SECTION_ROWS), more: 125, unshown: 0,
        });
        expect(sectionRows([1, 2, 3, 4, 5], false)).toEqual({
            rows: [1, 2, 3, 4, 5], more: 0, unshown: 0,
        });
    });

    it("shows all in place up to 100, and counts what is past the bound", () => {
        const shown = sectionRows(many, true);
        expect(shown.rows).toHaveLength(SECTION_ROWS_MAX);
        expect(shown).toMatchObject({ more: 0, unshown: 30 });
        expect(sectionRows(many.slice(0, 19), true)).toMatchObject({ more: 0, unshown: 0 });
    });
});

describe("the search", () => {
    const panel: NewTabEntry = {
        kind: "panel", panel: "services", label: "Services", fresh: false,
    };
    const [pr] = prEntries(made([change("c1", [pull(412, { title: "Refund button and form" })])]));
    const [doc] = fileEntries([file("artifacts/specs/Row-Cap.md", "2026-11-01T00:00:00Z")]);
    if (pr === undefined || doc === undefined) {
        throw new Error("the built view has a pull request and the listing a file");
    }
    const entries: NewTabEntry[] = [panel, pr, doc];
    const kinds = (query: string) => searchEntries(entries, query).map((entry) => entry.kind);

    it("keeps everything while the box holds nothing or spaces", () => {
        expect(searching("")).toBe(false);
        expect(searching("  ")).toBe(false);
        expect(searching(" a")).toBe(true);
        expect(kinds("  ")).toEqual(["panel", "pr", "file"]);
    });

    it("reads a panel's name", () => {
        expect(kinds("serv")).toEqual(["panel"]);
    });

    it("reads a pull request's title and its repo#number", () => {
        expect(kinds("button")).toEqual(["pr"]);
        expect(kinds("web#41")).toEqual(["pr"]);
    });

    it("reads a file's name and its path", () => {
        expect(kinds("row-cap")).toEqual(["file"]);
        expect(kinds("artifacts/specs")).toEqual(["file"]);
    });

    it("ignores case, in the text and in the entry", () => {
        expect(kinds("SERVICES")).toEqual(["panel"]);
        expect(kinds("REFUND")).toEqual(["pr"]);
        expect(kinds("row-CAP.MD")).toEqual(["file"]);
        expect(kinds("r")).toEqual(["panel", "pr", "file"]);
    });

    it("keeps nothing for a text no entry has", () => {
        expect(kinds("zebra")).toEqual([]);
    });
});

describe("a row's name and its panel", () => {
    it("says what the row is", () => {
        const [open, draft] = prEntries(made([change("c1", [
            pull(412, { title: "Refund button and form", last_activity: "2026-11-02T00:00:00Z" }),
            pull(9, { state: "draft", title: "Later", last_activity: "2026-11-01T00:00:00Z" }),
        ])]));
        const [nested, top] = fileEntries([
            file("artifacts/refund-notes.md", "2026-11-02T00:00:00Z"),
            file("plans/deep/plan.md", "2026-11-01T00:00:00Z"),
        ]);
        if (
            open === undefined || draft === undefined
            || nested === undefined || top === undefined
        ) {
            throw new Error("two pull requests and two files were built");
        }
        expect(entryName({ kind: "panel", panel: "services", label: "Services", fresh: false }))
            .toBe("Open the Services panel");
        expect(entryName({ kind: "panel", panel: "terminal", label: "New terminal", fresh: true }))
            .toBe("Open a new Terminal panel with a shell");
        expect(entryName(open)).toBe("Pull request web#412: Refund button and form, open");
        expect(entryName(draft)).toBe("Pull request web#9: Later, draft");
        expect(entryName(nested)).toBe("File refund-notes.md in artifacts");
        expect(entryName(top)).toBe("File plan.md in plans/deep");
        expect([open, nested].map(entryPanel)).toEqual(["prs", "library"]);
        expect(entryPanel({ kind: "panel", panel: "terminal-2", label: "x", fresh: true }))
            .toBe("terminal-2");
    });
});

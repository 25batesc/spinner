// Goal: the sessions list is grouped by project in the order of its sort, with the
// sessions without a project last and a gone project under the name it recorded; a fold
// is remembered, bounded and pruned; a folded header says what it hides; Up and Down walk
// headers and rows; a new session takes the project it was asked from; the title bar
// names the project. Method: the pure helpers of `session-groups.ts` on built views.
import { describe, expect, it } from "vitest";

import type { ProjectView, SessionView } from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import {
    CARD_SORTS, visibleSessions, type CardFilter, type CardSort, type ListedSession,
} from "./session-cards.ts";
import {
    askedProject, barProject, boxProject, foldedMarks, foldKey, FOLDS_KEY, FOLDS_MAX, GROUP_HEAD_PX,
    groupLabel, groupSessions, groupStop, listStops, loadFolds, NEW_STOP, newInLabel, nextStop,
    NO_PROJECT, pruneFolds, renameFold, rowStop, saveFolds, SEARCH_STOP, toggleFold,
    type SessionGroup,
} from "./session-groups.ts";
import { ROW_PX } from "./session-list.ts";

const PROJECTS = ["webshop", "arcade", "atlas"];

function made(
    dir: string,
    project: string | undefined,
    partial: Partial<Parameters<typeof session>[0]> = {},
): SessionView {
    const base = session({
        id: dir, slug: "x", title: `Title of ${dir}`,
        last_interaction: "2026-12-01T10:00:00Z", ...partial,
    });
    return view(dir, project === undefined ? base : { ...base, project }, stackView(dir, "none"));
}

function listed(
    dir: string,
    project: string | undefined,
    partial: Partial<Parameters<typeof session>[0]> = {},
    archived = false,
): ListedSession {
    return { dir, view: made(dir, project, partial), archived };
}

// Two projects, a gone one, two sessions without a project, and an archived session.
const ITEMS: ListedSession[] = [
    listed("w1", "webshop", { title: "Refund flow", last_interaction: "2026-12-01T10:00:00Z" }),
    listed("w2", "webshop", { title: "Gift cards", last_interaction: "2026-12-01T07:00:00Z" }),
    listed("a1", "arcade", { title: "Maze", last_interaction: "2026-12-01T11:00:00Z" }),
    listed("n1", undefined, { title: "Notes", last_interaction: "2026-12-01T12:00:00Z" }),
    listed("n2", undefined, { title: "Audit", last_interaction: "2026-12-01T06:00:00Z" }),
    listed("g1", "legacy", { title: "Zip export", last_interaction: "2026-12-01T08:00:00Z" }),
    listed("x1", "webshop", { title: "Old checkout" }, true),
    listed("x2", undefined, { title: "Old script" }, true),
];

function groups(
    sort: CardSort,
    filter: CardFilter = "active",
    query = "",
    changed: Record<string, string> = {},
): SessionGroup[] {
    return groupSessions(visibleSessions(ITEMS, filter, query, sort, changed), PROJECTS);
}

const shape = (list: readonly SessionGroup[]) => (
    list.map((group) => [group.name, ...group.rows.map((row) => row.dir)])
);

describe("the groups of the list", () => {
    it("are one per project that has a session, the sessions without a project last", () => {
        expect(shape(groups("worked"))).toEqual([
            ["arcade", "a1"],
            ["webshop", "w1", "w2"],
            ["legacy", "g1"],
            ["No project", "n1", "n2"],
        ]);
        // `atlas` has no session: it has no header.
        expect(groups("worked").map((group) => group.project))
            .toEqual(["arcade", "webshop", "legacy", NO_PROJECT]);
    });

    it("stand in the order of the sort of their first row, with their rows in that sort", () => {
        expect(shape(groups("name"))).toEqual([
            ["webshop", "w2", "w1"],
            ["arcade", "a1"],
            ["legacy", "g1"],
            ["No project", "n2", "n1"],
        ]);
        // He changed something in a webshop session last: its project is on top.
        const changed = { w2: "2026-12-03T09:00:00.000Z", g1: "2026-12-03T08:00:00.000Z" };
        expect(shape(groups("changed", "active", "", changed))).toEqual([
            ["webshop", "w2", "w1"],
            ["legacy", "g1"],
            ["arcade", "a1"],
            ["No project", "n1", "n2"],
        ]);
        for (const sort of CARD_SORTS) {
            const made = groups(sort);
            expect(made.at(-1)?.project).toBe(NO_PROJECT);
            // Every row is in one group, and a group keeps the order the sort gave its rows.
            const flat = visibleSessions(ITEMS, "active", "", sort, {}).map((row) => row.dir);
            expect(made.flatMap((group) => group.rows).map((row) => row.dir).sort())
                .toEqual([...flat].sort());
            for (const group of made) {
                const dirs = group.rows.map((row) => row.dir);
                expect(dirs).toEqual(flat.filter((dir) => dirs.includes(dir)));
            }
        }
    });

    it("rise when he changes something in one of their sessions, `No project` still last", () => {
        // He changed none: the sort is the last work, as `Last worked` is.
        expect(shape(groups("changed"))).toEqual(shape(groups("worked")));
        const changed = { g1: "2026-12-03T09:00:00.000Z", n2: "2026-12-03T09:30:00.000Z" };
        expect(shape(groups("changed", "active", "", changed))).toEqual([
            ["legacy", "g1"],
            ["arcade", "a1"],
            ["webshop", "w1", "w2"],
            ["No project", "n2", "n1"],
        ]);
    });

    it("keep a gone project under the name it recorded, and say that it is gone", () => {
        const gone = groups("worked").find((group) => group.project === "legacy");
        expect(gone).toMatchObject({ name: "legacy", known: false });
        expect(groups("worked").filter((group) => group.known).map((group) => group.name))
            .toEqual(["arcade", "webshop", "No project"]);
        // Until the daemon answered with the projects, no group counts as gone.
        const early = groupSessions(visibleSessions(ITEMS, "active", "", "worked"), undefined);
        expect(early.every((group) => group.known)).toBe(true);
    });

    it("count their sessions, also under the Archived filter and a search", () => {
        expect(groups("worked").map((group) => group.rows.length)).toEqual([1, 2, 1, 2]);
        expect(shape(groups("worked", "archived"))).toEqual([
            ["webshop", "x1"],
            ["No project", "x2"],
        ]);
        // A group without a match is not there.
        expect(shape(groups("worked", "active", "gift"))).toEqual([["webshop", "w2"]]);
        expect(groups("worked", "active", "nothing has this")).toEqual([]);
        expect(groupSessions([], PROJECTS)).toEqual([]);
    });

    it("have a header lower than a row", () => {
        expect(GROUP_HEAD_PX).toBe(28);
        expect(GROUP_HEAD_PX).toBeLessThan(ROW_PX);
    });
});

describe("a header", () => {
    const webshop: SessionGroup = {
        project: "webshop", name: "webshop", known: true,
        rows: [
            listed("w1", "webshop", { needs_human: "approve the copy" }),
            listed("w2", "webshop"),
            listed("w3", "webshop", { needs_human: "verify locally" }),
            listed("w4", "webshop", { needs_human: "an archived question" }, true),
        ],
    };

    it("says its name, its count and whether it is open, for a screen reader", () => {
        expect(groupLabel(webshop, true, 2)).toBe("webshop, 4 sessions, expanded");
        expect(groupLabel(webshop, false, 0)).toBe("webshop, 4 sessions, collapsed");
        expect(groupLabel(webshop, false, 1)).toBe("webshop, 4 sessions, collapsed, 1 needs you");
        expect(groupLabel(webshop, false, 2)).toBe("webshop, 4 sessions, collapsed, 2 need you");
        const one: SessionGroup = { ...webshop, rows: webshop.rows.slice(0, 1) };
        expect(groupLabel(one, true, 0)).toBe("webshop, 1 session, expanded");
    });

    it("names its `+` by the project a new session takes", () => {
        expect(newInLabel(webshop)).toBe("New session in webshop");
        expect(newInLabel({ ...webshop, project: NO_PROJECT, name: "No project" }))
            .toBe("New session without a project");
    });

    it("folded, counts the sessions that need him and that he has not seen", () => {
        expect(foldedMarks(webshop, undefined, {})).toEqual({ needs: 2, current: false });
        expect(foldedMarks(webshop, undefined, { w1: "approve the copy" }).needs).toBe(1);
        // A line he saw that changed since is not seen.
        expect(foldedMarks(webshop, undefined, { w1: "an older line" }).needs).toBe(2);
        expect(foldedMarks(
            webshop, undefined, { w1: "approve the copy", w3: "verify locally" },
        ).needs).toBe(0);
    });

    it("folded, says that it hides the session he is in", () => {
        expect(foldedMarks(webshop, "w2", {}).current).toBe(true);
        expect(foldedMarks(webshop, "a1", {}).current).toBe(false);
        // An archived session is never the one the dock holds.
        expect(foldedMarks(webshop, "w4", {}).current).toBe(false);
    });
});

function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
    };
}

describe("the fold record", () => {
    it("folds and unfolds a project, the one folded last at the end", () => {
        const one = toggleFold([], "webshop");
        const two = toggleFold(one, NO_PROJECT);
        expect(two).toEqual(["webshop", NO_PROJECT]);
        expect(toggleFold(two, "webshop")).toEqual([NO_PROJECT]);
    });

    it("survives storage under a versioned key", () => {
        const storage = memory();
        saveFolds(storage, ["webshop", NO_PROJECT]);
        expect(FOLDS_KEY).toBe("spinner.session-folds.v1");
        expect(storage.getItem(FOLDS_KEY)).toBe("[\"webshop\",\"\"]");
        expect(loadFolds(storage)).toEqual(["webshop", NO_PROJECT]);
        expect(loadFolds(memory())).toEqual([]);
        expect(loadFolds(undefined)).toEqual([]);
    });

    it("reads a broken stored value as no fold", () => {
        for (const raw of ["{", "null", "{\"webshop\":true}", "[1,2]", "[\"a\",null]", "7"]) {
            expect(loadFolds(memory({ [FOLDS_KEY]: raw }))).toEqual([]);
        }
        expect(loadFolds(memory({ [FOLDS_KEY]: "[\"a\",\"a\",\"b\"]" }))).toEqual(["a", "b"]);
    });

    it("keeps at most FOLDS_MAX names: the ones folded last", () => {
        const many = Array.from({ length: FOLDS_MAX + 5 }, (_, index) => `p${index}`);
        expect(FOLDS_MAX).toBe(200);
        expect(pruneFolds(many, undefined)).toEqual(many.slice(5));
        expect(loadFolds(memory({ [FOLDS_KEY]: JSON.stringify(many) }))).toEqual(many.slice(5));
    });

    it("drops the projects that are gone on a write, and never the group without one", () => {
        const folds = ["webshop", "deleted", NO_PROJECT, "legacy"];
        // `legacy` is gone as a project, but a session still records it: its group is drawn.
        expect(pruneFolds(folds, [...PROJECTS, "legacy"]))
            .toEqual(["webshop", NO_PROJECT, "legacy"]);
        expect(pruneFolds(folds, [])).toEqual([NO_PROJECT]);
        // The projects have not loaded: nothing is known to be gone.
        expect(pruneFolds(folds, undefined)).toEqual(folds);
    });

    it("keeps a renamed project's fold under its new name, in its place", () => {
        expect(renameFold(["arcade", "webshop", NO_PROJECT], "webshop", "storefront"))
            .toEqual(["arcade", "storefront", NO_PROJECT]);
        // A group that was open stays open: the record is the same one.
        const open = ["arcade"];
        expect(renameFold(open, "webshop", "storefront")).toBe(open);
    });
});

describe("the keyboard walk", () => {
    const rows = visibleSessions(ITEMS, "active", "", "worked");
    const made = groupSessions(rows, PROJECTS);

    it("goes over headers and rows in order, and skips the rows of a folded group", () => {
        expect(listStops(true, rows, made, [])).toEqual([
            NEW_STOP,
            groupStop("arcade"), rowStop("a1"),
            groupStop("webshop"), rowStop("w1"), rowStop("w2"),
            groupStop("legacy"), rowStop("g1"),
            groupStop(NO_PROJECT), rowStop("n1"), rowStop("n2"),
        ]);
        expect(listStops(false, rows, made, ["webshop", NO_PROJECT])).toEqual([
            groupStop("arcade"), rowStop("a1"),
            groupStop("webshop"),
            groupStop("legacy"), rowStop("g1"),
            groupStop(NO_PROJECT),
        ]);
    });

    it("is the rows alone in a flat list", () => {
        expect(listStops(true, rows, null, ["webshop"])).toEqual([
            NEW_STOP, rowStop("n1"), rowStop("a1"), rowStop("w1"), rowStop("g1"), rowStop("w2"),
            rowStop("n2"),
        ]);
    });

    it("steps down and up, to the search box above the first stop, and stops at the ends", () => {
        const stops = listStops(true, rows, made, ["webshop"]);
        expect(nextStop(stops, null, 1)).toBe(NEW_STOP);
        expect(nextStop(stops, NEW_STOP, 1)).toBe(groupStop("arcade"));
        expect(nextStop(stops, groupStop("webshop"), 1)).toBe(groupStop("legacy"));
        expect(nextStop(stops, groupStop("legacy"), -1)).toBe(groupStop("webshop"));
        expect(nextStop(stops, NEW_STOP, -1)).toBe(SEARCH_STOP);
        expect(nextStop(stops, null, -1)).toBeNull();
        expect(nextStop(stops, rowStop("n2"), 1)).toBeNull();
        // A stop that is not in the list (a row that just left) goes nowhere.
        expect(nextStop(stops, rowStop("w1"), 1)).toBeNull();
    });

    it("takes Right and Left on a header as a tree does", () => {
        expect(foldKey("ArrowRight", false)).toBe(true);
        expect(foldKey("ArrowLeft", true)).toBe(false);
        expect(foldKey("ArrowRight", true)).toBeNull();
        expect(foldKey("ArrowLeft", false)).toBeNull();
        expect(foldKey("ArrowDown", true)).toBeNull();
    });
});

function project(name: string): ProjectView {
    return {
        name, path: `/home/fixture/.spinner/projects/${name}/spinner.yaml`, source: "home",
        repos: [], services: [],
    };
}

describe("the project of a new session", () => {
    const projects = [project("webshop"), project("arcade")];
    const webshop = "/home/fixture/.spinner/projects/webshop/spinner.yaml";

    it("is the group's from a header's `+`, and none for the group without a project", () => {
        expect(askedProject({ kind: "group", project: "webshop" }, projects)).toBe(webshop);
        expect(askedProject({ kind: "group", project: NO_PROJECT }, projects)).toBe("");
    });

    it("is none from the list's own `+ New session`, whatever the box had", () => {
        const empty = { text: "", project: webshop };
        expect(boxProject({ kind: "list" }, projects, empty, "")).toBe("");
        // Settings names a default project: a fresh box starts from it.
        const arcade = "/home/fixture/.spinner/projects/arcade/spinner.yaml";
        expect(boxProject({ kind: "list" }, projects, empty, arcade)).toBe(arcade);
    });

    it("keeps the project of a box he is writing in", () => {
        const writing = { text: "Add a gift note", project: webshop };
        expect(boxProject({ kind: "list" }, projects, writing, "")).toBe(webshop);
    });

    it("takes the header's project also over a box he is writing in", () => {
        const writing = { text: "Add a gift note", project: "" };
        expect(boxProject({ kind: "group", project: "webshop" }, projects, writing, ""))
            .toBe(webshop);
    });

    it("stays what the box has for a project that is gone", () => {
        expect(askedProject({ kind: "group", project: "legacy" }, projects)).toBeUndefined();
        // The projects have not loaded: there is no spec to name yet.
        expect(askedProject({ kind: "group", project: "webshop" }, [])).toBeUndefined();
        const box = { text: "", project: webshop };
        expect(boxProject({ kind: "group", project: "legacy" }, projects, box, "")).toBe(webshop);
    });
});

describe("the title bar's project", () => {
    it("is the session's project, as a link to its page", () => {
        expect(barProject(made("w1", "webshop"), PROJECTS))
            .toEqual({ name: "webshop", href: "#/projects/webshop" });
        expect(barProject(made("w1", "web shop"), undefined))
            .toEqual({ name: "web shop", href: "#/projects/web%20shop" });
    });

    it("is nothing for a session without a project and for no session", () => {
        expect(barProject(made("n1", undefined), PROJECTS)).toBeNull();
        expect(barProject(undefined, PROJECTS)).toBeNull();
    });

    it("is a name without a link for a project that is gone", () => {
        expect(barProject(made("g1", "legacy"), PROJECTS)).toEqual({ name: "legacy", href: null });
    });
});

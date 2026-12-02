// Goal: the sessions drawer is the window's, pinned: its choice (open, width, side) survives
// storage and bad input; a narrow window draws the strip and does not overwrite the choice;
// it shows in every session and on every main-view page but the Sessions tab; the strip
// counts the OTHER sessions that newly need the operator and marks the ones that need him
// or are working, bounded by its height. Method: the pure functions over the fixture's
// sessions, with the fields under test set here.
import { describe, expect, it } from "vitest";

import type { SessionView } from "@spinner/protocol";

import { session as fixtureSession, stackView, view } from "../fixture/data.ts";
import {
    clampWidth, defaultDrawer, draggedWidth, drawerColumns, drawerOpen, drawerShows,
    drawerSpace,
    DRAWER_MAX_W, DRAWER_MIN_W, DRAWER_NARROW_PX, DRAWER_STORAGE_KEY, DRAWER_STRIP_PX,
    isNarrow, loadDrawer, markInitials, markLabel, markRoom, MARK_PX, parseDrawer, saveDrawer,
    stripCount, stripMarks, toggleDrawer, type DrawerState,
} from "./drawer.ts";
import { markSeen } from "./sidebar.ts";

function session(dir: string, state: "needs" | "working" | "quiet", title = dir): SessionView {
    const base = fixtureSession({
        id: dir,
        slug: "x",
        title,
        needs_human: state === "needs" ? `look at ${dir}` : null,
        agents: {
            lead: {
                harness: "rpc", model: "m", process: state === "working" ? "running" : "exited",
            },
        },
    });
    return view(dir, base, stackView(dir, "none"));
}

function listed(...views: SessionView[]): [string, SessionView][] {
    return views.map((item) => [item.summary.dir, item]);
}

const LIST = listed(
    session("s1", "working", "Refund flow"), session("s2", "needs", "CSV export"),
    session("s3", "quiet"), session("s4", "needs"), session("s5", "working"),
);

function memory(initial: Record<string, string> = {}) {
    const store = { ...initial };
    return {
        store,
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => {
            store[key] = value;
        },
    };
}

describe("the drawer's stored choice", () => {
    it("starts as a strip at the left edge", () => {
        expect(defaultDrawer()).toMatchObject({ open: false, side: "left" });
        expect(loadDrawer(undefined)).toEqual(defaultDrawer());
        expect(loadDrawer(memory())).toEqual(defaultDrawer());
    });

    it("survives a save and a load", () => {
        const storage = memory();
        const chosen: DrawerState = { open: true, width: 340, side: "right" };
        saveDrawer(storage, chosen);
        expect(loadDrawer(storage)).toEqual(chosen);
    });

    it("reads each field by itself and falls back from bad input", () => {
        expect(parseDrawer({ open: true })).toEqual({ ...defaultDrawer(), open: true });
        expect(parseDrawer({ side: "right", width: "wide" }))
            .toEqual({ ...defaultDrawer(), side: "right" });
        expect(parseDrawer({ side: "top", open: 1, width: Number.NaN })).toEqual(defaultDrawer());
        expect(parseDrawer(null)).toEqual(defaultDrawer());
        expect(parseDrawer(["right"])).toEqual(defaultDrawer());
        expect(loadDrawer(memory({ [DRAWER_STORAGE_KEY]: "{" }))).toEqual(defaultDrawer());
    });

    it("keeps the width between its bounds, stored or dragged", () => {
        expect(clampWidth(100)).toBe(DRAWER_MIN_W);
        expect(clampWidth(900)).toBe(DRAWER_MAX_W);
        expect(clampWidth(300.4)).toBe(300);
        expect(parseDrawer({ width: 5000 }).width).toBe(DRAWER_MAX_W);
    });

    it("grows as its inner edge moves away from the window's edge it stands at", () => {
        expect(draggedWidth("right", 280, -40)).toBe(320);
        expect(draggedWidth("right", 280, 40)).toBe(240);
        expect(draggedWidth("left", 280, 40)).toBe(320);
        expect(draggedWidth("left", 280, -400)).toBe(DRAWER_MIN_W);
        expect(draggedWidth("right", 280, -400)).toBe(DRAWER_MAX_W);
    });
});

describe("the narrow window", () => {
    const open: DrawerState = { open: true, width: 300, side: "right" };

    it("is a window under the named width", () => {
        expect(isNarrow(DRAWER_NARROW_PX - 1)).toBe(true);
        expect(isNarrow(DRAWER_NARROW_PX)).toBe(false);
    });

    it("draws the strip in a narrow window and the choice in a wide one", () => {
        expect(drawerOpen(open, false, false)).toBe(true);
        expect(drawerOpen(open, true, false)).toBe(false);
        expect(drawerOpen({ ...open, open: false }, false, false)).toBe(false);
        expect(drawerSpace(open, true)).toBe(300);
        expect(drawerSpace(open, false)).toBe(DRAWER_STRIP_PX);
    });

    it("gives the drawer the column at its edge, and the work the rest", () => {
        expect(drawerColumns("right", 300)).toBe("minmax(0, 1fr) 300px");
        expect(drawerColumns("left", DRAWER_STRIP_PX)).toBe("36px minmax(0, 1fr)");
    });

    it("toggles the stored choice in a wide window", () => {
        expect(toggleDrawer(open, false, false)).toEqual({
            state: { ...open, open: false }, pulled: false,
        });
        expect(toggleDrawer({ ...open, open: false }, false, false).state.open).toBe(true);
    });

    it("pulls the list out in a narrow window without touching the stored choice", () => {
        const closed = { ...open, open: false };
        const pulled = toggleDrawer(closed, true, false);
        expect(pulled).toEqual({ state: closed, pulled: true });
        expect(drawerOpen(pulled.state, true, pulled.pulled)).toBe(true);
        // Pushed back in, and the choice he made in the wide window is still his.
        const back = toggleDrawer(open, true, true);
        expect(back).toEqual({ state: open, pulled: false });
        expect(drawerOpen(back.state, false, back.pulled)).toBe(true);
    });
});

describe("where the drawer shows", () => {
    it("shows in a session whatever the main view's page is", () => {
        expect(drawerShows("session", "sessions", 3)).toBe(true);
        // The first session is being made: its creating view is a session already.
        expect(drawerShows("session", "new", 0)).toBe(true);
    });

    it("shows on every page of the main view but the Sessions tab, which is the list", () => {
        expect(drawerShows("main", "sessions", 3)).toBe(false);
        for (const tab of ["projects", "settings", "plugin", "new", "archive"] as const) {
            expect(drawerShows("main", tab, 3)).toBe(true);
        }
    });

    it("does not show at the main view while there is no session to go into", () => {
        expect(drawerShows("main", "projects", 0)).toBe(false);
        expect(drawerShows("main", "sessions", 0)).toBe(false);
    });
});

describe("the count at the top of the strip", () => {
    it("counts the other sessions that need him, not the one he is in", () => {
        expect(stripCount(LIST, {}, "s1")).toBe(2);
        expect(stripCount(LIST, {}, "s2")).toBe(1);
        // At the main view he is in none of them.
        expect(stripCount(LIST, {}, undefined)).toBe(2);
    });

    it("leaves out a line he has seen, until the line changes", () => {
        const seen = markSeen({}, "s4", LIST[3]?.[1]);
        expect(stripCount(LIST, seen, "s1")).toBe(1);
        const changed = session("s4", "needs");
        changed.summary.session.needs_human = "a new question";
        const list = LIST.map((row): [string, SessionView] => (
            row[0] === "s4" ? ["s4", changed] : row
        ));
        expect(stripCount(list, seen, "s1")).toBe(2);
    });
});

describe("the marks of the strip", () => {
    it("marks every session: the ones that need him, then the working, then the quiet", () => {
        const { marks, more } = stripMarks(LIST, 10);
        expect(marks.map((mark) => [mark.dir, mark.state])).toEqual([
            ["s2", "needs"], ["s4", "needs"], ["s1", "working"], ["s5", "working"],
            ["s3", "quiet"],
        ]);
        expect(more).toBe(0);
    });

    it("names a session by two letters of its title", () => {
        expect(markInitials("Refund flow")).toBe("RF");
        expect(markInitials("third-party confidence and stakeholder UI")).toBe("TP");
        expect(markInitials("Checkout")).toBe("Ch");
        expect(markInitials("  CSV export \u00b7 seeded")).toBe("CE");
        expect(markInitials("x")).toBe("X");
        expect(markInitials("\u00e9t\u00e9 2026")).toBe("\u00c92");
        // A title of signs only still gets a mark he can press.
        expect(markInitials("...")).toBe("?");
        expect(stripMarks(LIST, 10).marks[0]?.initials).toBe("CE");
    });

    it("names a mark by its session's title and its state", () => {
        const [first, , third] = stripMarks(LIST, 10).marks;
        expect(first === undefined ? "" : markLabel(first)).toBe("CSV export: needs you");
        expect(third === undefined ? "" : markLabel(third)).toBe("Refund flow: working");
    });

    it("gives the last place to +n when the marks do not fit", () => {
        const { marks, more } = stripMarks(LIST, 3);
        expect(marks.map((mark) => mark.dir)).toEqual(["s2", "s4"]);
        expect(more).toBe(3);
        // Exactly as many as fit: no +n.
        expect(stripMarks(LIST, 5).more).toBe(0);
        // No room at all: everything is behind the +n.
        expect(stripMarks(LIST, 0)).toEqual({ marks: [], more: 5 });
        expect(stripMarks(LIST, 1)).toEqual({ marks: [], more: 5 });
    });

    it("fits as many marks as whole targets go into the strip's height", () => {
        expect(MARK_PX).toBeGreaterThanOrEqual(20);
        expect(markRoom(MARK_PX * 5 + 7)).toBe(5);
        expect(markRoom(MARK_PX - 1)).toBe(0);
        expect(markRoom(-10)).toBe(0);
    });
});

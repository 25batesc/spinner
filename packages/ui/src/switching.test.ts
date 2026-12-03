// Goal: the switcher groups a session by who has to act; `⌘J` walks the sessions that need him
// in list order; the window's three shortcuts hold everywhere with `⌘` and outside text
// with Ctrl; Escape on Home or on a page returns to the session he came from. Method: the pure
// functions over the fixture's sessions, with the fields under test set here.
import { describe, expect, it } from "vitest";

import type { SessionView } from "@spinner/protocol";

import { session as fixtureSession, stackView, view } from "../fixture/data.ts";
import {
    appShortcut, escapeGoes, groupByState, nextNeeding, sessionState,
    stepIndex, switchGroups, type ShortcutKey,
} from "./switching.ts";

/** A session in one state: `needs` has a line for him, `working` a running lead. */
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
    return views.map((view) => [view.summary.dir, view]);
}

const LIST = listed(
    session("s1", "working"), session("s2", "needs"), session("s3", "quiet"),
    session("s4", "needs"), session("s5", "working"),
);

describe("the state of a session", () => {
    it("is Needs you, Working or Quiet, and needing him wins over a working agent", () => {
        expect(LIST.map(([, view]) => sessionState(view)))
            .toEqual(["working", "needs", "quiet", "needs", "working"]);
        const both = session("s9", "working");
        both.summary.session.needs_human = "approve the copy";
        expect(sessionState(both)).toBe("needs");
    });

    it("groups in the order Needs you, Working, Quiet and keeps the list's order inside", () => {
        const groups = groupByState(LIST, ([, view]) => view);
        expect(groups.map((group) => [group.state, group.items.map(([dir]) => dir)])).toEqual([
            ["needs", ["s2", "s4"]], ["working", ["s1", "s5"]], ["quiet", ["s3"]],
        ]);
        // A state without a session has no group, so no empty heading is drawn.
        expect(groupByState(LIST.slice(0, 1), ([, view]) => view).map((group) => group.state))
            .toEqual(["working"]);
    });

    it("filters the switcher's rows by what he types", () => {
        const list = listed(session("s1", "needs", "Refund flow"), session("s2", "quiet", "CSV"));
        expect(switchGroups(list, "").map((group) => group.state)).toEqual(["needs", "quiet"]);
        expect(switchGroups(list, "csv").flatMap((group) => group.items.map(([dir]) => dir)))
            .toEqual(["s2"]);
        expect(switchGroups(list, "nothing")).toEqual([]);
    });

    it("moves the switcher's mark by one row and wraps", () => {
        expect(stepIndex(0, 1, 3)).toBe(1);
        expect(stepIndex(2, 1, 3)).toBe(0);
        expect(stepIndex(0, -1, 3)).toBe(2);
        expect(stepIndex(0, 1, 0)).toBe(0);
    });
});

describe("the next session that needs him", () => {
    it("is the next one in list order and wraps", () => {
        expect(nextNeeding(LIST, "s1")).toBe("s2");
        expect(nextNeeding(LIST, "s2")).toBe("s4");
        expect(nextNeeding(LIST, "s4")).toBe("s2");
        expect(nextNeeding(LIST, "s5")).toBe("s2");
    });

    it("is the first from Home or a page, and none when no other session needs him", () => {
        expect(nextNeeding(LIST, undefined)).toBe("s2");
        const one = listed(session("s1", "working"), session("s2", "needs"));
        expect(nextNeeding(one, "s2")).toBeUndefined();
        expect(nextNeeding(listed(session("s1", "quiet")), undefined)).toBeUndefined();
    });
});

describe("the window's shortcuts", () => {
    const none: ShortcutKey = {
        key: "", meta: false, ctrl: false, shift: false, alt: false, typing: false,
    };

    it("answers Cmd+K, Cmd+J and Cmd+Shift+H, also while he types", () => {
        for (const typing of [false, true]) {
            expect(appShortcut({ ...none, meta: true, typing, key: "k" })).toBe("switcher");
            expect(appShortcut({ ...none, meta: true, typing, key: "j" })).toBe("next-needs");
            expect(appShortcut({ ...none, meta: true, typing, key: "n" })).toBe("new-session");
            expect(appShortcut({ ...none, meta: true, typing, key: "t" })).toBe("new-tab");
        }
    });

    it("answers the same keys with Ctrl only outside a text box, a terminal and a dialog", () => {
        expect(appShortcut({ ...none, ctrl: true, key: "k" })).toBe("switcher");
        expect(appShortcut({ ...none, ctrl: true, key: "j" })).toBe("next-needs");
        expect(appShortcut({ ...none, ctrl: true, key: "n" })).toBe("new-session");
        expect(appShortcut({ ...none, ctrl: true, key: "t" })).toBe("new-tab");
        expect(appShortcut({ ...none, ctrl: true, typing: true, key: "t" })).toBeNull();
        expect(appShortcut({ ...none, ctrl: true, typing: true, key: "n" })).toBeNull();
        expect(appShortcut({ ...none, ctrl: true, typing: true, key: "k" })).toBeNull();
        expect(appShortcut({ ...none, ctrl: true, typing: true, key: "j" })).toBeNull();
    });

    it("leaves every other key alone", () => {
        expect(appShortcut({ ...none, key: "k" })).toBeNull();
        expect(appShortcut({ ...none, meta: true, key: "h" })).toBeNull();
        // The key of the main view is gone with it; a new window's `⌘⇧N` is not ours.
        expect(appShortcut({ ...none, meta: true, shift: true, key: "H" })).toBeNull();
        expect(appShortcut({ ...none, meta: true, shift: true, key: "N" })).toBeNull();
        // `⌘⇧T` is a browser's closed tab, not the dock's New tab.
        expect(appShortcut({ ...none, meta: true, shift: true, key: "T" })).toBeNull();
        expect(appShortcut({ ...none, meta: true, shift: true, key: "k" })).toBeNull();
        expect(appShortcut({ ...none, meta: true, alt: true, key: "j" })).toBeNull();
        expect(appShortcut({ ...none, meta: true, ctrl: true, key: "k" })).toBeNull();
        expect(appShortcut({ ...none, meta: true, key: "b" })).toBeNull();
    });
});

describe("Escape on Home and on a page", () => {
    const page = { home: false, drafting: false, typing: false, cameFrom: "s1" };

    it("returns from a page to the session he came from, and to Home without one", () => {
        expect(escapeGoes(page)).toBe("session");
        expect(escapeGoes({ ...page, cameFrom: undefined })).toBe("home");
    });

    it("belongs to a text box, a menu or a dialog while he is in one", () => {
        expect(escapeGoes({ ...page, typing: true })).toBeNull();
    });

    it("leaves an empty start box, and keeps one that holds a draft", () => {
        const home = { ...page, home: true, typing: true };
        expect(escapeGoes(home)).toBe("session");
        expect(escapeGoes({ ...home, drafting: true })).toBeNull();
        // Home is where Escape ends: without a session to return to it stays.
        expect(escapeGoes({ ...home, cameFrom: undefined })).toBeNull();
    });
});

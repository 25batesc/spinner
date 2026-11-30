// The focus record (s020): a reload restores the session the middle pane showed. The tests use
// the fixture's sessions, sorted as the App sorts them.
import { describe, expect, it } from "vitest";

import { initialSessions } from "../fixture/data.ts";
import {
    FOCUS_KEY,
    focusedDir,
    loadFocus,
    nextAfter,
    NO_FOCUS,
    saveFocus,
    type FocusStorage,
} from "./focus.ts";
import { initialState, reduce, sortedSessions } from "./state.ts";

function memory(initial: Record<string, string> = {}): FocusStorage & { store: typeof initial } {
    const store = { ...initial };
    return {
        store,
        getItem: (key) => store[key] ?? null,
        setItem: (key, value) => {
            store[key] = value;
        },
    };
}

const all = initialSessions();
const sorted = sortedSessions(reduce(initialState, { kind: "snapshot", sessions: all }));

describe("focusedDir", () => {
    it("starts on the first session and shows the one picked", () => {
        expect(focusedDir(NO_FOCUS, sorted)).toBe(sorted[0]?.[0]);
        expect(focusedDir({ session: "s001-bootstrap" }, sorted)).toBe("s001-bootstrap");
    });

    it("falls back to the first session when the selection is gone, and to none at all", () => {
        expect(focusedDir({ session: "s999-gone" }, sorted)).toBe(sorted[0]?.[0]);
        expect(focusedDir(NO_FOCUS, [])).toBeUndefined();
    });
});

describe("loadFocus and saveFocus", () => {
    it("round-trips the record through storage", () => {
        const storage = memory();
        saveFocus(storage, { session: "s001-bootstrap" });
        expect(Object.keys(storage.store)).toEqual([FOCUS_KEY]);
        expect(loadFocus(storage)).toEqual({ session: "s001-bootstrap" });
    });

    it("reads no selection from a missing, broken or partial record", () => {
        expect(loadFocus(undefined)).toEqual(NO_FOCUS);
        expect(loadFocus(memory())).toEqual(NO_FOCUS);
        expect(loadFocus(memory({ [FOCUS_KEY]: "{not json" }))).toEqual(NO_FOCUS);
        const wrong = memory({ [FOCUS_KEY]: JSON.stringify({ session: 7 }) });
        expect(loadFocus(wrong)).toEqual(NO_FOCUS);
    });

    it("keeps the session of a record written before reviews were removed", () => {
        const old = { panel: "reviews", session: "s001-bootstrap", review: "r51-peanut-51" };
        const storage = memory({ [FOCUS_KEY]: JSON.stringify(old) });
        expect(loadFocus(storage)).toEqual({ session: "s001-bootstrap" });
    });

    it("does not throw when the storage refuses the write", () => {
        const full: FocusStorage = {
            getItem: () => null,
            setItem: () => {
                throw new Error("quota");
            },
        };
        expect(() => saveFocus(full, NO_FOCUS)).not.toThrow();
    });
});

describe("nextAfter", () => {
    const dirs = ["s001", "s002", "s003"];

    it("moves to the next row, or to the row before the last one", () => {
        expect(nextAfter(dirs, "s001")).toBe("s002");
        expect(nextAfter(dirs, "s002")).toBe("s003");
        expect(nextAfter(dirs, "s003")).toBe("s002");
    });

    it("moves nowhere from the only row or from a row outside the list", () => {
        expect(nextAfter(["s001"], "s001")).toBeUndefined();
        expect(nextAfter(dirs, "s404")).toBeUndefined();
        expect(nextAfter([], "s001")).toBeUndefined();
    });
});

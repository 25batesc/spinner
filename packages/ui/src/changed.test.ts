// Goal: the record of when the operator last changed something in each session keeps the
// last change per session, stays bounded, orders the changed sessions before the others,
// survives storage and a broken stored value, and starts from the old record of openings
// in a window that has no record of its own yet. Method: the pure helpers on plain records.
import { describe, expect, it } from "vitest";

import {
    CHANGED_KEY, CHANGED_MAX, compareChanged, heldChanged, loadChanged, mergeChanged, OPENED_KEY,
    pruneChanged, recordChange, saveChanged,
    type Changed,
} from "./changed.ts";

function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    const reads: string[] = [];
    return {
        reads,
        getItem: (key: string) => {
            reads.push(key);
            return data.get(key) ?? null;
        },
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
    };
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 12, minute));

describe("recording a change", () => {
    it("keeps the time of the last change in each session", () => {
        const live = ["a", "b"];
        const first = recordChange({}, "a", at(1), live);
        const second = recordChange(first, "b", at(2), live);
        const again = recordChange(second, "a", at(3), live);
        expect(first).toEqual({ a: "2026-12-03T12:01:00.000Z" });
        expect(again).toEqual({ a: "2026-12-03T12:03:00.000Z", b: "2026-12-03T12:02:00.000Z" });
        // The earlier records are not changed in place.
        expect(second["a"]).toBe("2026-12-03T12:01:00.000Z");
    });

    it("drops the sessions that no longer exist when it writes", () => {
        const old: Changed = { gone: at(1).toISOString(), kept: at(2).toISOString() };
        expect(Object.keys(recordChange(old, "new", at(3), ["kept", "new"])).sort())
            .toEqual(["kept", "new"]);
    });

    it("keeps every entry while the list of sessions has not loaded", () => {
        const changed = recordChange({}, "a", at(1), ["a"]);
        expect(recordChange(changed, "b", at(2), [])).toEqual({
            a: at(1).toISOString(), b: at(2).toISOString(),
        });
    });
});

describe("the bound of the record", () => {
    it("keeps the most recent changes and drops the oldest first", () => {
        const dirs = Array.from({ length: CHANGED_MAX + 3 }, (_, index) => `s${index}`);
        const full: Changed = Object.fromEntries(
            dirs.map((dir, index) => [dir, at(index).toISOString()]),
        );
        const pruned = pruneChanged(full, dirs);
        expect(Object.keys(pruned)).toHaveLength(CHANGED_MAX);
        expect(pruned["s0"]).toBeUndefined();
        expect(pruned["s2"]).toBeUndefined();
        expect(pruned["s3"]).toBe(full["s3"]);
        expect(pruned[`s${CHANGED_MAX + 2}`]).toBe(full[`s${CHANGED_MAX + 2}`]);
    });
});

describe("the order by the last change", () => {
    const changed: Changed = { a: at(5).toISOString(), b: at(9).toISOString() };

    it("puts the session changed later first", () => {
        expect(compareChanged(changed, "b", "a")).toBeLessThan(0);
        expect(compareChanged(changed, "a", "b")).toBeGreaterThan(0);
        expect(["a", "c", "b"].sort((x, y) => compareChanged(changed, x, y)))
            .toEqual(["b", "a", "c"]);
    });

    it("puts a never-changed session after the changed ones; two such are the caller's", () => {
        expect(compareChanged(changed, "a", "never")).toBeLessThan(0);
        expect(compareChanged(changed, "never", "a")).toBeGreaterThan(0);
        expect(compareChanged(changed, "never", "other")).toBe(0);
    });
});

describe("the record a held list reads", () => {
    const settled: Changed = { a: at(1).toISOString(), b: at(2).toISOString() };
    const known = ["a", "b", "c"];

    it("keeps a change in a session the list already had, so its row does not move", () => {
        const changed = { ...settled, a: at(9).toISOString(), c: at(8).toISOString() };
        expect(heldChanged(settled, changed, known)).toBe(settled);
    });

    it("takes the change of a session he has just started: its row goes first at once", () => {
        const changed = { ...settled, a: at(9).toISOString(), fresh: at(7).toISOString() };
        const read = heldChanged(settled, changed, known);
        expect(read).toEqual({ ...settled, fresh: at(7).toISOString() });
        expect(["a", "b", "fresh"].sort((x, y) => compareChanged(read, x, y))[0]).toBe("fresh");
        // The same record again changes nothing, so the list does not draw twice.
        expect(heldChanged(read, changed, known)).toBe(read);
    });
});

describe("the stored record", () => {
    it("is read back as written, under its own key", () => {
        const storage = memory();
        const changed = recordChange({}, "a", at(1), ["a"]);
        saveChanged(storage, changed);
        expect(storage.getItem(CHANGED_KEY)).toBe(JSON.stringify(changed));
        expect(storage.getItem(OPENED_KEY)).toBeNull();
        expect(loadChanged(storage)).toEqual(changed);
    });

    it("is empty without a storage, without a record, and for a broken value", () => {
        expect(loadChanged(undefined)).toEqual({});
        expect(loadChanged(memory())).toEqual({});
        for (const broken of ["{", "null", "[]", "\"text\"", "7"]) {
            expect(loadChanged(memory({ [CHANGED_KEY]: broken }))).toEqual({});
        }
        expect(() => saveChanged(undefined, {})).not.toThrow();
    });

    it("does not throw when the storage refuses the write", () => {
        const full = {
            getItem: () => null,
            setItem: () => {
                throw new Error("QuotaExceededError");
            },
        };
        expect(() => saveChanged(full, { a: at(1).toISOString() })).not.toThrow();
    });

    it("merges two windows' records by the later change of each session", () => {
        const here = { a: at(1).toISOString(), b: at(5).toISOString() };
        const stored = { a: at(3).toISOString(), c: at(2).toISOString() };
        expect(mergeChanged(here, stored)).toEqual({
            a: at(3).toISOString(), b: at(5).toISOString(), c: at(2).toISOString(),
        });
        expect(mergeChanged(here, {})).toEqual(here);
    });

    it("drops the entries that are not a time and keeps the rest", () => {
        const stored = JSON.stringify({
            good: "2026-12-03T12:01:00.000Z", number: 7, word: "yesterday", none: null,
        });
        expect(loadChanged(memory({ [CHANGED_KEY]: stored })))
            .toEqual({ good: "2026-12-03T12:01:00.000Z" });
    });
});

describe("a window that has the old record of openings only", () => {
    const opened = { a: at(1).toISOString(), b: at(4).toISOString() };

    it("starts from the old record's times, so his order does not jump", () => {
        const storage = memory({ [OPENED_KEY]: JSON.stringify(opened) });
        expect(loadChanged(storage)).toEqual(opened);
        expect(["a", "c", "b"].sort((x, y) => compareChanged(loadChanged(storage), x, y)))
            .toEqual(["b", "a", "c"]);
    });

    it("reads the old record once: after the first write the new key alone is read", () => {
        const storage = memory({ [OPENED_KEY]: JSON.stringify(opened) });
        const changed = recordChange(loadChanged(storage), "a", at(9), ["a", "b"]);
        saveChanged(storage, changed);
        // The old record is kept as it was, and a later opening written by an older build
        // of the app no longer reaches the order.
        expect(storage.getItem(OPENED_KEY)).toBe(JSON.stringify(opened));
        storage.setItem(OPENED_KEY, JSON.stringify({ c: at(30).toISOString() }));
        storage.reads.length = 0;
        expect(loadChanged(storage)).toEqual({ a: at(9).toISOString(), b: at(4).toISOString() });
        expect(storage.reads).toEqual([CHANGED_KEY]);
    });

    it("does not go back to the old record for a new one that is empty or broken", () => {
        const old = JSON.stringify(opened);
        expect(loadChanged(memory({ [OPENED_KEY]: old, [CHANGED_KEY]: "{}" }))).toEqual({});
        expect(loadChanged(memory({ [OPENED_KEY]: old, [CHANGED_KEY]: "{" }))).toEqual({});
    });

    it("is empty when the old record is broken too", () => {
        expect(loadChanged(memory({ [OPENED_KEY]: "[" }))).toEqual({});
    });
});

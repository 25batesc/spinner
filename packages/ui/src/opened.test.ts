// Goal: the record of when the operator opened each session keeps the last entry per
// session, stays bounded, orders the opened sessions before the others, and survives
// storage and a broken stored value. Method: the pure helpers on plain records.
import { describe, expect, it } from "vitest";

import {
    compareOpened, lastOpened, loadOpened, mergeOpened, OPENED_KEY, OPENED_MAX, pruneOpened,
    recordOpening, saveOpened,
    type Opened,
} from "./opened.ts";

function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
    };
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 2, 12, minute));

describe("recording an opening", () => {
    it("keeps the time of the last entry into each session", () => {
        const live = ["a", "b"];
        const first = recordOpening({}, "a", at(1), live);
        const second = recordOpening(first, "b", at(2), live);
        const again = recordOpening(second, "a", at(3), live);
        expect(first).toEqual({ a: "2026-12-02T12:01:00.000Z" });
        expect(again).toEqual({ a: "2026-12-02T12:03:00.000Z", b: "2026-12-02T12:02:00.000Z" });
        // The earlier records are not changed in place.
        expect(second["a"]).toBe("2026-12-02T12:01:00.000Z");
    });

    it("drops the sessions that no longer exist when it writes", () => {
        const old: Opened = { gone: at(1).toISOString(), kept: at(2).toISOString() };
        expect(Object.keys(recordOpening(old, "new", at(3), ["kept", "new"])).sort())
            .toEqual(["kept", "new"]);
    });
});

describe("the bound of the record", () => {
    it("keeps the most recent openings and drops the oldest first", () => {
        const dirs = Array.from({ length: OPENED_MAX + 3 }, (_, index) => `s${index}`);
        const full: Opened = Object.fromEntries(
            dirs.map((dir, index) => [dir, at(index).toISOString()]),
        );
        const pruned = pruneOpened(full, dirs);
        expect(Object.keys(pruned)).toHaveLength(OPENED_MAX);
        expect(pruned["s0"]).toBeUndefined();
        expect(pruned["s2"]).toBeUndefined();
        expect(pruned["s3"]).toBe(full["s3"]);
        expect(pruned[`s${OPENED_MAX + 2}`]).toBe(full[`s${OPENED_MAX + 2}`]);
    });
});

describe("the order by the last opening", () => {
    const opened: Opened = { a: at(5).toISOString(), b: at(9).toISOString() };

    it("puts the session opened later first", () => {
        expect(compareOpened(opened, "b", "a")).toBeLessThan(0);
        expect(compareOpened(opened, "a", "b")).toBeGreaterThan(0);
        expect(["a", "c", "b"].sort((x, y) => compareOpened(opened, x, y)))
            .toEqual(["b", "a", "c"]);
    });

    it("puts a never-opened session after the opened ones; two such are the caller's", () => {
        expect(compareOpened(opened, "a", "never")).toBeLessThan(0);
        expect(compareOpened(opened, "never", "a")).toBeGreaterThan(0);
        expect(compareOpened(opened, "never", "other")).toBe(0);
    });
});

describe("the session he opened last", () => {
    it("is the one with the latest opening, whatever the order of the record", () => {
        expect(lastOpened({ a: at(5).toISOString(), b: at(9).toISOString() })).toBe("b");
        expect(lastOpened({ b: at(9).toISOString(), a: at(5).toISOString() })).toBe("b");
        expect(lastOpened(recordOpening({ b: at(9).toISOString() }, "a", at(10), []))).toBe("a");
    });

    it("is none for an empty record", () => {
        expect(lastOpened({})).toBeUndefined();
    });
});

describe("the stored record", () => {
    it("is read back as written", () => {
        const storage = memory();
        const opened = recordOpening({}, "a", at(1), ["a"]);
        saveOpened(storage, opened);
        expect(storage.getItem(OPENED_KEY)).toBe(JSON.stringify(opened));
        expect(loadOpened(storage)).toEqual(opened);
    });

    it("is empty without a storage, without a record, and for a broken value", () => {
        expect(loadOpened(undefined)).toEqual({});
        expect(loadOpened(memory())).toEqual({});
        for (const broken of ["{", "null", "[]", "\"text\"", "7"]) {
            expect(loadOpened(memory({ [OPENED_KEY]: broken }))).toEqual({});
        }
        expect(() => saveOpened(undefined, {})).not.toThrow();
    });

    it("does not throw when the storage refuses the write", () => {
        const full = {
            getItem: () => null,
            setItem: () => {
                throw new Error("QuotaExceededError");
            },
        };
        expect(() => saveOpened(full, { a: at(1).toISOString() })).not.toThrow();
    });

    it("keeps every entry while the list of sessions has not loaded", () => {
        const opened = recordOpening({}, "a", at(1), ["a"]);
        expect(recordOpening(opened, "b", at(2), [])).toEqual({
            a: at(1).toISOString(), b: at(2).toISOString(),
        });
    });

    it("merges two windows' records by the later opening of each session", () => {
        const here = { a: at(1).toISOString(), b: at(5).toISOString() };
        const stored = { a: at(3).toISOString(), c: at(2).toISOString() };
        expect(mergeOpened(here, stored)).toEqual({
            a: at(3).toISOString(), b: at(5).toISOString(), c: at(2).toISOString(),
        });
        expect(mergeOpened(here, {})).toEqual(here);
    });

    it("drops the entries that are not a time and keeps the rest", () => {
        const stored = JSON.stringify({
            good: "2026-12-02T12:01:00.000Z", number: 7, word: "yesterday", none: null,
        });
        expect(loadOpened(memory({ [OPENED_KEY]: stored })))
            .toEqual({ good: "2026-12-02T12:01:00.000Z" });
    });
});

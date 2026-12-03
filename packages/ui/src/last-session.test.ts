// Goal: the session the operator was in last is one stored value that an entry writes and
// a launch reads, apart from the list's order; a broken value is none; a window from before
// the value starts from the old record of openings. Method: the helpers on a plain storage.
import { describe, expect, it } from "vitest";

import { CHANGED_KEY, loadChanged, OPENED_KEY } from "./changed.ts";
import { LAST_SESSION_KEY, loadLastSession, saveLastSession } from "./last-session.ts";

function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
    };
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 12, minute));

describe("the session he was in last", () => {
    it("is the last entry: one dir and its time", () => {
        const storage = memory();
        saveLastSession(storage, "a", at(1));
        saveLastSession(storage, "b", at(2));
        expect(storage.getItem(LAST_SESSION_KEY))
            .toBe("{\"dir\":\"b\",\"at\":\"2026-12-03T12:02:00.000Z\"}");
        expect(loadLastSession(storage)).toEqual({ dir: "b", at: "2026-12-03T12:02:00.000Z" });
    });

    it("is none without a storage, without a value, and for a broken value", () => {
        expect(loadLastSession(undefined)).toBeUndefined();
        expect(loadLastSession(memory())).toBeUndefined();
        const broken = [
            "{", "null", "7", "\"a\"", "{}", "{\"dir\":\"\",\"at\":\"2026-12-03T12:00:00Z\"}",
            "{\"dir\":\"a\"}", "{\"dir\":\"a\",\"at\":\"yesterday\"}", "{\"dir\":7,\"at\":7}",
        ];
        for (const value of broken) {
            expect(loadLastSession(memory({ [LAST_SESSION_KEY]: value })), value).toBeUndefined();
        }
    });

    it("does not throw when the storage is missing or refuses the write", () => {
        const full = {
            getItem: () => null,
            setItem: () => {
                throw new Error("QuotaExceededError");
            },
        };
        expect(() => saveLastSession(undefined, "a", at(1))).not.toThrow();
        expect(() => saveLastSession(full, "a", at(1))).not.toThrow();
    });

    it("is apart from the list's order: an entry writes no change", () => {
        const storage = memory();
        saveLastSession(storage, "a", at(1));
        expect(storage.getItem(CHANGED_KEY)).toBeNull();
        expect(loadChanged(storage)).toEqual({});
    });
});

describe("a window from before the value", () => {
    const opened = JSON.stringify({ a: at(5).toISOString(), b: at(9).toISOString() });

    it("starts from the latest entry of the old record of openings", () => {
        expect(loadLastSession(memory({ [OPENED_KEY]: opened })))
            .toEqual({ dir: "b", at: at(9).toISOString() });
    });

    it("reads its own value alone once an entry stored one", () => {
        const storage = memory({ [OPENED_KEY]: opened });
        saveLastSession(storage, "a", at(20));
        expect(loadLastSession(storage)).toEqual({ dir: "a", at: at(20).toISOString() });
        expect(storage.getItem(OPENED_KEY)).toBe(opened);
    });

    it("is none when the old record is empty or broken", () => {
        expect(loadLastSession(memory({ [OPENED_KEY]: "{}" }))).toBeUndefined();
        expect(loadLastSession(memory({ [OPENED_KEY]: "{" }))).toBeUndefined();
    });
});

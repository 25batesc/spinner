// Goal: each chat keeps its own unsent words, they outlive a reload, an empty box removes its
// draft, and the record stays bounded. Method: a storage in memory with the window's two
// calls, written and read through the module's functions.
import { describe, expect, it } from "vitest";

import {
    DRAFTS_MAX,
    DRAFTS_STORAGE_KEY,
    DRAFT_CHARS_MAX,
    readDraft,
    writeDraft,
    type DraftStorage,
} from "./chat-drafts.ts";

function memory(): DraftStorage & { items: Map<string, string> } {
    const items = new Map<string, string>();
    return {
        items,
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => {
            items.set(key, value);
        },
    };
}

const A = "/sessions/s077/agents/lead";
const B = "/sessions/s078/agents/lead";

describe("chat drafts", () => {
    it("keeps one draft for each chat, and another chat does not see it", () => {
        const storage = memory();
        writeDraft(storage, A, "restore the local database", 1);
        expect(readDraft(storage, A)).toBe("restore the local database");
        expect(readDraft(storage, B)).toBe("");
        writeDraft(storage, B, "open the proposal", 2);
        expect(readDraft(storage, A)).toBe("restore the local database");
        expect(readDraft(storage, B)).toBe("open the proposal");
    });

    it("removes a chat's draft when its box is empty, and leaves the others", () => {
        const storage = memory();
        writeDraft(storage, A, "one", 1);
        writeDraft(storage, B, "two", 2);
        writeDraft(storage, A, "", 3);
        expect(readDraft(storage, A)).toBe("");
        expect(readDraft(storage, B)).toBe("two");
    });

    it("drops the drafts written longest ago past the bound, and cuts a long one", () => {
        const storage = memory();
        for (let index = 0; index <= DRAFTS_MAX; index += 1) {
            writeDraft(storage, `/sessions/s${index}/agents/lead`, `draft ${index}`, index);
        }
        expect(readDraft(storage, "/sessions/s0/agents/lead")).toBe("");
        const newest = `/sessions/s${DRAFTS_MAX}/agents/lead`;
        expect(readDraft(storage, newest)).toBe(`draft ${DRAFTS_MAX}`);
        const record = JSON.parse(storage.items.get(DRAFTS_STORAGE_KEY) ?? "{}") as object;
        expect(Object.keys(record)).toHaveLength(DRAFTS_MAX);
        writeDraft(storage, A, "x".repeat(DRAFT_CHARS_MAX + 10), DRAFTS_MAX + 1);
        expect(readDraft(storage, A)).toHaveLength(DRAFT_CHARS_MAX);
    });

    it("reads a broken record as no drafts, and works without a storage", () => {
        const storage = memory();
        storage.setItem(DRAFTS_STORAGE_KEY, "not json");
        expect(readDraft(storage, A)).toBe("");
        storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify({ [A]: { text: 7 } }));
        expect(readDraft(storage, A)).toBe("");
        writeDraft(null, A, "kept nowhere");
        expect(readDraft(null, A)).toBe("");
    });
});

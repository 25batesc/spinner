// The unsent words of each chat box, one draft for each agent of each session. The operator,
// 2026-12-16: "when i chat in a session and dont press enter, that draft is brought to my
// other sessions. i would like if each session had its own draft message that can be saved
// per session". The chat's component stays mounted when the session changes, so its words
// went along; now each chat keeps its own, and they live in the window's storage, so a
// reload or a restart of the app keeps them too.

/** The storage key of every draft, as one record. */
export const DRAFTS_STORAGE_KEY = "spinner.chat-drafts.v1";

/** Upper bound on the drafts kept; the oldest goes first. */
export const DRAFTS_MAX = 200;

/** Upper bound on one draft's characters: the box is for a message, not a document. */
export const DRAFT_CHARS_MAX = 100_000;

/** What the drafts need of the window's storage. */
export interface DraftStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

/** One draft: the words and when they were last written, in epoch ms. */
interface Draft {
    text: string;
    at: number;
}

/** The window's storage, or null where there is none (a test, private mode). */
export function windowDraftStorage(): DraftStorage | null {
    try {
        return typeof window === "undefined" ? null : window.localStorage;
    } catch {
        return null;
    }
}

/** The draft of the chat `key` (its agent's daemon path), or "" without one. */
export function readDraft(storage: DraftStorage | null, key: string): string {
    return readDrafts(storage)[key]?.text ?? "";
}

/**
 * Keeps `text` as the draft of the chat `key`. Empty text removes the draft. When more than
 * `DRAFTS_MAX` drafts would be kept, the ones written longest ago go.
 */
export function writeDraft(
    storage: DraftStorage | null,
    key: string,
    text: string,
    now: number = Date.now(),
): void {
    if (storage === null) {
        return;
    }
    const drafts = readDrafts(storage);
    if (text === "") {
        if (drafts[key] === undefined) {
            return;
        }
        delete drafts[key];
    } else {
        drafts[key] = { text: text.slice(0, DRAFT_CHARS_MAX), at: now };
    }
    const kept = Object.entries(drafts)
        .sort(([, left], [, right]) => right.at - left.at)
        .slice(0, DRAFTS_MAX);
    try {
        storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
    } catch {
        // A full quota: the draft lasts while the chat stays open.
    }
}

/** Every draft in the storage. A record of another shape counts as none. */
function readDrafts(storage: DraftStorage | null): Record<string, Draft> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(storage?.getItem(DRAFTS_STORAGE_KEY) ?? "{}");
    } catch {
        return {};
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return {};
    }
    const drafts: Record<string, Draft> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value !== "object" || value === null) {
            continue;
        }
        const { text, at } = value as { text?: unknown; at?: unknown };
        if (typeof text === "string" && typeof at === "number") {
            drafts[key] = { text, at };
        }
    }
    return drafts;
}

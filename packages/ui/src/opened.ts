// When the operator last opened each session, so the sessions list can show the most
// recently opened first (his word of 2026-12-02: "ordered within the groups as last opened
// by the user so i can see the most recent stuff first"; the groups went the same day, the
// order stayed) and a launch can start in the last one. Remembered in `localStorage`, as
// the dock's layout is: the order must be there when he starts the app the next day, and
// `sessionStorage` ends with the window. Two windows share the one record. No React, no DOM.
import type { SidebarStorage } from "./sidebar.ts";

/** The time of the last entry into each session, as an ISO string, by session dir. */
export type Opened = Readonly<Record<string, string>>;

export const OPENED_KEY = "spinner.opened.v1";

/** Entries the record keeps. Past it the oldest openings go first. */
export const OPENED_MAX = 500;

/**
 * The record without the sessions that no longer exist, and with at most `OPENED_MAX`
 * entries: the most recent ones. An empty `live` is a list that has not loaded, not a
 * home without sessions he could have opened: nothing is dropped for it.
 */
export function pruneOpened(opened: Opened, live: readonly string[]): Opened {
    const kept = Object.entries(opened)
        .filter(([dir]) => live.length === 0 || live.includes(dir))
        .sort(([, a], [, b]) => b.localeCompare(a))
        .slice(0, OPENED_MAX);
    return Object.fromEntries(kept);
}

/** The record after an entry into `dir` at `at`, pruned to the sessions that exist. */
export function recordOpening(
    opened: Opened,
    dir: string,
    at: Date,
    live: readonly string[],
): Opened {
    return pruneOpened({ ...opened, [dir]: at.toISOString() }, live);
}

/**
 * Two records as one: the later opening of each session. Another window writes the same
 * stored record, so an entry here starts from what is stored and loses none of its own.
 */
export function mergeOpened(a: Opened, b: Opened): Opened {
    const merged: Record<string, string> = { ...a };
    for (const [dir, at] of Object.entries(b)) {
        const known = merged[dir];
        if (known === undefined || at.localeCompare(known) > 0) {
            merged[dir] = at;
        }
    }
    return merged;
}

/**
 * The order of two sessions by their last opening: the one opened later first, an opened
 * one before one never opened. Zero for two that were never opened, so the caller's own
 * order (the last work) decides.
 */
export function compareOpened(opened: Opened, a: string, b: string): number {
    const first = opened[a];
    const second = opened[b];
    if (first === undefined || second === undefined) {
        return Number(first === undefined) - Number(second === undefined);
    }
    return second.localeCompare(first);
}

/** The session he opened most recently: where a launch starts. Undefined for an empty record. */
export function lastOpened(opened: Opened): string | undefined {
    return Object.entries(opened).sort(([, a], [, b]) => b.localeCompare(a))[0]?.[0];
}

/** Reads the record. A missing or broken record, or an entry that is not a time, is dropped. */
export function loadOpened(storage: SidebarStorage | undefined): Opened {
    const raw = storage?.getItem(OPENED_KEY);
    if (raw === null || raw === undefined) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return {};
        }
        const opened: Record<string, string> = {};
        for (const [dir, at] of Object.entries(parsed)) {
            if (typeof at === "string" && Number.isFinite(Date.parse(at))) {
                opened[dir] = new Date(at).toISOString();
            }
        }
        return opened;
    } catch {
        return {};
    }
}

export function saveOpened(storage: SidebarStorage | undefined, opened: Opened): void {
    try {
        storage?.setItem(OPENED_KEY, JSON.stringify(opened));
    } catch {
        // Private mode or a full quota: the order lasts for this page only.
    }
}

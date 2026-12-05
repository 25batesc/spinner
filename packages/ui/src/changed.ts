// When the operator last changed something in each session, so the sessions list can show
// the sessions he worked in most recently first. A change is a write he makes to a session
// (`session-writes.ts` says which requests are one). Opening a session is not a change (his
// word of 2026-12-03: "clicking into a session and clicking somewhere should not make it
// move to The top of the most recently selected list, it should only move to the top if
// you've actually modified something"). Remembered in `localStorage`, as the dock's layout
// is: the order must be there when he starts the app the next day, and `sessionStorage`
// ends with the window. Two windows share the one record. No React, no DOM.
import type { SidebarStorage } from "./sidebar.ts";

/** The time of his last change in each session, as an ISO string, by session dir. */
export type Changed = Readonly<Record<string, string>>;

export const CHANGED_KEY = "spinner.changed.v1";

/**
 * The record the order read until 2026-12-03: the time of the last entry into each
 * session. It is read where the newer records are missing and is never written.
 */
export const OPENED_KEY = "spinner.opened.v1";

/** Entries the record keeps. Past it the oldest changes go first. */
export const CHANGED_MAX = 500;

/**
 * The record without the sessions that no longer exist, and with at most `CHANGED_MAX`
 * entries: the most recent ones. An empty `live` is a list that has not loaded, not a
 * home without sessions he could have changed: nothing is dropped for it.
 */
export function pruneChanged(changed: Changed, live: readonly string[]): Changed {
    const kept = Object.entries(changed)
        .filter(([dir]) => live.length === 0 || live.includes(dir))
        .sort(([, a], [, b]) => b.localeCompare(a))
        .slice(0, CHANGED_MAX);
    return Object.fromEntries(kept);
}

/** The record after a change in `dir` at `at`, pruned to the sessions that exist. */
export function recordChange(
    changed: Changed,
    dir: string,
    at: Date,
    live: readonly string[],
): Changed {
    return pruneChanged({ ...changed, [dir]: at.toISOString() }, live);
}

/**
 * Two records as one: the later change of each session. Another window writes the same
 * stored record, so a change here starts from what is stored and loses none of its own.
 */
export function mergeChanged(a: Changed, b: Changed): Changed {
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
 * The order of two sessions by his last change: the one changed later first, a changed
 * one before one he never changed. Zero for two he never changed, so the caller's own
 * order (the last work) decides.
 */
export function compareChanged(changed: Changed, a: string, b: string): number {
    const first = changed[a];
    const second = changed[b];
    if (first === undefined || second === undefined) {
        return Number(first === undefined) - Number(second === undefined);
    }
    return second.localeCompare(first);
}

/**
 * The record a held list reads. The list keeps its order while the operator's pointer or
 * focus is in it, so no row moves from under him (`SessionsPane`). A session he has just
 * started is the exception (his word of 2026-12-04: "my new sessions should always be at
 * the top of the session list"): its row is new and has no place to keep, and every row
 * under it moves by one row wherever it goes. `known` holds the sessions the list had when
 * its order last settled: a change in one of them waits, a change in any other is taken.
 * Returns `settled` itself when nothing is taken.
 */
export function heldChanged(settled: Changed, changed: Changed, known: readonly string[]): Changed {
    const taken = Object.entries(changed).filter(
        ([dir, at]) => !known.includes(dir) && settled[dir] !== at,
    );
    if (taken.length === 0) {
        return settled;
    }
    return { ...settled, ...Object.fromEntries(taken) };
}

/**
 * A stored record of one time per session dir. Undefined when nothing is stored under
 * `key`; a broken record is empty, and an entry that is not a time is dropped.
 */
export function loadTimes(storage: SidebarStorage | undefined, key: string): Changed | undefined {
    const raw = storage?.getItem(key);
    if (raw === null || raw === undefined) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return {};
        }
        const times: Record<string, string> = {};
        for (const [dir, at] of Object.entries(parsed)) {
            if (typeof at === "string" && Number.isFinite(Date.parse(at))) {
                times[dir] = new Date(at).toISOString();
            }
        }
        return times;
    } catch {
        return {};
    }
}

/**
 * Reads the record. A window that has none yet starts from the old record of openings, so
 * his order does not jump on the day of the update. The first write stores the record
 * under its own key, and the old one is not read again.
 */
export function loadChanged(storage: SidebarStorage | undefined): Changed {
    return loadTimes(storage, CHANGED_KEY) ?? loadTimes(storage, OPENED_KEY) ?? {};
}

export function saveChanged(storage: SidebarStorage | undefined, changed: Changed): void {
    try {
        storage?.setItem(CHANGED_KEY, JSON.stringify(changed));
    } catch {
        // Private mode or a full quota: the order lasts for this page only.
    }
}

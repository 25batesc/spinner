// The session the operator was in last: where a launch starts (`route.ts`). An entry into a
// session by any way writes it; a change in a session does not, and the list's order
// (`changed.ts`) does not read it. Remembered in `localStorage`, so the app that starts the
// next day opens in that session. Two windows share the one value. No React, no DOM.
import { loadTimes, OPENED_KEY } from "./changed.ts";
import type { SidebarStorage } from "./sidebar.ts";

export interface LastSession {
    dir: string;
    /** The time of the entry, as an ISO string. */
    at: string;
}

export const LAST_SESSION_KEY = "spinner.last-session.v1";

/** The latest entry of the record of openings the launch read until 2026-12-03. */
function lastOpened(storage: SidebarStorage | undefined): LastSession | undefined {
    const latest = Object.entries(loadTimes(storage, OPENED_KEY) ?? {})
        .sort(([, a], [, b]) => b.localeCompare(a))[0];
    return latest === undefined ? undefined : { dir: latest[0], at: latest[1] };
}

/**
 * Reads the value. A broken one is none. A window that never stored one starts from the
 * old record of openings, so the first launch after the update opens where he was.
 */
export function loadLastSession(storage: SidebarStorage | undefined): LastSession | undefined {
    const raw = storage?.getItem(LAST_SESSION_KEY);
    if (raw === null || raw === undefined) {
        return lastOpened(storage);
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null
            || !("dir" in parsed) || !("at" in parsed)) {
            return undefined;
        }
        const { dir, at } = parsed;
        return typeof dir === "string" && dir !== ""
            && typeof at === "string" && Number.isFinite(Date.parse(at))
            ? { dir, at }
            : undefined;
    } catch {
        return undefined;
    }
}

/** Stores an entry into `dir` at `at` as the last one. */
export function saveLastSession(storage: SidebarStorage | undefined, dir: string, at: Date): void {
    try {
        const last: LastSession = { dir, at: at.toISOString() };
        storage?.setItem(LAST_SESSION_KEY, JSON.stringify(last));
    } catch {
        // Private mode or a full quota: the next launch starts where the stored value says.
    }
}

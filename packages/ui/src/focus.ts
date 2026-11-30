// What the middle pane looks at, remembered across a reload of the window (s020). Before this
// record, no key held the selection: `spinner.layout.v2` holds geometry only, so a reload fell
// back to the first session, sorted needs-you first, then newest.
//
// The record lives in `sessionStorage`: it is per window, it survives a reload, and two
// windows do not overwrite each other's focus. A record from before 2026-11-30 also names a
// panel and a review; those keys are ignored.
import type { SessionView } from "@spinner/protocol";

export interface Focus {
    /** The last session picked in the sessions list. */
    session: string | undefined;
}

export const FOCUS_KEY = "spinner.focus.v1";

export const NO_FOCUS: Focus = { session: undefined };

/** The subset of `Storage` the record needs, so tests pass a plain object. */
export interface FocusStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

/** Reads the record; a missing, unreadable or partial record is no selection. */
export function loadFocus(storage: FocusStorage | undefined): Focus {
    let parsed: unknown;
    try {
        const raw = storage?.getItem(FOCUS_KEY);
        parsed = raw === null || raw === undefined ? undefined : JSON.parse(raw);
    } catch {
        parsed = undefined;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return NO_FOCUS;
    }
    const session = (parsed as Record<string, unknown>)["session"];
    return { session: typeof session === "string" && session !== "" ? session : undefined };
}

/** Writes the record. A full or disabled storage is not an error. */
export function saveFocus(storage: FocusStorage | undefined, focus: Focus): void {
    try {
        storage?.setItem(FOCUS_KEY, JSON.stringify(focus));
    } catch {
        // Private mode or a full quota: the focus lasts for this page only.
    }
}

/**
 * The session the middle pane shows: the selection while it exists, else the first session
 * (`sessions` comes sorted). The selection is kept while its session is not listed yet: a
 * pop-out window's `?pane=` route names its session before the views arrive.
 */
export function focusedDir(
    focus: Focus,
    sessions: [string, SessionView][],
): string | undefined {
    const wanted = focus.session;
    if (wanted !== undefined && sessions.some(([dir]) => dir === wanted)) {
        return wanted;
    }
    return sessions[0]?.[0];
}

/**
 * The row the selection moves to when `dir` leaves `dirs` (an archive, s038): the next row,
 * else the row before it when `dir` was last, else none. A `dir` outside the list moves
 * nothing.
 */
export function nextAfter(dirs: readonly string[], dir: string): string | undefined {
    const index = dirs.indexOf(dir);
    if (index < 0) {
        return undefined;
    }
    return dirs[index + 1] ?? dirs[index - 1];
}

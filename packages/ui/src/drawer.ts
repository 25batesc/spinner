// The window's sessions drawer (the operator, 2026-12-01: "the sessions still need to be
// pinned on the right with the pullout menu, no matter what view", and then: "I meant the
// left - this was my mistake"). The list of sessions is part of the window, not a dock
// panel: it stands at the window's edge beside the work, as a strip that pulls out into the
// list, and no layout, preset or maximize removes it. This file holds its rules: the stored
// choice, the narrow window, where it shows, and what the strip says. No React, no DOM.
import type { SessionView } from "@spinner/protocol";

import type { DockStorage } from "./dock.ts";
import type { Level, MainPage } from "./route.ts";
import { needsCount, type Seen } from "./sidebar.ts";
import { sessionState, type SessionState } from "./switching.ts";

export type DrawerSide = "left" | "right";

/** What the operator chose, remembered per window. */
export interface DrawerState {
    /** The list is pulled out. A narrow window draws the strip whatever this says. */
    open: boolean;
    /** The width of the list in pixels, between the two bounds. */
    width: number;
    side: DrawerSide;
}

/** The closed drawer: as wide as a minimized dock group's strip. */
export const DRAWER_STRIP_PX = 36;
export const DRAWER_MIN_W = 220;
export const DRAWER_MAX_W = 420;
/** Under this window width the drawer closes to its strip by itself. */
export const DRAWER_NARROW_PX = 900;
/** One arrow key on the divider, as on a divider of the dock. */
export const DRAWER_KEY_STEP_PX = 24;
const DEFAULT_W = 280;

export const DRAWER_STORAGE_KEY = "spinner.drawer.v1";

/**
 * The list pulled out at the left edge, where he meant it; one control moves it to the
 * right. Asked whether a new window starts with the strip or the list, he said: "open."
 */
export function defaultDrawer(): DrawerState {
    return { open: true, width: DEFAULT_W, side: "left" };
}

export function clampWidth(width: number): number {
    return Math.min(DRAWER_MAX_W, Math.max(DRAWER_MIN_W, Math.round(width)));
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The stored record. A field that is missing or of another kind takes the default's. */
export function parseDrawer(value: unknown): DrawerState {
    const fallback = defaultDrawer();
    if (!isRecord(value)) {
        return fallback;
    }
    const { open, width, side } = value;
    return {
        open: typeof open === "boolean" ? open : fallback.open,
        width: typeof width === "number" && Number.isFinite(width)
            ? clampWidth(width)
            : fallback.width,
        side: side === "left" || side === "right" ? side : fallback.side,
    };
}

export function loadDrawer(storage: DockStorage | undefined): DrawerState {
    try {
        const raw = storage?.getItem(DRAWER_STORAGE_KEY);
        if (raw !== null && raw !== undefined) {
            return parseDrawer(JSON.parse(raw));
        }
    } catch {
        return defaultDrawer();
    }
    return defaultDrawer();
}

export function saveDrawer(storage: DockStorage | undefined, state: DrawerState): void {
    try {
        storage?.setItem(DRAWER_STORAGE_KEY, JSON.stringify(state));
    } catch {
        // Private mode or a full quota: the choice lasts for this page only.
    }
}

export function isNarrow(windowWidth: number): boolean {
    return windowWidth < DRAWER_NARROW_PX;
}

/**
 * Whether the list is drawn. A wide window follows the stored choice. A narrow one draws
 * the strip, unless he pulled the list out there (`pulled`), which is not stored: the
 * window that is wide again finds his choice as he left it.
 */
export function drawerOpen(state: DrawerState, narrow: boolean, pulled: boolean): boolean {
    return narrow ? pulled : state.open;
}

export interface DrawerToggle {
    state: DrawerState;
    pulled: boolean;
}

/** The toggle (the strip's button, `⌘B`): the stored choice, or the pull of a narrow window. */
export function toggleDrawer(state: DrawerState, narrow: boolean, pulled: boolean): DrawerToggle {
    return narrow
        ? { state, pulled: !pulled }
        : { state: { ...state, open: !state.open }, pulled: false };
}

/** The room the drawer takes beside the work: the list's width, or the strip's. */
export function drawerSpace(state: DrawerState, open: boolean): number {
    return open ? state.width : DRAWER_STRIP_PX;
}

/** The columns of the window under its title bar: the work, and the drawer at its edge. */
export function drawerColumns(side: DrawerSide, space: number): string {
    return side === "right" ? `minmax(0, 1fr) ${space}px` : `${space}px minmax(0, 1fr)`;
}

/**
 * The list's width after its inner edge moved `delta` pixels to the right. The edge of a
 * drawer at the right is its left one, so that drawer grows as the edge moves left.
 */
export function draggedWidth(side: DrawerSide, start: number, delta: number): number {
    return clampWidth(side === "right" ? start - delta : start + delta);
}

/**
 * Where the drawer shows. In a session: always. At the main view: on every page but the
 * Sessions tab, which is the list itself, and only while there is a session to go into.
 */
export function drawerShows(level: Level, tab: MainPage["tab"], sessions: number): boolean {
    return level === "session" || (tab !== "sessions" && sessions > 0);
}

/**
 * The count at the top of the strip: the sessions with a needs-you line he has not seen,
 * without the one he is in. The open list does not draw it, because its cards say it.
 */
export function stripCount(
    sessions: readonly [string, SessionView][],
    seen: Seen,
    current: string | undefined,
): number {
    return needsCount(sessions.filter(([dir]) => dir !== current), seen);
}

/** The height of one mark of the strip: a target large enough to hit. */
export const MARK_PX = 24;

/** One session of the strip, named by two letters of its title. */
export interface StripMark {
    dir: string;
    title: string;
    initials: string;
    state: SessionState;
}

export interface StripMarks {
    marks: StripMark[];
    /** Sessions that do not fit: drawn as `+n`. */
    more: number;
}

/** How many marks a strip of this height holds. */
export function markRoom(heightPx: number): number {
    return Math.max(0, Math.floor(heightPx / MARK_PX));
}

/**
 * Two letters that stand for a session in the strip: the first letters of the title's
 * first two words, or the first two letters of its only word. A bare dot told him that
 * some session needed him and not which; the letters do, and the tooltip has the title.
 */
export function markInitials(title: string): string {
    const words = title.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
    const [first, second] = words;
    if (first === undefined) {
        return "?";
    }
    const letters = Array.from(first);
    const head = (letters[0] ?? "").toUpperCase();
    return second === undefined
        ? head + (letters[1] ?? "")
        : head + (Array.from(second)[0] ?? "").toUpperCase();
}

const STRIP_ORDER: readonly SessionState[] = ["needs", "working", "quiet"];

/**
 * The marks of the closed strip: every session, the ones that need him first, then the
 * working ones, then the quiet ones, each in list order. When they do not fit in `room`
 * places, the last place is the `+n` of the ones left out.
 */
export function stripMarks(
    sessions: readonly [string, SessionView][],
    room: number,
): StripMarks {
    const all: StripMark[] = [];
    for (const state of STRIP_ORDER) {
        for (const [dir, view] of sessions) {
            if (sessionState(view) === state) {
                const title = view.summary.session.title;
                all.push({ dir, title, initials: markInitials(title), state });
            }
        }
    }
    if (all.length <= room) {
        return { marks: all, more: 0 };
    }
    const kept = Math.max(0, room - 1);
    return { marks: all.slice(0, kept), more: all.length - kept };
}

const MARK_STATE_TEXT: Record<SessionState, string> = {
    needs: "needs you", working: "working", quiet: "quiet",
};

/** A mark's tooltip and accessible name: the colour is not the only thing that says it. */
export function markLabel(mark: StripMark): string {
    return `${mark.title}: ${MARK_STATE_TEXT[mark.state]}`;
}

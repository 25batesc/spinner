// The pull-request marks of a row of the sessions list, and the list a mark shows on hover
// (the operator, 2026-12-02, about another tool: "lets you hover the pr icons for open
// merged or closed and lets you get a nice view of the info and clicking links you to
// github"). A mark counts pull requests, one per repo of a change, by state. Pure, so
// `PrMarks.tsx` only draws.
import type { ChangePr, SessionView } from "@spinner/protocol";

import { ciLine } from "./changes.ts";
import type { IconName } from "./PaneHead.tsx";

/** The marks of a row, in the order they stand. A draft counts as open. */
export const MARK_STATES = ["open", "merged", "closed"] as const;
export type MarkState = (typeof MARK_STATES)[number];

/** `ok` open, `fail` open with a failing check, `merged`, and `dim` closed unmerged. */
export type MarkTone = "ok" | "fail" | "merged" | "dim";

export interface PrMark {
    state: MarkState;
    count: number;
    tone: MarkTone;
    /** The mark for a screen reader: `13 merged pull requests`. */
    label: string;
}

/** Each state has its own glyph shape, so the state reads without colour. */
export const MARK_ICON: Record<MarkState, IconName> = {
    open: "pull-request", merged: "pr-merged", closed: "pr-closed",
};

function markState(pr: ChangePr): MarkState {
    return pr.state === "merged" || pr.state === "closed" ? pr.state : "open";
}

interface StampedPr {
    pr: ChangePr;
    /** The id of its change: what the PRs panel's PR view is opened on. */
    change: string;
    /** The change's title, for a pull request the daemon sent without one. */
    changeTitle: string;
    /** ISO 8601 of its last activity, else of the change's end or start. */
    at: string;
}

/** The pull requests of one state, the newest first. */
function prsOf(view: SessionView, state: MarkState): StampedPr[] {
    const found: StampedPr[] = [];
    for (const change of [...(view.changes ?? [])].reverse()) {
        for (const pr of change.prs) {
            if (markState(pr) === state) {
                const at = pr.last_activity ?? change.ended ?? change.started ?? "";
                found.push({ pr, change: change.id, changeTitle: change.title, at });
            }
        }
    }
    return found.sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1));
}

/** Red is kept for a failure: the open mark turns when a check of an open one fails. */
export function markTone(state: MarkState, failing: boolean): MarkTone {
    if (state === "open") {
        return failing ? "fail" : "ok";
    }
    return state === "merged" ? "merged" : "dim";
}

export function markLabel(state: MarkState, count: number, failing: boolean): string {
    const noun = count === 1 ? "pull request" : "pull requests";
    return `${count} ${state} ${noun}${failing ? ", a check fails" : ""}`;
}

/** The marks of a session: one per state that has a pull request. */
export function prMarks(view: SessionView): PrMark[] {
    const marks: PrMark[] = [];
    for (const state of MARK_STATES) {
        const prs = prsOf(view, state);
        if (prs.length === 0) {
            continue;
        }
        const failing = state === "open" && prs.some(({ pr }) => pr.checks === "red");
        marks.push({
            state,
            count: prs.length,
            tone: markTone(state, failing),
            label: markLabel(state, prs.length, failing),
        });
    }
    return marks;
}

/** The widths the fit below reckons with, in pixels, at the row's 11 px line. */
const ROW_PAD_PX = 12;
const FACT_GAP_PX = 8;
const MARK_GAP_PX = 6;
const GLYPH_PX = 14;
const DIGIT_PX = 7;
/** A point or a comma of the cost is this much narrower than a digit. */
const POINT_LESS_PX = 3.5;
/** Approximate character width at the row's 11 px second line. */
export const STATE_CHAR_PX = 5.5;
/** A 12 px mark plus its 8 px gap before the state text on line 2. */
const LEAD_MARK_PX = 20;
/** The state text keeps the room of about 14 letters. */
export const STATE_ROOM_PX = 14 * STATE_CHAR_PX;

/** What stands on line 2 beside the marks. */
export interface RowRoom {
    /** The width of the list, in pixels. */
    width: number;
    cost: string | null;
}

export interface FittedMarks {
    shown: PrMark[];
    /** The marks a narrow list does not draw; the row's tooltip names them. */
    dropped: PrMark[];
}

function marksPx(marks: readonly PrMark[]): number {
    const each = marks.map((mark) => GLYPH_PX + String(mark.count).length * DIGIT_PX);
    return each.reduce((sum, px) => sum + px, 0) + Math.max(0, marks.length - 1) * MARK_GAP_PX;
}

function costPx(cost: string): number {
    const points = cost.length - cost.replace(/[.,]/g, "").length;
    return cost.length * DIGIT_PX - points * POINT_LESS_PX;
}

/**
 * The marks a list of this width draws. The right end of line 2 is never cut, so the marks
 * give way where the state text would lose its room: the closed mark first, a pull request
 * that is over, then the merged one. The open mark always stands.
 */
export function fittedMarks(marks: readonly PrMark[], room: RowRoom): FittedMarks {
    const cost = room.cost === null ? 0 : costPx(room.cost) + FACT_GAP_PX;
    const fixed = 2 * ROW_PAD_PX + cost;
    const shown = [...marks];
    const dropped: PrMark[] = [];
    for (const state of ["closed", "merged"] as const) {
        const at = shown.findIndex((mark) => mark.state === state);
        const left = room.width - fixed - marksPx(shown) - FACT_GAP_PX;
        if (at === -1 || shown.length === 1 || left >= STATE_ROOM_PX) {
            continue;
        }
        dropped.unshift(...shown.splice(at, 1));
    }
    return { shown, dropped };
}

/**
 * Pixels left on line 2 for the state text after row padding, cost, drawn pull-request marks,
 * and an optional mark before the text. 0 when the list width has not been measured yet.
 */
export function rowStateRoom(
    shown: readonly PrMark[],
    room: RowRoom,
    hasMark: boolean,
): number {
    if (room.width <= 0) {
        return 0;
    }
    const cost = room.cost === null ? 0 : costPx(room.cost) + FACT_GAP_PX;
    const marks = shown.length === 0 ? 0 : marksPx(shown) + FACT_GAP_PX;
    const prefix = hasMark ? LEAD_MARK_PX : 0;
    return Math.max(0, room.width - 2 * ROW_PAD_PX - cost - marks - prefix);
}

/** The line of the row's tooltip about the marks a narrow list left out; empty for none. */
export function droppedTip(dropped: readonly PrMark[]): string {
    if (dropped.length === 0) {
        return "";
    }
    const counts = dropped.map((mark) => `${mark.count} ${mark.state}`).join(" · ");
    return `not drawn at this width: ${counts}`;
}

/** A mark's list shows at most this many pull requests. */
export const POPOVER_ROWS_MAX = 8;

export interface PopoverRow {
    /** `web#412`, also the row's key. */
    ref: string;
    title: string;
    state: MarkState;
    /** The glyph's tone: the mark's, by this pull request's own checks. */
    tone: MarkTone;
    draft: boolean;
    /** The pull request on GitHub; null when the daemon knows no address. */
    href: string | null;
    /** `+184` and `−31`; null when the size is unknown. */
    diff: { additions: string; deletions: string } | null;
    /** The checks of an open one, in the PRs panel's words, when they fail or still run. */
    checks: { text: string; tone: "warn" | "fail" } | null;
    author: string | null;
}

export interface MarkList {
    /** The popover's name: `Merged pull requests of Refund flow`. */
    name: string;
    rows: PopoverRow[];
    /** The pull requests past the bound: `n more in the PRs panel`. */
    more: number;
}

function checksOf(pr: ChangePr): PopoverRow["checks"] {
    const line = ciLine(pr);
    if (line === null || (line.tone !== "warn" && line.tone !== "fail")) {
        return null;
    }
    return { text: line.text, tone: line.tone };
}

function popoverRow({ pr, changeTitle }: StampedPr): PopoverRow {
    return {
        ref: `${pr.repo}#${pr.number}`,
        title: pr.title ?? changeTitle,
        state: markState(pr),
        tone: markTone(markState(pr), pr.checks === "red"),
        draft: pr.state === "draft",
        href: pr.url,
        diff: pr.diff === undefined
            ? null
            : { additions: `+${pr.diff.additions}`, deletions: `−${pr.diff.deletions}` },
        checks: checksOf(pr),
        author: pr.author ?? null,
    };
}

/** The list one mark shows: the pull requests of its state, the newest first. */
export function markList(view: SessionView, state: MarkState): MarkList {
    const prs = prsOf(view, state);
    const word = state.charAt(0).toUpperCase() + state.slice(1);
    return {
        name: `${word} pull requests of ${view.summary.session.title}`,
        rows: prs.slice(0, POPOVER_ROWS_MAX).map(popoverRow),
        more: Math.max(0, prs.length - POPOVER_ROWS_MAX),
    };
}

/** A pull request of a session as a row, with the change whose PR view shows it. */
export interface SessionPr {
    change: string;
    row: PopoverRow;
}

/**
 * Every pull request of a session, for the New tab: the open ones, then the merged, then
 * the closed, the newest first in each.
 */
export function sessionPrs(view: SessionView): SessionPr[] {
    return MARK_STATES.flatMap((state) => (
        prsOf(view, state).map((stamped) => ({ change: stamped.change, row: popoverRow(stamped) }))
    ));
}

interface Box {
    left: number;
    right: number;
}

interface Size {
    width: number;
    height: number;
}

const BESIDE_GAP_PX = 4;
const WINDOW_EDGE_PX = 8;

function within(value: number, low: number, high: number): number {
    return Math.max(low, Math.min(value, high));
}

/**
 * Where the popover stands: beside the list, on the side where the work area is, level
 * with its row, and inside the window. A list as wide as its window (a pop-out) has no
 * side: the popover then stands over it, at the window's edge.
 */
export function popoverPlace(
    list: Box, rowTop: number, size: Size, win: Size,
): { left: number; top: number } {
    const workAtRight = win.width - list.right >= list.left;
    const beside = workAtRight
        ? list.right + BESIDE_GAP_PX
        : list.left - BESIDE_GAP_PX - size.width;
    return {
        left: within(beside, WINDOW_EDGE_PX, win.width - size.width - WINDOW_EDGE_PX),
        top: within(rowTop, WINDOW_EDGE_PX, win.height - size.height - WINDOW_EDGE_PX),
    };
}

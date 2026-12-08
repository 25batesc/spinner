// The rules of a row of the sessions list, the one list of the window (the operator,
// 2026-12-02: "each session is equally sized on the session list"): what one row says in
// its two lines. A row is the title, then one state text, a mark per state of its pull
// requests (`pr-marks.ts`), the stack and the cost; the rest of what is known is in its
// tooltips. Which rows the list shows, in which order, is
// `visibleSessions` (`session-cards.ts`). Pure, so `SessionsPane.tsx` only draws.
import type { StackStateName } from "@spinner/protocol";

import { formatUsd } from "./costs.ts";
import { runningSubagentsWords } from "./goldfish.ts";
import { prMarks, STATE_CHAR_PX, type PrMark } from "./pr-marks.ts";
import {
    cardFace, SETTING_UP, SETUP_FAILED, workedAt, type ListedSession,
} from "./session-cards.ts";
import { rowCells } from "./session-rows.ts";
import type { Seen } from "./sidebar.ts";
import { agoText, needsHuman } from "./state.ts";
import type { MarkState } from "./StateMark.tsx";

/** The height of every row of the list, in pixels: two lines. */
export const ROW_PX = 44;

/** `dim` is the age, which says only that nothing else is to say. */
export type RowTone = "warn" | "fail" | "plain" | "dim";

export interface RowState {
    text: string;
    tone: RowTone;
    /** The uncut text, and under it every state that also holds and is not shown. */
    tip: string;
}

export interface ListRow {
    title: string;
    /** An agent or subagent is running: the blade after the title. */
    working: boolean;
    state: RowState;
    /** Short words for running subagents (`2 builders running`), or null when none run. */
    subagents: string | null;
    /** The state text is the line of a setup that runs: the gear stands before it. */
    settingUp: boolean;
    /**
     * The mark before the state text: filled for a needs-you line he has not seen, a ring
     * for a line that waits on him otherwise, the fail mark for a failed stack.
     */
    mark: MarkState | null;
    /** A mark per state that has a pull request: open, merged, closed. */
    marks: PrMark[];
    /** The label after the title. A stack that is down, failed or absent has none. */
    stack: "up" | "starting" | null;
    cost: string | null;
    /** The session is paused at its spend limit. */
    costWarn: boolean;
    /** Every count and fact the right end stands for, in words. */
    factsTip: string;
    /** The row for a screen reader: title, state and counts in words. */
    label: string;
}

/**
 * The one state text of a row, by what he has to know first: why the session needs him;
 * else a warning about its agents (a stall, a spend pause, a call that takes long); else
 * a failed stack; else what it does now; else its age, by the last work.
 */
function rowState(item: ListedSession, now: Date, subagents: string | null): RowState {
    const { view } = item;
    const cells = rowCells(view, now);
    const doing = cardFace(view, now).activity;
    const stackFailed = view.stack.state === "failed";
    const also = (shown: string, ...others: (string | null)[]) => (
        [shown, ...others.filter((other) => other !== null && other !== shown)].join("\n")
    );
    const failed = stackFailed ? "stack failed" : null;
    if (!item.archived && cells.now !== null && cells.state === "needs") {
        const working = doing !== null && !doing.needsYou ? doing.full : null;
        // A failed setup needs him as a question does, but it is a failure: its mark is red.
        const tone = cells.now.text.startsWith(SETUP_FAILED) ? "fail" : "warn";
        return {
            text: cells.now.text, tone, tip: also(cells.now.full, working, subagents, failed),
        };
    }
    if (!item.archived && cells.now !== null && cells.now.warn) {
        return { text: cells.now.text, tone: "warn", tip: also(cells.now.full, subagents, failed) };
    }
    if (!item.archived && failed !== null) {
        return {
            text: failed, tone: "fail", tip: also(failed, cells.now?.full ?? null, subagents),
        };
    }
    if (!item.archived && cells.now !== null) {
        return { text: cells.now.text, tone: "plain", tip: also(cells.now.full, subagents) };
    }
    const age = agoText(workedAt(view), now) ?? "";
    const ageTip = age === "" ? null : `last worked ${age}`;
    return {
        text: age,
        tone: "dim",
        tip: also(subagents ?? ageTip ?? "", subagents !== null ? ageTip : null),
    };
}

/**
 * The row's second line once its available pixel room is known: adds the running-subagents
 * words only while subagents run and only when they fit without crowding out the row's
 * primary state text or facts. Never adds a second mark.
 */
export function fittedRowState(row: ListRow, roomPx: number): RowState {
    if (row.subagents === null || roomPx <= 0) {
        return row.state;
    }
    if (row.state.tone === "dim") {
        if (row.subagents.length * STATE_CHAR_PX <= roomPx) {
            return { text: row.subagents, tone: "plain", tip: row.state.tip };
        }
        return row.state;
    }
    const combined = `${row.state.text} · ${row.subagents}`;
    if (combined.length * STATE_CHAR_PX <= roomPx) {
        return { text: combined, tone: row.state.tone, tip: row.state.tip };
    }
    return row.state;
}

/** True for a session with a needs-you line he has not looked at. An archived one has none. */
export function unseenNeed(item: ListedSession, seen: Seen): boolean {
    const line = needsHuman(item.view);
    return !item.archived && line !== null && seen[item.dir] !== line;
}

/** What one row of the list says, in its two lines, its tooltips and its spoken name. */
function rowMark(tone: RowTone, unseen: boolean): MarkState | null {
    if (tone === "fail") {
        return "failed";
    }
    if (tone === "warn") {
        return unseen ? "needs" : "seen";
    }
    return null;
}

/** A stack's state as the row's tooltip and spoken name say it, in the label's words. */
function stackWords(state: StackStateName): string {
    return state === "starting" ? "spinning up" : `stack ${state}`;
}

export function listRow(item: ListedSession, now: Date, seen: Seen): ListRow {
    const { view } = item;
    const face = cardFace(view, now);
    const cells = rowCells(view, now);
    const subagents = item.archived ? null : runningSubagentsWords(view.subagents);
    const state = rowState(item, now, subagents);
    const needs = !item.archived && cells.state === "needs";
    const unseen = unseenNeed(item, seen);
    const marks = prMarks(view);
    const stackState = view.stack.state;
    const stack = !item.archived && (stackState === "up" || stackState === "starting")
        ? stackState
        : null;
    const usd = view.cost?.usd;
    const cost = usd === undefined ? null : formatUsd(usd);
    const worked = agoText(workedAt(view), now);
    const factsTip = [
        cells.prs.length === 0
            ? null
            : `pull requests: ${cells.prs.map((bit) => `${bit.count} ${bit.text}`).join(" · ")}`,
        stackState === "none" || item.archived ? null : stackWords(stackState),
        face.cost === null ? null : `cost ${face.cost}`,
        worked === null || state.tone === "dim" ? null : `last worked ${worked}`,
    ].filter((fact) => fact !== null).join("\n");
    const label = [
        face.title,
        face.working && !item.archived ? "working" : "",
        needs
            ? `needs you: ${state.text}${unseen ? ", not seen yet" : ""}`
            : state.tone === "dim" ? state.tip : state.text,
        subagents !== null && state.tone !== "dim" ? subagents : "",
        ...marks.map((mark) => mark.label),
        stack === null ? "" : stackWords(stack),
        cost === null ? "" : `cost ${cost}`,
    ].filter((part) => part !== "").join(". ");
    return {
        title: face.title,
        working: face.working && !item.archived,
        state,
        subagents,
        settingUp: state.tone === "plain" && state.text.startsWith(SETTING_UP),
        mark: rowMark(state.tone, unseen),
        marks,
        stack,
        cost,
        costWarn: face.costWarn,
        factsTip,
        label,
    };
}

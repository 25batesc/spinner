// The rules of the sessions list, the one list of the window (the operator, 2026-12-02:
// "each session is equally sized on the session list"): the groups and the order of its
// rows, and what one row says in its two lines. A row is the title, then one state text
// and at most three facts; the rest of what is known is in its tooltips. Pure, so
// `SessionsPane.tsx` only draws.
import { formatUsd } from "./costs.ts";
import type { Opened } from "./opened.ts";
import {
    cardFace, visibleSessions, workedAt,
    type CardPrBit, type CardsChoice, type ListedSession,
} from "./session-cards.ts";
import { rowCells } from "./session-rows.ts";
import type { Seen } from "./sidebar.ts";
import { agoText, needsHuman } from "./state.ts";
import { groupByState, STATE_LABELS } from "./switching.ts";

/** The height of every row of the list, in pixels: two lines. */
export const ROW_PX = 44;

export interface ListGroup {
    label: string;
    items: ListedSession[];
}

/**
 * The rows the list shows: filtered, searched and sorted, then grouped by who has to act.
 * The sort holds inside each group, and a group without a session is left out. Archived
 * sessions are one group.
 */
export function listGroups(
    items: readonly ListedSession[],
    choice: CardsChoice,
    query: string,
    opened: Opened,
): ListGroup[] {
    const shown = visibleSessions(items, choice.filter, query, choice.sort, opened);
    if (choice.filter === "archived") {
        return shown.length === 0 ? [] : [{ label: "Archived", items: shown }];
    }
    return groupByState(shown, (item) => item.view)
        .map((group) => ({ label: STATE_LABELS[group.state], items: group.items }));
}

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
    /** An agent is in a turn: the ring before the title. */
    working: boolean;
    /** The session has a needs-you line he has not seen: the dot after the title. */
    unseen: boolean;
    state: RowState;
    /** The pull requests in flight; null without one. */
    prs: { open: number; failing: boolean } | null;
    /** The stack's dot. A stack that is down, failed or absent has none. */
    stack: "up" | "starting" | null;
    cost: string | null;
    /** The session is paused at its spend limit. */
    costWarn: boolean;
    /** Every count and fact the right end stands for, in words. */
    factsTip: string;
    /** The row for a screen reader: title, state and counts in words. */
    label: string;
}

const FINISHED_BITS: readonly string[] = ["closed", "merged"];

function openPrs(bits: readonly CardPrBit[]): ListRow["prs"] {
    const live = bits.filter((bit) => !FINISHED_BITS.includes(bit.text));
    if (live.length === 0) {
        return null;
    }
    return {
        open: live.reduce((sum, bit) => sum + bit.count, 0),
        failing: live.some((bit) => bit.tone === "fail"),
    };
}

/**
 * The one state text of a row, by what he has to know first: why the session needs him;
 * else a warning about its agents (a stall, a spend pause, a call that takes long); else
 * a failed stack; else what it does now; else its age, by the last work.
 */
function rowState(item: ListedSession, now: Date): RowState {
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
        return { text: cells.now.text, tone: "warn", tip: also(cells.now.full, working, failed) };
    }
    if (!item.archived && cells.now !== null && cells.now.warn) {
        return { text: cells.now.text, tone: "warn", tip: also(cells.now.full, failed) };
    }
    if (!item.archived && failed !== null) {
        return { text: failed, tone: "fail", tip: also(failed, cells.now?.full ?? null) };
    }
    if (!item.archived && cells.now !== null) {
        return { text: cells.now.text, tone: "plain", tip: cells.now.full };
    }
    const age = agoText(workedAt(view), now) ?? "";
    return { text: age, tone: "dim", tip: age === "" ? "" : `last worked ${age}` };
}

function plural(count: number, one: string): string {
    return count === 1 ? `1 ${one}` : `${count} ${one}s`;
}

/** What one row of the list says, in its two lines, its tooltips and its spoken name. */
export function listRow(item: ListedSession, now: Date, seen: Seen): ListRow {
    const { view } = item;
    const face = cardFace(view, now);
    const cells = rowCells(view, now);
    const state = rowState(item, now);
    const needs = !item.archived && cells.state === "needs";
    const line = needsHuman(view);
    const unseen = !item.archived && line !== null && seen[item.dir] !== line;
    const prs = openPrs(cells.prs);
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
        stackState === "none" || item.archived ? null : `stack ${stackState}`,
        face.cost === null ? null : `cost ${face.cost}`,
        worked === null || state.tone === "dim" ? null : `last worked ${worked}`,
    ].filter((fact) => fact !== null).join("\n");
    const label = [
        face.title,
        face.working && !item.archived ? "working" : "",
        needs
            ? `needs you: ${state.text}${unseen ? ", not seen yet" : ""}`
            : state.tone === "dim" ? state.tip : state.text,
        prs === null
            ? ""
            : `${plural(prs.open, "open pull request")}${prs.failing ? ", a check fails" : ""}`,
        stack === null ? "" : `stack ${stack}`,
        cost === null ? "" : `cost ${cost}`,
    ].filter((part) => part !== "").join(". ");
    return {
        title: face.title,
        working: face.working && !item.archived,
        unseen,
        state,
        prs,
        stack,
        cost,
        costWarn: face.costWarn,
        factsTip,
        label,
    };
}

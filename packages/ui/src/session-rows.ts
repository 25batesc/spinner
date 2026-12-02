// What a row of the main view's Sessions tab says, and how the rows are grouped. A row is
// the card laid flat: every cell comes from `cardFace`, the function the docked panel's
// cards and the title bar's switcher use, so the three never disagree. The row only leaves
// out what its group label already says. Pure, so the page only draws.
import type { SessionView } from "@spinner/protocol";

import {
    cardFace, visibleSessions,
    type CardFace, type CardFilter, type CardPrBit, type CardSort, type CardsChoice,
    type ListedSession,
} from "./session-cards.ts";
import { needsHuman } from "./state.ts";
import { groupByState, sessionState, STATE_LABELS, type SessionState } from "./switching.ts";

/** The main view keeps its sort and filter apart from the docked panel's (`CARDS_KEY`). */
export const ROWS_KEY = "spinner.rows.v1";

/** The groups replace the sort `Needs you first`. */
export const ROW_SORTS: readonly CardSort[] = ["worked", "name", "cost"];
export const ROW_FILTERS: readonly CardFilter[] = ["active", "up", "needs", "archived"];

/** A stored choice the rows do not offer falls back to the default sort. */
export function rowsChoice(stored: CardsChoice): CardsChoice {
    return ROW_SORTS.includes(stored.sort) ? stored : { ...stored, sort: "worked" };
}

export interface RowNow {
    text: string;
    /** The sentence before the one-line cut, for the tooltip. */
    full: string;
    warn: boolean;
}

export interface RowCells {
    title: string;
    /** The project the session works in; null for a session without one. */
    project: string | null;
    state: SessionState;
    /** What the session does now, or why it needs the operator. Null when it is quiet. */
    now: RowNow | null;
    prs: CardPrBit[];
    stack: CardFace["stack"];
    cost: string | null;
    costWarn: boolean;
    worked: string | null;
}

/** The lead-ins of a needs-you sentence. The group label says them already. */
const NEEDS_PREFIXES = ["needs you: ", "waiting on you: "];

function withoutPrefix(text: string): string {
    const prefix = NEEDS_PREFIXES.find((entry) => text.startsWith(entry));
    return prefix === undefined ? text : text.slice(prefix.length);
}

/**
 * The Now cell. A session that needs the operator gives its reason, also while its lead
 * still works; any other gives the card's activity line.
 */
function nowCell(view: SessionView, face: CardFace, state: SessionState): RowNow | null {
    const line = face.activity;
    if (state !== "needs") {
        return line === null ? null : { text: line.text, full: line.full, warn: line.warn };
    }
    if (line !== null && line.needsYou) {
        return { text: withoutPrefix(line.text), full: withoutPrefix(line.full), warn: true };
    }
    const reason = needsHuman(view);
    if (reason !== null) {
        const text = withoutPrefix(reason);
        return { text, full: text, warn: true };
    }
    return line === null ? null : { text: line.text, full: line.full, warn: true };
}

/**
 * The pull-request counts of a row in Needs you. The count `needs you` reads as `open`
 * there: the group and the Now cell say who has to act, and a third place would repeat it.
 */
function prsOfNeeds(bits: readonly CardPrBit[]): CardPrBit[] {
    const waiting = bits.find((bit) => bit.text === "needs you");
    if (waiting === undefined) {
        return [...bits];
    }
    const open = bits.find((bit) => bit.text === "open");
    const merged: CardPrBit = {
        text: "open", count: waiting.count + (open?.count ?? 0), tone: "plain",
    };
    return [merged, ...bits.filter((bit) => bit !== waiting && bit !== open)];
}

/** The cells of one row, from the same facts the card shows. */
export function rowCells(view: SessionView, now: Date): RowCells {
    const face = cardFace(view, now);
    const state = sessionState(view);
    return {
        title: face.title,
        project: view.summary.session.project ?? null,
        state,
        now: nowCell(view, face, state),
        prs: state === "needs" ? prsOfNeeds(face.prs) : face.prs,
        stack: face.stack,
        cost: face.cost,
        costWarn: face.costWarn,
        worked: face.ago,
    };
}

export interface RowGroup {
    label: string;
    items: ListedSession[];
}

/**
 * The rows the page shows: filtered, searched and sorted as the cards are, then grouped by
 * who has to act. The sort holds inside each group. Archived sessions are one group.
 */
export function rowGroups(
    items: readonly ListedSession[],
    choice: CardsChoice,
    query: string,
): RowGroup[] {
    const shown = visibleSessions(items, choice.filter, query, choice.sort);
    if (choice.filter === "archived") {
        return shown.length === 0 ? [] : [{ label: "Archived", items: shown }];
    }
    return groupByState(shown, (item) => item.view)
        .map((group) => ({ label: STATE_LABELS[group.state], items: group.items }));
}

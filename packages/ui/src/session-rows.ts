// What one line about a session says: the cells the title bar's switcher draws as a row,
// and the sessions list reads for a row's state text and counts (`session-list.ts`). Every
// cell comes from `cardFace`, so the two never disagree. A cell only leaves out what its
// group label already says. Pure, so the callers only draw.
import type { SessionView } from "@spinner/protocol";

import { cardFace, type CardFace, type CardPrBit } from "./session-cards.ts";
import { needsHuman } from "./state.ts";
import { sessionState, type SessionState } from "./switching.ts";

export interface RowNow {
    text: string;
    /** The sentence before the one-line cut, for the tooltip. */
    full: string;
    warn: boolean;
}

export interface RowCells {
    title: string;
    state: SessionState;
    /** What the session does now, or why it needs the operator. Null when it is quiet. */
    now: RowNow | null;
    prs: CardPrBit[];
}

/** The lead-ins of a needs-you sentence. The group label says them already. */
const NEEDS_PREFIXES = ["needs you: ", "waiting on you: "];

/**
 * An agent writes its needs-you line as markdown, and a row is plain text: the marks of
 * bold and of code go, so a row does not start with `**`.
 */
function plainLine(text: string): string {
    return text.replace(/\*\*|__|`/g, "");
}

function withoutPrefix(text: string): string {
    const plain = plainLine(text);
    const prefix = NEEDS_PREFIXES.find((entry) => plain.startsWith(entry));
    return prefix === undefined ? plain : plain.slice(prefix.length);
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
        state,
        now: nowCell(view, face, state),
        prs: state === "needs" ? prsOfNeeds(face.prs) : face.prs,
    };
}

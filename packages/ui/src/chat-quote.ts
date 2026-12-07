// Replying to a passage of the agent (the operator, 2026-12-07: "i think we should add the
// ability to highlight text from the agent and reply to it"): what a selection becomes as a
// quote, how many the box holds, the message the agent gets, the quotes read back out of a
// message, the key that adds one, and where the control stands. Pure: `ReplyOffer.tsx` and
// `AgentChat.tsx` draw them.
import type { ShortcutKey } from "./switching.ts";

/** The box holds this many quotes; with that many the control is not offered. */
export const QUOTES_MAX = 5;
/** A quote is at most this long, the mark of a cut included. */
export const QUOTE_CHARS_MAX = 2000;
/** How a quote that was cut ends, so the agent reads that the passage went on. */
export const QUOTE_CUT_END = " […]";
/** What the box says on a quote that was cut: nothing is cut silently. */
export const QUOTE_CUT_NOTE = `cut to ${QUOTE_CHARS_MAX} characters`;

/** A passage of the agent that the box holds for the next message. */
export interface Quote {
    text: string;
    /** The selection was longer than `QUOTE_CHARS_MAX`: `text` is its start and the mark. */
    cut: boolean;
}

/** A cut must not leave the first half of a pair, which is no character alone. */
const HALF_PAIR_END = /[\uD800-\uDBFF]$/;

/** The selected text as a quote; null when it holds no words. */
export function quoteOf(selected: string): Quote | null {
    const text = selected.trim();
    if (text === "") {
        return null;
    }
    if (text.length <= QUOTE_CHARS_MAX) {
        return { text, cut: false };
    }
    const kept = text.slice(0, QUOTE_CHARS_MAX - QUOTE_CUT_END.length).replace(HALF_PAIR_END, "");
    return { text: `${kept}${QUOTE_CUT_END}`, cut: true };
}

/** True while the box takes one more quote. */
export function takesQuote(held: number): boolean {
    return held < QUOTES_MAX;
}

/** The box's quotes with one more; at the bound they stay as they are. */
export function withQuote(quotes: readonly Quote[], quote: Quote): readonly Quote[] {
    return takesQuote(quotes.length) ? [...quotes, quote] : quotes;
}

/**
 * The message as the agent gets it, in standard Markdown: each quote with `> ` before every
 * line, a blank line after each, then `body`, his text with its attached files
 * (`messageWithFiles`). An agent reads a Markdown quote, so no prompt says what it is. A
 * quote with nothing under it is no message: "" when `body` is empty.
 */
export function quotedMessage(quotes: readonly Quote[], body: string): string {
    if (body === "") {
        return "";
    }
    const blocks = quotes.map((quote) => (
        quote.text.split("\n").map((line) => `> ${line}`).join("\n")
    ));
    return [...blocks, body].join("\n\n");
}

/** A line of a Markdown quote: `> ` and its words, or `>` alone for an empty line. */
const QUOTE_LINE = /^>(?: |$)/;

/** His message as the bubble draws it: the quotes it starts with, then his words. */
export interface QuotedParts {
    quotes: string[];
    text: string;
}

/**
 * The quotes a message starts with, and the text under them with its line breaks as they
 * are. It reads the echo of a sent message, the same message from the transcript, and one
 * written elsewhere that starts with `> ` lines. A blank line ends a quote; the first line
 * that is neither blank nor a quote's starts his text. A message that starts with no quote
 * is his text, whole.
 */
export function quotedParts(message: string): QuotedParts {
    const lines = message.split("\n");
    const quotes: string[] = [];
    let at = 0;
    while (at < lines.length) {
        let from = at;
        while (from < lines.length && (lines[from] ?? "").trim() === "") {
            from += 1;
        }
        let end = from;
        while (end < lines.length && QUOTE_LINE.test(lines[end] ?? "")) {
            end += 1;
        }
        const quote = lines.slice(from, end).map((line) => line.slice(2)).join("\n");
        if (quote.trim() === "") {
            break;
        }
        quotes.push(quote);
        at = end;
    }
    if (quotes.length === 0) {
        return { quotes, text: message };
    }
    return { quotes, text: lines.slice(at).join("\n").replace(/^\s*\n/, "") };
}

/**
 * True for the key that adds the selected passage as a quote: `R`, as in Reply, alone. No
 * shortcut of the window is a plain letter (`appShortcut`; the Files view has `/` and `\`),
 * and a browser owns none: `⌘R` is its reload, so a modifier leaves the key to it. In a
 * field the key is a letter he types.
 */
export function quotesOnKey(input: ShortcutKey): boolean {
    return input.key.toLowerCase() === "r"
        && !input.meta && !input.ctrl && !input.alt && !input.shift && !input.typing;
}

/** The edges of a box on screen: what the place of the control reads of a `DOMRect`. */
export interface Edges {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

/** The room the control needs under the selection, in px: its 24 px and the gap twice. */
export const OFFER_ROOM_PX = 32;
/** The gap between the selection's end and the control. */
export const OFFER_GAP_PX = 4;

/** Where the control stands in the chat's column, and which of its corners is there. */
export interface OfferPlace {
    left: number;
    top: number;
    /** The control ends at `left`: the selection ends in the right half of the column. */
    before: boolean;
    /** The control ends at `top`: under the selection the list's box has no room. */
    above: boolean;
}

/**
 * The control's place for a selection whose last line is `end`: under that line, from the
 * selection's end on. It stays in the column, so the list gets no scrollbar from it: in the
 * right half it stands before the end. Where the line is the last one the list's box
 * (`view`) shows, it stands over the line.
 */
export function offerPlace(end: Edges, column: Edges, view: Edges): OfferPlace {
    const before = end.right - column.left > (column.right - column.left) / 2;
    const above = view.bottom - end.bottom < OFFER_ROOM_PX;
    return {
        left: end.right - column.left,
        top: (above ? end.top - OFFER_GAP_PX : end.bottom + OFFER_GAP_PX) - column.top,
        before,
        above,
    };
}

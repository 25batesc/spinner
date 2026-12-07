// Goal: a passage of the agent he selects goes to the agent as a Markdown quote over his
// words, at most five of them and at most 2000 characters each, and his bubble shows it as
// a quote again. Method: the pure rules on plain strings, row by row; then the bubble as the
// chat draws it, for the echo of a sent message and for the transcript's own entry.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TranscriptView } from "./AgentChat.tsx";
import { echoEntry, messageWithFiles, unconfirmedSent } from "./chat.ts";
import {
    OFFER_GAP_PX, OFFER_ROOM_PX, QUOTE_CHARS_MAX, QUOTE_CUT_END, QUOTE_CUT_NOTE, QUOTES_MAX,
    offerPlace, quoteOf, quotedMessage, quotedParts, quotesOnKey, takesQuote, withQuote,
    type Quote,
} from "./chat-quote.ts";
import type { ShortcutKey } from "./switching.ts";
import type { Entry, Transcript } from "./transcript.ts";

const quote = (text: string): Quote => ({ text, cut: false });

describe("a selection as a quote", () => {
    it("is the selected text without the space around it", () => {
        expect(quoteOf("  Join in one query.\n"))
            .toEqual({ text: "Join in one query.", cut: false });
    });

    it("is nothing when the selection holds no words", () => {
        expect(quoteOf("")).toBeNull();
        expect(quoteOf(" \n\t ")).toBeNull();
    });

    it("keeps a passage of 2000 characters whole", () => {
        const whole = "a".repeat(QUOTE_CHARS_MAX);
        expect(quoteOf(whole)).toEqual({ text: whole, cut: false });
    });

    it("cuts a longer one to 2000 characters that end with the mark, and says so", () => {
        const cut = quoteOf("a".repeat(QUOTE_CHARS_MAX + 1));
        expect(cut?.cut).toBe(true);
        expect(cut?.text).toHaveLength(QUOTE_CHARS_MAX);
        expect(cut?.text.endsWith(`a${QUOTE_CUT_END}`)).toBe(true);
        expect(QUOTE_CUT_END).toBe(" […]");
        expect(QUOTE_CUT_NOTE).toBe("cut to 2000 characters");
    });

    it("does not cut inside a pair", () => {
        const kept = QUOTE_CHARS_MAX - QUOTE_CUT_END.length;
        const pair = quoteOf(`${"a".repeat(kept - 1)}😀${"b".repeat(10)}`);
        expect(pair?.text).toBe(`${"a".repeat(kept - 1)}${QUOTE_CUT_END}`);
    });
});

describe("the bound of the box", () => {
    it("takes five quotes and no sixth", () => {
        let held: readonly Quote[] = [];
        for (let index = 0; index < QUOTES_MAX + 2; index += 1) {
            expect(takesQuote(held.length)).toBe(index < QUOTES_MAX);
            held = withQuote(held, quote(`passage ${index}`));
        }
        expect(QUOTES_MAX).toBe(5);
        expect(held.map((entry) => entry.text)).toEqual([
            "passage 0", "passage 1", "passage 2", "passage 3", "passage 4",
        ]);
    });
});

describe("the message the agent gets", () => {
    it("is the quote as a Markdown quote, a blank line, then his text", () => {
        expect(quotedMessage([quote("Join in one query.")], "build that one"))
            .toBe("> Join in one query.\n\nbuild that one");
    });

    it("prefixes every line of a passage, an empty one too", () => {
        expect(quotedMessage([quote("first\n\nthird")], "why?"))
            .toBe("> first\n> \n> third\n\nwhy?");
    });

    it("puts a blank line between two quotes", () => {
        expect(quotedMessage([quote("one"), quote("two\nlines")], "both are wrong"))
            .toBe("> one\n\n> two\n> lines\n\nboth are wrong");
    });

    it("is his text as it was when the box holds no quote", () => {
        expect(quotedMessage([], "run the tests")).toBe("run the tests");
    });

    it("is no message for a quote alone", () => {
        expect(quotedMessage([quote("one")], "")).toBe("");
        expect(quotedMessage([quote("one")], messageWithFiles("  \n", []))).toBe("");
    });

    it("carries an attached file under the quote, also without text", () => {
        const body = messageWithFiles("", ["/home/acme/atlas/notes.md"]);
        expect(quotedMessage([quote("one")], body))
            .toBe("> one\n\nAttached file: /home/acme/atlas/notes.md");
    });
});

describe("the quotes read back out of a message", () => {
    it("reads what `quotedMessage` wrote", () => {
        const quotes = [quote("first\n\nthird"), quote("one line")];
        const text = "the second is wrong\n\n  because of the index";
        expect(quotedParts(quotedMessage(quotes, text))).toEqual({
            quotes: ["first\n\nthird", "one line"], text,
        });
    });

    it("leaves a message that starts with no quote as it is", () => {
        const plain = "\nrun this:\n> not a quote of the agent\n";
        expect(quotedParts(plain)).toEqual({ quotes: [], text: plain });
        expect(quotedParts(">5 retries is too many")).toEqual({
            quotes: [], text: ">5 retries is too many",
        });
    });

    it("reads a message from elsewhere: `>` alone, no blank line before the text", () => {
        expect(quotedParts("> a\n>\n> b\nmy words\nsecond line")).toEqual({
            quotes: ["a\n\nb"], text: "my words\nsecond line",
        });
    });

    it("reads a message that is quotes alone, and a later `>` line as his text", () => {
        expect(quotedParts("> one\n\n> two")).toEqual({ quotes: ["one", "two"], text: "" });
        expect(quotedParts("> one\n\nthen:\n> not at the start")).toEqual({
            quotes: ["one"], text: "then:\n> not at the start",
        });
    });

    it("does not read an empty quote", () => {
        expect(quotedParts("> \n\nwords")).toEqual({ quotes: [], text: "> \n\nwords" });
    });
});

describe("the key that adds a quote", () => {
    const key = (over: Partial<ShortcutKey>): ShortcutKey => ({
        key: "r", meta: false, ctrl: false, shift: false, alt: false, typing: false, ...over,
    });

    it("is R alone, outside a field", () => {
        expect(quotesOnKey(key({}))).toBe(true);
        // Caps lock sends the capital without Shift.
        expect(quotesOnKey(key({ key: "R" }))).toBe(true);
    });

    it("leaves the browser's reload, a typed letter and every other key alone", () => {
        expect(quotesOnKey(key({ meta: true }))).toBe(false);
        expect(quotesOnKey(key({ ctrl: true }))).toBe(false);
        expect(quotesOnKey(key({ alt: true }))).toBe(false);
        expect(quotesOnKey(key({ key: "R", shift: true }))).toBe(false);
        expect(quotesOnKey(key({ typing: true }))).toBe(false);
        expect(quotesOnKey(key({ key: "q" }))).toBe(false);
        expect(quotesOnKey(key({ key: "Enter" }))).toBe(false);
    });
});

describe("the place of the control", () => {
    const column = { left: 100, right: 700, top: -400, bottom: 2000 };
    const view = { left: 90, right: 710, top: 50, bottom: 800 };
    const line = (right: number, top: number) => ({ left: 120, right, top, bottom: top + 20 });

    it("stands under the selection's end, from the end on", () => {
        expect(offerPlace(line(300, 200), column, view)).toEqual({
            left: 200, top: 620 + OFFER_GAP_PX, before: false, above: false,
        });
    });

    it("stands before the end in the right half, so it never leaves the column", () => {
        expect(offerPlace(line(400, 200), column, view).before).toBe(false);
        expect(offerPlace(line(401, 200), column, view).before).toBe(true);
        expect(offerPlace(line(700, 200), column, view)).toMatchObject({ left: 600, before: true });
    });

    it("stands over the line where the list's box ends under it", () => {
        const roomy = 800 - OFFER_ROOM_PX - 20;
        expect(offerPlace(line(300, roomy), column, view).above).toBe(false);
        expect(offerPlace(line(300, roomy + 1), column, view)).toEqual({
            left: 200, top: roomy + 1 + 400 - OFFER_GAP_PX, before: false, above: true,
        });
    });
});

describe("his bubble", () => {
    function drawn(entries: Entry[]): string {
        const transcript: Transcript = { entries, cost: 0, running: false, open: null };
        return renderToStaticMarkup(createElement(TranscriptView, { transcript }));
    }
    const quotes = [quote("Join in one query."), quote("a < b\nsecond")];
    const sent = quotedMessage(quotes, "yes\n  both");
    const blocks =
        '<blockquote class="comment-quote chat-quote" title="Join in one query.">'
        + "Join in one query.</blockquote>"
        + '<blockquote class="comment-quote chat-quote" title="a &lt; b\nsecond">'
        + "a &lt; b\nsecond</blockquote>"
        + '<div class="chat-user-text">yes\n  both</div>';

    it("shows the quotes as blocks over his words, in the echo of a sent message", () => {
        const html = drawn([echoEntry({ text: sent, ts: 1000 })]);
        expect(html).toContain(`<li class="chat-user">${blocks}</li>`);
    });

    it("shows the same for the message the transcript holds, which confirms the echo", () => {
        const recorded: Entry = { kind: "user", text: sent, ts: 1200 };
        expect(drawn([recorded])).toContain(`<li class="chat-user">${blocks}</li>`);
        expect(unconfirmedSent([{ text: sent, ts: 1000 }], [recorded])).toEqual([]);
    });

    it("shows a message without a quote as before", () => {
        expect(drawn([{ kind: "user", text: "go\n> later", ts: 1000 }])).toContain(
            '<li class="chat-user"><div class="chat-user-text">go\n&gt; later</div></li>',
        );
    });

    it("shows a message that is a quote alone without an empty text under it", () => {
        expect(drawn([{ kind: "user", text: "> from elsewhere", ts: 1000 }])).toContain(
            '<li class="chat-user"><blockquote class="comment-quote chat-quote" '
            + 'title="from elsewhere">from elsewhere</blockquote></li>',
        );
    });
});

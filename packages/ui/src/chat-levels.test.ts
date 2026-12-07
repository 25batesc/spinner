// Goal: a row of the chat that opens says so in the page, and a row that does not open looks
// plain. Method: draw transcripts as the chat does and read the rows. Nothing is open in a
// chat nobody clicked in, so the rows read here are those of the first depth.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TranscriptView } from "./AgentChat.tsx";
import type { Entry, Transcript } from "./transcript.ts";

function drawn(entries: Entry[], running: boolean): string {
    const transcript: Transcript = { entries, cost: 0, running, open: null };
    return renderToStaticMarkup(createElement(TranscriptView, { transcript }));
}

const user = (text: string): Entry => ({ kind: "user", text, ts: 1000 });
const call = (result: string): Entry => ({
    kind: "tool", id: "1", name: "bash", args: { command: "pnpm test" }, state: "ok", result,
});

/** The opening tag and the content of the first element with `name` among its classes. */
function row(html: string, name: string): string {
    const at = html.search(new RegExp(`<[a-z]+ [^>]*class="[^"]*${name}`));
    return at === -1 ? "" : html.slice(at, html.indexOf("</li>", at));
}

describe("the chat's levels", () => {
    it("draws a turn's work as a button with the sign first, folded", () => {
        const html = drawn([user("go"), call("ok")], false);
        const head = row(html, "chat-work-head");
        expect(head).toMatch(/^<button type="button" class="chat-level-head chat-work-head"/);
        expect(head).toContain('aria-expanded="false"');
        expect(head.slice(head.indexOf(">") + 1)).toMatch(
            /^<span class="chat-fold" aria-hidden="true">›<\/span>/,
        );
        // Nothing opens by itself, and a folded level draws no rail.
        expect(html).not.toContain("chat-level-body");
        expect(html).not.toContain("chat-rail");
    });

    it("draws a working line with nothing under it as a plain row", () => {
        const head = row(drawn([user("go")], true), "chat-work-head");
        expect(head).toMatch(/^<div class="chat-level-plain chat-work-head"/);
        expect(head).not.toContain("chat-fold");
        expect(head).not.toContain("aria-expanded");
    });

    it("draws a notice of one line plain, and a longer one as a level with its lines", () => {
        // Each enters a turn that runs, so it shows as its one line under the work.
        const turn = [user("go"), call("ok")];
        const plain = drawn([...turn, user("Spinner: the stack is up")], true);
        expect(row(plain, "chat-notice")).not.toContain("chat-fold");
        expect(row(plain, "chat-notice")).not.toContain("<button");
        const long = "Spinner: the stack is up\n\nweb: ready\napi: ready";
        const more = drawn([...turn, user(long)], true);
        const head = row(more, "chat-notice");
        expect(head).toContain('aria-expanded="false"');
        expect(head).toContain('<span class="chat-level-count">4 lines</span></button>');
    });
});

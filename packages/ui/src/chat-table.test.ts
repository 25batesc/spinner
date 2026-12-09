// Goal: running-prose cells in chat tables get `PROSE_CELL_CLASS` so they keep a readable
// floor next to unbreakable columns like file cards, while small tables, single-token cells,
// headers and Library/document markdown stay untouched.
import { describe, expect, it } from "vitest";

import {
    PROSE_CELL_CLASS,
    PROSE_CELL_MIN_CHARS,
    isProseCell,
} from "./chat-table.ts";
import {
    renderChatMarkdownUnsafe,
    renderMarkdownUnsafe,
} from "./markdown.ts";

describe("isProseCell", () => {
    it("is false for empty text, short labels and compact values under the threshold", () => {
        expect(isProseCell("")).toBe(false);
        expect(isProseCell("   \n\t  ")).toBe(false);
        expect(isProseCell("1. Join")).toBe(false);
        expect(isProseCell("about 2 s")).toBe(false);
        expect(isProseCell("40 lines")).toBe(false);
        expect(isProseCell("one table, one trigger")).toBe(false);
        expect(isProseCell("a".repeat(PROSE_CELL_MIN_CHARS - 4) + " bc")).toBe(false);
    });

    it("is false for a single long token without spaces", () => {
        expect(isProseCell("https://api.pricing-evals.atlas.localhost/v2/orders/12345")).toBe(false);
        expect(isProseCell("after-merge-orders-ledger-tiers.png")).toBe(false);
        expect(isProseCell("a".repeat(60))).toBe(false);
    });

    it("is true for running multi-word text at or above the threshold", () => {
        const boundary = "word ".repeat(4) + "four";
        expect(boundary.length).toBe(PROSE_CELL_MIN_CHARS);
        expect(isProseCell(boundary)).toBe(true);
        expect(
            isProseCell(
                "The dashboard on a split ledger grid that blends into the summary strip.",
            ),
        ).toBe(true);
    });

    it("normalizes repeated whitespace before measuring", () => {
        expect(isProseCell("   short     words   ")).toBe(false);
        expect(isProseCell("first line\nsecond line\nthird line here")).toBe(true);
    });
});

describe("chat table cell marking", () => {
    const session = "/home/acme/sessions/s17-refund-flow";

    it("marks the prose cell beside a file card and leaves the file card cell unmarked", () => {
        const md = [
            "| | What I saw in it |",
            "| --- | --- |",
            "| `artifacts/shots/samples/c2/after-merge-orders-ledger-tiers.png` "
                + "| The dashboard shows the split ledger grid beside the invoice list. |",
        ].join("\n");
        const html = renderChatMarkdownUnsafe(md, session);
        expect(html).toContain('class="file-card"');
        expect(html).not.toMatch(/<td[^>]*chat-cell-prose[^>]*><a[^>]*file-card/);
        expect(html).toContain(
            `<td class="${PROSE_CELL_CLASS}">The dashboard shows the split ledger grid `
                + "beside the invoice list.</td>",
        );
        expect(html).not.toContain(`<th class="${PROSE_CELL_CLASS}"`);
    });

    it("marks a cell that holds a file card together with running prose", () => {
        const md = [
            "| Entry |",
            "| --- |",
            "| `artifacts/shots/samples/c2/orders.png` Shows the full ledger summary and totals. |",
        ].join("\n");
        const html = renderChatMarkdownUnsafe(md, session);
        expect(html).toContain(`<td class="${PROSE_CELL_CLASS}"><a`);
    });

    it("counts inline code, emphasis and links as part of a prose cell", () => {
        const md = [
            "| Note |",
            "| --- |",
            "| **Bold** with `code` and a [link](https://acme.test) in one sentence. |",
        ].join("\n");
        const html = renderChatMarkdownUnsafe(md, session);
        expect(html).toContain(`<td class="${PROSE_CELL_CLASS}"><strong>Bold</strong>`);
    });

    it("leaves compact tables unmarked so small tables keep their exact layout", () => {
        const md = [
            "| Option | Report time | Schema change | Size |",
            "| --- | --- | --- | --- |",
            "| 1. Join | about 2 s | none | 40 lines |",
            "| 3. One table | under 1 s | one table, one trigger | 160 lines |",
        ].join("\n");
        const html = renderChatMarkdownUnsafe(md, session);
        expect(html).not.toContain(PROSE_CELL_CLASS);
    });

    it("does not alter document markdown rendered for the Library or Context tab", () => {
        const md = [
            "| Col | Description |",
            "| --- | --- |",
            "| a | A long sentence of running prose that belongs to a Library document. |",
        ].join("\n");
        const html = renderMarkdownUnsafe(md);
        expect(html).not.toContain(PROSE_CELL_CLASS);
    });
});

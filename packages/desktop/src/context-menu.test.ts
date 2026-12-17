// Exercise the menu templates with Chromium's flags. No browser or system clipboard is needed.
import { describe, expect, it } from "vitest";
import { context_items, text_items, type MenuContext } from "./context-menu.js";

const flags = {
    canUndo: true, canRedo: false, canCut: false, canCopy: false, canPaste: true,
    canDelete: false, canSelectAll: true, canEditRichly: false,
};
const background: MenuContext = {
    x: 10, y: 20, editFlags: flags, isEditable: false, selectionText: "",
    misspelledWord: "", dictionarySuggestions: [], spellcheckEnabled: false,
    linkURL: "", srcURL: "", mediaType: "none", hasImageContents: false,
};
const page = { copyImageAt() {}, downloadURL() {}, replaceMisspelling() {} };
const items = (changes: Partial<MenuContext>) =>
    context_items(page, { ...background, ...changes }, () => {}, () => {});

function labels(menu: ReturnType<typeof items>) {
    return menu.map((item) => item.role ?? item.label ?? item.type);
}

describe("native context menu", () => {
    it("leaves empty space alone and offers Copy for a selection", () => {
        expect(items({})).toEqual([]);
        expect(labels(items({ selectionText: "line", editFlags: { ...flags, canCopy: true } })))
            .toEqual(["copy"]);
    });

    it("uses the field's permissions and puts spelling suggestions first", () => {
        const menu = items({
            isEditable: true, spellcheckEnabled: true, misspelledWord: "speling",
            dictionarySuggestions: ["spelling"],
        });
        expect(labels(menu)).toEqual([
            "spelling", "separator", "undo", "redo", "separator", "cut", "copy", "paste",
            "separator", "selectAll",
        ]);
        expect(menu.find((entry) => entry.role === "copy")?.enabled).toBe(false);
        expect(menu.find((entry) => entry.role === "paste")?.enabled).toBe(true);
        expect(menu.find((entry) => entry.role === "redo")?.enabled).toBe(false);
    });

    it("offers both destinations for a linked image, but never opens arbitrary schemes", () => {
        const image = {
            mediaType: "image", hasImageContents: true, srcURL: "http://localhost/image.png",
        } as const;
        expect(labels(items({ ...image, linkURL: "https://example.com" }))).toEqual([
            "Open Link", "Copy Link", "Copy Image", "Save Image As…", "Open Image",
        ]);
        expect(labels(items({
            linkURL: "https://example.com", selectionText: "link",
            editFlags: { ...flags, canCopy: true },
        }))).toEqual(["Open Link", "Copy Link"]);
        expect(items({ linkURL: "file:///local" })).toEqual([]);
        expect(labels(items({ ...image, srcURL: "blob:local" }))).toEqual(["Copy Image"]);
        expect(items({ ...image, hasImageContents: false })).toEqual([]);
    });

    it("distinguishes copying a selection from copying the entire code block", () => {
        const code = { selected: false, code: true, reply: false };
        expect(labels(text_items(code, () => {}))).toEqual(["Copy Code"]);
        expect(labels(text_items({ ...code, selected: true, reply: true }, () => {})))
            .toEqual(["copy", "Copy Code", "Reply"]);
        expect(text_items({ selected: false, code: false, reply: true }, () => {})).toEqual([]);
    });
});

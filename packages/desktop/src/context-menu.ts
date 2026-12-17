// Native menus for the main window and pane windows. Preview views have their own pages.
import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from "electron";
import type { TextMenuContext } from "@spinner/protocol";

export type MenuContext = Pick<ContextMenuParams,
    "isEditable" | "editFlags" | "spellcheckEnabled" | "misspelledWord" |
    "dictionarySuggestions" | "selectionText" | "linkURL" | "srcURL" |
    "mediaType" | "hasImageContents" | "x" | "y"
>;

type Items = MenuItemConstructorOptions[];
type Page = Pick<WebContents, "copyImageAt" | "downloadURL" | "replaceMisspelling">;

/** Use Chromium's edit flags, including when a field forbids copying. */
function editing(page: Page, context: MenuContext): Items {
    const items: Items = [];
    if (context.spellcheckEnabled && context.misspelledWord !== "") {
        for (const word of context.dictionarySuggestions.slice(0, 5)) {
            items.push({ label: word, click: () => page.replaceMisspelling(word) });
        }
        if (items.length > 0) {
            items.push({ type: "separator" });
        }
    }
    const flags = context.editFlags;
    items.push(
        { role: "undo", enabled: flags.canUndo },
        { role: "redo", enabled: flags.canRedo },
        { type: "separator" },
        { role: "cut", enabled: flags.canCut },
        { role: "copy", enabled: flags.canCopy },
        { role: "paste", enabled: flags.canPaste },
        { type: "separator" },
        { role: "selectAll", enabled: flags.canSelectAll },
    );
    return items;
}

/** The page offers Reply only for an agent's words and when another quote fits. */
export function text_items(
    context: TextMenuContext,
    choose: (action: "code" | "reply") => void,
): Items {
    const items: Items = [];
    if (context.selected) {
        items.push({ role: "copy" });
    }
    if (context.code) {
        items.push({ label: "Copy Code", click: () => choose("code") });
    }
    if (context.selected && context.reply) {
        items.push({ label: "Reply", click: () => choose("reply") });
    }
    return items;
}

/** Only web addresses and mail links can leave Spinner through this menu. */
export function context_items(
    page: Page,
    context: MenuContext,
    open: (url: string) => void,
    copy: (text: string) => void,
): Items {
    if (context.isEditable) {
        return editing(page, context);
    }
    const items: Items = [];
    const { linkURL, srcURL, x, y } = context;
    if (/^(https?:\/\/|mailto:)/iu.test(linkURL)) {
        items.push(
            { label: "Open Link", click: () => open(linkURL) },
            { label: "Copy Link", click: () => copy(linkURL) },
        );
    }
    if (context.mediaType === "image" && context.hasImageContents) {
        items.push({ label: "Copy Image", click: () => page.copyImageAt(x, y) });
        if (/^https?:\/\//iu.test(srcURL)) {
            items.push(
                { label: "Save Image As…", click: () => page.downloadURL(srcURL) },
                { label: "Open Image", click: () => open(srcURL) },
            );
        }
    }
    // macOS can select a word on right-click. Do not put Copy beside Copy Link by accident.
    if (items.length === 0 && context.selectionText !== "" && context.editFlags.canCopy) {
        items.push({ role: "copy" });
    }
    return items;
}

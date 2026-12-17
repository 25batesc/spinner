// The right-click menu of a link in an agent's answer. The operator, 2026-12-17: "when the
// Agent links something in the chat can we right click to copy link and view it instead of
// just reply". The desktop app has no menu of its own on a right-click, and the click on a
// link selected its words, so only `Reply` came up. Pure: `LinkMenu.tsx` draws the items and
// runs their actions.

/** What one item of the menu does. */
export type LinkAction =
    | { kind: "open-file"; path: string }
    | { kind: "open-library"; path: string }
    | { kind: "open-url"; url: string }
    | { kind: "follow"; href: string }
    | { kind: "copy"; text: string };

export interface LinkMenuItem {
    label: string;
    action: LinkAction;
}

/** What the menu needs to know of the link under the pointer. */
export interface LinkFacts {
    /** The link's `href` attribute as written. */
    href: string;
    /** The session file the link opens (`data-session-file`), or null. */
    sessionFile: string | null;
    /** The project library file the link opens (`data-library-file`), or null. */
    libraryFile: string | null;
    /** The session directory's absolute path, when known. */
    sessionPath: string | undefined;
    /** The project library's absolute path, when known. */
    libraryPath: string | undefined;
    /** The page's origin, for a link into the app: `http://127.0.0.1:7777`. */
    origin: string;
}

/** A link that leaves the app for a browser or a mail program. */
const OUTSIDE = /^(?:https?:|mailto:)/iu;

/**
 * The items for the link: open it where a click would, and copy what it points at. A session
 * or library file copies its absolute path, which a terminal can use; a web link copies its
 * address; a link into the app copies the app's address of that place. Empty for a link of
 * another kind, so the page's own menu stays.
 */
export function linkMenuItems(facts: LinkFacts): LinkMenuItem[] {
    if (facts.sessionFile !== null) {
        const path = joined(facts.sessionPath, facts.sessionFile);
        return [
            { label: "Open in Library", action: { kind: "open-file", path: facts.sessionFile } },
            { label: "Copy path", action: { kind: "copy", text: path } },
        ];
    }
    if (facts.libraryFile !== null) {
        const path = joined(facts.libraryPath, facts.libraryFile);
        return [
            {
                label: "Open in Project library",
                action: { kind: "open-library", path: facts.libraryFile },
            },
            { label: "Copy path", action: { kind: "copy", text: path } },
        ];
    }
    if (facts.href.startsWith("#/")) {
        return [
            { label: "Open", action: { kind: "follow", href: facts.href } },
            { label: "Copy link", action: { kind: "copy", text: `${facts.origin}/${facts.href}` } },
        ];
    }
    if (OUTSIDE.test(facts.href)) {
        return [
            { label: "Open link", action: { kind: "open-url", url: facts.href } },
            { label: "Copy link", action: { kind: "copy", text: facts.href } },
        ];
    }
    return [];
}

/** `root/path`, or `path` alone without a root. */
function joined(root: string | undefined, path: string): string {
    const base = (root ?? "").replace(/\/+$/u, "");
    return base === "" ? path : `${base}/${path}`;
}

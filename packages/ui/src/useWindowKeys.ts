// The window's keys: `⌘K` (the session switcher), `⌘J` (the next session that needs the
// operator), `⌘N` (Home, for a new session), `⌘T` (the dock's New tab), `⌘B` (the sessions
// drawer) and Escape. The rules are pure (`switching.ts`); this hook reads the event and
// calls what `App` hands it.
import { useEffect, useRef } from "react";

import { appShortcut, escapeGoes } from "./switching.ts";

/**
 * Where a key belongs to what holds it: a text box, a menu or a dialog. The chat box and
 * a terminal take their keys through a `textarea`.
 */
const TYPING_SELECTOR = "input, textarea, select, [role=\"dialog\"], [role=\"menu\"]";

export function isTyping(target: EventTarget | null): boolean {
    return target instanceof HTMLElement
        && (target.isContentEditable || target.closest(TYPING_SELECTOR) !== null);
}

export interface WindowKeys {
    /** False in a pop-out window, which takes none of the keys. */
    enabled: boolean;
    /** The work area shows a session; false on Home and on a page. */
    inSession: boolean;
    /** The work area shows Home. */
    home: boolean;
    drafting: boolean;
    cameFrom: string | undefined;
    /** The dock's maximized group: Escape in a session restores it. */
    maximized: string | null;
    onRestore: (group: string) => void;
    /** The sessions drawer is on screen: `⌘B` pulls it out and pushes it back. */
    drawer: boolean;
    onToggleDrawer: () => void;
    onEnter: (dir: string) => void;
    /** Escape on a page with no session to return to. */
    onHome: () => void;
    /** `⌘N`: Home, with the start box focused. */
    onNew: () => void;
    /** `⌘T`: the dock's New tab. False where no dock shows, and the key is left alone. */
    onNewTab: () => boolean;
    onNextNeeds: () => void;
    onSwitcher: () => void;
}

function drawerKey(event: KeyboardEvent): boolean {
    const target = event.target;
    return event.key === "b" && (event.metaKey || event.ctrlKey)
        && !(target instanceof HTMLElement && target.isContentEditable);
}

export function useWindowKeys(keys: WindowKeys): void {
    // One listener for the life of the window: it reads the facts of the last render.
    const latest = useRef(keys);
    latest.current = keys;
    useEffect(() => {
        const onEscape = (now: WindowKeys, event: KeyboardEvent) => {
            if (now.inSession) {
                if (now.maximized !== null) {
                    now.onRestore(now.maximized);
                }
                return;
            }
            const where = escapeGoes({ ...now, typing: isTyping(event.target) });
            if (where === "session" && now.cameFrom !== undefined) {
                now.onEnter(now.cameFrom);
            } else if (where === "home") {
                now.onHome();
            }
        };
        const onKey = (event: KeyboardEvent) => {
            const now = latest.current;
            if (!now.enabled) {
                return;
            }
            if (event.key === "Escape") {
                onEscape(now, event);
                return;
            }
            if (drawerKey(event) && now.drawer) {
                event.preventDefault();
                now.onToggleDrawer();
                return;
            }
            const shortcut = appShortcut({
                key: event.key,
                meta: event.metaKey,
                ctrl: event.ctrlKey,
                shift: event.shiftKey,
                alt: event.altKey,
                typing: isTyping(event.target),
            });
            if (shortcut === null) {
                return;
            }
            if (shortcut === "new-tab") {
                if (now.onNewTab()) {
                    event.preventDefault();
                }
                return;
            }
            event.preventDefault();
            if (shortcut === "new-session") {
                now.onNew();
            } else if (shortcut === "next-needs") {
                now.onNextNeeds();
            } else {
                now.onSwitcher();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
}

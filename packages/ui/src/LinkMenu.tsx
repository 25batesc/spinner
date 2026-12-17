// The menu a right-click on a link in an agent's answer opens (`link-menu.ts`): open the link
// where a click would, or copy what it points at. It closes on a press outside, on Escape, on
// a scroll, and after an item ran.
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

import { linkMenuItems, type LinkAction, type LinkMenuItem } from "./link-menu.ts";
import { LIBRARY_FILE_ATTR, SESSION_FILE_ATTR } from "./markdown.ts";

/** Where the menu stands and what it offers. */
interface OpenMenu {
    x: number;
    y: number;
    items: LinkMenuItem[];
}

/** What running an item needs from the chat. */
export interface LinkMenuTargets {
    sessionPath: string | undefined;
    libraryPath: string | undefined;
    openFile: ((path: string) => void) | undefined;
    openLibrary: ((path: string) => void) | undefined;
}

/**
 * The right-click handler of an answer and the menu it opens. A right-click that is not on a
 * link of a known kind keeps the page's own menu.
 */
export function useLinkMenu(targets: LinkMenuTargets): {
    onContextMenu: (event: MouseEvent<HTMLElement>) => void;
    menu: ReactNode;
} {
    const [open, setOpen] = useState<OpenMenu | null>(null);
    useEffect(() => {
        if (open === null) {
            return;
        }
        const close = () => setOpen(null);
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                close();
            }
        };
        window.addEventListener("mousedown", close);
        window.addEventListener("scroll", close, true);
        window.addEventListener("blur", close);
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("mousedown", close);
            window.removeEventListener("scroll", close, true);
            window.removeEventListener("blur", close);
            window.removeEventListener("keydown", onKey);
        };
    }, [open]);
    const onContextMenu = (event: MouseEvent<HTMLElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        const anchor = target?.closest("a") ?? null;
        if (anchor === null) {
            return;
        }
        const items = linkMenuItems({
            href: anchor.getAttribute("href") ?? "",
            sessionFile: anchor.getAttribute(SESSION_FILE_ATTR),
            libraryFile: anchor.getAttribute(LIBRARY_FILE_ATTR),
            sessionPath: targets.sessionPath,
            libraryPath: targets.libraryPath,
            origin: window.location.origin,
        });
        if (items.length === 0) {
            return;
        }
        clearSelectionIn(anchor);
        // New desktop builds handle external links natively. Internal links stay in the UI.
        if (window.spinnerDesktop?.textMenu && items[0]?.action.kind === "open-url") {
            return;
        }
        event.preventDefault();
        setOpen({ x: event.clientX, y: event.clientY, items });
    };
    const run = (action: LinkAction) => {
        setOpen(null);
        runLinkAction(action, targets);
    };
    const menu = open === null ? null : (
        <div
            className="sc-menu ui-menu chat-link-menu"
            role="menu"
            aria-label="Link"
            style={{ left: open.x, top: open.y }}
            onMouseDown={(event) => event.stopPropagation()}
        >
            {open.items.map((item) => (
                <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    className="ui-menu-item"
                    onClick={() => run(item.action)}
                >
                    {item.label}
                </button>
            ))}
        </div>
    );
    return { onContextMenu, menu };
}

/**
 * A right-click selects the word under the pointer, and a selection in an answer offers
 * `Reply`. When that selection lies inside the link, it goes, so the link's menu stands
 * alone. A selection the operator made over more than the link stays.
 */
function clearSelectionIn(anchor: Element): void {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) {
        return;
    }
    const range = selection.getRangeAt(0);
    if (anchor.contains(range.startContainer) && anchor.contains(range.endContainer)) {
        selection.removeAllRanges();
    }
}

function runLinkAction(action: LinkAction, targets: LinkMenuTargets): void {
    switch (action.kind) {
        case "open-file":
            targets.openFile?.(action.path);
            return;
        case "open-library":
            targets.openLibrary?.(action.path);
            return;
        case "open-url":
            // The desktop app hands a new window to the system browser.
            window.open(action.url, "_blank", "noopener");
            return;
        case "follow":
            window.location.hash = action.href;
            return;
        case "copy":
            void navigator.clipboard.writeText(action.text);
            return;
    }
}

// What the dock needs for its Terminal panels: one element per slot, the dock tabs'
// labels, the rows of the New tab, and how a new Terminal panel opens with a shell.
import { useEffect, useRef, type ReactNode } from "react";

import { terminal_slots } from "@spinner/protocol";

import { openTerminals, type DockTree, type PanelId } from "./dock.ts";
import { RUN_FULL_TITLE, runPlace, runsOnClick, typedCommand } from "./run-command.ts";
import {
    lowestUnusedSlot, slotTabLabel, terminalAddEntries, type TerminalAddEntry,
} from "./terminal.ts";
import { TerminalPanel } from "./TerminalPanel.tsx";
import { terminals, useTerminals } from "./terminalStore.ts";

export interface TerminalDock {
    panels: Record<PanelId, ReactNode>;
    labels: Partial<Record<PanelId, string>>;
    addEntries: TerminalAddEntry[];
    /** Starts a shell in a panel the New tab's `New terminal` just opened. */
    start: (panel: PanelId) => void;
    /** The Layout menu's `New terminal panel`. */
    openNew: () => void;
    /**
     * `Run` beside a command of the chat: a new Terminal panel in front, as `openNew`, whose
     * shell starts in the place of the agent that wrote the command (`repo`, `runPlace`) and
     * is typed the command once.
     */
    run: (command: string, repo: string | undefined) => void;
    /** Why `run` can open no panel now; null when it can. */
    runOff: string | null;
    /** Closes a Terminal panel and ends the shells this session has in it. */
    close: (panel: PanelId) => void;
    /** Ends the shells this session has in a closed Terminal panel (the New tab's `end`). */
    end: (panel: PanelId) => void;
}

export function useTerminalDock(
    selected: string | undefined,
    tree: DockTree,
    dock: { open: (panel: PanelId) => void; close: (panel: PanelId) => void },
): TerminalDock {
    const store = useTerminals();
    useEffect(() => {
        terminals.select(selected);
    }, [selected]);
    const open = new Set(openTerminals(tree));
    const lastRun = useRef<number | null>(null);
    const panels: Record<PanelId, ReactNode> = {};
    const labels: Partial<Record<PanelId, string>> = {};
    for (const slot of terminal_slots()) {
        panels[slot] = <TerminalPanel slot={slot} openSlots={open} onOpenSlot={dock.open} />;
        if (open.has(slot)) {
            labels[slot] = slotTabLabel(slot, store.terminals);
        }
    }
    return {
        panels,
        labels,
        addEntries: terminalAddEntries(open, store.terminals, store.titles),
        start: (panel) => {
            void terminals.create(panel);
        },
        openNew: () => {
            const slot = lowestUnusedSlot(open, store.terminals);
            if (slot !== null) {
                dock.open(slot);
                void terminals.create(slot);
            }
        },
        run: (command, repo) => {
            const now = Date.now();
            if (!runsOnClick(lastRun.current, now)) {
                return;
            }
            lastRun.current = now;
            // A click on a page that just loaded comes before the daemon's list, and the
            // list says which panels hold shells and where one can start.
            void terminals.listed().then((listed) => {
                const slot = lowestUnusedSlot(open, listed.terminals);
                if (listed.dir !== selected || slot === null) {
                    return;
                }
                dock.open(slot);
                void terminals.create(slot, runPlace(repo, listed.places), typedCommand(command));
            });
        },
        runOff: lowestUnusedSlot(open, store.terminals) === null ? RUN_FULL_TITLE : null,
        close: (panel) => {
            void terminals.endSlot(panel);
            dock.close(panel);
        },
        end: (panel) => {
            void terminals.endSlot(panel);
        },
    };
}

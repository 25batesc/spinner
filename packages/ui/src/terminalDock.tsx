// What the dock needs for its Terminal panels: one element per slot, the dock tabs'
// labels, the rows of the New tab, and how a new Terminal panel opens with a shell.
import { useEffect, type ReactNode } from "react";

import { terminal_slots } from "@spinner/protocol";

import { openTerminals, type DockTree, type PanelId } from "./dock.ts";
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
        close: (panel) => {
            void terminals.endSlot(panel);
            dock.close(panel);
        },
        end: (panel) => {
            void terminals.endSlot(panel);
        },
    };
}

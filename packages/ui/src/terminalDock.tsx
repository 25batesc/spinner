// What the dock needs for its Terminal panels: one element per slot, the dock tabs'
// labels, the rows of a group's `+`, and how a new Terminal panel opens with a shell.
import { useEffect, type ReactNode } from "react";

import { terminal_slots } from "@spinner/protocol";

import type { AddEntry } from "./DockArea.tsx";
import { openTerminals, type DockTree, type PanelId } from "./dock.ts";
import { lowestUnusedSlot, slotTabLabel, terminalAddEntries } from "./terminal.ts";
import { TerminalPanel } from "./TerminalPanel.tsx";
import { terminals, useTerminals } from "./terminalStore.ts";

export interface TerminalDock {
    panels: Record<PanelId, ReactNode>;
    labels: Partial<Record<PanelId, string>>;
    addEntries: AddEntry[];
    /** Opens the entry's panel in a group; a fresh one also starts a shell. */
    openIn: (entry: AddEntry, groupId: string) => void;
    /** The Layout menu's `New terminal panel`. */
    openNew: () => void;
}

export function useTerminalDock(
    selected: string | undefined,
    tree: DockTree,
    dock: { open: (panel: PanelId) => void; openIn: (panel: PanelId, groupId: string) => void },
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
        openIn: (entry, groupId) => {
            dock.openIn(entry.panel, groupId);
            if (entry.fresh) {
                void terminals.create(entry.panel);
            }
        },
        openNew: () => {
            const slot = lowestUnusedSlot(open, store.terminals);
            if (slot !== null) {
                dock.open(slot);
                void terminals.create(slot);
            }
        },
    };
}

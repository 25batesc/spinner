// The window's dock: the tree, the maximize flag, and the local-storage record.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
    applyLayout,
    choosePanel,
    closeNewTab,
    closePanel,
    defaultState,
    groupNode,
    layoutTree,
    loadDock,
    moveShown,
    openNewTab,
    openPanel,
    resizeShown,
    revealPanel,
    saveDock,
    setActive,
    settle,
    showPanel,
    shownDock,
    toggleMaximize,
    toggleMinimize,
    NEW_TAB,
    type DockLayout,
    type DockTree,
    type MoveTarget,
    type PanelId,
    type StoredDock,
} from "./dock.ts";

export function storageOrUndefined(): Storage | undefined {
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

export interface DockApi {
    /** The tree the session draws: the stored one without the panels it does not have. */
    tree: DockTree;
    /**
     * The stored tree without the New tab: what the Layout menu shows, compares and saves.
     * It keeps a panel the session does not have.
     */
    layout: DockTree;
    maximized: string | null;
    activate(panel: PanelId): void;
    move(panel: PanelId, target: MoveTarget): string | undefined;
    resizeSplit(path: number[], sizes: number[]): void;
    toggleMax(groupId: string): void;
    minimized: readonly string[];
    toggleMin(groupId: string): void;
    apply(next: DockLayout): void;
    reset(): void;
    close(panel: PanelId): void;
    open(panel: PanelId): void;
    /** A group's `+`, or `⌘T`: the New tab opens there, or moves there. */
    newTab(groupId: string): void;
    /** What was chosen on the New tab takes its place, or shows where it already is. */
    choose(panel: PanelId): void;
    show(panel: PanelId): void;
}

/**
 * `hidden` is the panels the open session does not have. They stay in the stored record;
 * the dock draws `shownDock`, and a move or a drag made on it is written to the record.
 */
export function useDock(hidden: readonly PanelId[]): DockApi {
    const [stored, setStored] = useState<StoredDock>(() => loadDock(storageOrUndefined()));
    const latest = useRef(stored);
    latest.current = stored;
    const without = useRef(hidden);
    without.current = hidden;
    // `hiddenKey` stands for `hidden`, which is a new array at each render.
    const hiddenKey = hidden.join(" ");
    const shown = useMemo(() => shownDock(stored, hidden), [stored, hiddenKey]);
    useEffect(() => {
        saveDock(storageOrUndefined(), stored);
    }, [stored]);

    // Every edit passes `settle`, so a removed group's flags do not outlive it.
    const put = useCallback((next: StoredDock | ((current: StoredDock) => StoredDock)) => {
        setStored((current) => settle(typeof next === "function" ? next(current) : next));
    }, []);

    const keepMax = useCallback((tree: DockTree, maximized: string | null) => (
        maximized !== null && groupNode(tree, maximized) !== undefined ? maximized : null
    ), []);

    const activate = useCallback((panel: PanelId) => {
        put((current) => {
            const tree = setActive(current.tree, panel);
            const next = { ...current, tree, maximized: keepMax(tree, current.maximized) };
            return revealPanel(next, panel);
        });
    }, [keepMax]);

    const move = useCallback((panel: PanelId, target: MoveTarget) => {
        const current = latest.current;
        const outcome = moveShown(current.tree, without.current, panel, target);
        if (outcome.reason !== undefined || outcome.tree === current.tree) {
            return outcome.reason;
        }
        put({
            ...current,
            tree: outcome.tree,
            maximized: keepMax(outcome.tree, current.maximized),
        });
        return undefined;
    }, [keepMax]);

    const resizeSplit = useCallback((path: number[], sizes: number[]) => {
        put((current) => ({
            ...current,
            tree: resizeShown(current.tree, without.current, path, sizes),
        }));
    }, []);

    const toggleMax = useCallback((groupId: string) => {
        put((current) => toggleMaximize(current, groupId));
    }, []);

    const toggleMin = useCallback((groupId: string) => {
        put((current) => {
            const shown = shownDock(current, without.current);
            const active = groupNode(shown.tree, groupId)?.active;
            if (active !== undefined && shown.minimized.includes(groupId)
                && !current.minimized.includes(groupId)) {
                // A pop-out collapsed this group only in the visible layout.
                return showPanel(current, active);
            }
            return toggleMinimize(current, groupId);
        });
    }, []);

    const apply = useCallback((next: DockLayout) => {
        put((current) => applyLayout(current, next));
    }, []);

    const reset = useCallback(() => {
        put((current) => applyLayout(current, { tree: defaultState().tree }));
    }, []);

    const close = useCallback((panel: PanelId) => {
        put((current) => {
            if (panel === NEW_TAB) {
                return closeNewTab(current);
            }
            const result = closePanel(current.tree, panel);
            if (result.lastPlace === null) {
                return current;
            }
            return {
                ...current,
                tree: result.tree,
                maximized: keepMax(result.tree, current.maximized),
                lastPlaces: { ...current.lastPlaces, [panel]: result.lastPlace },
            };
        });
    }, [keepMax]);

    const open = useCallback((panel: PanelId) => {
        put((current) => {
            const tree = openPanel(current.tree, panel, current.lastPlaces[panel] ?? null);
            return revealPanel({
                ...current,
                tree,
                maximized: keepMax(tree, current.maximized),
            }, panel);
        });
    }, [keepMax]);

    const newTab = useCallback((groupId: string) => {
        put((current) => openNewTab(current, groupId));
    }, [put]);

    const choose = useCallback((panel: PanelId) => {
        put((current) => choosePanel(current, panel));
    }, [put]);

    const show = useCallback((panel: PanelId) => {
        put((current) => showPanel(current, panel));
    }, []);

    return {
        tree: shown.tree,
        layout: layoutTree(stored),
        maximized: shown.maximized,
        minimized: shown.minimized,
        toggleMin,
        activate,
        move,
        resizeSplit,
        toggleMax,
        apply,
        reset,
        close,
        open,
        newTab,
        choose,
        show,
    };
}

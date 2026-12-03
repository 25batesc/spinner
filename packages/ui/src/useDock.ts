// The window's dock: the tree, the maximize flag, and the local-storage record.
import { useCallback, useEffect, useRef, useState } from "react";

import {
    applyLayout,
    choosePanel,
    closeNewTab,
    closePanel,
    defaultState,
    groupNode,
    isOpen,
    layoutTree,
    loadDock,
    movePanel,
    openNewTab,
    openPanel,
    resize,
    revealPanel,
    saveDock,
    setActive,
    settle,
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
    tree: DockTree;
    /** The tree without the New tab: what the Layout menu shows, compares and saves. */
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

export function useDock(): DockApi {
    const [stored, setStored] = useState<StoredDock>(() => loadDock(storageOrUndefined()));
    const latest = useRef(stored);
    latest.current = stored;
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
        const outcome = movePanel(current.tree, panel, target);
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
            tree: resize(current.tree, path, sizes),
        }));
    }, []);

    const toggleMax = useCallback((groupId: string) => {
        put((current) => toggleMaximize(current, groupId));
    }, []);

    const toggleMin = useCallback((groupId: string) => {
        put((current) => toggleMinimize(current, groupId));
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
        put((current) => {
            const tree = isOpen(current.tree, panel)
                ? setActive(current.tree, panel)
                : openPanel(current.tree, panel, current.lastPlaces[panel] ?? null);
            return revealPanel({ ...current, tree }, panel);
        });
    }, []);

    return {
        tree: stored.tree,
        layout: layoutTree(stored),
        maximized: stored.maximized,
        minimized: stored.minimized,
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

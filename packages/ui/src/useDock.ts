// The window's dock: the tree, the maximize flag, and the local-storage record.
import { useCallback, useEffect, useRef, useState } from "react";

import {
    applyLayout,
    closePanel,
    defaultState,
    groupNode,
    isOpen,
    loadDock,
    movePanel,
    openPanel,
    resize,
    saveDock,
    setActive,
    sideColumn,
    toggleMaximize,
    type DockTree,
    type MoveTarget,
    type PanelId,
    type StoredDock,
} from "./dock.ts";

function storageOrUndefined(): Storage | undefined {
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

export interface DockApi {
    tree: DockTree;
    maximized: string | null;
    activate(panel: PanelId): void;
    move(panel: PanelId, target: MoveTarget): string | undefined;
    resizeSplit(path: number[], sizes: number[]): void;
    toggleMax(groupId: string): void;
    sideHidden: boolean;
    apply(next: { tree: DockTree; sideHidden: boolean }): void;
    reset(): void;
    close(panel: PanelId): void;
    open(panel: PanelId): void;
    show(panel: PanelId): void;
    toggleSide(): void;
}

export function useDock(): DockApi {
    const [stored, setStored] = useState<StoredDock>(() => loadDock(storageOrUndefined()));
    const latest = useRef(stored);
    latest.current = stored;
    useEffect(() => {
        saveDock(storageOrUndefined(), stored);
    }, [stored]);

    const keepMax = useCallback((tree: DockTree, maximized: string | null) => (
        maximized !== null && groupNode(tree, maximized) !== undefined ? maximized : null
    ), []);

    const activate = useCallback((panel: PanelId) => {
        setStored((current) => {
            const tree = setActive(current.tree, panel);
            return { ...current, tree, maximized: keepMax(tree, current.maximized) };
        });
    }, [keepMax]);

    const move = useCallback((panel: PanelId, target: MoveTarget) => {
        const current = latest.current;
        const outcome = movePanel(current.tree, panel, target);
        if (outcome.reason !== undefined || outcome.tree === current.tree) {
            return outcome.reason;
        }
        setStored({
            ...current,
            tree: outcome.tree,
            maximized: keepMax(outcome.tree, current.maximized),
        });
        return undefined;
    }, [keepMax]);

    const resizeSplit = useCallback((path: number[], sizes: number[]) => {
        setStored((current) => ({
            ...current,
            tree: resize(current.tree, path, sizes),
        }));
    }, []);

    const toggleMax = useCallback((groupId: string) => {
        setStored((current) => toggleMaximize(current, groupId));
    }, []);

    const apply = useCallback((next: { tree: DockTree; sideHidden: boolean }) => {
        setStored((current) => applyLayout(current, next));
    }, []);

    const reset = useCallback(() => {
        setStored((current) => applyLayout(current, {
            tree: defaultState().tree,
            sideHidden: false,
        }));
    }, []);

    const close = useCallback((panel: PanelId) => {
        setStored((current) => {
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
        setStored((current) => {
            const tree = openPanel(current.tree, panel, current.lastPlaces[panel] ?? null);
            const reveal = sideColumn(tree) !== null && (
                panel === "sessions" || groupOfSide(tree, panel)
            );
            return {
                ...current,
                tree,
                maximized: keepMax(tree, current.maximized),
                sideHidden: reveal ? false : current.sideHidden,
            };
        });
    }, [keepMax]);

    const show = useCallback((panel: PanelId) => {
        setStored((current) => {
            const tree = isOpen(current.tree, panel)
                ? setActive(current.tree, panel)
                : openPanel(current.tree, panel, current.lastPlaces[panel] ?? null);
            const reveal = sideColumn(tree) !== null && groupOfSide(tree, panel);
            return {
                ...current,
                tree,
                sideHidden: reveal ? false : current.sideHidden,
            };
        });
    }, []);

    const toggleSide = useCallback(() => {
        setStored((current) => (
            sideColumn(current.tree) === null
                ? current
                : { ...current, sideHidden: !current.sideHidden }
        ));
    }, []);

    return {
        tree: stored.tree,
        maximized: stored.maximized,
        sideHidden: stored.sideHidden,
        activate,
        move,
        resizeSplit,
        toggleMax,
        apply,
        reset,
        close,
        open,
        show,
        toggleSide,
    };
}

function groupOfSide(tree: DockTree, panel: PanelId): boolean {
    const side = sideColumn(tree);
    if (side === null) {
        return false;
    }
    if (side.kind === "group") {
        return side.panels.includes(panel);
    }
    if (side.kind !== "split") {
        return false;
    }
    return side.children.some((child) => (
        child.kind === "group" && child.panels.includes(panel)
    ));
}

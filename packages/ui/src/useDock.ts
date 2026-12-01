// The window's dock: the tree, the maximize flag, and the local-storage record.
import { useCallback, useEffect, useRef, useState } from "react";

import {
    DEFAULT_TREE,
    groupNode,
    loadDock,
    movePanel,
    normalize,
    resize,
    saveDock,
    setActive,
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
    apply(tree: DockTree): void;
    reset(): void;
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
            return { tree, maximized: keepMax(tree, current.maximized) };
        });
    }, [keepMax]);

    const move = useCallback((panel: PanelId, target: MoveTarget) => {
        const current = latest.current;
        const outcome = movePanel(current.tree, panel, target);
        if (outcome.reason !== undefined || outcome.tree === current.tree) {
            return outcome.reason;
        }
        setStored({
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

    const apply = useCallback((tree: DockTree) => {
        setStored({ tree: normalize(tree), maximized: null });
    }, []);

    const reset = useCallback(() => {
        setStored({ tree: DEFAULT_TREE, maximized: null });
    }, []);

    return {
        tree: stored.tree,
        maximized: stored.maximized,
        activate,
        move,
        resizeSplit,
        toggleMax,
        apply,
        reset,
    };
}

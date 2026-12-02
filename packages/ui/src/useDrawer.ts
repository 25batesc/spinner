// The window's sessions drawer as state: the stored choice (`drawer.ts`), the width of the
// window, and the pull of a narrow window, which is not stored.
import { useEffect, useState } from "react";

import {
    clampWidth,
    drawerOpen,
    drawerSpace,
    isNarrow,
    loadDrawer,
    saveDrawer,
    toggleDrawer,
    type DrawerSide,
    type DrawerState,
} from "./drawer.ts";
import { storageOrUndefined } from "./useDock.ts";

export interface DrawerApi {
    /** The list is drawn; false is the strip. */
    open: boolean;
    /** The width of the list. */
    width: number;
    side: DrawerSide;
    /** The room the drawer takes beside the work, as the list or as the strip. */
    space: number;
    toggle(): void;
    resize(width: number): void;
    move(side: DrawerSide): void;
}

export function useDrawer(): DrawerApi {
    const [stored, setStored] = useState<DrawerState>(() => loadDrawer(storageOrUndefined()));
    const [narrow, setNarrow] = useState(() => isNarrow(window.innerWidth));
    const [pulled, setPulled] = useState(false);
    useEffect(() => {
        saveDrawer(storageOrUndefined(), stored);
    }, [stored]);
    useEffect(() => {
        const onResize = () => setNarrow(isNarrow(window.innerWidth));
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    // A pull lasts while the window is narrow: the next narrow window starts as the strip.
    useEffect(() => {
        if (!narrow) {
            setPulled(false);
        }
    }, [narrow]);
    const open = drawerOpen(stored, narrow, pulled);
    return {
        open,
        width: stored.width,
        side: stored.side,
        space: drawerSpace(stored, open),
        toggle: () => {
            const next = toggleDrawer(stored, narrow, pulled);
            setStored(next.state);
            setPulled(next.pulled);
        },
        resize: (width) => setStored((old) => ({ ...old, width: clampWidth(width) })),
        move: (side) => setStored((old) => ({ ...old, side })),
    };
}

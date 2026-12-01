// Drag, hide and restore for the left side panel. The dock's own dividers live in
// `DockArea.tsx`. The rules are in `layout.ts`.
import {
    useCallback,
    useEffect,
    useReducer,
    useRef,
    useState,
    type KeyboardEvent,
    type PointerEvent,
    type RefCallback,
} from "react";

import {
    SNAP_PX,
    SIDE_MIN,
    columns,
    fitSide,
    loadSide,
    reduceSide,
    saveSide,
    type SideAction,
    type SideState,
} from "./layout.ts";

const KEY_STEP_PX = 24;

export interface HandleProps {
    role: "separator";
    tabIndex: 0;
    "aria-label": string;
    "aria-orientation": "vertical";
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export interface PaneLayout {
    side: SideState;
    fitted: SideState;
    container: RefCallback<HTMLDivElement>;
    columns: string;
    dragging: boolean;
    handle: HandleProps;
    fold(): void;
    restore(): void;
}

function storageOrUndefined(): Storage | undefined {
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

export function useLayout(): PaneLayout {
    const [side, dispatch] = useReducer(reduceSide, undefined, () =>
        loadSide(storageOrUndefined()),
    );
    const latest = useRef(side);
    latest.current = side;
    const drag = useRef<{ x: number; start: number } | null>(null);
    const [dragging, setDragging] = useState(false);
    const [width, setWidth] = useState(0);
    const observer = useRef<ResizeObserver | null>(null);
    const container = useCallback<RefCallback<HTMLDivElement>>((element) => {
        observer.current?.disconnect();
        observer.current = null;
        if (element === null || typeof ResizeObserver === "undefined") {
            return;
        }
        setWidth(Math.round(element.getBoundingClientRect().width));
        observer.current = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry !== undefined) {
                setWidth(Math.round(entry.contentRect.width));
            }
        });
        observer.current.observe(element);
    }, []);

    useEffect(() => {
        saveSide(storageOrUndefined(), side);
    }, [side]);

    const act = useCallback((action: SideAction) => dispatch(action), []);

    const moveTo = useCallback((start: number, dx: number) => {
        const next = start + dx;
        if (next < SIDE_MIN - SNAP_PX) {
            act({ kind: "collapse", remember: start >= SIDE_MIN ? start : undefined });
            return;
        }
        act({ kind: "drag", width: next });
    }, [act]);

    const handle: HandleProps = {
        role: "separator",
        tabIndex: 0,
        "aria-label": "Resize sessions",
        "aria-orientation": "vertical",
        onPointerDown: (event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const panel = event.currentTarget.previousElementSibling;
            const start = panel === null
                ? latest.current.width
                : panel.getBoundingClientRect().width;
            drag.current = { x: event.clientX, start };
            setDragging(true);
        },
        onPointerMove: (event) => {
            const current = drag.current;
            if (current === null) {
                return;
            }
            moveTo(current.start, event.clientX - current.x);
        },
        onPointerUp: () => {
            drag.current = null;
            setDragging(false);
        },
        onKeyDown: (event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
                return;
            }
            const sign = event.key === "ArrowRight" ? 1 : -1;
            moveTo(latest.current.width, sign * KEY_STEP_PX);
            event.preventDefault();
        },
    };

    const fitted = fitSide(side, width);
    return {
        side,
        fitted,
        container,
        columns: columns(fitted),
        dragging,
        handle,
        fold: useCallback(() => act({ kind: "collapse", remember: undefined }), [act]),
        restore: useCallback(() => act({ kind: "restore" }), [act]),
    };
}

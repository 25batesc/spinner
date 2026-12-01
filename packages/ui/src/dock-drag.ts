// Pointer-drag bookkeeping for a dock tab. Pointer events, not HTML5 drag, so a
// drag does not start a file drop in the chat or the Library.
import type { PanelId } from "./dock.ts";

export const DRAG_THRESHOLD_PX = 5;
/** Fired on `window` after the dock's frames changed; the native preview measures again. */
export const DOCK_LAYOUT_EVENT = "spinner:dock-layout";

export interface DragSession {
    panel: PanelId;
    pointerId: number;
    originX: number;
    originY: number;
    x: number;
    y: number;
    active: boolean;
}

export function startDrag(
    panel: PanelId,
    x: number,
    y: number,
    pointerId: number,
): DragSession {
    return { panel, pointerId, originX: x, originY: y, x, y, active: false };
}

export function updateDrag(session: DragSession, x: number, y: number): DragSession {
    const dx = x - session.originX;
    const dy = y - session.originY;
    const active = session.active || Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX;
    return { ...session, x, y, active };
}

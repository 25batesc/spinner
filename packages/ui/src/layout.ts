// The left side panel (sessions, tickets): shown or hidden, and its width. The work
// panels live in the dock tree (`dock.ts`). This stays view state the daemon never
// sees, remembered per browser profile. A narrow window shrinks, then hides, the
// side panel; the stored width comes back when the window widens.

export const HANDLE_PX = 6;
export const SIDE_MIN = 140;
export const SIDE_MAX = 480;
/** Room the dock keeps before the side panel gives up width. */
export const DOCK_MIN_W = 280;

/**
 * A drag hides the panel only when the pointer overshoots its minimum by this much.
 */
export const SNAP_PX = 60;

export const STORAGE_KEY = "spinner.layout.v2";

export interface SideState {
    width: number;
    hidden: boolean;
}

export const DEFAULT_SIDE: SideState = { width: 260, hidden: false };

export type SideAction =
    | { kind: "drag"; width: number }
    | { kind: "collapse"; remember: number | undefined }
    | { kind: "restore"; width?: number | undefined };

export interface LayoutStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

function clampWidth(width: number): number {
    return Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(width)));
}

export function reduceSide(state: SideState, action: SideAction): SideState {
    switch (action.kind) {
        case "drag":
            return { width: clampWidth(action.width), hidden: false };
        case "collapse":
            return { width: action.remember ?? state.width, hidden: true };
        case "restore":
            return {
                width: action.width === undefined ? state.width : clampWidth(action.width),
                hidden: false,
            };
    }
}

/**
 * What a window of `width` CSS pixels can show. The stored state is not changed.
 * A width of 0 (not measured yet) is returned as is.
 */
/** Widths the side panel steps through before it hides: full, pills, title. */
const SIDE_STEPS = [240, 190, SIDE_MIN];

/**
 * What a window of `width` CSS pixels can show. The stored state is not changed.
 * The panel steps down a width level, then hides, before the dock gives up room.
 * A width of 0 (not measured yet) is returned as is.
 */
export function fitSide(state: SideState, width: number): SideState {
    if (width <= 0 || state.hidden) {
        return state;
    }
    const room = width - HANDLE_PX - DOCK_MIN_W;
    if (room < SIDE_MIN) {
        return { ...state, hidden: true };
    }
    if (state.width <= room) {
        return state;
    }
    const step = SIDE_STEPS.find((level) => level <= room) ?? SIDE_MIN;
    return { ...state, width: step };
}

/** The side panel, a handle, and the dock; or the dock alone when the panel is hidden. */
export function columns(state: SideState): string {
    if (state.hidden) {
        return "minmax(0, 1fr)";
    }
    return `${state.width}px ${HANDLE_PX}px minmax(0, 1fr)`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

/** Reads the side panel from the old three-pane record, or from a side-only record. */
export function loadSide(storage: LayoutStorage | undefined): SideState {
    try {
        const raw = storage?.getItem(STORAGE_KEY);
        if (raw === null || raw === undefined) {
            return { ...DEFAULT_SIDE };
        }
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed)) {
            return { ...DEFAULT_SIDE };
        }
        const panes = parsed["panes"];
        const sessions = isRecord(panes) ? panes["sessions"] : parsed;
        if (!isRecord(sessions)) {
            return { ...DEFAULT_SIDE };
        }
        const width = typeof sessions["width"] === "number" && Number.isFinite(sessions["width"])
            ? clampWidth(sessions["width"])
            : DEFAULT_SIDE.width;
        return { width, hidden: sessions["hidden"] === true };
    } catch {
        return { ...DEFAULT_SIDE };
    }
}

export function saveSide(storage: LayoutStorage | undefined, state: SideState): void {
    try {
        const raw = storage?.getItem(STORAGE_KEY);
        const parsed: unknown = raw === null || raw === undefined ? undefined : JSON.parse(raw);
        const record = isRecord(parsed) ? { ...parsed } : {};
        const panes = isRecord(record["panes"]) ? { ...record["panes"] } : {};
        const previous = panes["sessions"];
        panes["sessions"] = {
            ...(isRecord(previous) ? previous : {}),
            width: state.width,
            hidden: state.hidden,
        };
        record["panes"] = panes;
        storage?.setItem(STORAGE_KEY, JSON.stringify(record));
    } catch {
        // Private mode or a full quota: the width lasts for this page only.
    }
}

// Pure rules for the terminal panel: tab names, reconnect, keys and resize. The
// component applies them; it does not decide them.

export const TITLE_CHARS_MAX = 24;

export type ScreenStatus = "live" | "reconnecting" | "disconnected" | "ended" | "exited";

/** Five tries, then the page waits for the operator. The last wait is 5 s. */
export const RECONNECT_TRIES = 5;

export const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 5000] as const;

export interface TerminalTab {
    id: string;
    where: string;
    created: string;
}

export interface KeyInput {
    key: string;
    meta: boolean;
    ctrl: boolean;
    alt: boolean;
    selection: boolean;
}

/** What the terminal does with a key. `app` is handed to the window, not the shell. */
export type KeyDecision = "terminal" | "app" | "copy" | "paste" | "clear";

export interface CellSize {
    cols: number;
    rows: number;
}

/** `web · 1`, or `web · vim` once the shell names itself. The place is not repeated. */
export function tabTitle(where: string, index: number, shellTitle: string | null): string {
    const place = where.trim() === "" ? "session" : where.trim();
    const named = shellTitle?.trim() ?? "";
    const name = named === "" ? String(index) : named.slice(0, TITLE_CHARS_MAX);
    return `${place} · ${name}`;
}

/** 1-based index among terminals in the same place, in creation order. */
export function placeIndex(tabs: readonly TerminalTab[], id: string): number {
    const tab = tabs.find((item) => item.id === id);
    if (tab === undefined) {
        return 1;
    }
    const same = tabs
        .filter((item) => item.where === tab.where)
        .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    return same.findIndex((item) => item.id === id) + 1;
}

/** Delay before try `attempt` (1-based). Null when the tries are used up. */
export function reconnectDelay(attempt: number): number | null {
    if (attempt < 1 || attempt > RECONNECT_TRIES) {
        return null;
    }
    return RECONNECT_DELAYS_MS[attempt - 1] ?? null;
}

/**
 * Cmd+B (and Ctrl+B, the same side-column shortcut) goes to the window. Cmd+C copies
 * when there is a selection and otherwise goes to the window, never to the shell as
 * Ctrl+C. Cmd+V pastes. Cmd+K clears: the app does not use it. Ctrl+C stays with the shell.
 */
export function keyDecision(input: KeyInput): KeyDecision {
    const key = input.key.toLowerCase();
    if ((input.meta || input.ctrl) && key === "b" && !input.alt) {
        return "app";
    }
    if (!input.meta || input.alt) {
        return "terminal";
    }
    if (key === "c") {
        return input.selection ? "copy" : "app";
    }
    if (key === "v") {
        return "paste";
    }
    if (key === "k") {
        return "clear";
    }
    return "terminal";
}

/**
 * A resize is sent only when the host has a size and the cell count changed.
 * A hidden host is 0×0; fitting it would tell the shell to become nothing.
 */
export function resizeToSend(
    previous: CellSize | null,
    next: CellSize | null,
    width: number,
    height: number,
): CellSize | null {
    if (width < 1 || height < 1 || next === null) {
        return null;
    }
    if (next.cols < 2 || next.rows < 1) {
        return null;
    }
    if (previous !== null && previous.cols === next.cols && previous.rows === next.rows) {
        return null;
    }
    return next;
}

export function terminalSocketUrl(dir: string, id: string): string {
    const session = encodeURIComponent(dir);
    return `ws://${location.host}/sessions/${session}/terminals/${id}/socket`;
}

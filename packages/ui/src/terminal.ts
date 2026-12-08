// Pure rules for the terminal panel: tab names, reconnect, keys and resize. The
// component applies them; it does not decide them.

import { terminal_slot_number, terminal_slots } from "@spinner/protocol";

export const TITLE_CHARS_MAX = 24;

/**
 * xterm instances one window keeps alive. Each holds a 2000-line buffer and a canvas, so
 * twelve stay well under what a page should spend on hidden terminals. Past it the least
 * recently shown hidden terminal is disposed; its scrollback replays when it shows again.
 */
export const LIVE_SCREENS_MAX = 12;

export type ScreenStatus = "live" | "reconnecting" | "disconnected" | "ended" | "exited";

/** Five tries, then the page waits for the operator. The last wait is 5 s. */
export const RECONNECT_TRIES = 5;

export const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 5000] as const;

/**
 * How long a screen waits for the shell's first output before it types what the terminal
 * was started for (`Run` beside a command of the chat). A shell that has drawn its prompt
 * shows the command once. One that has not reads it later all the same, and shows it twice:
 * the tty echoes what is typed ahead, and the shell draws it again at its prompt.
 */
export const TYPED_WAIT_MS = 2000;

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
    shift: boolean;
    selection: boolean;
}

/** What the terminal does with a key. `app` is handed to the window, not the shell. */
export type KeyDecision = "terminal" | "app" | "copy" | "paste";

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

/** A terminal as the slot rules read it. */
export interface SlotTab extends TerminalTab {
    slot: string;
}

/** What the New tab offers for terminals. */
export interface TerminalAddEntry {
    panel: string;
    label: string;
    /** True for `New terminal`: the panel opens and a shell starts in it. */
    fresh: boolean;
}

/** `Terminal`, `Terminal 2`, … */
export function slotLabel(slot: string): string {
    const number = terminal_slot_number(slot);
    return number === null || number === 1 ? "Terminal" : `Terminal ${number}`;
}

export function inSlot<Tab extends SlotTab>(tabs: readonly Tab[], slot: string): Tab[] {
    return tabs.filter((item) => item.slot === slot);
}

/**
 * The dock tab. With exactly one terminal the place is on the dock tab and the inner
 * strip is not drawn, so the place is said once and a row is saved.
 */
export function slotTabLabel(slot: string, tabs: readonly SlotTab[]): string {
    const mine = inSlot(tabs, slot);
    const only = mine.length === 1 ? mine[0] : undefined;
    return only === undefined ? slotLabel(slot) : `${slotLabel(slot)} · ${only.where}`;
}

/** `Terminal 2 · web · vim`: a closed panel and the terminals it still holds. */
export function slotHoldings(
    slot: string,
    tabs: readonly SlotTab[],
    titles: Readonly<Record<string, string>>,
): string {
    const held = inSlot(tabs, slot)
        .map((item) => tabTitle(item.where, placeIndex(tabs, item.id), titles[item.id] ?? null));
    return held.length === 0 ? slotLabel(slot) : `${slotLabel(slot)} · ${held.join(", ")}`;
}

/** The lowest slot that is not open and holds no terminal here. Null at the bound. */
export function lowestUnusedSlot(
    open: ReadonlySet<string>,
    tabs: readonly SlotTab[],
): string | null {
    const used = new Set(tabs.map((item) => item.slot));
    return terminal_slots().find((slot) => !open.has(slot) && !used.has(slot)) ?? null;
}

/**
 * Each closed panel that holds terminals of this session, by what it holds, then
 * `New terminal`. A closed panel with nothing in it is not listed, the first one
 * included: `New terminal` takes the lowest unused number, so it is how `Terminal`
 * comes back, and the New tab does not offer the same panel in two rows.
 */
export function terminalAddEntries(
    open: ReadonlySet<string>,
    tabs: readonly SlotTab[],
    titles: Readonly<Record<string, string>>,
): TerminalAddEntry[] {
    const entries: TerminalAddEntry[] = [];
    for (const slot of terminal_slots()) {
        if (!open.has(slot) && inSlot(tabs, slot).length > 0) {
            entries.push({ panel: slot, label: slotHoldings(slot, tabs, titles), fresh: false });
        }
    }
    const fresh = lowestUnusedSlot(open, tabs);
    if (fresh !== null) {
        entries.push({ panel: fresh, label: "New terminal", fresh: true });
    }
    return entries;
}

/** Where a terminal can move: the other panels that are open or hold terminals. */
export function moveTargets(
    current: string,
    open: ReadonlySet<string>,
    tabs: readonly SlotTab[],
): string[] {
    const used = new Set(tabs.map((item) => item.slot));
    return terminal_slots().filter((slot) => (
        slot !== current && (open.has(slot) || used.has(slot))
    ));
}

/** What a Terminal panel knows when it decides whether to start a shell by itself. */
export interface SelfStart {
    /** The panel is the tab in front of a group on screen. */
    shown: boolean;
    /** The daemon has answered with this session's terminals. */
    listed: boolean;
    /** Terminals in this panel. */
    count: number;
    /** The panel shows a refusal, or an older host holds the terminals. */
    blocked: boolean;
    /** This window has already seen or started a terminal in this panel and session. */
    had: boolean;
}

/**
 * A panel he looks at that never had a shell starts one, so the Terminal tab is a
 * terminal and not a question (the operator, 2026-12-02: "the terminal tab should just
 * have one instead of asking me to make a new one"). A panel whose shells he ended, or
 * whose shell exited, stays empty: a shell that came back by itself would undo his end.
 */
export function startsByItself(panel: SelfStart): boolean {
    return panel.shown && panel.listed && panel.count === 0 && !panel.blocked && !panel.had;
}

/** Upper bound on the panels a window remembers as having had a terminal. */
export const HAD_KEYS_MAX = 1024;

/** Adds `key` to the set; past `max` the oldest key goes. */
export function noteKey(keys: Set<string>, key: string, max: number): void {
    if (keys.has(key)) {
        return;
    }
    if (keys.size >= max) {
        const oldest = keys.values().next();
        if (oldest.done !== true) {
            keys.delete(oldest.value);
        }
    }
    keys.add(key);
}

/** The terminals whose xterm stays mounted: the most recently shown, up to `max`. */
export function keptScreens(recency: readonly string[], max: number): Set<string> {
    return new Set(recency.slice(0, Math.max(0, max)));
}

/** `id` becomes the most recently shown. The list is bounded by the terminals that exist. */
export function shownFirst(recency: readonly string[], id: string): string[] {
    return recency[0] === id ? [...recency] : [id, ...recency.filter((item) => item !== id)];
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
 * Cmd+B (and Ctrl+B, the same side-column shortcut) goes to the window. So do the window's
 * own Cmd+K (the session switcher), Cmd+J (the next session that needs him), Cmd+N (Home,
 * for a new session) and Cmd+T (the dock's New tab): they are not text, and they must work
 * from a shell too. Cmd+C copies when there is a selection and otherwise goes to the
 * window, never to the shell as Ctrl+C. Cmd+V pastes. Ctrl+C, Ctrl+K, Ctrl+J and Ctrl+T
 * stay with the shell.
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
    if (!input.shift && (key === "k" || key === "j" || key === "n" || key === "t")) {
        return "app";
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

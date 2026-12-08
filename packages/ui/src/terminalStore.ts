// The selected session's terminals, shared by every Terminal panel of the window. One
// list is fetched, and each panel shows the terminals of its slot. The xterm code is
// loaded once, the first time any Terminal panel shows.
import { useSyncExternalStore, type ReactNode } from "react";

import type {
    TerminalInfo,
    TerminalPlace,
    TerminalResponse,
    TerminalsResponse,
} from "@spinner/protocol";

import { untilAnswered } from "./session-writes.ts";
import { HAD_KEYS_MAX, inSlot, noteKey, shownFirst, type ScreenStatus } from "./terminal.ts";

export type TermScreen = (props: {
    url: string;
    shown: boolean;
    onTitle: (title: string) => void;
    onStatus: (status: ScreenStatus, code?: number) => void;
    /** Asked once the shell is attached: what to type into it, given once (`takeTyped`). */
    typed: () => string | null;
}) => ReactNode;

export interface TerminalsState {
    dir: string | undefined;
    terminals: TerminalInfo[];
    /** The daemon has answered for `dir`: an empty list is then a session without shells. */
    listed: boolean;
    places: TerminalPlace[];
    /** Terminals of every session. */
    total: number;
    /** Set while an older host holds the terminals: how many. */
    olderHost: number | null;
    error: string | null;
    titles: Record<string, string>;
    /** Terminal ids, most recently shown first. */
    recency: string[];
    Screen: TermScreen | null;
}

const EMPTY: TerminalsState = {
    dir: undefined,
    terminals: [],
    listed: false,
    places: [],
    total: 0,
    olderHost: null,
    error: null,
    titles: {},
    recency: [],
    Screen: null,
};

let state = EMPTY;
let loading = false;
/** `<dir>/<slot>` of every panel that had a terminal in this window, oldest first. */
const had = new Set<string>();
/**
 * What a new terminal is typed once its screen is attached (`Run` beside a command of the
 * chat), by terminal id. An entry goes when it is taken, and all go with the session.
 */
const typed = new Map<string, string>();
const listeners = new Set<() => void>();

function set(patch: Partial<TerminalsState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) {
        listener();
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useTerminals(): TerminalsState {
    return useSyncExternalStore(subscribe, () => state);
}

function sessionUrl(dir: string): string {
    return `/sessions/${encodeURIComponent(dir)}/terminals`;
}

const JSON_HEADERS = { "content-type": "application/json" };

async function sentence(response: Response): Promise<string> {
    try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === "string" && body.error !== "") {
            return body.error;
        }
    } catch {
        // A non-JSON body still needs a sentence the operator can read.
    }
    return `The terminal request failed (${response.status}).`;
}

/** Reads the list again. A change of session while it loads drops the answer. */
async function refresh(): Promise<void> {
    const dir = state.dir;
    if (dir === undefined) {
        return;
    }
    let response: Response;
    try {
        response = await fetch(sessionUrl(dir));
    } catch {
        // The daemon is restarting. The shells are kept; the next refresh lists them.
        return;
    }
    if (state.dir !== dir) {
        return;
    }
    if (!response.ok) {
        set({ terminals: [], error: await sentence(response) });
        return;
    }
    const body = (await response.json()) as TerminalsResponse;
    const ids = new Set(body.terminals.map((item) => item.id));
    for (const item of body.terminals) {
        noteKey(had, `${dir}/${item.slot}`, HAD_KEYS_MAX);
    }
    set({
        terminals: body.terminals,
        listed: true,
        places: body.places,
        total: body.total,
        olderHost: body.older_host?.count ?? null,
        error: null,
        recency: state.recency.filter((id) => ids.has(id)),
    });
}

/** Runs one change, shows its refusal as the panel's line, and lists again. */
async function change(request: () => Promise<Response>): Promise<Response | null> {
    let failed: string | null = null;
    let answer: Response | null = null;
    try {
        const response = await request();
        if (response.ok) {
            answer = response;
        } else {
            failed = await sentence(response);
        }
    } catch {
        failed = "The daemon did not answer.";
    }
    await refresh();
    if (failed !== null) {
        set({ error: failed });
    }
    return answer;
}

async function done(request: () => Promise<Response>): Promise<boolean> {
    return (await change(request)) !== null;
}

export const terminals = {
    /** The selected session changed: every xterm of the old one goes with its list. */
    select(dir: string | undefined): void {
        if (dir === state.dir) {
            return;
        }
        typed.clear();
        set({ ...EMPTY, Screen: state.Screen, dir });
        void refresh();
    },
    refresh,
    /** The state once the daemon has answered for its session; it is asked when it has not. */
    async listed(): Promise<TerminalsState> {
        if (!state.listed) {
            await refresh();
        }
        return state;
    },
    /** Whether this window saw or started a terminal in this panel of the session. */
    had(dir: string, slot: string): boolean {
        return had.has(`${dir}/${slot}`);
    },
    /**
     * The new terminal's id, or null when it did not start (the panel shows why). The
     * panel is noted before the request: the panel that opens for this shell must not
     * start a second one while the list is on its way, and a refusal is not asked again.
     * `input` is typed into the shell once (`takeTyped`). It is noted before the list is
     * read again, since the screen that the list brings asks for it; a shell that did not
     * start is typed nothing.
     */
    async create(slot: string, where?: string, input?: string): Promise<string | null> {
        const dir = state.dir;
        if (dir === undefined) {
            return null;
        }
        noteKey(had, `${dir}/${slot}`, HAD_KEYS_MAX);
        const body = JSON.stringify(where === undefined ? { slot } : { slot, where });
        let id: string | null = null;
        await change(async () => {
            const response = await untilAnswered(fetch(sessionUrl(dir), {
                method: "POST",
                headers: JSON_HEADERS,
                body,
            }));
            if (response.ok) {
                id = ((await response.json()) as TerminalResponse).terminal.id;
                // A session he left while the shell started has no screen to type into.
                if (input !== undefined && state.dir === dir) {
                    typed.set(id, input);
                }
            }
            return response;
        });
        return id;
    },
    /** The input a new terminal waits for, handed out once: a second ask gets null. */
    takeTyped(id: string): string | null {
        const input = typed.get(id) ?? null;
        typed.delete(id);
        return input;
    },
    end(id: string): Promise<boolean> {
        const dir = state.dir;
        if (dir === undefined) {
            return Promise.resolve(false);
        }
        return done(() => untilAnswered(fetch(`${sessionUrl(dir)}/${id}`, {
            method: "DELETE",
            headers: JSON_HEADERS,
        })));
    },
    /**
     * Ends every terminal of this session in one panel: what closing the panel does (the
     * operator, 2026-12-07: "when i close a terminal its not actually closed"). The panel
     * is forgotten after it, so the panel he opens again starts a shell as a new one does.
     * False when a shell is still there; the list then says so.
     */
    async endSlot(slot: string): Promise<boolean> {
        const dir = state.dir;
        if (dir === undefined) {
            return false;
        }
        let ended = true;
        for (const item of inSlot(state.terminals, slot)) {
            ended = (await terminals.end(item.id)) && ended;
        }
        if (ended) {
            had.delete(`${dir}/${slot}`);
        }
        return ended;
    },
    move(id: string, slot: string): Promise<boolean> {
        const dir = state.dir;
        if (dir === undefined) {
            return Promise.resolve(false);
        }
        return done(() => untilAnswered(fetch(`${sessionUrl(dir)}/${id}/slot`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ slot }),
        })));
    },
    endAll(): Promise<boolean> {
        return done(() => untilAnswered(
            fetch("/terminals", { method: "DELETE", headers: JSON_HEADERS }),
        ));
    },
    title(id: string, title: string): void {
        if (state.titles[id] !== title) {
            set({ titles: { ...state.titles, [id]: title } });
        }
    },
    exited(id: string): void {
        set({
            terminals: state.terminals.map((row) => (
                row.id === id ? { ...row, state: "exited" } : row
            )),
        });
    },
    shown(id: string): void {
        if (state.recency[0] !== id) {
            set({ recency: shownFirst(state.recency, id) });
        }
    },
    /** Loads xterm once for the window. */
    needScreen(): void {
        if (state.Screen !== null || loading) {
            return;
        }
        loading = true;
        void import("./TerminalScreen.tsx").then((loaded) => {
            set({ Screen: loaded.TerminalScreen });
        });
    },
};

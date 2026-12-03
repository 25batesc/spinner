// pi's model list, shared by every model picker of the window: the chat box's, the
// add-agent form's and Settings'. One list is fetched; a refresh in one menu shows in all.
import { useSyncExternalStore } from "react";

import type { ModelView } from "@spinner/protocol";

import { fetchModels, refreshModels } from "./events-client.ts";
import { addedModels, type ModelUse, type RefreshOutcome } from "./model-picker.ts";

export interface ModelsState {
    models: ModelView[];
    /** ISO time the daemon last read the list; null before an answer. */
    readAt: string | null;
    /** The models of the sessions' agents, for `Recent`. */
    uses: ModelUse[];
    refreshing: boolean;
    /** What the refresh of the open menu did; forgotten when the menu closes. */
    outcome: RefreshOutcome | null;
    /** `provider/id` of the models that refresh found. */
    fresh: ReadonlySet<string>;
}

const NO_FRESH: ReadonlySet<string> = new Set();
let state: ModelsState = {
    models: [], readAt: null, uses: [], refreshing: false, outcome: null, fresh: NO_FRESH,
};
let loading = false;
const listeners = new Set<() => void>();

function set(patch: Partial<ModelsState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) {
        listener();
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useModels(): ModelsState {
    return useSyncExternalStore(subscribe, () => state);
}

/**
 * Asks the daemon for the list; one request at a time. A picker calls it when it is drawn
 * and when its menu opens, so a list the daemon read again since is seen. A failure keeps
 * the list that is there.
 */
export function loadModels(): void {
    if (loading || state.refreshing) {
        return;
    }
    loading = true;
    fetchModels().then(
        (body) => set({ models: body.models, readAt: body.read_at }),
        () => undefined,
    ).finally(() => {
        loading = false;
    });
}

/** `POST /models/refresh` for the open menu: the new list, what was added, or why not. */
export function refreshModelList(): void {
    if (state.refreshing) {
        return;
    }
    const before = state.models;
    set({ refreshing: true });
    refreshModels().then(
        (body) => {
            const fresh = addedModels(before, body.models);
            const outcome: RefreshOutcome = body.note === undefined
                ? { kind: "done", added: fresh.size }
                : { kind: "note", note: body.note };
            set({
                models: body.models, readAt: body.read_at, refreshing: false, outcome, fresh,
            });
        },
        (error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            set({ refreshing: false, outcome: { kind: "note", note: reason } });
        },
    );
}

/** The menu closed: its refresh's line and its `new` marks go. */
export function forgetRefresh(): void {
    if (state.outcome !== null || state.fresh.size > 0) {
        set({ outcome: null, fresh: NO_FRESH });
    }
}

/** The sessions changed. The same uses again move nothing, so no picker is drawn again. */
export function setModelUses(uses: ModelUse[]): void {
    const same = uses.length === state.uses.length && uses.every((use, index) => (
        use.model === state.uses[index]?.model && use.at === state.uses[index]?.at
    ));
    if (!same) {
        set({ uses });
    }
}

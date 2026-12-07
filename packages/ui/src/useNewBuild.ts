// Reads the facts `new-build.ts` decides on and acts on its answer: the daemon's build when
// the page loads, again each time the event socket comes back and once a minute while the
// window shows, and then the text the page holds and the writes it waits for.
import { useEffect, useRef, useState } from "react";

import { fetchBuildCommit } from "./events-client.ts";
import {
    AS_SAVED_ATTRIBUTE, BUILD_WATCH_MS, buildCheckMs, HOLDS_ATTRIBUTE, newBuildStep,
    pageHolds, reloadedFor, rememberReload, type Field,
} from "./new-build.ts";
import { loadImportFile } from "./project-import.ts";
import { writeInFlight } from "./session-writes.ts";
import type { ConnectionStatus } from "./state.ts";

const FIELDS = "input, textarea, [contenteditable]:not([contenteditable=\"false\"])";
const OPEN_DIALOG = "[role=\"dialog\"], dialog[open]";

function windowStorage(): Storage | undefined {
    try {
        return window.sessionStorage;
    } catch {
        return undefined;
    }
}

function fieldOf(element: Element): Field {
    const asSaved = element.hasAttribute(AS_SAVED_ATTRIBUTE);
    const terminal = element.closest(".xterm") !== null;
    if (element instanceof HTMLInputElement) {
        return { kind: element.type, value: element.value, asSaved, terminal };
    }
    if (element instanceof HTMLTextAreaElement) {
        return { kind: "textarea", value: element.value, asSaved, terminal };
    }
    return { kind: "editable", value: element.textContent ?? "", asSaved, terminal };
}

/**
 * What the page alone knows: a field with text in it, on the page that shows or on one kept
 * under it (a chat keeps its box while Projects shows), a file attached to a message that
 * is not sent, or a dialog that is open.
 */
function pageHoldsText(): boolean {
    return pageHolds({
        dialog: document.querySelector(OPEN_DIALOG) !== null,
        fields: [...document.querySelectorAll(FIELDS)].map(fieldOf),
        holders: document.querySelectorAll(`[${HOLDS_ATTRIBUTE}]`).length,
    });
}

export interface NewBuild {
    /** The strip shows the control: a new build runs and the page did not reload itself. */
    offered: boolean;
    reload: () => void;
}

/**
 * `draftHeld`: the start box holds text. Home's box is not in the page while a session
 * shows, so the app's state says it; the import page's file is read from where it is kept.
 */
export function useNewBuild(connection: ConnectionStatus, draftHeld: boolean): NewBuild {
    const [offered, setOffered] = useState(false);
    const draft = useRef(draftHeld);
    draft.current = draftHeld;
    // `held`: the page was held back since the new build was found. `clearSince`: when it
    // was first seen with nothing holding it after that; null while something does.
    const seen = useRef<{
        loaded: string | null; current: string | null; held: boolean; clearSince: number | null;
    }>({ loaded: null, current: null, held: false, clearSince: null });
    const check = useRef<(() => void) | undefined>(undefined);

    const decide = () => {
        const { loaded, current } = seen.current;
        if (current === null) {
            return;
        }
        const storage = windowStorage();
        const textHeld = draft.current || loadImportFile(storage) !== null || pageHoldsText();
        const writing = writeInFlight();
        const now = Date.now();
        if (textHeld || writing) {
            seen.current.held = true;
            seen.current.clearSince = null;
        } else if (seen.current.held) {
            // Counted from the look that found it clear, so the pause is never cut short
            // by the time between two looks.
            seen.current.clearSince ??= now;
        }
        const { held, clearSince } = seen.current;
        const step = newBuildStep({
            loaded,
            current,
            textHeld,
            writeInFlight: writing,
            clearMs: !held ? Infinity : clearSince === null ? 0 : now - clearSince,
            reloadedForCurrent: reloadedFor(storage, current),
            dev: import.meta.env.DEV,
        });
        if (step === "reload" && rememberReload(storage, current)) {
            window.location.reload();
            return;
        }
        setOffered(step !== "nothing");
    };

    useEffect(() => {
        const abort = new AbortController();
        check.current = () => {
            fetchBuildCommit(abort.signal).then((commit) => {
                if (commit === null) {
                    return;
                }
                if (seen.current.loaded === null) {
                    seen.current.loaded = commit;
                    return;
                }
                seen.current.current = commit;
                decide();
            }, () => {
                // The daemon is away: the socket's return or the next tick asks again.
            });
        };
        check.current();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") {
                check.current?.();
            }
        }, buildCheckMs(window.location.search));
        return () => {
            abort.abort();
            clearInterval(timer);
        };
        // Once, on mount: `decide` reads refs only.
    }, []);

    const wasClosed = useRef(false);
    useEffect(() => {
        if (connection === "closed") {
            wasClosed.current = true;
        } else if (connection === "open" && wasClosed.current) {
            wasClosed.current = false;
            check.current?.();
        }
    }, [connection]);

    useEffect(() => {
        if (!offered) {
            return;
        }
        const timer = setInterval(decide, BUILD_WATCH_MS);
        return () => clearInterval(timer);
        // `decide` reads refs only, so the one of the render that offered is good.
    }, [offered]);

    return { offered, reload: () => window.location.reload() };
}

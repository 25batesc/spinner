// When an open window loads its page again because the daemon came back on a new build. The
// operator, 2026-12-04, after a restart "with the latest changes": "mine still looks like
// this", then "my ui has the old look still". The page reconnected its event socket and went
// on with the script of the build before. The rule he agreed to ("ok lets do that"): "the
// page reloads by itself after a restart, unless a chat box or the start box holds text;
// then it shows a small 'New build, reload' control and waits."
//
// This module is the rule alone: what to do for a set of facts, which field holds text he
// typed, and the record that stops a second reload for the same build. `useNewBuild.ts`
// reads the facts and acts. No React, no DOM.

/** How often a visible window asks the daemon for its build while the socket stays open. */
export const BUILD_CHECK_MS = 60_000;
/** The shortest period `?build-check-ms=` can ask for, so no address makes a tight loop. */
export const BUILD_CHECK_MS_MIN = 1000;
/** How long the text must be gone and no write in flight before a held page reloads. */
export const BUILD_CLEAR_MS = 2000;
/** How often a page that was held back looks again at what holds it. */
export const BUILD_WATCH_MS = 500;

export const BUILD_CONTROL_LABEL = "New build · reload";
export const BUILD_CONTROL_HINT = "A new build is running. The page loads again when your "
    + "text is sent or cleared, or press here.";

/** `nothing`: the page is of this build. `reload`: load it again now. `offer`: the control. */
export type NewBuildStep = "nothing" | "reload" | "offer";

export interface NewBuildFacts {
    /** The commit the daemon named when the page loaded; null until it has answered once. */
    loaded: string | null;
    /** The commit the daemon names now; null from a daemon outside a git checkout. */
    current: string | null;
    /** Something holds text he typed or a file he attached, or a dialog is open. */
    textHeld: boolean;
    /** A write waits for the daemon's answer. */
    writeInFlight: boolean;
    /**
     * How long no text has been held and no write has been in flight, in milliseconds.
     * Infinity when neither was seen since the new build was found.
     */
    clearMs: number;
    /** This window already loaded the page again by itself for `current`. */
    reloadedForCurrent: boolean;
    /** The page is Vite's dev server's, which loads changed modules itself. */
    dev: boolean;
}

/**
 * What the page does about the daemon's build. A daemon without a commit cannot say that
 * its build changed, so the page does nothing: its start time changes at every restart, and
 * a reload for each restart of one build would be a reload for nothing.
 */
export function newBuildStep(facts: NewBuildFacts): NewBuildStep {
    if (facts.loaded === null || facts.current === null || facts.loaded === facts.current) {
        return "nothing";
    }
    if (facts.dev || facts.reloadedForCurrent) {
        return "offer";
    }
    if (facts.textHeld || facts.writeInFlight || facts.clearMs < BUILD_CLEAR_MS) {
        return "offer";
    }
    return "reload";
}

/** The check's period: `BUILD_CHECK_MS`, or the `?build-check-ms=` of the page's address. */
export function buildCheckMs(search: string): number {
    const asked = Number(new URLSearchParams(search).get("build-check-ms") ?? "");
    if (!Number.isFinite(asked) || asked <= 0) {
        return BUILD_CHECK_MS;
    }
    return Math.min(Math.max(asked, BUILD_CHECK_MS_MIN), BUILD_CHECK_MS);
}

/**
 * A field says with this attribute that it shows what is saved and nothing he typed: a
 * preview's address, a setting's value, a project's file as the daemon holds it.
 */
export const AS_SAVED_ATTRIBUTE = "data-as-saved";

/** The kinds of `<input>` that hold no text. */
const NOT_TEXT: ReadonlySet<string> = new Set([
    "button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit",
]);

export interface Field {
    /** An input's `type`, `textarea`, or `editable` for a `contenteditable` element. */
    kind: string;
    value: string;
    /** The field carries `AS_SAVED_ATTRIBUTE`. */
    asSaved: boolean;
    /** The field is xterm's hidden textarea: a shell outlives the page and the daemon. */
    terminal: boolean;
}

/** True when a reload would lose text from this field. */
export function fieldHoldsText(field: Field): boolean {
    return !field.terminal && !field.asSaved && !NOT_TEXT.has(field.kind)
        && field.value.trim() !== "";
}

/**
 * An element says with this attribute that it holds something of his that is no text and
 * that a reload loses: the files attached to a chat message he has not sent, and the
 * passages he quoted for it. Their lists are the chat's own state (`attached` and `quotes`
 * in `AgentChat.tsx`) and are in no field.
 */
export const HOLDS_ATTRIBUTE = "data-holds-reload";

/** What the page shows that a reload would lose. */
export interface PageHeld {
    /** A dialog is open. */
    dialog: boolean;
    fields: readonly Field[];
    /** The elements that carry `HOLDS_ATTRIBUTE`. */
    holders: number;
}

/** True when a reload would lose something he made: a dialog, typed text, an attached file. */
export function pageHolds(page: PageHeld): boolean {
    return page.dialog || page.holders > 0 || page.fields.some(fieldHoldsText);
}

/**
 * The commits this window loaded the page again for by itself, one a line. In
 * `sessionStorage`: the record must outlive the reload it stops from repeating, and must
 * not outlive the window, since the app that starts tomorrow owes that build one reload.
 */
export const RELOADED_KEY = "spinner.new-build.reloaded.v1";

export type ReloadStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * True when this window already reloaded by itself for `commit`. A window without storage
 * cannot remember a reload, so it never makes one by itself.
 */
export function reloadedFor(storage: ReloadStorage | undefined, commit: string): boolean {
    if (storage === undefined) {
        return true;
    }
    return (storage.getItem(RELOADED_KEY) ?? "").split("\n").includes(commit);
}

/** Records the reload for `commit`. False when the record could not be written. */
export function rememberReload(storage: ReloadStorage | undefined, commit: string): boolean {
    if (storage === undefined) {
        return false;
    }
    const known = storage.getItem(RELOADED_KEY);
    try {
        storage.setItem(RELOADED_KEY, known === null ? commit : `${known}\n${commit}`);
    } catch {
        // A full or refused store: with no record there is no reload.
        return false;
    }
    return true;
}

// Moving between sessions: the three states the switcher is grouped by, the session `⌘J`
// goes to, and the rule of the window's shortcuts. Pure, so the title bar and the list
// only draw.
import type { SessionView } from "@spinner/protocol";

import { matchesQuery } from "./session-cards.ts";
import { agentWorking, needsOperator } from "./state.ts";

/** What a session is doing, as the operator sorts them: by who has to act. */
export type SessionState = "needs" | "working" | "quiet";

export const SESSION_STATES: readonly SessionState[] = ["needs", "working", "quiet"];

export const STATE_LABELS: Record<SessionState, string> = {
    needs: "Needs you", working: "Working", quiet: "Quiet",
};

/** A session that waits on the operator is in Needs you even while an agent still works. */
export function sessionState(view: SessionView): SessionState {
    if (needsOperator(view)) {
        return "needs";
    }
    return agentWorking(view) ? "working" : "quiet";
}

export interface StateGroup<T> {
    state: SessionState;
    items: T[];
}

/** The items by state, in the order given inside each group. A group without items is left out. */
export function groupByState<T>(
    items: readonly T[],
    viewOf: (item: T) => SessionView,
): StateGroup<T>[] {
    return SESSION_STATES
        .map((state) => ({
            state,
            items: items.filter((item) => sessionState(viewOf(item)) === state),
        }))
        .filter((group) => group.items.length > 0);
}

/**
 * The session `⌘J` goes to: the next one after `current` that needs the operator, in list
 * order, wrapping. From Home or a page (`current` undefined) it is the first. Undefined when
 * no other session needs him.
 */
export function nextNeeding(
    sessions: readonly [string, SessionView][],
    current: string | undefined,
): string | undefined {
    const at = sessions.findIndex(([dir]) => dir === current);
    const order = [...sessions.slice(at + 1), ...sessions.slice(0, Math.max(at, 0))];
    return order.find(([dir, view]) => dir !== current && sessionState(view) === "needs")?.[0];
}

export type AppShortcut = "switcher" | "next-needs" | "new-session" | "new-tab";

export interface ShortcutKey {
    key: string;
    meta: boolean;
    ctrl: boolean;
    shift: boolean;
    alt: boolean;
    /** The key was pressed in a text box, the chat box, a terminal or a dialog. */
    typing: boolean;
}

/**
 * The window's shortcut for a key, or null. `⌘K`, `⌘J`, `⌘N` and `⌘T` are not text, so
 * they hold everywhere, also in the chat box and a terminal. The same keys with Ctrl are
 * for a keyboard without `⌘`; a shell and a text box use those, so they hold only outside
 * them.
 */
export function appShortcut(input: ShortcutKey): AppShortcut | null {
    if (input.alt || input.meta === input.ctrl) {
        return null;
    }
    if (input.ctrl && input.typing) {
        return null;
    }
    const key = input.key.toLowerCase();
    if (key === "k" && !input.shift) {
        return "switcher";
    }
    if (key === "j" && !input.shift) {
        return "next-needs";
    }
    if (key === "n" && !input.shift) {
        return "new-session";
    }
    if (key === "t" && !input.shift) {
        return "new-tab";
    }
    return null;
}

export interface EscapeFacts {
    /** Home shows: the start box of a new session. False on a page. */
    home: boolean;
    /** The start box holds text: Escape must not throw a draft away by leaving it. */
    drafting: boolean;
    /** As `ShortcutKey.typing`: Escape there belongs to the box, the menu or the dialog. */
    typing: boolean;
    /** The session the operator came from, if it still exists. */
    cameFrom: string | undefined;
}

/**
 * Where Escape on Home or on a page goes: back into the session the operator came from;
 * without one, from a page to Home; else nowhere. The start box does not hold the key
 * while it is empty.
 */
export function escapeGoes(facts: EscapeFacts): "session" | "home" | null {
    if (facts.home ? facts.drafting : facts.typing) {
        return null;
    }
    if (facts.cameFrom !== undefined) {
        return "session";
    }
    return facts.home ? null : "home";
}

/** The switcher's rows: the sessions the query finds, by state, in list order. */
export function switchGroups(
    sessions: readonly [string, SessionView][],
    query: string,
): StateGroup<[string, SessionView]>[] {
    const found = sessions.filter(([dir, view]) => (
        matchesQuery({ dir, view, archived: false }, query)
    ));
    return groupByState(found, ([, view]) => view);
}

/** The row an arrow key moves the switcher's mark to: `step` rows on, wrapping. */
export function stepIndex(index: number, step: number, count: number): number {
    return count === 0 ? 0 : (index + step + count) % count;
}

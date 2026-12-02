// What the example plugin adds to the base's views, as pure functions. The components draw
// what these answer and `index.ts` hands them to the base's slots. Keeping the rules here,
// away from React, is what lets `hello.test.ts` check them without a browser.
import type { PluginBlock, SessionView } from "@spinner/protocol";

import { GREETING_CHARS_MAX, hello_of } from "../protocol/hello.ts";

/**
 * A speech bubble: the rail icon of the panel. An icon is the `d` of one path on a 16-unit
 * grid; the base strokes it as it strokes its own, so it takes the theme's colour.
 */
export const HELLO_ICON = "M3 3.5h10v7H7.5L4.5 13v-2.5H3z";

/** The session's note; empty when it has none, or while the plugin is off. */
export function noteOf(view: SessionView): string {
    return hello_of(view)?.note ?? "";
}

/**
 * The line of the PRs panel's section; null when there is nothing to say, so that the
 * section draws nothing and leaves no gap.
 */
export function countLine(view: SessionView): string | null {
    const count = hello_of(view)?.pull_requests ?? 0;
    if (count === 0) {
        return null;
    }
    return count === 1 ? "1 pull request counted" : `${count} pull requests counted`;
}

/** The words the sessions search finds a session by: its note. */
export function searchTerms(view: SessionView): string[] {
    const note = noteOf(view);
    return note === "" ? [] : [note];
}

/**
 * The plugin's own keys of its settings block with the greeting a person typed. An empty
 * box removes the key, and the daemon half's default holds again.
 */
export function withGreeting(block: PluginBlock, typed: string): PluginBlock {
    const next = { ...block };
    delete next["greeting"];
    const greeting = typed.trim().slice(0, GREETING_CHARS_MAX);
    return greeting === "" ? next : { ...next, greeting };
}

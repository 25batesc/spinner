// What the example plugin adds to the base's views, as pure functions. The components draw
// what these answer and `index.ts` hands them to the base's slots. Keeping the rules here,
// away from React, is what lets `hello.test.ts` check them without a browser.
import type { PluginBlock, PluginJson, SessionView } from "@spinner/protocol";

import { GREETING_CHARS_MAX, hello_of } from "../protocol/hello.ts";

/** What the plugin's project route answers, as the section reads it; null for another shape. */
export function greetingOf(body: PluginJson): { line: string; greeted: boolean } | null {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return null;
    }
    const { line, greeted } = body;
    return typeof line === "string" ? { line, greeted: greeted === true } : null;
}

/** The session's note; empty when it has none, or while the plugin is off. */
export function noteOf(view: SessionView): string {
    return hello_of(view)?.note ?? "";
}

/** The sessions that have a note: the rows of the plugin's page, and its count. */
export function noted(sessions: readonly [string, SessionView][]): [string, SessionView][] {
    return sessions.filter(([, view]) => noteOf(view) !== "");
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

/**
 * The line of the Services panel's section: the session's note and its project. Null
 * without a note, so that the section draws nothing under the services.
 */
export function servicesLine(view: SessionView): string | null {
    const note = noteOf(view);
    if (note === "") {
        return null;
    }
    const { project } = view.summary.session;
    return project === undefined ? `Note: ${note}` : `Note for ${project}: ${note}`;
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

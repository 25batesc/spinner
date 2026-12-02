// The example plugin in the UI's fixture server (docs/PLUGINS.md, "Discovery"). The fixture
// server is an in-memory daemon for UI work and screenshots: `pnpm --filter @spinner/ui
// fixture` serves seeded sessions, and each plugin gives it what its daemon half would.
// This file is that part: the slice of one seeded session, the status line, and the note
// route over the in-memory sessions. Without it the plugin's UI would have nothing to draw
// on the fixture. It makes no call to anything.
import type { PluginBlock, PluginStatus, ProjectView } from "@spinner/protocol";
import type { FixtureAnswer, FixturePlugin, FixtureRequest } from "@spinner/ui/plugin-fixture";

import {
    HELLO_ID, NOTE_CHARS_MAX, hello_settings, session_hello, type SessionHello,
} from "../protocol/hello.ts";

/** The block of the fixture's `Refund flow` session, by the session's id. */
const SEEDED: Record<string, SessionHello> = {
    s17: { note: "Ask Sam before the copy change ships.", pull_requests: 2 },
};

/** The line the daemon half would answer for the one seeded note. */
function status(_projects: readonly ProjectView[], settings: PluginBlock): PluginStatus {
    return { state: "on", detail: `${hello_settings(settings).greeting}: 1 session has a note` };
}

/** `POST note`, as the daemon half's route answers it. */
function route(request: FixtureRequest): FixtureAnswer {
    const { note } = request.body;
    if (request.method !== "POST" || request.rest !== "note") {
        return { status: 404, body: { error: `the fixture has no ${request.rest}` } };
    }
    if (typeof note !== "string" || note.length > NOTE_CHARS_MAX) {
        return { status: 400, body: { error: `A note is at most ${NOTE_CHARS_MAX} characters.` } };
    }
    const hello = session_hello(request.slice) ?? { note: "", pull_requests: 0 };
    const slice = { ...hello, note: note.trim() };
    return { status: 200, body: { ok: true }, stored: { slice } };
}

export const plugin: FixturePlugin = {
    id: HELLO_ID,
    label: "Hello",
    sessions: SEEDED,
    // The plugin has no `pipeline.hello` block, so it adds nothing to a seeded project.
    projects: {},
    specs: {},
    status,
    route,
};

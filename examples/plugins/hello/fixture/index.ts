// The example plugin in the UI's fixture server (docs/PLUGINS.md, "Discovery"). The fixture
// server is an in-memory daemon for UI work and screenshots: `pnpm --filter @spinner/ui
// fixture` serves seeded sessions, and each plugin gives it what its daemon half would.
// This file is that part: the slice of one seeded session, the status line, and the note
// route over the in-memory sessions. Without it the plugin's UI would have nothing to draw
// on the fixture. It makes no call to anything.
import type {
    ApprovalView, PluginBlock, PluginJson, PluginStatus, ProjectCheckLine, ProjectView,
} from "@spinner/protocol";
import { plugin_tool_chars } from "@spinner/protocol";
import type {
    FixtureAnswer, FixturePlugin, FixtureProjectRequest, FixtureRequest,
} from "@spinner/ui/plugin-fixture";

import {
    HELLO_GREETING_ENV, HELLO_ID, HELLO_TOOL, NOTE_CHARS_MAX, WAVE_APPROVAL_LIFE_S,
    hello_settings, session_hello, type SessionHello,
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

/** The projects the fixture's operator said hello to: the daemon half keeps them in its store. */
const greeted = new Set<string>();

/** The waves that wait for the fixture's operator, as the daemon's approvals store holds them. */
const waves: ApprovalView[] = [];

/** `POST wave`: the daemon half's job ends by asking; the fixture asks at once. */
function wave(project: string): { status: number; body: PluginJson } {
    const asked = new Date();
    const line = `Hello, ${project}`;
    waves.push({
        id: `a-${waves.length + 1}`, plugin: HELLO_ID, plugin_label: "Hello", project,
        key: project, title: `Say hello to ${project} out loud`,
        summary: "The Hello example marks the project as greeted. Nothing else changes.",
        items: [{ kind: "note", text: line }], commands: [`echo "${line}"`], act: "Say it",
        asked: asked.toISOString(),
        expires: new Date(asked.getTime() + WAVE_APPROVAL_LIFE_S * 1000).toISOString(),
        state: "waiting",
    });
    return { status: 200, body: { job: "j-1" } };
}

/** The project route over that set: `GET` reads, `POST` says hello, `DELETE` takes it back. */
function projectRoute(request: FixtureProjectRequest): { status: number; body: PluginJson } {
    if (request.rest === "wave" && request.method === "POST") {
        return wave(request.project);
    }
    if (request.rest !== "greeting") {
        return { status: 404, body: { error: `the fixture has no ${request.rest}` } };
    }
    if (request.method === "POST") {
        greeted.add(request.project);
    } else if (request.method === "DELETE") {
        greeted.delete(request.project);
    }
    const body = { line: `Hello, ${request.project}`, greeted: greeted.has(request.project) };
    return { status: 200, body };
}

/** The plugin's line of a project's check; the fixture adds the plugin's id to the line's. */
function checks(project: string): ProjectCheckLine[] {
    const name = `Hello to ${project}`;
    return greeted.has(project)
        ? [{ id: "greeted", name, state: "ok", detail: "said" }]
        : [{
            id: "greeted", name, state: "missing", detail: "not said yet",
            help: "Press the fix, or `Say hello` in the Hello section of this page.",
            fix: { label: "Say hello" },
        }];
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
    projectRoute,
    checks,
    fix: (project) => {
        greeted.add(project);
        return [`Hello, ${project}`];
    },
    // What the row in Settings shows of an agent: names and prompt text, never a value.
    agents: () => ({
        env: { session: "s17-refund", agent: "lead", set: [HELLO_GREETING_ENV], unset: [] },
        prompt: {
            session: "s17-refund",
            lines: ["Hello note: Ask Sam before the copy change ships."],
            chars: 49,
        },
        bash_guard: true,
        tools: { names: [HELLO_TOOL.name], chars: plugin_tool_chars(HELLO_TOOL) },
    }),
    approvals: () => waves,
    answerApproval: (id, answer) => {
        const waiting = waves.find((entry) => entry.id === id);
        if (waiting !== undefined) {
            waiting.state = answer;
            if (answer === "approved") {
                greeted.add(waiting.project);
            }
        }
    },
};

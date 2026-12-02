// The daemon half of the example plugin (docs/PLUGINS.md, "The daemon seam"). The daemon
// finds this file through `spinner.plugin.daemon` of `package.json`, imports its built
// form and reads the `plugin` export. Everything the plugin has of the daemon is the
// context `start` is handed: it opens no file and imports no module of the daemon.
//
// The plugin keeps a note on a session. It uses these points of the seam, once each:
//   check_settings      its one setting, `integrations.hello.greeting`
//   after_pr_sync       counts the session's pull requests into its block
//   routes              `POST /sessions/:dir/hello/note` sets the note
//   integration_status  its line of the row in Settings, Integrations
//   session_view        its block, for the UI half
import type {
    DaemonPlugin,
    PluginBlock,
    PluginContext,
    PluginHooks,
    PluginRequest,
    PluginResponse,
    PluginRound,
    PluginStatus,
} from "@spinner/protocol";
import {
    GREETING_CHARS_MAX,
    HELLO_ID,
    NOTE_CHARS_MAX,
    hello_settings,
    session_hello,
    type SessionHello,
} from "../protocol/hello.js";

/**
 * Upper bound on sessions one round counts. The daemon gives the hook 120 seconds per
 * round; a bound keeps the work small whatever the home holds, and the rest wait a round.
 */
const SESSIONS_PER_ROUND_MAX = 200;

const EMPTY: SessionHello = { note: "", pull_requests: 0 };

/**
 * The plugin's own keys of `integrations.hello`. The base has already taken its switch out
 * of `block`. A key of another build in the file is dropped so the file still loads; a
 * request that names one is refused, so a typo does not sit in the file doing nothing.
 */
function check_settings(block: PluginBlock, source: "file" | "request"): PluginBlock | string {
    const stranger = Object.keys(block).find((key) => key !== "greeting");
    if (stranger !== undefined && source === "request") {
        return `unknown key "integrations.${HELLO_ID}.${stranger}" (known: enabled, greeting)`;
    }
    const { greeting } = block;
    if (greeting === undefined) {
        return {};
    }
    const fits = typeof greeting === "string" && greeting !== "" &&
        greeting.length <= GREETING_CHARS_MAX;
    if (!fits) {
        const key = `integrations.${HELLO_ID}.greeting`;
        return `\`${key}\` must be 1 to ${GREETING_CHARS_MAX} characters`;
    }
    return { greeting };
}

/** The block as the file should hold it: none at all when it would say nothing. */
function stored(hello: SessionHello): SessionHello | undefined {
    return hello.note === "" && hello.pull_requests === 0 ? undefined : hello;
}

/**
 * Counts the pull requests of each session of the round. It writes only when the count
 * moved, so a quiet round touches no file. The base writes the block into `session.yaml`
 * as the file is at that moment; the plugin never holds the file.
 */
async function count_pull_requests(ctx: PluginContext, round: PluginRound): Promise<void> {
    for (const dir of round.dirs.slice(0, SESSIONS_PER_ROUND_MAX)) {
        const session = ctx.session(dir);
        if (session === null) {
            continue;
        }
        const hello = session_hello(session.block) ?? EMPTY;
        let pull_requests = 0;
        for (const change of session.changes) {
            pull_requests += change.prs.length;
        }
        if (pull_requests !== hello.pull_requests) {
            ctx.write_block(dir, stored({ ...hello, pull_requests }));
        }
    }
}

/**
 * `POST /sessions/:dir/hello/note` with `{ "note": "…" }`. An empty note removes it. A
 * refusal is a status and one sentence. On success the route names the session, and the
 * base answers that session's view and tells the open windows.
 */
function set_note(ctx: PluginContext, request: PluginRequest): PluginResponse {
    const { body } = request;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return { status: 400, error: "The body must be a JSON object with a `note`." };
    }
    const { note } = body;
    if (typeof note !== "string") {
        return { status: 400, error: "`note` must be a string." };
    }
    if (note.length > NOTE_CHARS_MAX) {
        return { status: 400, error: `A note is at most ${NOTE_CHARS_MAX} characters.` };
    }
    const dir = request.params["dir"] ?? "";
    const session = ctx.session(dir);
    if (session === null) {
        return { status: 404, error: `no session ${dir}` };
    }
    const hello = session_hello(session.block) ?? EMPTY;
    ctx.write_block(dir, stored({ ...hello, note: note.trim() }));
    return { status: 200, session: dir };
}

/**
 * The plugin's line on its row in Settings, while it is on. It reads the sessions of this
 * machine and nothing else: the row is drawn on every visit, so a hook like this one makes
 * no call to a service.
 */
function status(ctx: PluginContext): PluginStatus {
    const { greeting } = hello_settings(ctx.settings());
    let notes = 0;
    for (const session of ctx.sessions()) {
        if ((session_hello(session.block)?.note ?? "") !== "") {
            notes += 1;
        }
    }
    const noun = notes === 1 ? "session has" : "sessions have";
    return { state: "on", detail: `${greeting}: ${notes} ${noun} a note` };
}

/** Called once when the daemon starts. The base calls no hook while the plugin is off. */
function start(ctx: PluginContext): PluginHooks {
    return {
        after_pr_sync: (round) => count_pull_requests(ctx, round),
        routes: [{
            method: "POST",
            path: `/sessions/:dir/${HELLO_ID}/note`,
            handle: (request) => Promise.resolve(set_note(ctx, request)),
        }],
        integration_status: () => status(ctx),
        // The block as it is read: the UI half gets the same `SessionHello` the file holds.
        session_view: (session) => session_hello(session.block),
    };
}

export const plugin: DaemonPlugin = {
    id: HELLO_ID,
    label: "Hello",
    // The environment variables the plugin reads. It is handed these and no other.
    env: [],
    check_settings,
    start,
};

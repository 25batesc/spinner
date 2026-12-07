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
//   project_summary     whether a project was greeted, for its row and page
//   project_routes      `GET`, `POST` and `DELETE` under `/projects/:name/hello/`
//   project_checks      one line of a project's check of the machine, with a fix
//   agent_env           one variable for each agent of a session
//   prompt_lines        the session's note, as one line of its agents' prompt
//   bash_guard          a made-up command its agents may not run
//   agent_env_required  stated as false: an agent starts without the greeting
//   check_project_block the top-level key `hello` of a project's `spinner.yaml`; a problem
//                       is flagged by the base, and a wave is refused while there is one
//   ctx.approvals       a wave asks the operator; a newer wave withdraws one that waits
//   ctx.project         the project's block, read by the project's name
//   ctx.jobs            `POST /projects/:name/hello/wave` runs a job with two steps
//   ctx.approvals       the job asks the operator before the plugin says hello out loud
//   approval_answered   the answer: the project is greeted, or it is not
//   tools               `hello_wave`, the same wave asked by an agent
//   rename_blocker      no rename of a project while a wave at it waits
//   project_renamed     the greeting and the last wave follow a renamed project
//   ctx.notify          the session whose agent asked is told the answer
import type {
    ApprovalView,
    DaemonPlugin,
    Job,
    PluginBlock,
    PluginCheck,
    PluginContext,
    PluginHooks,
    PluginProject,
    PluginProjectRename,
    PluginProjectRequest,
    PluginProjectResponse,
    PluginRequest,
    PluginResponse,
    PluginRound,
    PluginSession,
    PluginStatus,
    PluginTool,
} from "@spinner/protocol";
import {
    GREETED_PROJECTS_MAX,
    GREETING_CHARS_MAX,
    HELLO_COMMAND_REFUSED,
    HELLO_COMMAND_TRIGGER,
    HELLO_GREETING_ENV,
    HELLO_ID,
    HELLO_TOOL,
    NOTE_CHARS_MAX,
    NOTE_PROMPT_CHARS_MAX,
    WAVE_APPROVAL_LIFE_S,
    greeted_projects,
    hello_block,
    hello_block_problem,
    hello_settings,
    session_hello,
    wave_approvals,
    type ProjectHello,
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

/** True when the plugin's store names the project: the operator said hello to it. */
function greeted(ctx: PluginContext, name: string): boolean {
    return greeted_projects(ctx.store.read()).includes(name);
}

/** Writes the store with the project greeted or not. The store is the plugin's one file. */
function set_greeted(ctx: PluginContext, name: string, on: boolean): void {
    const others = greeted_projects(ctx.store.read()).filter((entry) => entry !== name);
    const names = on ? [...others, name] : others;
    ctx.store.write({ ...ctx.store.read(), greeted: names.slice(-GREETED_PROJECTS_MAX) });
}

/**
 * Why the plugin does no work that needs the project's `hello:` block: the problems its
 * own `check_project_block` answered, which the base hands back. The project loads with
 * them; null when the block is fine.
 */
function block_refusal(ctx: PluginContext, project: string): string | null {
    const problems = ctx.project(project)?.problems ?? [];
    return problems.length === 0 ? null
        : `The \`hello\` block of ${project} has a problem: ${problems.join("; ")}.`;
}

/**
 * The project routes. The base has found the project and hands it over; a route answers
 * the plugin's own JSON, which the UI half reads with `pluginProjectGet`.
 */
function greeting_of(ctx: PluginContext, request: PluginProjectRequest): PluginProjectResponse {
    const { name } = request.project;
    const line = `${greeting_for(ctx, name)}, ${name}`;
    return { status: 200, body: { line, greeted: greeted(ctx, name) } };
}

/**
 * The greeting of a project: `hello.greeting` of its `spinner.yaml` when the file has the
 * block and the block is fine, else the setting. `ctx.project` reads the file as it is
 * now, with the problems of the block; the plugin never opens it.
 */
function greeting_for(ctx: PluginContext, project: string): string {
    const detail = ctx.project(project);
    const stated = detail === null || detail.problems.length > 0
        ? undefined : hello_block(detail.block).greeting;
    return stated ?? hello_settings(ctx.settings()).greeting;
}

/**
 * A wave: a job of the plugin's own that ends by asking the operator. The job has a log
 * and numbered steps, and shows where the base's jobs do. `whisper` is a value the caller
 * wants kept out of the log: `job.secret` marks it, and the line after it shows the mark.
 * The approval is the base's: the plugin says what waits, and the base draws it, keeps it
 * across a restart and hands the one answer to `approval_answered`.
 */
function wave(ctx: PluginContext, project: string, session?: string, whisper?: string): Job {
    const refusal = block_refusal(ctx, project);
    if (refusal !== null) {
        throw new Error(refusal);
    }
    const title = `Wave at ${project}`;
    return ctx.jobs.start({ project, title, ...(session ? { session } : {}) }, async (job) => {
        job.step(1, 2, "raising a hand");
        if (whisper !== undefined) {
            job.secret(whisper);
            job.log(`whispering ${whisper}`);
        }
        job.step(2, 2, "asking the operator");
        const line = `${greeting_for(ctx, project)}, ${project}`;
        // A wave that still waits would say the old line: this one takes its place. The
        // base then answers nothing more for the old approval, and calls no hook for it.
        const waves = wave_approvals(ctx.store.read());
        const before = waves[project];
        if (before !== undefined && ctx.approvals.get(before)?.state === "waiting") {
            ctx.approvals.withdraw(before, "replaced by a newer wave");
            job.log(`withdrew the wave that waited (${before})`);
        }
        const asked = ctx.approvals.ask({
            project,
            ...(session ? { session } : {}),
            key: project,
            title: `Say hello to ${project} out loud`,
            summary: "The Hello example marks the project as greeted. Nothing else changes.",
            items: [{ kind: "note", text: line }],
            commands: [`echo "${line}"`],
            act: "Say it",
            expires_in_s: WAVE_APPROVAL_LIFE_S,
        });
        ctx.store.write({ ...ctx.store.read(), waves: { ...waves, [project]: asked.id } });
    });
}

/**
 * The one answer to a wave's approval. The base calls this once; after a crash it may call
 * it once more, so what it does is keyed by the approval's `key` and can run twice.
 */
async function wave_answered(ctx: PluginContext, approval: ApprovalView): Promise<void> {
    const project = approval.key;
    if (approval.state === "approved") {
        set_greeted(ctx, project, true);
    }
    if (approval.session !== undefined) {
        await ctx.notify(approval.session, `Hello: the wave at ${project} was ${approval.state}.`);
    }
}

/**
 * Why the project must not be renamed now, or null. A wave that waits names the project as
 * its approval's `key`, and its answer greets that name: under a new name it would greet a
 * project that is gone. The hook answers from the store, at once.
 */
function rename_blocker(ctx: PluginContext, project: PluginProject): string | null {
    const wave = wave_approvals(ctx.store.read())[project.name];
    return wave !== undefined && ctx.approvals.get(wave)?.state === "waiting"
        ? `A wave at ${project.name} waits for your answer (${wave}). Approve or refuse ` +
            "it, then rename."
        : null;
}

/**
 * A project was renamed: what the store keeps by its name moves, in one write. A write
 * that throws leaves the store as it was, and the base undoes the rename.
 */
function project_renamed(ctx: PluginContext, { from, to }: PluginProjectRename): void {
    const document = ctx.store.read();
    const waves = wave_approvals(document);
    if (!greeted_projects(document).includes(from) && waves[from] === undefined) {
        return;
    }
    const name = (old: string): string => (old === from ? to : old);
    ctx.store.write({
        ...document,
        greeted: greeted_projects(document).map(name),
        waves: Object.fromEntries(Object.entries(waves).map(([old, id]) => [name(old), id])),
    });
}

/**
 * The plugin's tool for agents: what the model reads of it (`HELLO_TOOL`) and what it does.
 * The pi extension registers it from the session's view, for the roles it names, and calls
 * the daemon for each use.
 */
function wave_tool(ctx: PluginContext): PluginTool {
    return {
        ...HELLO_TOOL,
        run: ({ session }) => {
            const { project } = session.summary.session;
            if (project === undefined) {
                throw new Error("This session has no project to wave at.");
            }
            const job = wave(ctx, project, session.summary.dir);
            return Promise.resolve(`Started ${job.id}. The operator must approve the wave.`);
        },
    };
}

/**
 * The plugin's line of a project's check of the machine. `look` runs when the check does;
 * the fix runs as the base's `fix` job and writes to that job's log.
 */
function project_checks(ctx: PluginContext, project: PluginProject): PluginCheck[] {
    return [{
        id: "greeted",
        name: `Hello to ${project.name}`,
        help: "Press the fix, or `Say hello` in the Hello section of this page.",
        look: () => Promise.resolve(greeted(ctx, project.name)
            ? { state: "ok", detail: "said" }
            : { state: "missing", detail: "not said yet" }),
        fix: {
            label: "Say hello",
            run: (log) => {
                set_greeted(ctx, project.name, true);
                log(`${hello_settings(ctx.settings()).greeting}, ${project.name}`);
                return Promise.resolve();
            },
        },
    }];
}

/**
 * The session's note as one line of its agents' prompt; none without a note. The operator
 * pays for prompt text on every turn, so the base takes at most 6 lines of 160 characters
 * from a plugin, and shows them under the plugin's row in Settings.
 */
function prompt_lines(session: PluginSession): string[] {
    const note = session_hello(session.block)?.note ?? "";
    return note === "" ? [] : [`Hello note: ${note.slice(0, NOTE_PROMPT_CHARS_MAX)}`];
}

/**
 * The guard's verdict on a command its trigger matched. The pi extension asks the daemon
 * only for such a command. A guard stops a mistake; it is not a boundary, because a shell
 * can run the same thing from a script the trigger never sees.
 */
function check_command(command: string): string | null {
    return command.includes(HELLO_COMMAND_REFUSED)
        ? `\`${HELLO_COMMAND_REFUSED}\` is refused by the Hello example. Say it quietly.`
        : null;
}

/** Called once when the daemon starts. The base calls no hook while the plugin is off. */
function start(ctx: PluginContext): PluginHooks {
    const project_route = `/projects/:name/${HELLO_ID}/greeting`;
    const greet = (on: boolean) => (request: PluginProjectRequest) => {
        set_greeted(ctx, request.project.name, on);
        return Promise.resolve(greeting_of(ctx, request));
    };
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
        project_summary: (_block, project): ProjectHello => (
            { greeted: greeted(ctx, project.name) }
        ),
        project_routes: [
            {
                method: "GET",
                path: project_route,
                handle: (request) => Promise.resolve(greeting_of(ctx, request)),
            },
            { method: "POST", path: project_route, handle: greet(true) },
            { method: "DELETE", path: project_route, handle: greet(false) },
            {
                method: "POST",
                path: `/projects/:name/${HELLO_ID}/wave`,
                handle: (request) => {
                    const { body } = request;
                    const whisper = typeof body === "object" && body !== null &&
                        !Array.isArray(body) && typeof body["whisper"] === "string"
                        ? body["whisper"] : undefined;
                    try {
                        const job = wave(ctx, request.project.name, undefined, whisper);
                        return Promise.resolve({ status: 200, body: { job: job.id } });
                    } catch (error) {
                        // A second wave while one runs: the base refused the start. Or
                        // the project's `hello:` block has a problem.
                        const sentence = error instanceof Error ? error.message : String(error);
                        return Promise.resolve({ status: 409, error: sentence });
                    }
                },
            },
        ],
        check_project_block: (block) => {
            const problem = hello_block_problem(block);
            return problem === null ? [] : [{ path: ["greeting"], message: problem }];
        },
        approval_answered: (approval) => wave_answered(ctx, approval),
        tools: [wave_tool(ctx)],
        rename_blocker: (project) => rename_blocker(ctx, project),
        project_renamed: (rename) => project_renamed(ctx, rename),
        project_checks: (project) => project_checks(ctx, project),
        // The names are shown on the plugin's row in Settings; a value never is. The base
        // refuses a name that starts with `SPINNER_` or `PI_`, and the name of a secret.
        agent_env: () => (
            { set: { [HELLO_GREETING_ENV]: hello_settings(ctx.settings()).greeting }, unset: [] }
        ),
        // An agent can work without a greeting, so a failure here does not stop its start.
        // A plugin whose variables decide what an agent may reach states `true`: the start
        // then fails with one sentence that names the plugin and the reason.
        agent_env_required: false,
        prompt_lines,
        bash_guard: { trigger: HELLO_COMMAND_TRIGGER, check: (_session, command) =>
            check_command(command) },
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

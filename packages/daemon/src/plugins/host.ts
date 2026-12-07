// The daemon's side of the plugin seam (docs/PLUGINS.md, `@spinner/protocol` `plugin.ts`).
// The host starts the plugins it is given, hands each one a context bound to its own key,
// and is the one place the base calls a plugin from: the poller's round, the routes, the
// integrations list, the session view and the project rows. The switch is the host's:
// `integrations.<id>.enabled` of the settings, else the manifest's default, and no hook of
// a plugin that is off is called. A plugin that throws is logged in a sentence and the
// caller goes on. The host names no plugin; `discover.ts` finds them.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
    AgentSeamView,
    ApprovalView,
    DaemonPlugin,
    IntegrationAgents,
    IntegrationView,
    LoadedPlugin,
    PluginAgentEnv,
    PluginBlock,
    PluginCheck,
    PluginContext,
    PluginHooks,
    PluginJobOptions,
    PluginJobTools,
    PluginJson,
    PluginProject,
    PluginProjectDetail,
    PluginProjectRename,
    PluginProjectRoute,
    PluginRound,
    PluginRoute,
    PluginSession,
    PluginToolRequest,
    PluginToolResponse,
    PluginToolSpec,
    ProjectBlockProblem,
    Job,
    SessionSummary,
    SpecProblem,
    StackSpec,
} from "@spinner/protocol";
import {
    PLUGIN_BLOCK_PROBLEM_CHARS_MAX,
    PLUGIN_BLOCK_PROBLEMS_MAX,
    PLUGIN_CHECK_HELP_MAX,
    PLUGIN_CHECK_ID_PATTERN,
    PLUGIN_CHECK_NAME_MAX,
    PLUGIN_CHECKS_MAX,
    PLUGIN_GUARD_COMMAND_CHARS_MAX,
    PLUGIN_GUARD_MESSAGE_CHARS_MAX,
    PLUGIN_GUARD_TRIGGER_CHARS_MAX,
    PLUGIN_ID_PATTERN,
    PLUGIN_JOB_STEP_CHARS_MAX,
    PLUGIN_JOB_TITLE_CHARS_MAX,
    PLUGIN_NOTICE_CHARS_MAX,
    PLUGIN_RENAME_BLOCKER_CHARS_MAX,
    PLUGIN_STATE_FAILED,
    PLUGIN_STATE_OFF,
    PLUGIN_SWITCH_KEY,
    PLUGIN_TOOL_RESULT_CHARS_MAX,
    agent_env_problem,
    plugin_enabled,
    plugin_tool_chars,
    plugin_tools_problem,
    prompt_lines_problem,
    role_of_agent,
} from "@spinner/protocol";
import type { ApprovalStore } from "../approvals/store.js";
import type { SpinnerHome } from "../home.js";
import type { JobRunner } from "../jobs/jobs.js";
import { changes_view } from "../pipeline/changes.js";
import { pipeline_block } from "../pipeline/config.js";
import { list_projects } from "../projects.js";
import { read_settings, type SettingsPlugin } from "../settings.js";
import { plugin_store } from "./store.js";
import { SESSION_SPEC } from "../stack/runner.js";
import {
    load_spec, project_spec_path, set_block_check, spec_block, spec_block_problems,
} from "../stack/spec.js";
import {
    is_session_key,
    list_sessions,
    read_session,
    read_session_at,
    write_session_block,
    type ReadResult,
} from "../store/session-store.js";

/** What one plugin has for its work in one poll round, in milliseconds. */
export const PLUGIN_ROUND_BUDGET_MS = 120_000;

/**
 * Sessions the host says a fallback of once: a project whose spec did not load, so the
 * session's own copy was read. Past it a fallback is silent; no home has this many.
 */
const SPEC_FALLBACK_NOTES_MAX = 10_000;

/**
 * The segments the base has under `/projects/:name/` and `/projects/import/`. A plugin
 * with one of them as its id cannot have project routes: the base's would answer first.
 */
const PROJECT_ROUTE_SEGMENTS: readonly string[] = [
    "spec", "export", "check", "accounts", "inspect", "rename",
];

/**
 * The top-level keys of `spinner.yaml` the base owns. A plugin with one of them as its id
 * cannot own a block of the file, so it is refused, as for a key of `session.yaml`.
 */
const SPEC_BASE_KEYS: readonly string[] = [
    "name", "base", "repos", "services", "database", "proxy", "accounts", "pass_env",
    "harness", "pipeline", "requires", "files", "designs",
];

/**
 * What the host has of the running daemon for the plugins' jobs, approvals and notices.
 * The daemon binds it once the pieces exist; a host without it (a unit test, the test
 * kit's own host) refuses those three in a sentence.
 */
export interface PluginServices {
    jobs: JobRunner;
    approvals: ApprovalStore;
    /** A notice to every running agent of the session; the names reached. */
    notify_agents(dir: string, text: string): Promise<string[]>;
    /** One line in the Log of the session's mission. */
    log_line(dir: string, text: string): void;
}

/** One spec file as the host read it: its `pipeline`, or why it did not load. */
type SpecRead =
    | { ok: true; spec: Pick<StackSpec, "pipeline"> }
    | { ok: false; error: string };

/** A plugin the daemon found and could not load or start. */
export interface PluginFailure {
    id: string;
    reason: string;
}

export interface PluginHostDeps {
    home: SpinnerHome;
    /** Directory `find_spec` searches when a session names no project. */
    cwd: string;
    log: (line: string) => void;
    /** The daemon's environment; a plugin sees the variables it declared. */
    env: Readonly<Record<string, string | undefined>>;
    /** `PLUGIN_ROUND_BUDGET_MS` when absent; a test shortens it. */
    round_budget_ms?: number;
}

interface Started extends LoadedPlugin {
    hooks: PluginHooks;
    /** True while `after_pr_sync` of an earlier round has not ended. */
    busy: boolean;
    /** The `bash_guard` trigger, compiled once at start; null without a guard. */
    trigger: RegExp | null;
    /** What the plugin last added to an agent, for its row of the integrations list. */
    agents: IntegrationAgents;
}

/** True for a plugin with a hook that adds to an agent: its row then says what. */
function adds_to_agents(hooks: PluginHooks): boolean {
    return hooks.agent_env !== undefined || hooks.prompt_lines !== undefined ||
        hooks.bash_guard !== undefined || (hooks.tools ?? []).length > 0;
}

/** A tool as the extension registers it: the plugin's own function left out. */
function tool_spec(tool: PluginToolSpec): PluginToolSpec {
    const { name, description, parameters, required, roles } = tool;
    return { name, description, parameters, required, roles };
}

/** The compiled trigger of a guard. Throws for one the extension could not run. */
function compiled_trigger(hooks: PluginHooks): RegExp | null {
    const trigger = hooks.bash_guard?.trigger;
    if (trigger === undefined) {
        return null;
    }
    if (trigger === "" || trigger.length > PLUGIN_GUARD_TRIGGER_CHARS_MAX) {
        throw new Error(`its bash_guard trigger must be 1 to ${PLUGIN_GUARD_TRIGGER_CHARS_MAX} ` +
            "characters");
    }
    try {
        return new RegExp(trigger);
    } catch (error) {
        throw new Error(`its bash_guard trigger is not a regular expression: ${message_of(error)}`);
    }
}

function message_of(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class PluginHost {
    private readonly started: Started[] = [];
    private readonly failed: PluginFailure[];
    /** The spec files read in the poll round that runs now, by path; null outside a round. */
    private round_specs: Map<string, SpecRead> | null = null;
    /** The sessions whose fallback to their own copy of the spec was said. */
    private readonly fallbacks_said = new Set<string>();
    private services: PluginServices | null = null;

    constructor(
        private readonly deps: PluginHostDeps,
        plugins: readonly LoadedPlugin[],
        failures: readonly PluginFailure[] = [],
    ) {
        this.failed = [];
        for (const failure of failures) {
            this.fail(failure.id, failure.reason);
        }
        for (const loaded of plugins) {
            try {
                const hooks = this.start(loaded);
                const trigger = compiled_trigger(hooks);
                const agents: IntegrationAgents =
                    hooks.bash_guard === undefined ? {} : { bash_guard: true };
                const tools = hooks.tools ?? [];
                if (tools.length > 0) {
                    agents.tools = {
                        names: tools.map((tool) => tool.name),
                        chars: tools.reduce((sum, tool) => sum + plugin_tool_chars(tool), 0),
                    };
                }
                this.started.push({ ...loaded, hooks, busy: false, trigger, agents });
            } catch (error) {
                this.fail(loaded.plugin.id, message_of(error));
            }
        }
        set_block_check((spec) => this.block_problems(spec));
    }

    /** Hands the host the daemon's job runner, approvals and agents, once they exist. */
    bind(services: PluginServices): void {
        this.services = services;
    }

    private bound(what: string): PluginServices {
        if (this.services === null) {
            throw new Error(`this daemon has no ${what} for a plugin yet`);
        }
        return this.services;
    }

    /** The loaded plugins, as `settings.ts` needs them to check `integrations.<id>`. */
    get settings_plugins(): readonly SettingsPlugin[] {
        return this.started.map((entry) => entry.plugin);
    }

    private fail(id: string, reason: string): void {
        this.failed.push({ id, reason });
        this.deps.log(`plugin ${id}: did not load: ${reason}; the daemon runs without it`);
    }

    /** Checks what the base relies on, then starts the plugin with its context. */
    private start(loaded: LoadedPlugin): PluginHooks {
        const { id } = loaded.plugin;
        if (!PLUGIN_ID_PATTERN.test(id) || is_session_key(id) || SPEC_BASE_KEYS.includes(id)) {
            throw new Error(`"${id}" cannot be a plugin id`);
        }
        if (this.started.some((entry) => entry.plugin.id === id)) {
            throw new Error("another plugin has this id");
        }
        const hooks = loaded.plugin.start(this.context(loaded.plugin));
        for (const route of hooks.routes ?? []) {
            if (!route.path.startsWith(`/sessions/:dir/${id}/`)) {
                throw new Error(`its route ${route.path} is not under /sessions/:dir/${id}/`);
            }
        }
        const project_routes = hooks.project_routes ?? [];
        if (project_routes.length > 0 && PROJECT_ROUTE_SEGMENTS.includes(id)) {
            throw new Error(`"${id}" is a route of the base under /projects/:name/`);
        }
        for (const route of project_routes) {
            if (!route.path.startsWith(`/projects/:name/${id}/`)) {
                throw new Error(`its route ${route.path} is not under /projects/:name/${id}/`);
            }
        }
        const tools = plugin_tools_problem(id, hooks.tools ?? []);
        if (tools !== null) {
            throw new Error(tools);
        }
        return hooks;
    }

    /**
     * What a plugin has of the daemon, bound to its id. Public so that the test kit hands a
     * plugin's own tests the door the plugin uses (`plugin-testing.ts`).
     */
    context(plugin: Pick<DaemonPlugin, "id" | "env" | "label">): PluginContext {
        const { home, log } = this.deps;
        const { id, label } = plugin;
        const env: Record<string, string> = {};
        for (const name of plugin.env) {
            const value = this.deps.env[name];
            if (value !== undefined && value !== "") {
                env[name] = value;
            }
        }
        return {
            env,
            log,
            settings: () => this.own_settings(id),
            sessions: () => this.sessions(id),
            session: (dir) => {
                // A name with a slash is not a session directory, whatever a route was sent.
                if (dir === "" || dir.includes("/")) {
                    return null;
                }
                return plugin_session(read_session(home, dir), id);
            },
            write_block: (dir, block) => write_session_block(home, dir, id, block),
            spec_block: (session) => this.spec_block(session.summary, id),
            project_summaries: () => this.project_summaries(id),
            store: plugin_store(home, id, log),
            project: (name) => this.project_detail(name, id),
            jobs: { start: (options, work) => this.start_job({ id, label }, options, work) },
            approvals: {
                ask: (request) => this.bound("approvals").approvals.ask({ id, label }, request),
                get: (approval) => {
                    const found = this.bound("approvals").approvals.get(approval);
                    return found?.plugin === id ? found : null;
                },
                withdraw: (approval, reason) =>
                    this.bound("approvals").approvals.withdraw(id, approval, reason),
            },
            notify: (session, text) => this.notify(id, session, text),
        };
    }

    /** A listed project with the plugin's block and the repos of its spec; null when gone. */
    private project_detail(name: string, id: string): PluginProjectDetail | null {
        const project = list_projects(this.deps.home, this.deps.log)
            .find((entry) => entry.name === name);
        if (project === undefined) {
            return null;
        }
        try {
            const { spec } = load_spec(project.path);
            const repos = Object.entries(spec.repos).map(([key, repo]) => (
                { key, path: repo.path, base: repo.base ?? spec.base }
            ));
            const problems = (project.block_problems ?? [])
                .filter((problem) => problem.plugin === id).map((problem) => problem.message);
            return { name, path: project.path, block: spec_block(spec, id), problems, repos };
        } catch (error) {
            this.deps.log(`plugin ${id}: project ${name}: ${message_of(error)}`);
            return null;
        }
    }

    /**
     * A job of a plugin. It holds no session: it touches nothing of a session's state, so
     * it runs beside the session's own jobs. One job per plugin and project runs at a time
     * unless the plugin says `parallel`.
     */
    private start_job(
        plugin: { id: string; label: string },
        options: PluginJobOptions,
        work: (job: PluginJobTools) => Promise<void>,
    ): Job {
        const { jobs } = this.bound("job runner");
        const { project } = options;
        const title = options.title.slice(0, PLUGIN_JOB_TITLE_CHARS_MAX);
        const other = options.parallel === true ? undefined : jobs.recent().find((job) =>
            job.state === "running" && job.plugin?.id === plugin.id &&
            job.plugin.project === project);
        if (other !== undefined) {
            throw new Error(`${plugin.label} already runs "${other.plugin?.title ?? ""}" for ` +
                `${project} (job ${other.id}); wait for it to end`);
        }
        return jobs.start("plugin", options.session ?? null, (log, _set_session, add_secret) =>
            work({
                log,
                step: (n, m, text) =>
                    log(`step ${n} of ${m}: ${text.slice(0, PLUGIN_JOB_STEP_CHARS_MAX)}`),
                secret: add_secret,
            }), {
            exclusive: false,
            plugin: {
                id: plugin.id, title, project,
                ...(options.in_section === true ? { in_section: true } : {}),
            },
        });
    }

    /** A plugin's notice to a session's agents, with one line in the session's Log. */
    private async notify(id: string, session: string, text: string): Promise<string[]> {
        const services = this.bound("agents");
        const cut = text.trim().slice(0, PLUGIN_NOTICE_CHARS_MAX);
        if (cut === "" || session === "" || session.includes("/")) {
            return [];
        }
        const first_line = cut.split("\n")[0] ?? cut;
        services.log_line(session, `${id}: ${first_line}`);
        return services.notify_agents(session, cut);
    }

    /**
     * Hands an answered approval to the plugin that asked. False while that plugin is off
     * or was not loaded: the answer waits for it.
     */
    async deliver_approval(approval: ApprovalView): Promise<boolean> {
        const entry = this.started.find((started) => started.plugin.id === approval.plugin);
        if (entry === undefined || !this.enabled(entry)) {
            return false;
        }
        await entry.hooks.approval_answered?.(approval);
        return true;
    }

    /**
     * The problems of the plugins' blocks of a spec, each with its plugin: every plugin
     * that is on and has the hook checks its own top-level key, when the file has it. A
     * hook that throws is a problem of the block: a block nobody checked does not pass as
     * checked. None of them fails the load (`stack/spec.ts`, `spec_block_problems`).
     */
    private block_problems(spec: PluginBlock): { plugin: string; problem: SpecProblem }[] {
        const problems: { plugin: string; problem: SpecProblem }[] = [];
        const { name, repos } = spec;
        const facts = {
            name: typeof name === "string" ? name : "",
            repos: typeof repos === "object" && repos !== null ? Object.keys(repos) : [],
        };
        for (const entry of this.started) {
            const { id, label } = entry.plugin;
            const check = entry.hooks.check_project_block;
            const block = spec[id];
            if (check === undefined || block === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                const found = check(block, facts);
                for (const problem of found.slice(0, PLUGIN_BLOCK_PROBLEMS_MAX)) {
                    problems.push({ plugin: id, problem: {
                        path: [id, ...problem.path],
                        message: problem.message.slice(0, PLUGIN_BLOCK_PROBLEM_CHARS_MAX),
                    } });
                }
            } catch (error) {
                const message = `\`${id}\`: the ${label} plugin could not check this block: ` +
                    message_of(error);
                problems.push({ plugin: id, problem: { path: [id], message } });
            }
        }
        return problems;
    }

    /**
     * One call of a plugin's tool by an agent of the session. The tool must be one of a
     * plugin that is on, for the agent's role. The answer is cut to its bound; a tool that
     * throws answers its sentence as an error.
     */
    async run_tool(
        summary: SessionSummary,
        request: PluginToolRequest,
    ): Promise<PluginToolResponse> {
        const role = role_of_agent(request.agent);
        for (const entry of this.started) {
            const { id } = entry.plugin;
            const tool = (entry.hooks.tools ?? []).find((known) => known.name === request.tool);
            if (tool === undefined || !this.enabled(entry) || !tool.roles.includes(role)) {
                continue;
            }
            try {
                const session = plugin_session(read_session_at(summary.dir, summary.path), id);
                if (session === null) {
                    throw new Error("its session file does not load");
                }
                const text = await tool.run({ session, agent: request.agent, args: request.args });
                return { text: text.slice(0, PLUGIN_TOOL_RESULT_CHARS_MAX) };
            } catch (error) {
                this.deps.log(`plugin ${id}: tool ${tool.name} in ${summary.dir}: ` +
                    message_of(error));
                return { text: message_of(error).slice(0, PLUGIN_TOOL_RESULT_CHARS_MAX),
                    error: true };
            }
        }
        return { text: `There is no tool ${request.tool} for ${request.agent} here.`,
            error: true };
    }

    private sessions(id: string): PluginSession[] {
        const sessions: PluginSession[] = [];
        for (const listed of list_sessions(this.deps.home).sessions) {
            const session = plugin_session(read_session(this.deps.home, listed.dir), id);
            if (session !== null) {
                sessions.push(session);
            }
        }
        return sessions;
    }

    /**
     * One spec file. During a poll round a file is read once, whatever the number of
     * sessions and plugins that ask for it; outside a round each call reads it.
     */
    private read_spec(path: string): SpecRead {
        const known = this.round_specs?.get(path);
        if (known !== undefined) {
            return known;
        }
        let read: SpecRead;
        try {
            read = { ok: true, spec: load_spec(path).spec };
        } catch (error) {
            read = { ok: false, error: message_of(error) };
        }
        this.round_specs?.set(path, read);
        return read;
    }

    /** The spec `project` names as it is now; null when `find_spec` finds no such file. */
    private project_spec(project: string | undefined): SpecRead | null {
        const path = project_spec_path(project, this.deps.home, this.deps.cwd);
        return path === null ? null : this.read_spec(path);
    }

    /**
     * `pipeline.<id>` of the session's project as its spec is now: what a plugin reads of a
     * project is the project's policy, and holds for every session of it at once. The
     * session's own copy, taken when the session was made, is read only when the project
     * or its file is gone or does not load; that is said once per session. A session that
     * names no project reads its copy, else the spec of the daemon's directory.
     */
    private spec_block(summary: SessionSummary, id: string): PluginJson | undefined {
        const { project } = summary.session;
        const copy = join(summary.path, SESSION_SPEC);
        if (project === undefined && existsSync(copy)) {
            return pipeline_block(load_spec(copy).spec, id);
        }
        const current = this.project_spec(project);
        if (current?.ok === true) {
            return pipeline_block(current.spec, id);
        }
        if (project === undefined || !existsSync(copy)) {
            if (current === null) {
                return undefined;
            }
            throw new Error(current.error);
        }
        this.say_fallback(summary.dir, project, current?.error ?? "it was not found");
        const own = this.read_spec(copy);
        if (!own.ok) {
            throw new Error(own.error);
        }
        return pipeline_block(own.spec, id);
    }

    private say_fallback(dir: string, project: string, why: string): void {
        if (this.fallbacks_said.has(dir) || this.fallbacks_said.size >= SPEC_FALLBACK_NOTES_MAX) {
            return;
        }
        this.fallbacks_said.add(dir);
        this.deps.log(`${dir}: the spec of project "${project}" did not load (${why}); the ` +
            "plugins read the session's own copy of it");
    }

    private project_summaries(id: string): PluginJson[] {
        const summaries: PluginJson[] = [];
        const slices = (spec: StackSpec, project: PluginProject) =>
            this.project_slices(spec, project);
        for (const project of list_projects(this.deps.home, this.deps.log, slices)) {
            const summary = project.plugins?.[id];
            if (summary !== undefined) {
                summaries.push(summary);
            }
        }
        return summaries;
    }

    /**
     * `integrations.<id>` as the settings say now. A settings file that does not load reads
     * as an absent block: the switch is then the manifest's default.
     */
    private settings_block(id: string): PluginBlock | undefined {
        try {
            const { settings } = read_settings(this.deps.home, this.settings_plugins);
            return settings.integrations?.[id];
        } catch (error) {
            const why = message_of(error);
            this.deps.log(`plugin ${id}: the settings did not load (${why}); it ` +
                "reads its block as absent");
            return undefined;
        }
    }

    /** The plugin's own keys of its block: the block without the base's switch. */
    private own_settings(id: string): PluginBlock {
        const own = { ...this.settings_block(id) };
        delete own[PLUGIN_SWITCH_KEY];
        return own;
    }

    private enabled(entry: LoadedPlugin): boolean {
        return plugin_enabled(this.settings_block(entry.plugin.id), entry.default_enabled);
    }

    /**
     * The plugins' work at the end of a poll round, one plugin after the other. A plugin
     * that is off is not called. One that throws is logged. One that takes longer than its
     * budget is left to end by itself and is skipped while it has not.
     */
    async after_pr_sync(round: PluginRound): Promise<void> {
        this.round_specs = new Map();
        try {
            await this.run_round(round);
        } finally {
            this.round_specs = null;
        }
    }

    private async run_round(round: PluginRound): Promise<void> {
        const budget = this.deps.round_budget_ms ?? PLUGIN_ROUND_BUDGET_MS;
        for (const entry of this.started) {
            const { id } = entry.plugin;
            if (entry.busy) {
                this.deps.log(`plugin ${id}: its last round has not ended; skipped this round`);
                continue;
            }
            if (entry.hooks.after_pr_sync === undefined || !this.enabled(entry)) {
                continue;
            }
            entry.busy = true;
            const work = Promise.resolve()
                .then(() => entry.hooks.after_pr_sync?.(round))
                .catch((error: unknown) => {
                    this.deps.log(`plugin ${id}: ${message_of(error)}`);
                })
                .finally(() => {
                    entry.busy = false;
                });
            if (await passed_budget(work, budget)) {
                const seconds = Math.round(budget / 1000);
                this.deps.log(`plugin ${id}: its round passed ${seconds} s; the poll goes on`);
            }
        }
    }

    /** Every route of every started plugin, with the plugin it belongs to. */
    routes(): { id: string; label: string; route: PluginRoute }[] {
        return this.started.flatMap((entry) => {
            const { id, label } = entry.plugin;
            return (entry.hooks.routes ?? []).map((route) => ({ id, label, route }));
        });
    }

    /** True while the started plugin `id` is switched on; a route asks before it answers. */
    is_on(id: string): boolean {
        const entry = this.started.find((started) => started.plugin.id === id);
        return entry !== undefined && this.enabled(entry);
    }

    /**
     * One row per plugin the daemon found. The id, the name and the switch are the base's;
     * a plugin that is on adds its state and its one line. One that is off is not asked.
     */
    integration_rows(): IntegrationView[] {
        const rows: IntegrationView[] = [];
        for (const entry of this.started) {
            const { id, label } = entry.plugin;
            if (!this.enabled(entry)) {
                rows.push({ id, name: label, enabled: false, state: PLUGIN_STATE_OFF, detail: "" });
                continue;
            }
            try {
                const { state, detail } = entry.hooks.integration_status?.() ??
                    { state: "on", detail: "" };
                const agents = adds_to_agents(entry.hooks) ? { agents: entry.agents } : {};
                rows.push({ id, name: label, enabled: true, state, detail, ...agents });
            } catch (error) {
                // Not `failed`: the plugin runs, and its row keeps the switch.
                const detail = `could not say its state: ${message_of(error)}`;
                rows.push({ id, name: label, enabled: true, state: "error", detail });
            }
        }
        for (const failure of this.failed) {
            rows.push({
                id: failure.id,
                name: failure.id,
                enabled: false,
                state: PLUGIN_STATE_FAILED,
                detail: `did not load: ${failure.reason}`,
            });
        }
        return rows;
    }

    /**
     * `SessionView.plugins`: what each enabled plugin says of the session, read from the
     * file as it is now. Undefined when no plugin has a slice.
     */
    session_slices(summary: SessionSummary): Record<string, PluginJson> | undefined {
        const slices: Record<string, PluginJson> = {};
        for (const entry of this.started) {
            const { id } = entry.plugin;
            if (entry.hooks.session_view === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                const session = plugin_session(read_session_at(summary.dir, summary.path), id);
                const slice = session === null ? undefined : entry.hooks.session_view(session);
                if (slice !== undefined) {
                    slices[id] = slice;
                }
            } catch (error) {
                this.deps.log(`plugin ${id}: ${summary.dir}: ${message_of(error)}`);
            }
        }
        return Object.keys(slices).length === 0 ? undefined : slices;
    }

    /**
     * `plugins` of a project's row and page: what each enabled plugin says of
     * `pipeline.<id>` and of the project. Undefined when no plugin has a slice.
     */
    project_slices(
        spec: Pick<StackSpec, "pipeline">,
        project: PluginProject,
    ): Record<string, PluginJson> | undefined {
        const slices: Record<string, PluginJson> = {};
        for (const entry of this.started) {
            const { id } = entry.plugin;
            if (entry.hooks.project_summary === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                const slice = entry.hooks.project_summary(pipeline_block(spec, id), project);
                if (slice !== undefined) {
                    slices[id] = slice;
                }
            } catch (error) {
                this.deps.log(`plugin ${id}: ${message_of(error)}`);
            }
        }
        return Object.keys(slices).length === 0 ? undefined : slices;
    }

    /**
     * What the plugins say against a rename of `project`, one sentence each. A plugin that
     * is on answers its hook; one whose hook throws blocks, because a rename nobody judged
     * does not pass as judged. A plugin that is off is not asked and would not be told of
     * the rename, so it blocks while its store names the project: what it keeps for the
     * project would stay under the old name. The store is searched as text, which can
     * block for a name that is only part of another word; switching the plugin on ends it.
     */
    rename_blockers(project: PluginProject): string[] {
        const blockers: string[] = [];
        for (const entry of this.started) {
            const { id, label } = entry.plugin;
            if (!this.enabled(entry)) {
                const store = plugin_store(this.deps.home, id, this.deps.log);
                const kept = entry.hooks.project_renamed !== undefined &&
                    JSON.stringify(store.read()).includes(project.name);
                if (kept) {
                    blockers.push(`The ${label} plugin is switched off and its store names ` +
                        `${project.name}. Switch it on in Settings, Integrations, so that ` +
                        "what it keeps for the project follows the rename.");
                }
                continue;
            }
            try {
                const blocker = entry.hooks.rename_blocker?.(project) ?? null;
                if (blocker !== null) {
                    blockers.push(blocker.slice(0, PLUGIN_RENAME_BLOCKER_CHARS_MAX));
                }
            } catch (error) {
                this.deps.log(`plugin ${id}: rename of ${project.name}: ${message_of(error)}`);
                blockers.push(`The ${label} plugin could not say whether ${project.name} ` +
                    `can be renamed (${message_of(error)}).`);
            }
        }
        return blockers;
    }

    /**
     * Tells each plugin that is on that a project was renamed, in plugin order. When one
     * throws, the plugins told before it are told the rename back, and this throws one
     * sentence that names the plugin, and each plugin that failed on the way back.
     */
    project_renamed(rename: PluginProjectRename): void {
        const told: Started[] = [];
        for (const entry of this.started) {
            const hook = entry.hooks.project_renamed;
            if (hook === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                hook(rename);
                told.push(entry);
            } catch (error) {
                const back = { from: rename.to, to: rename.from };
                let stuck = "";
                for (const before of told.reverse()) {
                    try {
                        before.hooks.project_renamed?.(back);
                    } catch (failure) {
                        stuck += `; the ${before.plugin.label} plugin did not take the ` +
                            `rename back (${message_of(failure)})`;
                    }
                }
                throw new Error(`the ${entry.plugin.label} plugin could not move what it ` +
                    `keeps for ${rename.from} (${message_of(error)})${stuck}`);
            }
        }
    }

    /** Every project route of every started plugin, with the plugin it belongs to. */
    project_routes(): { id: string; route: PluginProjectRoute }[] {
        return this.started.flatMap((entry) =>
            (entry.hooks.project_routes ?? []).map((route) => ({ id: entry.plugin.id, route })));
    }

    /**
     * The lines the plugins that are on add to a project's check, each under the id
     * `<plugin>.<id>`. A plugin whose hook throws, or that answers a line the base cannot
     * show, adds none; the log says why. A plugin whose block of the project's file has a
     * problem gets one line of the base's before its own, `<plugin>.block`.
     */
    project_checks(project: PluginProject): PluginCheck[] {
        const checks: PluginCheck[] = [];
        const flagged = block_problems_of(project.path);
        for (const entry of this.started) {
            const { id } = entry.plugin;
            const own = flagged.filter((problem) => problem.plugin === id);
            if (own.length > 0) {
                checks.push(block_check_line(id, own.map((problem) => problem.message)));
            }
            if (entry.hooks.project_checks === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                checks.push(...shown_checks(id, entry.hooks.project_checks(project)));
            } catch (error) {
                this.deps.log(`plugin ${id}: check of ${project.name}: ${message_of(error)}`);
            }
        }
        return checks;
    }

    /**
     * What the plugins that are on change of the environment of an agent that starts now.
     * `inherited` is the names of the daemon's variables the agent would get. A plugin that
     * throws, or whose answer the base refuses, changes nothing: the agent starts with the
     * base's environment, and the plugin's row says why. A plugin that states
     * `agent_env_required` is the exception: this then throws the sentence the failed start
     * shows, and the agent does not start.
     */
    agent_env(
        summary: SessionSummary,
        agent: string,
        inherited: readonly string[],
    ): PluginAgentEnv {
        const merged: PluginAgentEnv = { set: {}, unset: [] };
        for (const entry of this.started) {
            const { id, label } = entry.plugin;
            if (entry.hooks.agent_env === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                const session = plugin_session(read_session_at(summary.dir, summary.path), id);
                if (session === null) {
                    throw new Error("its session file does not load");
                }
                const change = entry.hooks.agent_env(session, inherited);
                const problem = agent_env_problem(change);
                if (problem !== null) {
                    throw new Error(problem);
                }
                Object.assign(merged.set, change.set);
                merged.unset.push(...change.unset);
                delete entry.agents.problem;
                entry.agents.env = {
                    session: summary.dir,
                    agent,
                    set: Object.keys(change.set).sort(),
                    unset: [...change.unset].sort(),
                };
            } catch (error) {
                const required = entry.hooks.agent_env_required === true;
                entry.agents.problem = `the variables of ${agent} in ${summary.dir}: ` +
                    `${message_of(error)}; the agent ` +
                    (required ? "was not started" : "started without them");
                this.deps.log(`plugin ${id}: ${entry.agents.problem}`);
                if (required) {
                    throw new Error(`The ${label} plugin could not set the variables of ` +
                        `${agent} (${message_of(error)}), so the agent was not started.`);
                }
            }
        }
        return merged;
    }

    /**
     * `SessionView.agent_seam`: the prompt lines and the `bash` triggers of the plugins that
     * are on. Undefined when none adds any. Lines the base refuses are left out whole.
     */
    agent_seam(summary: SessionSummary): AgentSeamView | undefined {
        const seam: AgentSeamView = { prompt_lines: [], bash_triggers: [] };
        const tools: PluginToolSpec[] = [];
        for (const entry of this.started) {
            const { id } = entry.plugin;
            const { prompt_lines, bash_guard } = entry.hooks;
            const own_tools = entry.hooks.tools ?? [];
            const adds = prompt_lines !== undefined || bash_guard !== undefined ||
                own_tools.length > 0;
            if (!adds || !this.enabled(entry)) {
                continue;
            }
            tools.push(...own_tools.map(tool_spec));
            if (bash_guard !== undefined) {
                seam.bash_triggers.push({ plugin: id, trigger: bash_guard.trigger });
            }
            if (prompt_lines === undefined) {
                continue;
            }
            try {
                const session = plugin_session(read_session_at(summary.dir, summary.path), id);
                const lines = session === null ? [] : prompt_lines(session);
                const problem = prompt_lines_problem(lines);
                if (problem !== null) {
                    throw new Error(problem);
                }
                seam.prompt_lines.push(...lines);
                if (lines.length > 0) {
                    const chars = lines.join("\n").length;
                    entry.agents.prompt = { session: summary.dir, lines, chars };
                }
            } catch (error) {
                const problem = `the prompt lines of ${summary.dir}: ${message_of(error)}`;
                if (entry.agents.problem !== problem) {
                    this.deps.log(`plugin ${id}: ${problem}`);
                }
                entry.agents.problem = problem;
            }
        }
        if (tools.length > 0) {
            seam.tools = tools;
        }
        const empty = seam.prompt_lines.length === 0 && seam.bash_triggers.length === 0 &&
            tools.length === 0;
        return empty ? undefined : seam;
    }

    /**
     * The refusal of a `bash` command of an agent of the session, from the first plugin that
     * is on, whose trigger matches and that refuses; null when the command may run. A guard
     * that throws refuses: a command it could not judge does not pass as judged.
     */
    bash_guard(summary: SessionSummary, command: string): string | null {
        if (command.length > PLUGIN_GUARD_COMMAND_CHARS_MAX) {
            return `A command of more than ${PLUGIN_GUARD_COMMAND_CHARS_MAX} characters ` +
                "cannot be checked. Put it in a shorter form.";
        }
        for (const entry of this.started) {
            const { id } = entry.plugin;
            const guard = entry.hooks.bash_guard;
            if (guard === undefined || entry.trigger?.test(command) !== true ||
                !this.enabled(entry)) {
                continue;
            }
            try {
                const session = plugin_session(read_session_at(summary.dir, summary.path), id);
                if (session === null) {
                    throw new Error("its session file does not load");
                }
                const refusal = guard.check(session, command);
                if (refusal !== null) {
                    return refusal.slice(0, PLUGIN_GUARD_MESSAGE_CHARS_MAX);
                }
            } catch (error) {
                this.deps.log(`plugin ${id}: bash guard of ${summary.dir}: ${message_of(error)}`);
                return `The ${id} plugin could not check this command (${message_of(error)}), ` +
                    "so it is refused. Tell the operator.";
            }
        }
        return null;
    }
}

/** The id, under the plugin's, of the base's line for a plugin's block with a problem. */
const BLOCK_CHECK_ID = "block";

/** What the plugins that are on find wrong with their blocks of the file at `path`. */
function block_problems_of(path: string): ProjectBlockProblem[] {
    try {
        return spec_block_problems(readFileSync(path, "utf8"));
    } catch {
        // No file: the check's own lines say that the project is gone.
        return [];
    }
}

/**
 * The line of a project's check for a plugin's block that has problems. It needs no look
 * at the machine: the file says it. Its name is worded so that `missing` reads true.
 */
function block_check_line(plugin: string, problems: readonly string[]): PluginCheck {
    return {
        id: `${plugin}.${BLOCK_CHECK_ID}`,
        name: `A valid \`${plugin}\` block in the project file`.slice(0, PLUGIN_CHECK_NAME_MAX),
        help: "The project loads with it. Correct the block in spinner.yaml; until then " +
            "the plugin refuses the work that needs it.",
        look: () => Promise.resolve({ state: "missing", detail: problems.join("; ") }),
    };
}

/**
 * A plugin's check lines as the base shows them: at most `PLUGIN_CHECKS_MAX`, the id under
 * the plugin's, the texts cut to their bounds. Throws for an id that is not one, or twice,
 * or that is the base's own `block`.
 */
function shown_checks(plugin: string, checks: readonly PluginCheck[]): PluginCheck[] {
    if (checks.length > PLUGIN_CHECKS_MAX) {
        throw new Error(`it answered ${checks.length} lines; at most ${PLUGIN_CHECKS_MAX}`);
    }
    const ids = new Set<string>();
    return checks.map((check) => {
        if (!PLUGIN_CHECK_ID_PATTERN.test(check.id) || ids.has(check.id) ||
            check.id === BLOCK_CHECK_ID) {
            throw new Error(`"${check.id}" is not a check id, or is there twice`);
        }
        ids.add(check.id);
        const shown: PluginCheck = {
            id: `${plugin}.${check.id}`,
            name: check.name.slice(0, PLUGIN_CHECK_NAME_MAX),
            look: () => check.look(),
        };
        if (check.help !== undefined) {
            shown.help = check.help.slice(0, PLUGIN_CHECK_HELP_MAX);
        }
        const { fix } = check;
        if (fix !== undefined) {
            shown.fix = {
                label: fix.label.slice(0, PLUGIN_CHECK_NAME_MAX),
                run: (log) => fix.run(log),
            };
        }
        return shown;
    });
}

/** The session as a plugin reads it; null for a file that is gone or does not load. */
function plugin_session(read: ReadResult, id: string): PluginSession | null {
    if (!read.ok) {
        return null;
    }
    const session = read.summary.session;
    return {
        summary: read.summary,
        // A hand-written file may lack `repos`; it then has no change to show.
        changes: session.repos === undefined ? [] : changes_view(session),
        block: read.carried[id],
    };
}

/** True when `work` has not ended after `budget_ms`. The timer never outlives the wait. */
async function passed_budget(work: Promise<void>, budget_ms: number): Promise<boolean> {
    assert.ok(budget_ms > 0, "a plugin's round budget must be positive");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), budget_ms);
    });
    try {
        return await Promise.race([work.then(() => false), late]);
    } finally {
        clearTimeout(timer);
    }
}

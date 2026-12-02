// The daemon's side of the plugin seam (docs/PLUGINS.md, `@spinner/protocol` `plugin.ts`).
// The host starts the plugins it is given, hands each one a context bound to its own key,
// and is the one place the base calls a plugin from: the poller's round, the routes, the
// integrations list, the session view and the project rows. The switch is the host's:
// `integrations.<id>.enabled` of the settings, else the manifest's default, and no hook of
// a plugin that is off is called. A plugin that throws is logged in a sentence and the
// caller goes on. The host names no plugin; `discover.ts` finds them.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
    DaemonPlugin,
    IntegrationView,
    LoadedPlugin,
    PluginBlock,
    PluginContext,
    PluginHooks,
    PluginJson,
    PluginRound,
    PluginRoute,
    PluginSession,
    SessionSummary,
    StackSpec,
} from "@spinner/protocol";
import {
    PLUGIN_ID_PATTERN,
    PLUGIN_STATE_FAILED,
    PLUGIN_STATE_OFF,
    PLUGIN_SWITCH_KEY,
    plugin_enabled,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { changes_view } from "../pipeline/changes.js";
import { pipeline_block } from "../pipeline/config.js";
import { list_projects } from "../projects.js";
import { read_settings, type SettingsPlugin } from "../settings.js";
import { plugin_store } from "./store.js";
import { SESSION_SPEC } from "../stack/runner.js";
import { find_spec, load_spec } from "../stack/spec.js";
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
                this.started.push({ ...loaded, hooks: this.start(loaded), busy: false });
            } catch (error) {
                this.fail(loaded.plugin.id, message_of(error));
            }
        }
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
        if (!PLUGIN_ID_PATTERN.test(id) || is_session_key(id)) {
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
        return hooks;
    }

    /**
     * What a plugin has of the daemon, bound to its id. Public so that the test kit hands a
     * plugin's own tests the door the plugin uses (`plugin-testing.ts`).
     */
    context(plugin: Pick<DaemonPlugin, "id" | "env">): PluginContext {
        const { home, log } = this.deps;
        const { id } = plugin;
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
        };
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
        let path: string;
        try {
            path = find_spec(project, this.deps.home, this.deps.cwd);
        } catch {
            return null;
        }
        return this.read_spec(path);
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
        const slices = (spec: StackSpec) => this.project_slices(spec);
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
                rows.push({ id, name: label, enabled: true, state, detail });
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
     * `pipeline.<id>`. Undefined when no plugin has a slice.
     */
    project_slices(spec: Pick<StackSpec, "pipeline">): Record<string, PluginJson> | undefined {
        const slices: Record<string, PluginJson> = {};
        for (const entry of this.started) {
            const { id } = entry.plugin;
            if (entry.hooks.project_summary === undefined || !this.enabled(entry)) {
                continue;
            }
            try {
                const slice = entry.hooks.project_summary(pipeline_block(spec, id));
                if (slice !== undefined) {
                    slices[id] = slice;
                }
            } catch (error) {
                this.deps.log(`plugin ${id}: ${message_of(error)}`);
            }
        }
        return Object.keys(slices).length === 0 ? undefined : slices;
    }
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

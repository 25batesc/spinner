// The daemon's side of the plugin seam (docs/PLUGINS.md, `@spinner/protocol` `plugin.ts`).
// The host starts the plugins it is given, hands each one a context bound to its own key,
// and is the one place the base calls a plugin from: the poller's round, the routes, the
// integrations list, the session view and the project rows. A plugin that throws is logged
// in a sentence and the caller goes on. The host names no plugin; `discover.ts` finds them.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
    DaemonPlugin,
    IntegrationView,
    PluginBlock,
    PluginContext,
    PluginHooks,
    PluginJson,
    PluginRoute,
    PluginSession,
    SessionSummary,
    StackSpec,
} from "@spinner/protocol";
import { PLUGIN_ID_PATTERN } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { changes_view } from "../pipeline/changes.js";
import { load_pipeline_block, pipeline_block } from "../pipeline/config.js";
import { list_projects } from "../projects.js";
import { read_settings, type SettingsPlugin } from "../settings.js";
import { SESSION_SPEC } from "../stack/runner.js";
import { load_spec } from "../stack/spec.js";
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

interface Started {
    plugin: DaemonPlugin;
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

    constructor(
        private readonly deps: PluginHostDeps,
        plugins: readonly DaemonPlugin[],
        failures: readonly PluginFailure[] = [],
    ) {
        this.failed = [];
        for (const failure of failures) {
            this.fail(failure.id, failure.reason);
        }
        for (const plugin of plugins) {
            try {
                this.started.push({ plugin, hooks: this.start(plugin), busy: false });
            } catch (error) {
                this.fail(plugin.id, message_of(error));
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
    private start(plugin: DaemonPlugin): PluginHooks {
        const { id } = plugin;
        if (!PLUGIN_ID_PATTERN.test(id) || is_session_key(id)) {
            throw new Error(`"${id}" cannot be a plugin id`);
        }
        if (this.started.some((entry) => entry.plugin.id === id)) {
            throw new Error("another plugin has this id");
        }
        const hooks = plugin.start(this.context(plugin));
        for (const route of hooks.routes) {
            if (!route.path.startsWith(`/sessions/:dir/${id}/`)) {
                throw new Error(`its route ${route.path} is not under /sessions/:dir/${id}/`);
            }
        }
        return hooks;
    }

    /**
     * What a plugin has of the daemon, bound to its id. Public so that a plugin's own tests
     * read and write a scratch home through the door the plugin uses.
     */
    context(plugin: Pick<DaemonPlugin, "id" | "env" | "enabled">): PluginContext {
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
            enabled: () => this.enabled(plugin),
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

    /** The session's own copy of the spec when it has one, else its project's. */
    private spec_block(summary: SessionSummary, id: string): PluginJson | undefined {
        const copy = join(summary.path, SESSION_SPEC);
        if (existsSync(copy)) {
            return pipeline_block(load_spec(copy).spec, id);
        }
        return load_pipeline_block(summary.session.project, this.deps.home, this.deps.cwd, id);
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
     * The plugin's switch as the settings say now. A settings file that does not load reads
     * as an absent block, and the plugin's own rule decides what that means.
     */
    private enabled(plugin: Pick<DaemonPlugin, "id" | "enabled">): boolean {
        let block: PluginBlock | undefined;
        try {
            const { settings } = read_settings(this.deps.home, this.settings_plugins);
            block = settings.integrations?.[plugin.id];
        } catch (error) {
            const why = message_of(error);
            this.deps.log(`plugin ${plugin.id}: the settings did not load (${why}); it ` +
                "reads its switch as absent");
        }
        return plugin.enabled(block);
    }

    /**
     * The plugins' work at the end of a poll round, one plugin after the other. A plugin
     * that is off is not called. One that throws is logged. One that takes longer than its
     * budget is left to end by itself and is skipped while it has not.
     */
    async after_pr_sync(dirs: readonly string[]): Promise<void> {
        const budget = this.deps.round_budget_ms ?? PLUGIN_ROUND_BUDGET_MS;
        for (const entry of this.started) {
            const { id } = entry.plugin;
            if (entry.busy) {
                this.deps.log(`plugin ${id}: its last round has not ended; skipped this round`);
                continue;
            }
            if (!this.enabled(entry.plugin)) {
                continue;
            }
            entry.busy = true;
            const work = Promise.resolve()
                .then(() => entry.hooks.after_pr_sync({ dirs }))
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
    routes(): { id: string; route: PluginRoute }[] {
        return this.started.flatMap((entry) =>
            entry.hooks.routes.map((route) => ({ id: entry.plugin.id, route })),
        );
    }

    /** One row per plugin the daemon found: the plugin's own, or `failed`. */
    integration_rows(): IntegrationView[] {
        const rows: IntegrationView[] = [];
        for (const entry of this.started) {
            const { id, label } = entry.plugin;
            try {
                rows.push(entry.hooks.integration_status());
            } catch (error) {
                const detail = `could not say its state: ${message_of(error)}`;
                rows.push({ id, name: label, enabled: false, state: "failed", detail });
            }
        }
        for (const failure of this.failed) {
            rows.push({
                id: failure.id,
                name: failure.id,
                enabled: false,
                state: "failed",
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
            if (!this.enabled(entry.plugin)) {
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

    /** `plugins` of a project's row and page: what each plugin says of `pipeline.<id>`. */
    project_slices(spec: Pick<StackSpec, "pipeline">): Record<string, PluginJson> | undefined {
        const slices: Record<string, PluginJson> = {};
        for (const entry of this.started) {
            const { id } = entry.plugin;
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

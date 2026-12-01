// The seam between the base app and a plugin (docs/PLUGINS.md). A plugin is a package under
// `plugins/<id>/` that the daemon finds at start; the base never names one. This file holds
// the daemon half of the seam and the data the base carries for a plugin. It names no
// plugin and uses no `node:` module. The UI half names React, so it lives in the UI package.
import type { ChangeView, IntegrationView } from "./api.js";
import type { SessionSummary } from "./session.js";

/** A value as a YAML file or a JSON body holds it. */
export type PluginJson = null | boolean | number | string | PluginJson[] | PluginBlock;

/** A mapping the base carries and does not read: a plugin's block of a file or of a view. */
export interface PluginBlock {
    [key: string]: PluginJson;
}

/** `spinner.plugin` of a plugin package's `package.json`. Paths are relative to the package. */
export interface PluginManifest {
    /** The built daemon entry; its `plugin` export is a `DaemonPlugin`. */
    daemon: string;
    /** The entry the UI's fixture server imports, when the plugin has a fixture part. */
    fixture?: string;
}

/** A live session as a plugin reads it. */
export interface PluginSession {
    /** The directory, the path and the base's fields of `session.yaml`. */
    summary: SessionSummary;
    /** The session's changes, as `SessionView.changes` shows them. */
    changes: ChangeView[];
    /** The plugin's key of `session.yaml` as parsed; undefined when the file has none. */
    block: PluginJson | undefined;
}

/** What a plugin has of the daemon. Every member is bound to the plugin's own key. */
export interface PluginContext {
    /** The variables the plugin declared in `env` that are set and not empty. */
    env: Readonly<Record<string, string>>;
    /** One line on the daemon's log. */
    log(line: string): void;
    /** The plugin's switch as `settings.yaml` says now. */
    enabled(): boolean;
    /** Every live session, read now. */
    sessions(): PluginSession[];
    /** One session read now; null when it is gone or its file does not load. */
    session(dir: string): PluginSession | null;
    /** Stores the block in `session.yaml` as the file is now; undefined removes the key. */
    write_block(dir: string, block: PluginBlock | undefined): void;
    /** `pipeline.<id>` of the spec the session runs on: its own copy, else its project's. */
    spec_block(session: PluginSession): PluginJson | undefined;
    /** What `project_summary` answered for each project the daemon lists that has one. */
    project_summaries(): PluginJson[];
}

/** One poll round, after the pull requests of every session were read. */
export interface PluginRound {
    /** The session directories the round listed. A plugin reads each one again. */
    dirs: readonly string[];
}

export interface PluginRequest {
    /** The path parameters, `dir` among them. */
    params: Readonly<Record<string, string>>;
    /** The JSON body; undefined without one, null for a body that is not JSON. */
    body: PluginJson | undefined;
}

/** An error sentence, or the session whose view the base answers. */
export type PluginResponse =
    | { status: 400 | 404 | 409 | 502; error: string }
    | { status: 200; session: string };

export interface PluginRoute {
    method: "POST" | "DELETE";
    /** Under `/sessions/:dir/<id>/`, parameters written as `:name`. */
    path: string;
    handle(request: PluginRequest): Promise<PluginResponse>;
}

/** What a started plugin does when the base asks. */
export interface PluginHooks {
    /** The plugin's work on the sessions. Called only while the plugin is enabled. */
    after_pr_sync(round: PluginRound): Promise<void>;
    routes: PluginRoute[];
    /** The plugin's row of `GET /integrations`, on or off. */
    integration_status(): IntegrationView;
    /** `SessionView.plugins.<id>`; undefined for none. Called only while enabled. */
    session_view(session: PluginSession): PluginJson | undefined;
    /** `plugins.<id>` of a project's row and page, from `pipeline.<id>`; undefined for none. */
    project_summary(block: PluginJson | undefined): PluginJson | undefined;
}

/** The `plugin` export of a plugin's daemon entry. */
export interface DaemonPlugin {
    /**
     * Lower-case letters, digits and dashes. Also the key the plugin owns: `<id>` at the top
     * of `session.yaml`, `integrations.<id>` in `settings.yaml`, `pipeline.<id>` in a
     * project's `spinner.yaml`.
     */
    id: string;
    /** The name a person reads. */
    label: string;
    /** The environment variables the plugin reads. It is handed these and no other. */
    env: readonly string[];
    /**
     * `integrations.<id>` of a settings document: the block to store, or the problem. A block
     * from the file can hold a key of another build, which is dropped; a request that names
     * an unknown key is refused.
     */
    check_settings(block: PluginJson, source: "file" | "request"): PluginBlock | string;
    /** The plugin's switch. `block` is undefined when absent or when the file does not load. */
    enabled(block: PluginBlock | undefined): boolean;
    /** Called once when the daemon starts. */
    start(ctx: PluginContext): PluginHooks;
}

/** A plugin id, and so a key of the three files. */
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

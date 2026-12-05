// The seam between the base app and a plugin (docs/PLUGINS.md). A plugin is a package under
// `plugins/<id>/` that the daemon finds at start; the base never names one. This file holds
// the daemon half of the seam and the data the base carries for a plugin. It names no
// plugin and uses no `node:` module. The UI half names React, so it lives in the UI package.
import type { ChangeView, ProjectCheckState } from "./api.js";
import { is_secret_name } from "./redact.js";
import type { SessionSummary } from "./session.js";

/**
 * The version of the seam a plugin is built for. An addition keeps the number; a removal
 * or a changed meaning raises it, and a plugin that states another number is not loaded.
 */
export const PLUGIN_API_VERSION = 1;

/** A value as a YAML file or a JSON body holds it. */
export type PluginJson = null | boolean | number | string | PluginJson[] | PluginBlock;

/** A mapping the base carries and does not read: a plugin's block of a file or of a view. */
export interface PluginBlock {
    [key: string]: PluginJson;
}

/** `spinner.plugin` of a plugin package's `package.json`. Paths are relative to the package. */
export interface PluginManifest {
    /** The `PLUGIN_API_VERSION` the plugin was built for. */
    api: number;
    /** The built daemon entry; its `plugin` export is a `DaemonPlugin`. */
    daemon: string;
    /** The entry the UI's fixture server imports, when the plugin has a fixture part. */
    fixture?: string;
    /** The switch while `integrations.<id>.enabled` is absent. False when not stated. */
    default_enabled: boolean;
}

function is_block(value: unknown): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads the `spinner` key of a package's `package.json`. Null: the package is not a plugin.
 * A string: the package is a plugin this build cannot load, and the sentence says why.
 * `name` is the directory under `plugins/`, for that sentence.
 */
export function plugin_manifest(name: string, spinner: unknown): PluginManifest | string | null {
    const stated = is_block(spinner) ? spinner["plugin"] : undefined;
    if (!is_block(stated)) {
        return null;
    }
    const { api, daemon, fixture, default_enabled } = stated;
    if (typeof daemon !== "string" || daemon === "") {
        return null;
    }
    if (typeof api !== "number") {
        return `Plugin ${name} states no plugin API; this Spinner has ${PLUGIN_API_VERSION}.`;
    }
    if (api !== PLUGIN_API_VERSION) {
        return `Plugin ${name} was built for plugin API ${api}; ` +
            `this Spinner has ${PLUGIN_API_VERSION}.`;
    }
    const manifest: PluginManifest = { api, daemon, default_enabled: default_enabled === true };
    if (typeof fixture === "string") {
        manifest.fixture = fixture;
    }
    return manifest;
}

/** The key of a plugin's block of `settings.yaml` that the base owns: its switch. */
export const PLUGIN_SWITCH_KEY = "enabled";

/**
 * A plugin's switch: `integrations.<id>.enabled` when the settings state it, else what the
 * plugin's manifest says. The daemon, the UI and the fixture server all decide by this.
 */
export function plugin_enabled(block: PluginBlock | undefined, default_enabled: boolean): boolean {
    const stated = block?.[PLUGIN_SWITCH_KEY];
    return typeof stated === "boolean" ? stated : default_enabled;
}

/** A plugin as the daemon runs it: the entry's export, and its manifest's default. */
export interface LoadedPlugin {
    plugin: DaemonPlugin;
    default_enabled: boolean;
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

/** The plugin's store holds at most this many bytes of JSON. A larger write is refused. */
export const PLUGIN_STORE_BYTES_MAX = 1024 * 1024;

/**
 * One JSON document a plugin keeps outside the sessions, at `<home>/plugins/<id>/state.json`:
 * what must outlive a session, as work that waits after the session was archived. The
 * plugin bounds what it puts in it.
 */
export interface PluginStore {
    /** The document as the file holds it now; the empty one when absent or unreadable. */
    read(): PluginBlock;
    /** Replaces the document. Throws for one larger than `PLUGIN_STORE_BYTES_MAX`. */
    write(document: PluginBlock): void;
    /**
     * `<home>/plugins/<id>`, made when absent, the operator's alone (mode 0700). For a
     * file a program outside the daemon reads by its path; the plugin bounds what it puts
     * there, and keeps its own data in the document.
     */
    dir(): string;
}

/** What a plugin has of the daemon. Every member is bound to the plugin's own key. */
export interface PluginContext {
    /** The variables the plugin declared in `env` that are set and not empty. */
    env: Readonly<Record<string, string>>;
    /** One line on the daemon's log. */
    log(line: string): void;
    /**
     * The plugin's own keys of `integrations.<id>` as `settings.yaml` says now, as
     * `check_settings` stored them. The switch is the base's and is not among them.
     */
    settings(): PluginBlock;
    /** Every live session, read now. */
    sessions(): PluginSession[];
    /** One session read now; null when it is gone or its file does not load. */
    session(dir: string): PluginSession | null;
    /** Stores the block in `session.yaml` as the file is now; undefined removes the key. */
    write_block(dir: string, block: PluginBlock | undefined): void;
    /**
     * `pipeline.<id>` of the session's project, from the project's spec as it is now: a
     * change to that file holds for every session of the project at the next round. The
     * session's own copy of the spec is read when the project or its file is gone or does
     * not load, and for a session that names no project.
     */
    spec_block(session: PluginSession): PluginJson | undefined;
    /** What `project_summary` answered for each project the daemon lists that has one. */
    project_summaries(): PluginJson[];
    /** The plugin's own document outside the sessions. */
    store: PluginStore;
}

/** One poll round, after the pull requests of every session were read. */
export interface PluginRound {
    /** The session directories the round listed. A plugin reads each one again. */
    dirs: readonly string[];
    /**
     * The `gh` the round read GitHub with: the operator's own login. It answers the
     * command's output and throws when the command fails. A plugin makes read calls with
     * it, unless a write is its purpose and the operator turned that on.
     */
    gh(args: string[]): Promise<string>;
}

export interface PluginRequest {
    /** The path parameters, `dir` among them. */
    params: Readonly<Record<string, string>>;
    /** The JSON body; undefined without one, null for a body that is not JSON. */
    body: PluginJson | undefined;
}

/** A project the daemon lists, as a plugin reads it. */
export interface PluginProject {
    /** The project's name, as `:name` of its routes. */
    name: string;
    /** Its `spinner.yaml`. A plugin does not open it. */
    path: string;
}

/** A plugin adds at most this many lines to a project's check. */
export const PLUGIN_CHECKS_MAX = 8;
/** Characters of a check line's name, and of the label of its fix. */
export const PLUGIN_CHECK_NAME_MAX = 80;
/** Characters of a check line's help. */
export const PLUGIN_CHECK_HELP_MAX = 400;
/** The id of a plugin's check line; the base shows it as `<plugin>.<id>`. */
export const PLUGIN_CHECK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * One line a plugin adds to a project's check of the machine. The base appends it after its
 * own lines, looks at it when the check runs, and runs its fix as the `fix` job.
 */
export interface PluginCheck {
    /** Stable for the project; `PLUGIN_CHECK_ID_PATTERN`. */
    id: string;
    name: string;
    /** One sentence on what to do, shown for a line that is not `ok`. */
    help?: string;
    /** What the machine has now. It may run a command; the base cuts a long detail. */
    look(): Promise<{ state: ProjectCheckState; detail: string }>;
    /** The repair of a `missing` line. `run` writes to the job's log and throws on failure. */
    fix?: { label: string; run(log: (line: string) => void): Promise<void> };
}

/** A plugin sets at most this many variables for an agent, and unsets at most that many. */
export const PLUGIN_ENV_SET_MAX = 16;
export const PLUGIN_ENV_UNSET_MAX = 64;
/** Characters of a variable's name and of its value. */
export const PLUGIN_ENV_NAME_MAX = 64;
export const PLUGIN_ENV_VALUE_MAX = 1024;

/** What a plugin changes of the environment an agent is started with. */
export interface PluginAgentEnv {
    /** Variables the agent gets. Never a secret: the base refuses a secret's name. */
    set: Record<string, string>;
    /** Variables of the daemon's environment the agent does not inherit. */
    unset: string[];
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The agent's own variables: the extension's and pi's. No plugin sets or unsets one. */
const ENV_PREFIXES_OWN: readonly string[] = ["SPINNER_", "PI_"];

function env_name_problem(name: string): string | null {
    if (!ENV_NAME.test(name) || name.length > PLUGIN_ENV_NAME_MAX) {
        return `"${name.slice(0, PLUGIN_ENV_NAME_MAX)}" is not a variable name of at most ` +
            `${PLUGIN_ENV_NAME_MAX} characters`;
    }
    const own = ENV_PREFIXES_OWN.find((prefix) => name.startsWith(prefix));
    return own === undefined ? null : `${name} is the base's (${own}*)`;
}

/**
 * Why the base refuses what a plugin answered `agent_env`, in one sentence; null when it
 * takes it. A refused answer is applied in no part: half of one could leave an agent with
 * the variables removed and their replacements missing.
 */
export function agent_env_problem(change: PluginAgentEnv): string | null {
    const set = Object.entries(change.set);
    if (set.length > PLUGIN_ENV_SET_MAX || change.unset.length > PLUGIN_ENV_UNSET_MAX) {
        return `it sets ${set.length} variables and unsets ${change.unset.length}; at most ` +
            `${PLUGIN_ENV_SET_MAX} and ${PLUGIN_ENV_UNSET_MAX}`;
    }
    for (const [name, value] of set) {
        if (is_secret_name(name)) {
            return `${name} names a secret, and a plugin hands an agent none`;
        }
        if (typeof value !== "string" || value.length > PLUGIN_ENV_VALUE_MAX) {
            return `the value of ${name} is not a string of at most ` +
                `${PLUGIN_ENV_VALUE_MAX} characters`;
        }
    }
    for (const name of [...Object.keys(change.set), ...change.unset]) {
        const problem = env_name_problem(name);
        if (problem !== null) {
            return problem;
        }
    }
    return null;
}

/** A plugin adds at most this many lines to an agent's prompt, each of so many characters. */
export const PLUGIN_PROMPT_LINES_MAX = 6;
export const PLUGIN_PROMPT_LINE_CHARS_MAX = 160;

/**
 * Why the base refuses a plugin's prompt lines; null when it takes them. The operator pays
 * for each token on every turn, so a line too many or too long adds nothing at all.
 */
export function prompt_lines_problem(lines: readonly string[]): string | null {
    if (lines.length > PLUGIN_PROMPT_LINES_MAX) {
        return `it answered ${lines.length} prompt lines; at most ${PLUGIN_PROMPT_LINES_MAX}`;
    }
    const long = lines.find((line) => typeof line !== "string" ||
        line.length > PLUGIN_PROMPT_LINE_CHARS_MAX || line.includes("\n"));
    return long === undefined
        ? null
        : `a prompt line is not one line of at most ${PLUGIN_PROMPT_LINE_CHARS_MAX} characters`;
}

/** Characters of a `bash_guard` trigger, of a command it is asked, and of its refusal. */
export const PLUGIN_GUARD_TRIGGER_CHARS_MAX = 200;
export const PLUGIN_GUARD_COMMAND_CHARS_MAX = 32_768;
export const PLUGIN_GUARD_MESSAGE_CHARS_MAX = 600;
/** How long the extension waits for the daemon's answer on a command a trigger matched. */
export const PLUGIN_GUARD_WAIT_MS = 3_000;

/**
 * A plugin's rule for the `bash` tool of a session's agents. The extension tests each
 * command against `trigger`, a regular expression it has with the session's view, and asks
 * the daemon only for a command that matches, so an ordinary command pays no round trip.
 * It is a guard against a mistake, not a boundary: what a shell can do without the trigger
 * passes it.
 */
export interface PluginBashGuard {
    /** The source of a regular expression, without flags; cheap, as it runs on every command. */
    trigger: string;
    /** The refusal the agent reads, or null when the command may run. */
    check(session: PluginSession, command: string): string | null;
}

/** `SessionView.agent_seam`: what the plugins that are on add to the session's agents. */
export interface AgentSeamView {
    /** The prompt lines, in plugin order. */
    prompt_lines: string[];
    /** The triggers of the `bash` guards, by plugin id. */
    bash_triggers: { plugin: string; trigger: string }[];
}

/** `POST /sessions/:dir/bash-guard`: one `bash` command of an agent, before it runs. */
export interface BashGuardRequest {
    command: string;
}

/** The answer: `refuse` is the sentence the agent reads; absent when the command may run. */
export interface BashGuardResponse {
    refuse?: string;
}

export interface PluginProjectRequest {
    /** The project `:name` names; the base answered 404 for an unknown one. */
    project: PluginProject;
    /** The path parameters, `name` among them. */
    params: Readonly<Record<string, string>>;
    /** The JSON body; undefined without one, null for a body that is not JSON. */
    body: PluginJson | undefined;
}

/** An error sentence, or the plugin's own JSON. */
export type PluginProjectResponse =
    | { status: 400 | 404 | 409 | 502; error: string }
    | { status: 200; body: PluginJson };

/** A route about a project, not a session. It answers 404 while the plugin is off. */
export interface PluginProjectRoute {
    method: "GET" | "POST" | "DELETE";
    /** Under `/projects/:name/<id>/`, parameters written as `:name`. */
    path: string;
    handle(request: PluginProjectRequest): Promise<PluginProjectResponse>;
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

/** `IntegrationView.state` of a plugin that is switched off. Its row says nothing more. */
export const PLUGIN_STATE_OFF = "off";
/** `IntegrationView.state` of a plugin that did not load. Its row has no switch. */
export const PLUGIN_STATE_FAILED = "failed";

/** What a plugin says of itself on its row of Settings, Integrations, while it is on. */
export interface PluginStatus {
    /** A short code of the plugin's own, as `no-key`. `off` and `failed` are the base's. */
    state: string;
    /** The one line the row shows. */
    detail: string;
}

/**
 * What a started plugin does when the base asks. A plugin states the hooks it has. The base
 * calls none of them while the plugin is switched off.
 */
export interface PluginHooks {
    /** The plugin's work on the sessions, at the end of a poll round. */
    after_pr_sync?(round: PluginRound): Promise<void>;
    routes?: PluginRoute[];
    /** The plugin's line of `GET /integrations`. Without it the row says `on`. */
    integration_status?(): PluginStatus;
    /** `SessionView.plugins.<id>`; undefined for none. */
    session_view?(session: PluginSession): PluginJson | undefined;
    /**
     * `plugins.<id>` of a project's row and page, from `pipeline.<id>` and the project it is
     * of; undefined for none.
     */
    project_summary?(block: PluginJson | undefined, project: PluginProject): PluginJson | undefined;
    /** Lines of the project's check of the machine, after the base's; `PLUGIN_CHECKS_MAX`. */
    project_checks?(project: PluginProject): PluginCheck[];
    /**
     * Called at each start of an agent of the session: the lead and a worker, a resume and a
     * restore. `inherited` is the names, never the values, of the daemon's variables the
     * agent would get. The base applies `unset`, then `set`.
     */
    agent_env?(session: PluginSession, inherited: readonly string[]): PluginAgentEnv;
    /** Lines of the prompt of the session's agents; `PLUGIN_PROMPT_LINES_MAX`. */
    prompt_lines?(session: PluginSession): string[];
    bash_guard?: PluginBashGuard;
    project_routes?: PluginProjectRoute[];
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
     * The plugin's own keys of `integrations.<id>` of a settings document: the keys to
     * store, or the problem. The base has taken its switch out of `block`. A block from the
     * file can hold a key of another build, which is dropped; a request that names an
     * unknown key is refused. A plugin without this has no key but the switch.
     */
    check_settings?(block: PluginBlock, source: "file" | "request"): PluginBlock | string;
    /** Called once when the daemon starts. */
    start(ctx: PluginContext): PluginHooks;
}

/** A plugin id, and so a key of the three files. */
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

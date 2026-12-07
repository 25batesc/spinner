// The seam between the base app and a plugin (docs/PLUGINS.md). A plugin is a package under
// `plugins/<id>/` that the daemon finds at start; the base never names one. This file holds
// the daemon half of the seam and the data the base carries for a plugin. It names no
// plugin and uses no `node:` module. The UI half names React, so it lives in the UI package.
import type { ApprovalItem, ApprovalView, ChangeView, Job, ProjectCheckState } from "./api.js";
import type { ExtensionRole, ToolParameterSpec } from "./extension.js";
import { EXTENSION_MANIFEST } from "./extension.js";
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
    /**
     * A project the daemon lists, by its name, with the plugin's block `<id>` of its
     * `spinner.yaml` as the file is now. Null for an unknown project and for a file that
     * does not load.
     */
    project(name: string): PluginProjectDetail | null;
    /** Jobs of the plugin's own, shown where the base's jobs are. */
    jobs: PluginJobs;
    /** Approvals the base draws, keeps and answers for the plugin. */
    approvals: PluginApprovals;
    /**
     * One notice to every running agent of a session, and one line in the session's Log.
     * The text is cut to `PLUGIN_NOTICE_CHARS_MAX`. Answers the names of the agents reached;
     * none when no agent of the session runs.
     */
    notify(session: string, text: string): Promise<string[]>;
}

/** One repo of a project's spec, with its path made absolute. */
export interface PluginSpecRepo {
    /** The key under `repos`. */
    key: string;
    path: string;
    /** The branch a worktree starts from: the repo's own `base`, else the spec's. */
    base: string;
}

/** A project with what a plugin reads of its spec. */
export interface PluginProjectDetail extends PluginProject {
    /** The top-level key `<id>` of the spec as parsed; undefined when the file has none. */
    block: PluginJson | undefined;
    /**
     * What the plugin's own `check_project_block` answered for that block, each with its
     * line; empty for a block that is fine. The project loads with them, so the plugin
     * refuses the work that needs the block while this is not empty.
     */
    problems: string[];
    repos: PluginSpecRepo[];
}

/** What a plugin's check of its block is told of the file the block is in. */
export interface PluginSpecFacts {
    /** The spec's `name`. */
    name: string;
    /** The keys under `repos`. */
    repos: string[];
}

/** One thing wrong with a plugin's block. `path` is inside the block; the base adds the line. */
export interface PluginBlockProblem {
    path: (string | number)[];
    /** A sentence that names the key, as the loader's own problems do. */
    message: string;
}

/** A plugin answers at most this many problems of its block, each of so many characters. */
export const PLUGIN_BLOCK_PROBLEMS_MAX = 20;
export const PLUGIN_BLOCK_PROBLEM_CHARS_MAX = 300;

/** Characters of a plugin job's title. */
export const PLUGIN_JOB_TITLE_CHARS_MAX = 80;
/** Characters of the text of one step of a plugin job. */
export const PLUGIN_JOB_STEP_CHARS_MAX = 300;
/** A plugin job redacts at most this many values of its own from its log. */
export const PLUGIN_JOB_SECRETS_MAX = 16;

export interface PluginJobOptions {
    /** The project the job works on; the job shows on its page. */
    project: string;
    /** The session that asked, when one did; the job then shows in that session too. */
    session?: string;
    /** What the job is, as the operator reads it; cut to `PLUGIN_JOB_TITLE_CHARS_MAX`. */
    title: string;
    /**
     * False or absent: the start is refused while another job of this plugin runs for the
     * project. True: the plugin keeps its own order.
     */
    parallel?: boolean;
    /**
     * True: the plugin's own section of the project's page draws this job (its log, its
     * state), so the base draws no strip for it there: the page says nothing twice.
     */
    in_section?: boolean;
}

/** What the work of a plugin job writes with. */
export interface PluginJobTools {
    /** One line of the job's log. The log is bounded as every job's is. */
    log(line: string): void;
    /** `step n of m: text`, as the import job writes its steps. */
    step(n: number, m: number, text: string): void;
    /**
     * A value that must not reach this job's log or its error: every later line has it
     * replaced. For a value fetched at run time, which no variable's name marks as secret.
     */
    secret(value: string): void;
}

export interface PluginJobs {
    /**
     * Starts a job and answers it at once, state `running`. The work's throw ends the job
     * as `failed` with its sentence. Throws when the start is refused: another job of the
     * plugin runs for the project, or too many jobs run.
     */
    start(options: PluginJobOptions, work: (job: PluginJobTools) => Promise<void>): Job;
}

/** Bounds of an approval: the base refuses a request past one of them. */
export const APPROVAL_TITLE_CHARS_MAX = 200;
export const APPROVAL_SUMMARY_CHARS_MAX = 600;
export const APPROVAL_ITEMS_MAX = 200;
export const APPROVAL_ITEM_CHARS_MAX = 300;
export const APPROVAL_COMMANDS_MAX = 20;
export const APPROVAL_COMMAND_CHARS_MAX = 2_000;
export const APPROVAL_ACT_CHARS_MAX = 24;
export const APPROVAL_PHRASE_CHARS_MAX = 64;
export const APPROVAL_KEY_CHARS_MAX = 64;
/** An approval lives at least one second and at most seven days. */
export const APPROVAL_LIFE_S_MIN = 1;
export const APPROVAL_LIFE_S_MAX = 7 * 24 * 3600;
/** Approvals of one plugin that wait for one project at the same time. */
export const APPROVALS_WAITING_MAX = 8;
/** Characters of the reason a plugin withdraws an approval with: one line. */
export const APPROVAL_REASON_CHARS_MAX = 120;
/**
 * Seconds the line of a withdrawn approval stays where its card was, unless a later
 * approval of the same plugin and project takes the place first.
 */
export const APPROVAL_WITHDRAWN_SHOWN_S = 120;

/** What a plugin asks the operator to approve. The base draws it; the plugin draws none. */
export interface PluginApprovalRequest {
    project: string;
    /** The session whose agent asked, when one did: its chat and its row then show it. */
    session?: string;
    /** The plugin's own name for what waits, handed back with the answer. */
    key: string;
    /** One line that says what, where and with which identity. */
    title: string;
    /** A plain sentence or two: the counts, the consequence. */
    summary: string;
    /** What will change, one line each. */
    items: ApprovalItem[];
    /** The exact commands that run after `approved`, in order. */
    commands: string[];
    /** The word on the primary button, as `Apply`. */
    act: string;
    /** When set, he must type exactly this to approve. */
    phrase?: string;
    /** Seconds until the approval expires unanswered. */
    expires_in_s: number;
}

export interface PluginApprovals {
    /**
     * Stores the request and shows it. Answers the approval, state `waiting`. Throws for a
     * request past a bound. The answer arrives at the `approval_answered` hook, once.
     */
    ask(request: PluginApprovalRequest): ApprovalView;
    /** One approval of the plugin's own by its id; null for an unknown one. */
    get(id: string): ApprovalView | null;
    /**
     * Takes back an approval of the plugin's own that waits, with a reason of one line of
     * at most `APPROVAL_REASON_CHARS_MAX` characters, as `replaced by plan p-3`. The
     * approval is then `withdrawn`: its card leaves, an approve or a refuse of it is
     * answered 409 with the reason, it is never approved, and `approval_answered` is not
     * called for it. Throws for an unknown approval, for a reason past its bound, and for
     * an approval that has its answer already: the operator was first, and the plugin
     * acts on his answer.
     */
    withdraw(id: string, reason: string): ApprovalView;
}

/** Why the base refuses an approval request; null when it takes it. */
export function approval_request_problem(request: PluginApprovalRequest): string | null {
    const text_fits = (text: string, max: number): boolean =>
        typeof text === "string" && text !== "" && text.length <= max && !text.includes("\n");
    if (!text_fits(request.title, APPROVAL_TITLE_CHARS_MAX)) {
        return `its title is not one line of 1 to ${APPROVAL_TITLE_CHARS_MAX} characters`;
    }
    if (typeof request.summary !== "string" ||
        request.summary.length > APPROVAL_SUMMARY_CHARS_MAX) {
        return `its summary has more than ${APPROVAL_SUMMARY_CHARS_MAX} characters`;
    }
    if (!text_fits(request.act, APPROVAL_ACT_CHARS_MAX)) {
        return `its act is not 1 to ${APPROVAL_ACT_CHARS_MAX} characters`;
    }
    if (!text_fits(request.key, APPROVAL_KEY_CHARS_MAX)) {
        return `its key is not 1 to ${APPROVAL_KEY_CHARS_MAX} characters`;
    }
    if (request.items.length > APPROVAL_ITEMS_MAX ||
        request.items.some((item) => !text_fits(item.text, APPROVAL_ITEM_CHARS_MAX) ||
            !APPROVAL_ITEM_KINDS.includes(item.kind))) {
        return `it has more than ${APPROVAL_ITEMS_MAX} items, or an item that is not one ` +
            `line of at most ${APPROVAL_ITEM_CHARS_MAX} characters with a known kind`;
    }
    if (request.commands.length > APPROVAL_COMMANDS_MAX ||
        request.commands.some((command) => typeof command !== "string" || command === "" ||
            command.length > APPROVAL_COMMAND_CHARS_MAX)) {
        return `it has more than ${APPROVAL_COMMANDS_MAX} commands, or one of more than ` +
            `${APPROVAL_COMMAND_CHARS_MAX} characters`;
    }
    if (request.phrase !== undefined && !text_fits(request.phrase, APPROVAL_PHRASE_CHARS_MAX)) {
        return `its phrase is not 1 to ${APPROVAL_PHRASE_CHARS_MAX} characters`;
    }
    const life = request.expires_in_s;
    if (!Number.isFinite(life) || life < APPROVAL_LIFE_S_MIN || life > APPROVAL_LIFE_S_MAX) {
        return `it must expire in ${APPROVAL_LIFE_S_MIN} to ${APPROVAL_LIFE_S_MAX} seconds`;
    }
    return null;
}

/** The kinds of an approval's item, in the order the base lists them in a legend. */
export const APPROVAL_ITEM_KINDS: readonly ApprovalItem["kind"][] = [
    "add", "change", "replace", "remove", "note",
];

/** Characters of a notice a plugin sends to a session's agents. */
export const PLUGIN_NOTICE_CHARS_MAX = 2_000;

/** A plugin gives the agents at most this many tools. */
export const PLUGIN_TOOLS_MAX = 4;
/** Characters of a tool's description. It is prompt text: the operator pays for it. */
export const PLUGIN_TOOL_DESCRIPTION_CHARS_MAX = 600;
/** Parameters of one tool, and characters of the description of one. */
export const PLUGIN_TOOL_PARAMETERS_MAX = 8;
export const PLUGIN_TOOL_PARAMETER_CHARS_MAX = 200;
/** Characters of what a tool answers; the base cuts a longer text. */
export const PLUGIN_TOOL_RESULT_CHARS_MAX = 8_000;
/** How long the extension waits for a plugin's tool to answer. */
export const PLUGIN_TOOL_WAIT_MS = 120_000;
/** A tool's name: lower-case letters, digits and `_`. It starts with the plugin's id. */
export const PLUGIN_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

/** A tool as the pi extension registers it: what the model reads of it. */
export interface PluginToolSpec {
    name: string;
    description: string;
    parameters: Record<string, ToolParameterSpec>;
    required: string[];
    /** The roles that get the tool. */
    roles: ExtensionRole[];
}

/** One call of a plugin's tool by an agent. */
export interface PluginToolCall {
    session: PluginSession;
    /** The agent that called, as `lead`. */
    agent: string;
    /** The arguments as the model sent them; the plugin checks them. */
    args: PluginBlock;
}

/** A tool a plugin gives the agents of a session, and its answer. */
export interface PluginTool extends PluginToolSpec {
    /** The text the agent reads. A throw is answered as an error with its sentence. */
    run(call: PluginToolCall): Promise<string>;
}

/** The prefix every tool of plugin `id` has: the id with `_` for `-`, then `_`. */
export function plugin_tool_prefix(id: string): string {
    return `${id.replace(/-/g, "_")}_`;
}

/** The size of a tool as prompt text: its name, its description and its parameters'. */
export function plugin_tool_chars(tool: PluginToolSpec): number {
    let chars = tool.name.length + tool.description.length;
    for (const [name, parameter] of Object.entries(tool.parameters)) {
        chars += name.length + parameter.description.length;
    }
    return chars;
}

/** Why the base refuses a plugin's tools; null when it takes them. */
export function plugin_tools_problem(id: string, tools: readonly PluginToolSpec[]): string | null {
    if (tools.length > PLUGIN_TOOLS_MAX) {
        return `it has ${tools.length} tools; at most ${PLUGIN_TOOLS_MAX}`;
    }
    const names = new Set<string>();
    const base = new Set<string>(EXTENSION_MANIFEST.tools.map((tool) => tool.name));
    for (const tool of tools) {
        const { name } = tool;
        if (!PLUGIN_TOOL_NAME_PATTERN.test(name) || !name.startsWith(plugin_tool_prefix(id)) ||
            names.has(name) || base.has(name)) {
            return `"${name}" is not a tool name of its own: it starts with ` +
                `${plugin_tool_prefix(id)}, and is there once`;
        }
        names.add(name);
        if (tool.description === "" ||
            tool.description.length > PLUGIN_TOOL_DESCRIPTION_CHARS_MAX) {
            return `the description of ${name} is not 1 to ` +
                `${PLUGIN_TOOL_DESCRIPTION_CHARS_MAX} characters`;
        }
        const parameters = Object.entries(tool.parameters);
        if (parameters.length > PLUGIN_TOOL_PARAMETERS_MAX || parameters.some(([, parameter]) =>
            parameter.description.length > PLUGIN_TOOL_PARAMETER_CHARS_MAX)) {
            return `${name} has more than ${PLUGIN_TOOL_PARAMETERS_MAX} parameters, or one ` +
                `described in more than ${PLUGIN_TOOL_PARAMETER_CHARS_MAX} characters`;
        }
        if (tool.required.some((required) => !(required in tool.parameters)) ||
            tool.roles.length === 0) {
            return `${name} requires a parameter it does not have, or names no role`;
        }
    }
    return null;
}

/** `POST /sessions/:dir/plugin-tool`: one call of a plugin's tool by an agent. */
export interface PluginToolRequest {
    tool: string;
    agent: string;
    args: PluginBlock;
}

/** The text the agent reads; `error` is true when the tool refused or failed. */
export interface PluginToolResponse {
    text: string;
    error?: boolean;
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

/** A rename of a project, as a plugin is told of it. */
export interface PluginProjectRename {
    /** The name the project had. */
    from: string;
    /** The name it has from now. */
    to: string;
}

/** Characters of the sentence a plugin blocks a rename with; the base cuts a longer one. */
export const PLUGIN_RENAME_BLOCKER_CHARS_MAX = 400;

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
    /** The plugins' tools, for the roles each names; absent when there is none. */
    tools?: PluginToolSpec[];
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
    /**
     * True when an agent must not start without what `agent_env` answers: the hook throws,
     * or the base refuses its answer, and the start fails with one sentence that names the
     * plugin and the reason. False or absent: such an agent starts with the base's
     * environment, and the plugin's row says why.
     */
    agent_env_required?: boolean;
    /** Lines of the prompt of the session's agents; `PLUGIN_PROMPT_LINES_MAX`. */
    prompt_lines?(session: PluginSession): string[];
    bash_guard?: PluginBashGuard;
    project_routes?: PluginProjectRoute[];
    /**
     * The problems of the plugin's block `<id>` of a `spinner.yaml`, called for a file that
     * has the block; empty when the block is fine. A file with a problem loads all the
     * same: the base shows the problems on the project's row and page and in its check,
     * and hands them back as `ctx.project(name).problems`. At most
     * `PLUGIN_BLOCK_PROBLEMS_MAX`.
     */
    check_project_block?(block: PluginJson, spec: PluginSpecFacts): PluginBlockProblem[];
    /**
     * The answer to an approval the plugin asked (`ctx.approvals.ask`): `approved`,
     * `refused` or `expired`, with who answered and when. The base calls it once per
     * approval; after a crash between the answer and this call, once more at the next
     * start, so the plugin keys what it does by the approval's `key`.
     */
    approval_answered?(approval: ApprovalView): void | Promise<void>;
    /** Tools for the session's agents; `PLUGIN_TOOLS_MAX`. */
    tools?: PluginTool[];
    /**
     * Why the project must not be renamed now, in one sentence; null when it may. Asked
     * before a rename and for the list of what blocks one. It answers from what the plugin
     * holds: it does not wait for a process or the network, because the base asks, checks
     * and writes in one stretch.
     */
    rename_blocker?(project: PluginProject): string | null;
    /**
     * The project `from` is `to` from now: the plugin moves what it keeps by the project's
     * name, in its store and in memory, before it returns. A throw undoes the rename, and
     * the refusal names the plugin; the plugin then holds what it held before the call.
     * The base calls it again with the names swapped when a later step of the same rename
     * fails. It is not called while the plugin is off: the base then refuses a rename of
     * a project the plugin's store names.
     */
    project_renamed?(rename: PluginProjectRename): void;
}

/** The `plugin` export of a plugin's daemon entry. */
export interface DaemonPlugin {
    /**
     * Lower-case letters, digits and dashes. Also the key the plugin owns: `<id>` at the top
     * of `session.yaml`, `integrations.<id>` in `settings.yaml`, and `<id>` at the top of a
     * project's `spinner.yaml` (with `pipeline.<id>`, the older place).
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

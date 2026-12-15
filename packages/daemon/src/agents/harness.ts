// The agent adapter (docs/ARCHITECTURE.md, "Agent adapter") and its v1 implementation,
// `PiRpcHarness`: one `pi --mode rpc` child per agent tab, started in the agent's worktree
// with `--session-dir <session>/agents/<name>/pi` and `--session-id <name>`, so `resume` is
// the same spawn: pi opens the transcript with that id when it exists. The brief goes in
// through `--append-system-prompt`, the session's `AGENTS.md` through pi's own context-file
// chain. pi reads both at startup only (see MISSION.md Contracts), so a context edit means
// `stop` then `resume`. The Spinner pi extension (`packages/pi-extension`) goes in through
// `--extension` with the session directory, the agent name, the daemon URL and the role in
// the environment (`EXTENSION_ENV`); it adds the mission to the prompt, the tools and
// `/spinner-reload`, which makes a context edit a reload instead of a restart. A lead also
// gets a run directory for its subagents (`subagents.ts`).
import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
    AgentAnswerRequest,
    AgentPrompt,
    GithubAccess,
    PiEvent,
    PluginAgentEnv,
    SessionSummary,
    ThinkingLevel,
} from "@spinner/protocol";
import {
    EXTENSION_ENV,
    MESSAGE_IMAGES_MAX,
    SUBAGENTS_TEMP_ROOT_ENV,
    is_thinking_level,
    role_of_agent,
    split_model,
    type ExtensionRole,
} from "@spinner/protocol";
import {
    model_args,
    PiRefusal,
    spawn_pi,
    type PiProcess,
    type PiSpawnOptions,
    type PiUiAnswer,
    type PiUiShown,
} from "./pi-rpc.js";

export interface AgentSpawnSpec {
    name: string;
    /** `provider/model`, or undefined for pi's default. */
    model: string | undefined;
    /** The agent's working directory: a worktree, or the session directory. */
    cwd: string;
    /** The role when it is not the one the name gives (`role_of_agent`). */
    role?: ExtensionRole;
    /** Skill directories beyond the session's `skills/`, each one `--skill` (s015). */
    skills?: string[];
    /** A lead's run directory for its subagents (`subagent_runs_dir`); absent elsewhere. */
    subagent_runs?: string;
}

/** A command pi lists through `get_commands`: a skill, a prompt template or an extension. */
export interface PiCommand {
    name: string;
    description?: string;
    source: "extension" | "prompt" | "skill";
    sourceInfo?: { path?: string };
}

export interface AgentHandle {
    pid: number;
    /** pi's session id for the transcript, for the UI and for resume. */
    pi_session_id: string;
    /**
     * Sends a message; resolves with pi's disposition: `started` when it began a turn,
     * `queued` when a turn runs (the message then enters after the current tool calls, before
     * the next model call), `handled` for an extension command. `images` are absolute paths
     * of PNG files that go with the text as images (a preview comment's screenshot, s054).
     */
    prompt(text: string, images?: readonly string[]): Promise<string>;
    /**
     * The same delivery as `prompt`. The caller means "into the running turn"; a turn that
     * ended a moment ago must not swallow the message, so an idle pi starts a turn with it.
     */
    steer(text: string, images?: readonly string[]): Promise<string>;
    abort(): Promise<void>;
    /**
     * Starts pi's compaction of the agent's context (dogfood #45) and answers at once with
     * `started`; the compaction runs a model call and lands in the transcript when done.
     */
    compact(): Promise<string>;
    /**
     * A message from the daemon itself (a failed stack job), not from a person: it starts a
     * turn, or enters the running one, and never carries the texts queued for the operator's
     * next prompt.
     */
    notify(text: string): Promise<string>;
    /**
     * `holding` while the handle keeps a message that came during a compaction and was not
     * handed to pi yet (a turn starts when it is), `compacting` while pi compacts the
     * context, else null.
     */
    compaction(): "holding" | "compacting" | null;
    /**
     * Switches pi to `provider/id` for the turns to come. Rejects with a `PiRefusal` carrying
     * pi's error when pi does not know the model or has no key for its provider.
     */
    set_model(model: string): Promise<void>;
    /** Sets pi's thinking level; pi clamps it to what the model supports. */
    set_thinking(level: ThinkingLevel): Promise<void>;
    /**
     * Answers the prompt pi waits on (`ui_prompt_start`). False when no prompt with that id
     * is the open one; throws a `PiRefusal` when the answer does not fit the prompt's kind.
     */
    answer?(request: AgentAnswerRequest): boolean;
    /**
     * The model (`provider/id`) and the thinking level pi started with, when it said so. A
     * resumed transcript restores both, and `session.yaml` must show what pi runs, not what
     * the spawn asked for.
     */
    started_with?: { model?: string; thinking?: ThinkingLevel };
    /** The commands pi loaded, for the Context tab. */
    commands(): Promise<PiCommand[]>;
    on_event(listener: (event: PiEvent) => void): () => void;
    exited: Promise<number | null>;
    stop(): Promise<number | null>;
}

export interface AgentHarness {
    spawn(session: SessionSummary, agent: AgentSpawnSpec): Promise<AgentHandle>;
    resume(session: SessionSummary, agent: AgentSpawnSpec): Promise<AgentHandle>;
}

/** What the pi harness needs to build a spawn. */
export interface PiHarnessOptions {
    /** The pi executable, resolved at each spawn so a daemon without pi still serves the rest. */
    pi: () => string;
    /** Receives pi's stderr lines, tagged with the agent name. */
    on_stderr?: (agent: string, line: string) => void;
    /** The daemon's base URL for the extension's tools, known once the server listens. */
    daemon_url?: () => string;
    /** `settings.agents.github`, read at each spawn; `guarded` when absent. */
    github_access?: () => GithubAccess;
    /** The extension entry; `default_extension_path()` when absent, none when null. */
    extension?: string | null;
    /** `provider/model` for an agent that names none (`config.yaml` `default_model`). */
    default_model?: string;
    /**
     * `settings.subagent_model` and `subagent_thinking`, read at each spawn. They go into
     * the agent's pi settings, so its pi-subagents children take them.
     */
    subagent_defaults?: () => SubagentDefaults;
    /**
     * What the plugins change of an agent's environment (`plugins/host.ts` `agent_env`),
     * asked at each spawn with the names of the variables the agent would inherit.
     */
    plugin_env?: (
        session: SessionSummary,
        agent: string,
        inherited: readonly string[],
    ) => PluginAgentEnv;
}

export type PiRpcHarnessOptions = PiHarnessOptions;

/**
 * `packages/pi-extension/src/index.ts`, from `packages/daemon/{src,dist}/agents/harness.{ts,js}`.
 * pi loads TypeScript through jiti, so the source is the entry; the extension resolves
 * `@spinner/protocol` from its own `node_modules`, which the workspace links.
 */
export function default_extension_path(): string {
    const here = dirname(fileURLToPath(import.meta.url));
    return resolve(here, "..", "..", "..", "pi-extension", "src", "index.ts");
}

/** Where an agent's pi transcripts live, relative to the session directory. */
export function agent_pi_dir(name: string): string {
    return join("agents", name, "pi");
}

export function agent_brief_path(session_path: string, name: string): string {
    return join(session_path, "agents", name, "BRIEF.md");
}

export class PiRpcHarness implements AgentHarness {
    constructor(private readonly options: PiRpcHarnessOptions) {}

    spawn(session: SessionSummary, agent: AgentSpawnSpec): Promise<AgentHandle> {
        return this.start(session, agent);
    }

    /** The same as `spawn`: `--session-id` reopens the transcript when it exists. */
    resume(session: SessionSummary, agent: AgentSpawnSpec): Promise<AgentHandle> {
        return this.start(session, agent);
    }

    private async start(session: SessionSummary, agent: AgentSpawnSpec): Promise<AgentHandle> {
        const on_stderr = this.options.on_stderr;
        const process_ = await spawn_pi({
            ...pi_spawn_options(session, agent, this.options),
            on_stderr: (line) => on_stderr?.(agent.name, line),
        });
        return new PiHandle(process_, agent.name);
    }
}

/**
 * The spawn of a session agent: the brief at `agents/<name>/BRIEF.md`,
 * the transcript under `agents/<name>/pi`, the session's `skills/`, and the session directory
 * in the extension's environment. `pi_spawn_plan` does the rest.
 */
export function pi_spawn_options(
    session: SessionSummary,
    agent: AgentSpawnSpec,
    options: PiHarnessOptions,
): PiSpawnOptions {
    const role: ExtensionRole = agent.role ?? role_of_agent(agent.name);
    return with_plugin_env(session, agent.name, options, pi_spawn_plan(
        {
            name: agent.name,
            cwd: agent.cwd,
            model: agent.model,
            role,
            brief: agent_brief_path(session.path, agent.name),
            pi_dir: join(session.path, agent_pi_dir(agent.name)),
            skills_dir: join(session.path, "skills"),
            session_dir: session.path,
            ...(agent.skills === undefined ? {} : { skills: agent.skills }),
            ...(agent.subagent_runs === undefined ? {} : { subagent_runs: agent.subagent_runs }),
        },
        options,
    ));
}

/**
 * The plan with the plugins' variables: their `unset` joins the names the agent does not
 * inherit, then their `set` is added. A variable the plan sets itself stays the plan's.
 */
function with_plugin_env(
    session: SessionSummary,
    agent: string,
    options: PiHarnessOptions,
    plan: PiSpawnOptions,
): PiSpawnOptions {
    if (options.plugin_env === undefined) {
        return plan;
    }
    const base_unset = plan.env_unset ?? [];
    const inherited = Object.keys(process.env).filter(
        (name) => process.env[name] !== undefined && !base_unset.includes(name),
    );
    const change = options.plugin_env(session, agent, inherited);
    return {
        ...plan,
        env_unset: [...base_unset, ...change.unset],
        env: { ...change.set, ...plan.env },
    };
}

/** What one pi spawn needs, independent of where the files live. The operator host builds one. */
export interface PiSpawnInput {
    name: string;
    cwd: string;
    /** `provider/model`, or undefined for `options.default_model`, else pi's default. */
    model: string | undefined;
    role: ExtensionRole;
    /** The brief file; it must exist. */
    brief: string;
    /** `--session-dir`: where the transcript lives. Created when absent. */
    pi_dir: string;
    /** `--skill` when it exists and has entries. */
    skills_dir?: string;
    /** Further `--skill` directories; each must exist. */
    skills?: string[];
    /** `SPINNER_SESSION_DIR` for the extension. */
    session_dir: string;
    /** `PI_SUBAGENTS_TEMP_ROOT`, for a lead whose pi has pi-subagents. */
    subagent_runs?: string;
}

/**
 * The spawn: cwd, transcript dir and id, model, `--skill` when the directory has entries,
 * `--extension` when the extension exists (else the brief through `--append-system-prompt`),
 * and the extension's environment. Creates the transcript dir.
 */
export function pi_spawn_plan(input: PiSpawnInput, options: PiHarnessOptions): PiSpawnOptions {
    assert.ok(/^[a-z0-9][a-z0-9-]*$/.test(input.name), `agent name ${input.name}`);
    assert.ok(existsSync(input.brief), `${input.brief} does not exist`);
    mkdirSync(input.pi_dir, { recursive: true });
    const extra_args: string[] = [];
    const skills = input.skills_dir;
    if (skills !== undefined && existsSync(skills) && has_entries(skills)) {
        extra_args.push("--skill", skills);
    }
    for (const skill of input.skills ?? []) {
        assert.ok(existsSync(skill), `skill directory ${skill} does not exist`);
        extra_args.push("--skill", skill);
    }
    const extension = resolved_extension(options);
    if (extension !== null) {
        // The extension puts the brief in its prompt section; without it, pi appends it.
        extra_args.push("--extension", extension);
    } else {
        extra_args.push("--append-system-prompt", input.brief);
    }
    const model = input.model ?? options.default_model;
    const env: Record<string, string> = {
        [EXTENSION_ENV.session_dir]: input.session_dir,
        [EXTENSION_ENV.agent]: input.name,
        [EXTENSION_ENV.daemon_url]: options.daemon_url?.() ?? "",
        [EXTENSION_ENV.role]: input.role,
        [EXTENSION_ENV.github]: options.github_access?.() ?? "guarded",
    };
    if (input.subagent_runs !== undefined) {
        // `subagents_enable` hides `subagent` until the model calls it; a model that sees no
        // `subagent` tool stops a skill that fans out (A3 risk 1). The lead has had the
        // tool without the gate since 2026-11-03, and it keeps it.
        extra_args.push("--exclude-tools", "subagents_enable");
        env[SUBAGENTS_TEMP_ROOT_ENV] = input.subagent_runs;
    }
    // The overlay keeps the operator's pi settings and sets the idle timeout explicitly.
    env["PI_CODING_AGENT_DIR"] = pi_idle_overlay(
        input.pi_dir,
        options.subagent_defaults?.() ?? {},
    );
    return {
        env_unset: inherited_agent_env(env),
        pi: options.pi(),
        cwd: input.cwd,
        session_dir: input.pi_dir,
        session_id: input.name,
        ...(model === undefined ? {} : { model }),
        extra_args,
        env,
    };
}

/** The model and thinking level of a lead's subagents (`Settings.subagent_model`). */
export interface SubagentDefaults {
    model?: string;
    thinking?: ThinkingLevel;
}

/**
 * The key of the overlay's pi settings that names Spinner's choice for subagents. The
 * operator's model-router extension reads it and gives that model to a launch that names
 * none, instead of the route of its own `model-routing.json`.
 */
export const SPINNER_SUBAGENTS_KEY = "spinnerSubagents";

/** Upper bound on the agent directories one refresh of the overlays visits. */
const OVERLAY_REFRESH_MAX = 2_000;

/**
 * A per-agent copy of the operator's pi config dir with `httpIdleTimeoutMs` and the retry
 * count set. Other entries are symlinks, so auth and extensions still resolve. The child
 * gets this as `PI_CODING_AGENT_DIR`; the daemon's own env is unchanged.
 */
export function pi_idle_overlay(pi_dir: string, subagent: SubagentDefaults = {}): string {
    const overlay = join(pi_dir, "idle-config");
    mkdirSync(overlay, { recursive: true });
    const user_dir = operator_pi_dir();
    if (existsSync(user_dir)) {
        for (const name of readdirSync(user_dir)) {
            if (name === "settings.json") {
                continue;
            }
            const dest = join(overlay, name);
            if (!existsSync(dest)) {
                symlinkSync(join(user_dir, name), dest);
            }
        }
    }
    write_overlay_settings(overlay, subagent);
    return overlay;
}

/** `PI_CODING_AGENT_DIR` of the daemon, else `~/.pi/agent`. */
function operator_pi_dir(): string {
    const user = process.env["PI_CODING_AGENT_DIR"];
    return user !== undefined && user !== "" ? user : join(homedir(), ".pi", "agent");
}

/**
 * Writes the overlay's `settings.json`: the operator's pi settings, the idle timeout, the
 * retry count, and the subagent defaults.
 */
function write_overlay_settings(overlay: string, subagent: SubagentDefaults): void {
    const settings = read_settings_object(join(operator_pi_dir(), "settings.json"));
    settings["httpIdleTimeoutMs"] = PI_HTTP_IDLE_TIMEOUT_MS;
    settings["retry"] = { maxRetries: PI_RETRIES_MAX, ...object_or_empty(settings["retry"]) };
    const written = with_subagent_defaults(settings, subagent);
    writeFileSync(join(overlay, "settings.json"), `${JSON.stringify(written)}\n`);
}

/**
 * pi settings in which every pi-subagents child that names no model takes `subagent`.
 * pi-subagents gives `defaultModel` and `defaultThinking` only to an agent without its own
 * model or level, and an `agentOverrides` entry is its own. So each entry takes the choice
 * too, and its fallback list goes: that list belongs to the model it replaces. Without a
 * choice the settings stay as the operator wrote them.
 */
export function with_subagent_defaults(
    settings: Record<string, unknown>,
    subagent: SubagentDefaults,
): Record<string, unknown> {
    const { model, thinking } = subagent;
    if (model === undefined && thinking === undefined) {
        return settings;
    }
    const block = { ...object_or_empty(settings["subagents"]) };
    if (model !== undefined) {
        block["defaultModel"] = model;
    }
    if (thinking !== undefined) {
        block["defaultThinking"] = thinking;
    }
    const overrides: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(object_or_empty(block["agentOverrides"]))) {
        const entry = { ...object_or_empty(value) };
        if (model !== undefined) {
            entry["model"] = model;
            delete entry["fallbackModels"];
        }
        if (thinking !== undefined) {
            entry["thinking"] = thinking;
        }
        overrides[name] = entry;
    }
    block["agentOverrides"] = overrides;
    const choice: Record<string, string> = {};
    if (model !== undefined) {
        choice["model"] = model;
    }
    if (thinking !== undefined) {
        choice["thinking"] = thinking;
    }
    return { ...settings, subagents: block, [SPINNER_SUBAGENTS_KEY]: choice };
}

/**
 * Rewrites the pi settings of each agent of the sessions given, so a running agent's next
 * subagent takes a changed choice without a restart: pi-subagents reads its settings file
 * again when the file changed. A session without agents is skipped. Returns the count of
 * overlays written.
 */
export function refresh_pi_overlays(
    session_paths: readonly string[],
    subagent: SubagentDefaults,
): number {
    let written = 0;
    for (const session_path of session_paths) {
        const agents = join(session_path, "agents");
        if (!existsSync(agents)) {
            continue;
        }
        for (const name of readdirSync(agents)) {
            assert.ok(written < OVERLAY_REFRESH_MAX, "overlay refresh bound");
            const overlay = join(agents, name, "pi", "idle-config");
            if (existsSync(join(overlay, "settings.json"))) {
                write_overlay_settings(overlay, subagent);
                written += 1;
            }
        }
    }
    return written;
}

/** A settings block as an object; a value of another shape counts as no block. */
function object_or_empty(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function read_settings_object(path: string): Record<string, unknown> {
    if (!existsSync(path)) {
        return {};
    }
    try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        return {};
    }
    return {};
}

/** The extension's own variables: they describe one agent, never the daemon. */
const AGENT_ENV_KEYS: readonly string[] = Object.values(EXTENSION_ENV);

/**
 * The inherited variables that describe another agent, which the new agent must not see. A
 * daemon started from inside an agent (a scratch daemon, or a test run from an agent's
 * shell) inherits that agent's `SPINNER_*` extension variables and its `PI_SUBAGENT_*` and
 * `PI_SUBAGENTS_*` variables: `PI_SUBAGENT_CHILD=1` turns the Spinner extension off, and a
 * lead's `PI_SUBAGENTS_TEMP_ROOT` would give a worker the lead's run directory (dogfood
 * r3.7). The variables the plan sets itself stay; `SPINNER_HOME`,
 * `SPINNER_PI` and `PI_CODING_AGENT_DIR` are the daemon's own settings and stay.
 */
function inherited_agent_env(env: Record<string, string>): string[] {
    const unset = Object.keys(process.env).filter(
        (key) => (AGENT_ENV_KEYS.includes(key) || key.startsWith("PI_SUBAGENT")) && !(key in env),
    );
    assert.ok(!unset.includes("PI_CODING_AGENT_DIR"), "the pi config dir is the daemon's");
    return unset;
}

/** The extension entry that exists, or null: absent means the checkout's, null means none. */
export function resolved_extension(options: PiHarnessOptions): string | null {
    const extension =
        options.extension === undefined ? default_extension_path() : options.extension;
    if (extension !== null && existsSync(extension)) {
        return extension;
    }
    return null;
}

/** `--skill` on an empty directory is noise in pi's diagnostics; pass it only with content. */
function has_entries(dir: string): boolean {
    return readdirSync(dir).length > 0;
}

/**
 * Upper bound on prompts that wait for the operator at once. Parallel tool calls can each
 * raise a damage-control confirm; more than this is declined, which is the safe answer.
 */
export const PROMPTS_WAITING_MAX = 16;

/**
 * Upper bound on messages held while pi compacts. pi takes no prompt during a compaction; a
 * message sent then is kept and delivered when the compaction ends.
 */
export const MESSAGES_HELD_MAX = 20;

/**
 * pi's HTTP idle timeout, passed as `httpIdleTimeoutMs` in the agent's settings overlay.
 * pi's default is 300000 (5 min) and `retry.provider.timeoutMs` follows it; retries then
 * wait at most `retry.maxAgentDelayMs` (60 s), three times. 4 min lets that error a live
 * silent stream before the daemon's 5 min watchdog. A slept laptop does not run pi's timer;
 * the watchdog covers that.
 */
export const PI_HTTP_IDLE_TIMEOUT_MS = 240_000;

/**
 * How many times pi tries a failed model call again before it ends the turn, passed as
 * `retry.maxRetries` in the agent's settings overlay unless the operator's own settings
 * set one. pi's default is 3, with waits of 2, 4 and 8 s: 14 s in all. On 2026-12-07 a
 * provider answered 429 with `Retry-After: 36`; pi gave up before that, twice, and each
 * turn ended with no answer to the operator's question. With 8 the waits are 2, 4, 8, 16,
 * 32, 60, 60 and 60 s (`retry.maxAgentDelayMs` caps a wait at 60 s): about 4 minutes.
 */
export const PI_RETRIES_MAX = 8;

/** Time pi gets to refuse a `compact` (nothing to compact) before the route answers. */
const COMPACT_REFUSAL_WAIT_MS = 1500;

/** pi's refusal of a prompt during a compaction, as its text reads. */
const COMPACTING_REFUSAL = /compaction is in progress/i;

interface HeldMessage {
    text: string;
    images: readonly string[];
}

interface WaitingPrompt {
    prompt: AgentPrompt;
    /** Fires when pi's own timeout resolved the dialog; null for a dialog without one. */
    timer: NodeJS.Timeout | null;
}

class PiHandle implements AgentHandle {
    readonly pid: number;
    readonly exited: Promise<number | null>;
    readonly started_with: { model?: string; thinking?: ThinkingLevel };
    private readonly listeners = new Set<(event: PiEvent) => void>();
    /** Dialogs pi blocks on, oldest first. The chat shows the first; the rest wait. */
    private readonly waiting: WaitingPrompt[] = [];
    /** True between pi's `compaction_start` and `compaction_end`. */
    private compacting = false;
    /** Messages that arrived during a compaction, oldest first. */
    private readonly held: HeldMessage[] = [];
    /** Messages `deliver_held` took and has not handed to pi yet. */
    private handing_over = 0;

    constructor(
        private readonly process_: PiProcess,
        readonly pi_session_id: string,
    ) {
        this.pid = process_.pid;
        this.exited = process_.exited;
        this.started_with = settings_of_state(process_.state);
        process_.on_event((event) => this.on_pi_event(event));
        process_.on_ui((request) => this.on_ui(request));
        void process_.exited.then(() => this.drop_waiting());
    }

    answer(request: AgentAnswerRequest): boolean {
        const head = this.waiting[0];
        if (head === undefined || head.prompt.id !== request.id) {
            return false;
        }
        this.process_.answer_ui(ui_answer(head.prompt, request));
        this.close_prompt(head.prompt.id);
        return true;
    }

    private on_ui(request: PiUiShown): void {
        if (request.kind === "notify") {
            this.emit({ type: "ui_notify", message: request.message, level: request.level });
            return;
        }
        const { prompt, timeout_ms } = request;
        if (this.waiting.length >= PROMPTS_WAITING_MAX) {
            this.process_.answer_ui({ id: prompt.id, cancelled: true });
            return;
        }
        // pi resolves a dialog with a timeout by itself; the card must go at the same time.
        const timer =
            timeout_ms === null ? null : setTimeout(() => this.close_prompt(prompt.id), timeout_ms);
        timer?.unref();
        this.waiting.push({ prompt, timer });
        if (this.waiting.length === 1) {
            this.emit({ type: "ui_prompt_start", prompt });
        }
    }

    /** Removes a prompt that was answered or timed out; the next in line opens. */
    private close_prompt(id: string): void {
        const index = this.waiting.findIndex((entry) => entry.prompt.id === id);
        if (index === -1) {
            return;
        }
        const [closed] = this.waiting.splice(index, 1);
        if (closed?.timer !== null && closed?.timer !== undefined) {
            clearTimeout(closed.timer);
        }
        if (index !== 0) {
            return;
        }
        this.emit({ type: "ui_prompt_end", id });
        const next = this.waiting[0];
        if (next !== undefined) {
            this.emit({ type: "ui_prompt_start", prompt: next.prompt });
        }
    }

    private drop_waiting(): void {
        for (const entry of this.waiting.splice(0)) {
            if (entry.timer !== null) {
                clearTimeout(entry.timer);
            }
        }
    }

    private emit(event: PiEvent): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }

    /**
     * One command for every message: pi's `prompt` with `streamingBehavior: "steer"`. An idle
     * pi starts a turn; a busy one queues the text as a steer. Without the field pi refuses a
     * prompt during a turn, and its own `steer` command only queues, so a steer that arrives
     * just after the turn ended would wait for a turn nobody starts. Both were lost messages.
     */
    async prompt(text: string, images: readonly string[] = []): Promise<string> {
        assert.ok(text.length > 0, "a message must not be empty");
        if (this.compacting) {
            return this.hold({ text, images });
        }
        try {
            return await this.send_message({ text, images });
        } catch (error) {
            // The compaction began after the check above: pi's start event is read before
            // its refusal, so the flag is set by now. Anything else is a real refusal.
            const racing = error instanceof PiRefusal && COMPACTING_REFUSAL.test(error.message);
            if (racing && this.compacting) {
                return this.hold({ text, images });
            }
            throw error;
        }
    }

    private async send_message(message: HeldMessage): Promise<string> {
        const response = await this.process_.send({
            type: "prompt",
            message: message.text,
            streamingBehavior: "steer",
            ...rpc_images(message.images),
        });
        return disposition_of(response.data);
    }

    /** Keeps a message that came during a compaction; `held` tells the route what happened. */
    private hold(message: HeldMessage): string {
        if (this.held.length >= MESSAGES_HELD_MAX) {
            throw new PiRefusal(
                `${MESSAGES_HELD_MAX} messages wait for the compaction to end; ` +
                    "send this one after it",
            );
        }
        this.held.push(message);
        return "held";
    }

    private on_pi_event(event: PiEvent): void {
        if (event.type === "compaction_start") {
            this.compacting = true;
        }
        this.emit(event);
        if (event.type === "compaction_end") {
            this.compacting = false;
            void this.deliver_held();
        }
    }

    /** Sends what was held, in order. One that pi now refuses is said in the chat, not lost. */
    private async deliver_held(): Promise<void> {
        const messages = this.held.splice(0);
        this.handing_over += messages.length;
        for (const message of messages) {
            try {
                await this.send_message(message);
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                const text = `A message held during the compaction was not delivered (${reason}): `;
                this.emit({ type: "ui_notify", message: `${text}${message.text}`, level: "error" });
            }
            this.handing_over -= 1;
        }
    }

    compaction(): "holding" | "compacting" | null {
        if (this.held.length > 0 || this.handing_over > 0) {
            return "holding";
        }
        return this.compacting ? "compacting" : null;
    }

    steer(text: string, images: readonly string[] = []): Promise<string> {
        return this.prompt(text, images);
    }

    notify(text: string): Promise<string> {
        return this.prompt(text);
    }

    async abort(): Promise<void> {
        await this.process_.send({ type: "abort" });
    }

    /**
     * pi's rpc answers `compact` only when the summary is written, a model call later; the
     * route must not wait for that. But pi refuses at once when there is nothing to compact,
     * and a route that said `started` then left the operator waiting for nothing. So the
     * refusal gets a moment to arrive; a failure after it shows as pi's `compaction_end`.
     */
    async compact(): Promise<string> {
        const sent = this.process_.send({ type: "compact" }).then(
            () => null,
            (error: unknown) => error,
        );
        const wait = new Promise<null>((resolve_) => {
            setTimeout(() => resolve_(null), COMPACT_REFUSAL_WAIT_MS).unref();
        });
        const refused = await Promise.race([sent, wait]);
        if (refused instanceof PiRefusal) {
            throw refused;
        }
        return "started";
    }

    async set_model(model: string): Promise<void> {
        const parts = split_model(model);
        if (parts === null) {
            throw new PiRefusal(`model ${model} is not provider/id`);
        }
        const { provider, id } = parts;
        await this.process_.send({ type: "set_model", provider, modelId: id });
    }

    async set_thinking(level: ThinkingLevel): Promise<void> {
        await this.process_.send({ type: "set_thinking_level", level });
    }

    async commands(): Promise<PiCommand[]> {
        const response = await this.process_.send({ type: "get_commands" });
        const data = response.data;
        if (typeof data === "object" && data !== null && "commands" in data) {
            const commands = (data as { commands: unknown }).commands;
            return Array.isArray(commands) ? (commands as PiCommand[]) : [];
        }
        return [];
    }

    on_event(listener: (event: PiEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    stop(): Promise<number | null> {
        return this.process_.stop();
    }
}

/** The model and the thinking level in a `get_state` answer; each absent when pi names none. */
export function settings_of_state(state: unknown): { model?: string; thinking?: ThinkingLevel } {
    if (typeof state !== "object" || state === null) {
        return {};
    }
    const { model, thinkingLevel } = state as { model?: unknown; thinkingLevel?: unknown };
    const settings: { model?: string; thinking?: ThinkingLevel } = {};
    if (typeof model === "object" && model !== null) {
        const { provider, id } = model as { provider?: unknown; id?: unknown };
        if (typeof provider === "string" && typeof id === "string") {
            settings.model = `${provider}/${id}`;
        }
    }
    if (is_thinking_level(thinkingLevel)) {
        settings.thinking = thinkingLevel;
    }
    return settings;
}

/** pi's response body for an operator's answer; a `PiRefusal` when the two do not fit. */
function ui_answer(prompt: AgentPrompt, request: AgentAnswerRequest): PiUiAnswer {
    const id = prompt.id;
    if (request.kind === "cancel") {
        return { id, cancelled: true };
    }
    if (request.kind === "confirm") {
        if (prompt.kind !== "confirm") {
            throw new PiRefusal(`the ${prompt.kind} prompt takes a value, not a confirmation`);
        }
        return { id, confirmed: request.confirmed };
    }
    if (prompt.kind === "confirm") {
        throw new PiRefusal("the confirm prompt takes a confirmation, not a value");
    }
    if (prompt.kind === "select" && prompt.options?.includes(request.value) !== true) {
        throw new PiRefusal(`\`${request.value}\` is not one of the prompt's options`);
    }
    return { id, value: request.value };
}

/**
 * pi's rpc `images` field (docs/rpc-commands.md: `{ type: "image", data, mimeType }`) for
 * PNG files on disk; nothing for none. A file that cannot be read is skipped: the text still
 * names its path.
 */
function rpc_images(paths: readonly string[]): { images?: RpcImage[] } {
    assert.ok(paths.length <= IMAGES_MAX, `at most ${IMAGES_MAX} images go with one message`);
    const images: RpcImage[] = [];
    for (const path of paths) {
        try {
            const data = readFileSync(path, "base64");
            images.push({ type: "image", data, mimeType: "image/png" });
        } catch {
            continue;
        }
    }
    return images.length === 0 ? {} : { images };
}

interface RpcImage {
    type: "image";
    data: string;
    mimeType: "image/png";
}

/** Upper bound on images with one prompt or steer: the message box's bound. */
export const IMAGES_MAX = MESSAGE_IMAGES_MAX;

function disposition_of(data: unknown): string {
    if (typeof data === "object" && data !== null && "disposition" in data) {
        return String((data as { disposition: unknown }).disposition);
    }
    return "accepted";
}

export { model_args };

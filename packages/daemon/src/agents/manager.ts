// Hosts the pi agents of every session: starts one `pi --mode rpc` per agent, keeps the
// handles (the daemon's only process state), records each agent in `session.yaml`
// (`agents.<name>`: harness, model, process, pid, started), regenerates the session
// `AGENTS.md`, holds each agent's chat transcript (`transcript-log.ts`), and turns pi's events
// into `agent.spawned`, `agent.event`, `agent.settled` and `agent.exited` on the bus. Every
// spawn is a `POST` or a CLI call, with one exception since s009: `adopt_all` on daemon start
// resumes the agents the previous daemon hosted, because a pi's pipes die with its daemon
// and the operator expects the chat back. The manager also holds the text waiting for
// an agent's next prompt (an inbox message or a mission-change notice for an idle agent,
// docs/SESSION_PROTOCOL.md "Messages"), which `prompt` prepends. `first_turn` is the go
// signal `POST /sessions/:dir/agents` sends a new agent (dogfood row 37): the other spawn
// paths (the lead's paste) prompt on their own.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
    AddAgentRequest,
    AgentTranscriptResponse,
    AgentActivity,
    AgentSpec,
    PiEvent,
    SessionSummary,
    Settings,
    ThinkingLevel,
} from "@spinner/protocol";
import {
    MODEL_RETRY_PROMPT,
    PENDING_PROMPT_SEPARATOR,
    SETTINGS_DEFAULT,
    STEP_IDLE_NOTICE_MS,
    TRANSCRIPT_EVENTS_MAX,
    role_of_agent,
} from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";
import { subagent_runs_dir } from "./subagents.js";
import type { SpinnerHome } from "../home.js";
import { ensure_session_private_library } from "../library/project-library.js";
import { session_spec_or_null } from "../views/session-view.js";
import {
    is_spinner_leader,
    process_start_time,
    read_agent_pid,
    remove_agent_pid,
    write_agent_pid,
} from "../stack/host-service.js";
import { render_brief } from "../store/brief-template.js";
import { render_agents_file } from "../store/mission-template.js";
import { read_settings } from "../settings.js";
import { list_sessions, read_session, write_session } from "../store/session-store.js";
import { agent_brief_path, type AgentHandle, type AgentHarness } from "./harness.js";
import { inherited_context } from "./inherited-context.js";
import {
    after_failure,
    empty_calls,
    end_tries,
    gave_up_message,
    model_call_answered,
    note_model_call,
    read_refusal,
    refusal_activity,
    retry_due,
    tried,
    waiting_error,
    write_refusal,
    MODEL_RETRY_MINUTE_MS,
    type ModelCalls,
    type Refusal,
} from "./model-retry.js";
import { read_pending, write_pending } from "./pending-disk.js";
import {
    activity_of,
    empty_silence,
    note_silence,
    restart_line,
    silence_due,
    stall_message,
    CLOCK_JUMP_MS,
    MODEL_SILENCE_MS,
    MODEL_RESTARTS_PER_TURN_MAX,
    RESTART_PROMPT,
    WATCH_TICK_MS,
    type OpenTool,
    type SilenceState,
} from "./silence.js";
import {
    processes_below,
    read_process_table,
    step_idle_message,
    step_state_of,
    watch_step,
    STEP_MINUTE_MS,
    STEP_SAMPLE_AFTER_MINUTES,
    STEP_SAMPLE_EVERY_MINUTES,
    type ProcessRow,
    type ProcessSampler,
    type StepWatch,
} from "./step-watch.js";

/**
 * The thinking level to record. A level this agent already ran with wins. Otherwise the
 * operator's default is sent once; with neither, pi decides and we keep what it reported.
 */
async function default_thinking(
    handle: AgentHandle,
    listed: ThinkingLevel | undefined,
    fallback: ThinkingLevel | undefined,
    reported: ThinkingLevel | undefined,
): Promise<ThinkingLevel | undefined> {
    if (listed !== undefined || fallback === undefined) {
        return reported;
    }
    await handle.set_thinking(fallback);
    return fallback;
}

/**
 * The model and thinking level of an agent that names none. The lead takes the defaults. A
 * worker is an agent the lead started, so the subagent choice comes first, and the defaults
 * fill what it leaves out.
 */
export function unnamed_agent_defaults(
    name: string,
    settings: Settings,
): { model: string | undefined; thinking: ThinkingLevel | undefined } {
    if (role_of_agent(name) === "lead") {
        return { model: settings.default_model, thinking: settings.default_thinking };
    }
    return {
        model: settings.subagent_model ?? settings.default_model,
        thinking: settings.subagent_thinking ?? settings.default_thinking,
    };
}
import { agent_history_tail } from "./history.js";
import { TranscriptLog } from "./transcript-log.js";

/** What `session.yaml` records for every agent this daemon starts or resumes. */
const HARNESS = "rpc";

/** Time a leftover pi from the previous daemon gets after SIGTERM before SIGKILL. */
const ADOPT_STOP_GRACE_MS = 5_000;

/** Agents one daemon hosts at once. Each is a pi process with its own model session. */
export const AGENTS_RUNNING_MAX = 24;

export interface AgentManagerOptions {
    now?: () => Date;
    log?: (line: string) => void;
    /** The cap on hosted agents; `AGENTS_RUNNING_MAX` when absent. Tests lower it. */
    running_max?: number;
    /** Silence before a model call is restarted. Tests pass a short bound. */
    silence_ms?: number;
    /** 0 starts no interval; tests call `tick_watch` and `tick_steps`. */
    watch_ms?: number;
    /** How long a minute of the step watch lasts; `STEP_MINUTE_MS` when absent. */
    step_minute_ms?: number;
    /** Reads the process table; `ps` when absent. Tests pass their own rows. */
    sample_processes?: ProcessSampler;
    /** How long a minute of the model retry lasts; `MODEL_RETRY_MINUTE_MS` when absent. */
    retry_minute_ms?: number;
}

/** The minutes a step does nothing before the operator is told. */
const STEP_IDLE_NOTICE_MINUTES = STEP_IDLE_NOTICE_MS / STEP_MINUTE_MS;

/** A running tool call old enough to sample, with the pi it runs below. */
interface LongCall {
    key: string;
    dir: string;
    pid: number;
    tool: OpenTool;
}

/** What the view says of a watched call, as one string to compare. */
function shown_step(watch: StepWatch | undefined): string {
    return watch === undefined ? "null" : JSON.stringify(step_state_of(watch));
}

/** What `add` takes beyond the request: daemon-side facts the API does not expose. */
export interface AddAgentExtra {
    /** Skill directories pi loads with `--skill` (s015, the review skill). */
    skills?: string[];
}

interface Hosted {
    dir: string;
    name: string;
    cwd: string;
    handle: AgentHandle;
    /** True between `agent_start` and `agent_settled`: a steer reaches this run. */
    busy: boolean;
    /** When the process last sent an event; null before the first one. */
    last_event: Date | null;
    /** The chat transcript: the past messages from pi's file, then every event since. */
    log: TranscriptLog;
    /** Set by `stop`, so the exit records that the operator ended the process. */
    stopped_by?: "operator" | "daemon";
    unsubscribe: () => void;
}

/** Upper bound on texts waiting for one agent's next prompt. */
const PENDING_MAX = 50;

/**
 * The go signal a new agent gets from `POST /sessions/:dir/agents` when the body carries no
 * `message`. The mission and the brief are in its system prompt already; the turn tells it to
 * act on them instead of waiting for the operator (dogfood row 37).
 */
export const FIRST_TURN =
    "Start. Read MISSION.md and your brief (both are in your system prompt). Take the Plan " +
    "items that carry your name as owner, update your Roster row, and begin on the first one. " +
    "Without a Plan item of yours, read your brief's `Owns` and say in the Log what you start on.";

export class AgentManager {
    private readonly hosted = new Map<string, Hosted>();
    /**
     * Agents whose pi `add` is spawning: not hosted yet, but a second `add` of one of them
     * would start a second pi on the same transcript.
     */
    private readonly starting = new Set<string>();
    private readonly pending = new Map<string, string[]>();
    /**
     * True from `stop_all`: the daemon stops its agents to shut down. Their exits are then
     * not recorded, so `session.yaml` keeps them `idle` or `running` and the next daemon's
     * `adopt_all` resumes them. Recording `exited` here left every agent dead after a
     * restart, with nothing to say so but a small line under the terminal (dogfood 49, 57).
     */
    private shutting_down = false;
    private readonly now: () => Date;
    private readonly log: (line: string) => void;
    private readonly running_max: number;
    private readonly silence_ms: number;
    private readonly silence = new Map<string, SilenceState>();
    private last_tick = 0;
    private watch_timer: ReturnType<typeof setInterval> | null = null;
    private readonly step_minute_ms: number;
    private readonly sample_processes: ProcessSampler;
    /** The long tool calls as the last sample left them, by `dir/name`. */
    private steps = new Map<string, StepWatch>();
    /** True while `ps` runs: one table at a time. */
    private sampling = false;
    private step_timer: ReturnType<typeof setInterval> | null = null;
    private readonly retry_minute_ms: number;
    /** The model calls of each agent since its last answer, by `dir/name`. */
    private readonly calls = new Map<string, ModelCalls>();
    /** The agents whose last turn ended on a model error, by `dir/name`. */
    private readonly refusals = new Map<string, Refusal>();
    private retry_timer: ReturnType<typeof setInterval> | null = null;
    private blocks_wake: (dir: string) => boolean = () => false;
    private on_activity: ((dir: string) => void) | null = null;
    private on_settled: ((dir: string, name: string, aborted: boolean) => void) | null = null;
    private on_consumed: ((dir: string, texts: readonly string[]) => void) | null = null;
    private notifier: ((title: string, message: string, session: string) => void) | null = null;

    constructor(
        private readonly home: SpinnerHome,
        private readonly harness: AgentHarness,
        private readonly bus: EventBus,
        options: AgentManagerOptions = {},
    ) {
        this.now = options.now ?? (() => new Date());
        this.log = options.log ?? (() => undefined);
        this.running_max = options.running_max ?? AGENTS_RUNNING_MAX;
        this.silence_ms = options.silence_ms ?? MODEL_SILENCE_MS;
        assert.ok(this.running_max >= 1, "the agent cap must be at least 1");
        assert.ok(this.silence_ms > 0, "the silence bound must be positive");
        this.step_minute_ms = options.step_minute_ms ?? STEP_MINUTE_MS;
        this.sample_processes = options.sample_processes ?? read_process_table;
        assert.ok(this.step_minute_ms > 0, "a minute of the step watch must be positive");
        this.retry_minute_ms = options.retry_minute_ms ?? MODEL_RETRY_MINUTE_MS;
        assert.ok(this.retry_minute_ms > 0, "a minute of the model retry must be positive");
        const watch_ms = options.watch_ms ?? WATCH_TICK_MS;
        if (watch_ms > 0) {
            this.watch_timer = setInterval(() => void this.tick_watch(), watch_ms);
            const every_ms = STEP_SAMPLE_EVERY_MINUTES * this.step_minute_ms;
            this.step_timer = setInterval(() => void this.tick_steps(), every_ms);
            // One timer for every agent's wait. A shortened minute needs a shorter look.
            const retry_ms = Math.min(watch_ms, this.retry_minute_ms);
            this.retry_timer = setInterval(() => void this.tick_retries(), retry_ms);
        }
    }

    /** Stops the watch timers. The daemon calls this on close, before `stop_all`. */
    close_watch(): void {
        if (this.watch_timer !== null) {
            clearInterval(this.watch_timer);
            this.watch_timer = null;
        }
        if (this.step_timer !== null) {
            clearInterval(this.step_timer);
            this.step_timer = null;
        }
        if (this.retry_timer !== null) {
            clearInterval(this.retry_timer);
            this.retry_timer = null;
        }
    }

    set_blocks_wake(gate: (dir: string) => boolean): void {
        this.blocks_wake = gate;
    }

    set_notifier(notify: (title: string, message: string, session: string) => void): void {
        this.notifier = notify;
    }

    set_on_activity(listener: (dir: string) => void): void {
        this.on_activity = listener;
    }

    set_on_settled(listener: (dir: string, name: string, aborted: boolean) => void): void {
        this.on_settled = listener;
    }

    set_on_consumed(listener: (dir: string, texts: readonly string[]) => void): void {
        this.on_consumed = listener;
    }

    /**
     * The operator aborted or stopped the agent. A hang must not restart that turn, and
     * nothing starts one again after a model error: stop means stop.
     */
    operator_hold(dir: string, name: string): void {
        const state = this.silence_of(dir, name);
        state.hold = true;
        state.restarting = false;
        this.stop_retry(dir, name);
    }

    /** Ends the daemon's own tries for the agent: his Stop, or the line's `stop trying`. */
    stop_retry(dir: string, name: string): void {
        const held = this.refusals.get(key_of(dir, name));
        if (held !== undefined && "next_at" in held) {
            this.set_refusal(dir, name, end_tries(held, "stopped"));
        }
    }

    /** The operator sent the agent a message: it is the next turn, and the tries end. */
    operator_spoke(dir: string, name: string): void {
        this.set_refusal(dir, name, null);
    }

    /**
     * `try again`: starts the turn again now with `MODEL_RETRY_PROMPT` and nothing else,
     * and answers pi's disposition. Throws when no turn can start: the daemon does not
     * host the agent, a turn runs, or the session is paused at its spending limit.
     */
    async retry_now(dir: string, name: string): Promise<string> {
        const handle = this.get(dir, name);
        if (handle === null) {
            throw new Error(`agent ${name} is not running in ${dir}`);
        }
        if (this.is_busy(dir, name)) {
            throw new Error(`${name} is in a turn`);
        }
        if (this.blocks_wake(dir)) {
            throw new Error("the session is paused at its spending limit");
        }
        const held = this.refusals.get(key_of(dir, name));
        if (held !== undefined && "next_at" in held) {
            const now = this.now().getTime();
            this.set_refusal(dir, name, tried(held, now, this.retry_minute_ms));
        }
        // He starts this turn himself, so the watchdog may restart a hang in it again.
        this.silence_of(dir, name).hold = false;
        return handle.notify(MODEL_RETRY_PROMPT);
    }

    /**
     * Looks at every agent whose turn ended on a model error that may pass: starts the
     * turn again when its wait is over, and tells the operator once when the two hours
     * are. A paused session ends the tries. Nothing is stopped here.
     */
    async tick_retries(): Promise<void> {
        for (const key of [...this.refusals.keys()]) {
            const entry = this.hosted.get(key);
            // Read again: a try of another agent was awaited since the keys were listed.
            const held = this.refusals.get(key);
            const waits = held !== undefined && "next_at" in held;
            if (entry === undefined || entry.busy || !waits) {
                continue;
            }
            const { dir, name } = entry;
            if (this.blocks_wake(dir)) {
                this.set_refusal(dir, name, end_tries(held, "paused"));
                continue;
            }
            const now = this.now().getTime();
            const due = retry_due(held, now);
            if (due === "give_up") {
                this.set_refusal(dir, name, { ...end_tries(held, "gave_up"), notified: true });
                this.log(`model retry ${key}: ${gave_up_message()}; stopped trying`);
                if (!held.notified) {
                    this.notifier?.(this.title_of(dir), gave_up_message(), dir);
                }
            } else if (due === "try") {
                this.set_refusal(dir, name, tried(held, now, this.retry_minute_ms));
                this.log(`model retry ${key}: try ${held.tries + 1} of the turn`);
                await this.start_again(entry);
            }
        }
    }

    /** The daemon's own try. A try that pi does not take is logged; the next one stands. */
    private async start_again(entry: Hosted): Promise<void> {
        try {
            await entry.handle.notify(MODEL_RETRY_PROMPT);
        } catch (error) {
            this.log(`model retry ${entry.dir}/${entry.name}: ${String(error)}`);
        }
    }

    /**
     * Folds one pi event into the agent's model calls. A call that answers ends the row
     * of failures. Returns true when pi's wait between tries changed.
     */
    private note_calls(dir: string, name: string, event: PiEvent): boolean {
        const key = key_of(dir, name);
        const calls = this.calls.get(key) ?? empty_calls();
        this.calls.set(key, calls);
        if (model_call_answered(event)) {
            this.set_refusal(dir, name, null);
        }
        return note_model_call(calls, event, this.now().getTime());
    }

    /** Takes the agent's record, writes or removes its file, and publishes the session. */
    private set_refusal(dir: string, name: string, refusal: Refusal | null): void {
        const key = key_of(dir, name);
        if (refusal === null && !this.refusals.has(key)) {
            return;
        }
        if (refusal === null) {
            this.refusals.delete(key);
        } else {
            this.refusals.set(key, refusal);
        }
        const read = read_session(this.home, dir);
        if (read.ok) {
            write_refusal(read.summary.path, name, refusal);
        }
        this.on_activity?.(dir);
    }

    /**
     * A turn ended. One that ended on a failed model call leaves its record: tried again
     * on the schedule, or not, by `after_failure`. His Stop of a turn whose calls failed
     * leaves the record of a turn nobody tries again.
     */
    private settle_model_calls(dir: string, name: string, aborted: boolean): void {
        const key = key_of(dir, name);
        const calls = this.calls.get(key);
        this.calls.delete(key);
        // The watchdog aborts a hung call and continues the turn: that is no end of it.
        const stopped = aborted && this.silence_of(dir, name).hold;
        if (calls === undefined || calls.failed === 0 || (aborted && !stopped)) {
            return;
        }
        const held = this.refusals.get(key) ?? null;
        const now = this.now().getTime();
        const next = after_failure(held, calls, now, this.retry_minute_ms, process.env);
        this.set_refusal(dir, name, stopped ? end_tries(next, "stopped") : next);
    }

    /** Looks for a hung model call. A clock jump restarts a model wait at once. */
    async tick_watch(): Promise<void> {
        const now = this.now().getTime();
        const jump = this.last_tick !== 0 && now - this.last_tick > CLOCK_JUMP_MS;
        this.last_tick = now;
        const due: { dir: string; name: string; stall: boolean }[] = [];
        for (const [key, state] of this.silence) {
            const slash = key.indexOf("/");
            const dir = key.slice(0, slash);
            const name = key.slice(slash + 1);
            const action = silence_due(state, now, this.silence_ms, jump, this.blocks_wake(dir));
            if (action !== null) {
                due.push({ dir, name, stall: action === "stall" });
            }
        }
        for (const item of due) {
            await this.apply_silence(item.dir, item.name, item.stall);
        }
    }

    /**
     * Looks at every tool call that has run for long: one process table for all of them,
     * and what each call did since the last one (`step-watch.ts`). A call that did
     * nothing for `STEP_IDLE_NOTICE_MS` is told to the operator once. Nothing is stopped
     * here and no process gets a signal: he decides with Stop.
     */
    async tick_steps(): Promise<void> {
        if (this.sampling) {
            return;
        }
        if (this.long_calls().length === 0) {
            this.set_steps(new Map());
            return;
        }
        this.sampling = true;
        const table = await this.sample_processes().finally(() => {
            this.sampling = false;
        });
        const at = this.now().getTime();
        const steps = new Map<string, StepWatch>();
        // Read again: a call may have ended while `ps` ran.
        for (const call of this.long_calls()) {
            const held = this.steps.get(call.key);
            if (table !== null) {
                steps.set(call.key, this.watch_call(call, table, at));
            } else if (held?.call === call.tool.id) {
                // No table: the call is not known now. The next sample continues the watch.
                steps.set(call.key, { ...held, state: null });
            }
        }
        this.set_steps(steps);
    }

    /** One call after one more sample; tells the operator once when it did nothing. */
    private watch_call(call: LongCall, table: readonly ProcessRow[], at: number): StepWatch {
        const { key, dir, pid, tool } = call;
        const sample = { at, processes: processes_below(table, pid, tool.since) };
        const every_ms = STEP_SAMPLE_EVERY_MINUTES * this.step_minute_ms;
        const watch = watch_step(this.steps.get(key), tool.id, sample, tool.event_at, every_ms);
        const idle_ms = watch.state?.kind === "idle" ? at - watch.quiet_since : 0;
        if (watch.notified || idle_ms < STEP_IDLE_NOTICE_MINUTES * this.step_minute_ms) {
            return watch;
        }
        this.notifier?.(this.title_of(dir), step_idle_message(STEP_IDLE_NOTICE_MINUTES), dir);
        return { ...watch, notified: true };
    }

    /** The running tool calls old enough to sample. A call that asks him is his turn. */
    private long_calls(): LongCall[] {
        const now = this.now().getTime();
        const calls: LongCall[] = [];
        for (const [key, entry] of this.hosted) {
            const state = this.silence.get(key);
            const tool = state?.tools[0];
            if (state === undefined || tool === undefined || !state.busy || state.dialog) {
                continue;
            }
            if (now - tool.since >= STEP_SAMPLE_AFTER_MINUTES * this.step_minute_ms) {
                calls.push({ key, dir: entry.dir, pid: entry.handle.pid, tool });
            }
        }
        return calls;
    }

    /** Takes the new watches and publishes each session whose view they change. */
    private set_steps(steps: Map<string, StepWatch>): void {
        const before = this.steps;
        this.steps = steps;
        const changed = new Set<string>();
        for (const key of new Set([...before.keys(), ...steps.keys()])) {
            const dir = this.hosted.get(key)?.dir;
            if (dir !== undefined && shown_step(before.get(key)) !== shown_step(steps.get(key))) {
                changed.add(dir);
            }
        }
        for (const dir of changed) {
            this.on_activity?.(dir);
        }
    }

    /** Live activity for the session view. Idle agents are absent. */
    activity(dir: string): Record<string, AgentActivity> {
        const out: Record<string, AgentActivity> = {};
        for (const [key, state] of this.silence) {
            if (!key.startsWith(`${dir}/`)) {
                continue;
            }
            const row = activity_of(state, this.now());
            if (row === null) {
                continue;
            }
            const watch = this.steps.get(key);
            const of_call = row.kind === "tool" && watch?.call === state.tools[0]?.id;
            const step = watch !== undefined && of_call ? step_state_of(watch) : null;
            const calls = this.calls.get(key);
            const waiting = row.kind === "model" && calls !== undefined
                ? waiting_error(calls, process.env)
                : null;
            const shown: AgentActivity = step === null ? row : { ...row, step };
            if (waiting !== null) {
                shown.model_error = waiting;
            }
            out[key.slice(dir.length + 1)] = shown;
        }
        // An agent that is in no turn and whose last one ended on a model error.
        for (const [key, refusal] of this.refusals) {
            if (key.startsWith(`${dir}/`)) {
                out[key.slice(dir.length + 1)] ??= refusal_activity(refusal);
            }
        }
        return out;
    }

    /** The last assistant text and whether the turn asked, for the waiting-on-you check. */
    ask_facts(dir: string, name: string): { asked: boolean; text: string } {
        const state = this.silence.get(key_of(dir, name));
        return { asked: state?.asked ?? false, text: state?.last_text ?? "" };
    }

    /** How many agents this daemon hosts now, across sessions. */
    get running_count(): number {
        return this.hosted.size;
    }

    /** True when `add` would refuse: the cap is reached. */
    get at_cap(): boolean {
        return this.hosted.size >= this.running_max;
    }

    /** Names of the agents whose process this daemon hosts, for `SessionView.agents_running`. */
    running(dir: string): string[] {
        const names: string[] = [];
        for (const entry of this.hosted.values()) {
            if (entry.dir === dir) {
                names.push(entry.name);
            }
        }
        return names.sort();
    }

    get(dir: string, name: string): AgentHandle | null {
        return this.hosted.get(key_of(dir, name))?.handle ?? null;
    }

    /** True while the agent runs or its pi is starting: an `add` of it now would throw. */
    has(dir: string, name: string): boolean {
        const key = key_of(dir, name);
        return this.hosted.has(key) || this.starting.has(key);
    }

    /** True while the agent's process runs a turn, so a steer enters before its next model call. */
    is_busy(dir: string, name: string): boolean {
        return this.hosted.get(key_of(dir, name))?.busy ?? false;
    }

    /** True when any hosted agent is in a turn. The spend refresh runs only then. */
    any_busy(): boolean {
        for (const entry of this.hosted.values()) {
            if (entry.busy) {
                return true;
            }
        }
        return false;
    }

    /** Agents of `dir` whose turn is in progress, sorted. */
    busy_in(dir: string): string[] {
        const names: string[] = [];
        for (const entry of this.hosted.values()) {
            if (entry.dir === dir && entry.busy) {
                names.push(entry.name);
            }
        }
        return names.sort();
    }

    /**
     * The agents of `dir` that are in the middle of a turn, sorted, each with why: it holds
     * a message that came during a compaction, it compacts its context, or it works. An
     * agent at rest is absent, also one with texts queued for its next prompt: nothing
     * starts that prompt but the operator.
     */
    mid_turn(dir: string): { agent: string; state: "holding" | "compacting" | "working" }[] {
        const found: { agent: string; state: "holding" | "compacting" | "working" }[] = [];
        for (const entry of this.hosted.values()) {
            if (entry.dir !== dir) {
                continue;
            }
            const state = entry.handle.compaction() ?? (entry.busy ? "working" : null);
            if (state !== null) {
                found.push({ agent: entry.name, state });
            }
        }
        return found.sort((a, b) => a.agent.localeCompare(b.agent));
    }

    /**
     * Called before a prompt, steer or notice is sent. A string means the text was held and
     * must not be sent; null means the turn may start. Set after construction: the gate
     * needs this manager.
     */
    set_turn_gate(gate: (dir: string, name: string, text: string) => string | null): void {
        this.turn_gate = gate;
    }

    private turn_gate: ((dir: string, name: string, text: string) => string | null) | null = null;

    /**
     * A page of the hosted agent's chat transcript after `since`, or null when the daemon
     * does not host the agent (the route then reads the transcript file).
     */
    transcript(dir: string, name: string, since: number): AgentTranscriptResponse | null {
        const entry = this.hosted.get(key_of(dir, name));
        if (entry === undefined) {
            return null;
        }
        return entry.log.page(since, entry.last_event?.toISOString() ?? null);
    }

    /** The agent's working directory while it runs, else null. */
    cwd(dir: string, name: string): string | null {
        return this.hosted.get(key_of(dir, name))?.cwd ?? null;
    }

    /**
     * Queues text for the agent's next prompt. For an idle or stopped agent this is how a
     * message or a mission-change notice arrives; `prompt` prepends every queued text.
     */
    queue_for_next_prompt(dir: string, name: string, text: string): void {
        assert.ok(text.length > 0, "queued text must not be empty");
        const key = key_of(dir, name);
        const queue = this.pending.get(key) ?? [];
        assert.ok(queue.length < PENDING_MAX, `${PENDING_MAX} texts wait for ${name}`);
        queue.push(text);
        this.pending.set(key, queue);
        this.persist_pending(dir, name);
    }

    /** Drops one queued text, for a note a retry delivered as its own turn. */
    remove_pending(dir: string, name: string, text: string): void {
        const key = key_of(dir, name);
        const queue = (this.pending.get(key) ?? []).filter((item) => item !== text);
        if (queue.length === 0) {
            this.pending.delete(key);
        } else {
            this.pending.set(key, queue);
        }
        this.persist_pending(dir, name);
    }

    /**
     * Sends `text` as the agent's first prompt and answers pi's disposition. A pi that refuses
     * it (not ready yet) keeps the text for the next prompt and answers
     * `queued`, as the lead's paste does; the agent then starts on the operator's first word.
     */
    async first_turn(
        dir: string,
        name: string,
        handle: AgentHandle,
        text: string,
    ): Promise<string> {
        assert.ok(text.trim().length > 0, "a first turn must not be empty");
        try {
            return await handle.prompt(text);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.log(`${dir}/${name}: first turn not delivered (${reason}); queued for the next`);
            this.queue_for_next_prompt(dir, name, text);
            return "queued";
        }
    }

    /**
     * A one-line notice from the daemon to one agent: it starts a turn or enters the running
     * one. A stopped agent, or
     * a failed delivery, queues the text for its next prompt. Answers the disposition, or
     * `queued`.
     */
    async deliver_notice(dir: string, name: string, text: string): Promise<string> {
        assert.ok(text.trim().length > 0, "a notice must not be empty");
        const handle = this.get(dir, name);
        if (handle === null) {
            this.queue_for_next_prompt(dir, name, text);
            return "queued";
        }
        try {
            return await handle.notify(text);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.log(`${dir}/${name}: notice not delivered (${reason}); queued for the next`);
            this.queue_for_next_prompt(dir, name, text);
            return "queued";
        }
    }

    /**
     * A message from the operator with images (a preview comment, s054): it starts a turn or
     * enters the running one. A stopped agent, or a failed delivery, keeps the text for its
     * next prompt (the text names the image's path; the image itself is not kept) and answers
     * `stopped` or `queued`.
     */
    async deliver_message(
        dir: string,
        name: string,
        text: string,
        images: readonly string[],
    ): Promise<string> {
        assert.ok(text.trim().length > 0, "a message must not be empty");
        const handle = this.get(dir, name);
        if (handle === null) {
            this.queue_for_next_prompt(dir, name, text);
            return "stopped";
        }
        try {
            // A running turn takes this text alone; an idle agent takes the queued texts too.
            if (this.is_busy(dir, name)) {
                return await handle.steer(text, images);
            }
            return await handle.prompt(text, images);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.log(`${dir}/${name}: message not delivered (${reason}); queued for the next`);
            this.queue_for_next_prompt(dir, name, text);
            return "queued";
        }
    }

    /** The texts waiting for the agent's next prompt, without taking them. */
    pending_for(dir: string, name: string): string[] {
        return [...(this.pending.get(key_of(dir, name)) ?? [])];
    }

    /**
     * Adds an agent and starts it, or resumes one that `session.yaml` already lists. A session
     * without a brief for the agent gets one first: the request's text, else the default
     * brief. Throws when the agent runs already, the repo has no worktree, or pi fails to
     * start.
     */
    async add(
        summary: SessionSummary,
        request: AddAgentRequest,
        extra: AddAgentExtra = {},
    ): Promise<AgentHandle> {
        const key = key_of(summary.dir, request.name);
        if (this.has(summary.dir, request.name)) {
            throw new Error(`agent ${request.name} is already running in ${summary.dir}`);
        }
        if (this.at_cap) {
            throw new Error(`${this.running_max} agents running; the cap is reached`);
        }
        this.starting.add(key);
        try {
            return await this.spawn_agent(summary, request, extra, key);
        } finally {
            this.starting.delete(key);
        }
    }

    /** The body of `add` once the agent is reserved in `starting`. */
    private async spawn_agent(
        summary: SessionSummary,
        request: AddAgentRequest,
        extra: AddAgentExtra,
        key: string,
    ): Promise<AgentHandle> {
        // The caller's summary may predate an earlier run; the file has the model it used.
        const fresh = read_session(this.home, summary.dir);
        const listed = fresh.ok ? fresh.summary.session.agents?.[request.name] : undefined;
        // A resume that names no repo (the tab's `resume`) runs where the agent ran before,
        // not in the session directory.
        const repo = request.repo ?? listed?.repo;
        const cwd = agent_cwd(summary, repo);
        ensure_brief(summary, request);
        // `default` is the placeholder `record` writes for pi's own choice, not a model id.
        const listed_model = listed?.model === "default" ? undefined : listed?.model;
        // The operator's `settings.yaml` sits between the request and `config.yaml`: the
        // request's model, else the one this agent ran with, else the settings' default
        // (`subagent_model` first for a worker), else the harness's `config.yaml` default.
        // A settings file that does not parse is logged, not fatal here.
        const settings = this.read_settings();
        const unnamed = unnamed_agent_defaults(request.name, settings);
        const model = request.model ?? listed_model ?? unnamed.model;
        this.write_agents_file(summary);
        ensure_session_private_library(
            this.home,
            process.cwd(),
            summary,
            session_spec_or_null(summary),
        );
        const skills = extra.skills ?? listed?.skills;
        // Computed on every spawn, not recorded, so a resume after pi-subagents was
        // installed picks it up.
        const subagent_runs =
            role_of_agent(request.name) === "lead"
                ? subagent_runs_dir(summary, process.env)
                : null;
        const spawned = await this.harness.spawn(summary, {
            name: request.name,
            model,
            cwd,
            ...(skills === undefined ? {} : { skills }),
            ...(subagent_runs === null ? {} : { subagent_runs }),
        });
        const handle = this.with_pending(summary.dir, request.name, spawned);
        const started = process_start_time(handle.pid);
        // The CLI's stray sweep has no agent manager. The record is how it tells an agent
        // from a host-service leftover. A restart overwrites it; exit removes it.
        if (started !== null) {
            write_agent_pid(summary.path, request.name, { pid: handle.pid, started });
        }
        // Every agent runs on `pi --mode rpc`. A record from before that (`tty`, `pi`) is
        // rewritten here: the resume reopened the same transcript by its session id.
        const { model: pi_model, thinking: reported } = spawned.started_with ?? {};
        // A listed thinking level is what this agent ran with. Otherwise the operator's
        // default, sent once at start. An agent that names none and no default: pi decides.
        const thinking = await default_thinking(
            handle,
            listed?.thinking,
            unnamed.thinking,
            reported,
        );
        const spec: AgentSpec = {
            harness: HARNESS,
            model: pi_model ?? model ?? "default",
            ...(thinking === undefined ? {} : { thinking }),
            process: "idle",
            pid: handle.pid,
            ...(started === null ? {} : { started }),
            ...(repo === undefined ? {} : { repo }),
            ...(skills === undefined ? {} : { skills }),
        };
        this.record(summary.dir, request.name, spec);
        const dir = summary.dir;
        const agent = request.name;
        // Seeded before the first event: pi sends none until it gets a prompt.
        const log = new TranscriptLog();
        log.seed(agent_history_tail(summary.path, agent, TRANSCRIPT_EVENTS_MAX));
        const unsubscribe = handle.on_event((event) => {
            const ts = this.now().toISOString();
            // The chat gets the numbered, bounded form; an event it does not fold stays
            // whole and unnumbered, for the daemon's own listeners.
            const chat = log.append(event);
            this.bus.publish({
                type: "agent.event",
                ts,
                session: dir,
                agent,
                ...(chat === null ? { event } : chat),
            });
            const entry = this.hosted.get(key);
            if (entry !== undefined) {
                entry.last_event = this.now();
            }
            const changed = note_silence(
                this.silence_of(dir, agent),
                event,
                this.now().getTime(),
                process.env,
            );
            if (this.note_calls(dir, agent, event) || changed) {
                this.on_activity?.(dir);
            }
            if (event.type === "agent_start") {
                if (entry !== undefined) {
                    entry.busy = true;
                }
                this.record(dir, agent, { process: "running" });
            }
            if (event.type === "agent_settled") {
                if (entry !== undefined) {
                    entry.busy = false;
                }
                this.record(dir, agent, { process: "idle" });
                this.settle_model_calls(dir, agent, event.aborted);
                this.bus.publish({ type: "agent.settled", ts, session: dir, agent });
                this.on_settled?.(dir, agent, event.aborted);
                if (event.aborted) {
                    this.publish_interrupted(dir, agent, log);
                }
            }
        });
        this.hosted.set(key, {
            dir: summary.dir,
            name: request.name,
            cwd,
            handle,
            busy: false,
            last_event: null,
            log,
            unsubscribe,
        });
        this.load_pending(summary.path, summary.dir, request.name);
        // A record the previous daemon left: its schedule goes on from the first failure.
        const refusal = read_refusal(summary.path, request.name);
        if (refusal !== null) {
            this.refusals.set(key, refusal);
        }
        this.bus.publish({
            type: "agent.spawned",
            ts: this.now().toISOString(),
            session: summary.dir,
            agent: request.name,
            pid: handle.pid,
        });
        void handle.exited.then((code) => this.on_exit(key, code));
        return handle;
    }

    /**
     * Pushes a daemon notice (a failed stack job, a changed design doc) to every running
     * agent of `dir`. Returns the names reached; a failed delivery is logged, not thrown.
     */
    async notify_all(dir: string, text: string): Promise<string[]> {
        assert.ok(text.length > 0, "a notice must not be empty");
        const reached: string[] = [];
        for (const entry of this.hosted.values()) {
            if (entry.dir !== dir) {
                continue;
            }
            try {
                await entry.handle.notify(text);
                reached.push(entry.name);
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                this.log(`notify ${entry.name} in ${dir}: ${reason}`);
            }
        }
        return reached.sort();
    }

    /**
     * Stops the agent's process. The transcript stays; `add` resumes it. The exit is recorded
     * as the operator's, for the stop route.
     */
    async stop(
        dir: string,
        name: string,
        by: "operator" | "daemon" = "operator",
    ): Promise<void> {
        const entry = this.hosted.get(key_of(dir, name));
        if (entry === undefined) {
            throw new Error(`agent ${name} is not running in ${dir}`);
        }
        entry.stopped_by = by;
        this.operator_hold(dir, name);
        await entry.handle.stop();
    }

    /**
     * The running agent, or a listed and stopped one resumed on its transcript. For a message
     * the operator sends from a place with no `resume` button (a skill
     * button): the message must not fail because a restart stopped the agent. Throws when
     * the session does not list the agent or pi does not start.
     */
    async ensure_running(dir: string, name: string): Promise<AgentHandle> {
        const running = this.get(dir, name);
        if (running !== null) {
            return running;
        }
        const read = read_session(this.home, dir);
        if (!read.ok) {
            throw new Error(read.error);
        }
        if (read.summary.session.agents?.[name] === undefined) {
            throw new Error(`agent ${name} is not in ${dir}`);
        }
        this.log(`resume ${dir}/${name}: a message arrived while it was stopped`);
        return this.add(read.summary, { name });
    }

    /** Stops every agent, for daemon shutdown. Their exits stay unrecorded; see the flag. */
    async stop_all(): Promise<void> {
        this.shutting_down = true;
        await Promise.all([...this.hosted.values()].map((entry) => entry.handle.stop()));
    }

    /**
     * On daemon start: every agent `session.yaml` lists as `running` or `idle` was hosted by
     * the previous daemon. Its pipes died with that daemon, so the pi behind it is stopped
     * when its identity (pid and start time) is still live, then the agent is resumed on the
     * same transcript, whatever harness the record names. Returns the names resumed, as
     * `dir/name`.
     */
    async adopt_all(): Promise<string[]> {
        const resumed: string[] = [];
        for (const summary of list_sessions(this.home).sessions) {
            for (const [name, spec] of Object.entries(summary.session.agents ?? {})) {
                if (spec.process === "exited") {
                    continue;
                }
                await this.stop_leftover(summary.path, name, spec);
                try {
                    const request: AddAgentRequest = { name };
                    if (spec.repo !== undefined) {
                        request.repo = spec.repo;
                    }
                    await this.add(summary, request);
                    resumed.push(`${summary.dir}/${name}`);
                } catch (error) {
                    const reason = error instanceof Error ? error.message : String(error);
                    this.log(`adopt ${summary.dir}/${name}: resume failed: ${reason}`);
                    this.record(summary.dir, name, { process: "exited" }, true);
                }
            }
        }
        return resumed;
    }

    /**
     * SIGTERM, then SIGKILL, to a pi the previous daemon OF THIS HOME left, when its identity
     * still matches. `session.yaml` alone does not prove that: a copy of the file in another
     * home names the same pid, and a daemon started on such a copy stopped every agent of
     * the real home (2026-12-01). The proof is the pid record the daemon writes beside the
     * agent's transcripts, in this home's session directory.
     */
    private async stop_leftover(session_dir: string, name: string, spec: AgentSpec): Promise<void> {
        if (spec.pid === undefined || spec.started === undefined) {
            return;
        }
        // After a clean stop the process is gone and so is its record: nothing to say.
        const identity = { pid: spec.pid, started: spec.started };
        if (!(await is_spinner_leader(identity))) {
            return;
        }
        const own = read_agent_pid(session_dir, name);
        if (own === null || own.pid !== spec.pid || own.started !== spec.started) {
            this.log(
                `adopt ${name}: session.yaml names pi ${spec.pid}, which is running and ` +
                "which this home did not start; left alone",
            );
            return;
        }
        this.log(`adopt ${name}: pi ${spec.pid} outlived the daemon; stopping it before resume`);
        process.kill(spec.pid, "SIGTERM");
        const deadline = Date.now() + ADOPT_STOP_GRACE_MS;
        while (Date.now() < deadline && process_start_time(spec.pid) === spec.started) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (process_start_time(spec.pid) === spec.started) {
            process.kill(spec.pid, "SIGKILL");
        }
    }

    /** A handle whose `prompt` prepends the queued texts, each under its own heading. */
    private with_pending(dir: string, name: string, handle: AgentHandle): AgentHandle {
        const key = key_of(dir, name);
        // The handle is a class instance; its methods live on the prototype, so each one is
        // forwarded by name rather than spread.
        const answer = handle.answer?.bind(handle);
        // A paused session holds the text and sends nothing. Checked before the pending
        // queue is taken, so a refused prompt does not drop what was already waiting.
        const blocked = (text: string): boolean => this.turn_gate?.(dir, name, text) != null;
        return {
            pid: handle.pid,
            pi_session_id: handle.pi_session_id,
            exited: handle.exited,
            steer: (text, images) =>
                blocked(text) ? Promise.resolve("queued") : handle.steer(text, images),
            abort: () => handle.abort(),
            compact: () => handle.compact(),
            compaction: () => handle.compaction(),
            set_model: (model) => handle.set_model(model),
            set_thinking: (level) => handle.set_thinking(level),
            notify: (text) => (blocked(text) ? Promise.resolve("queued") : handle.notify(text)),
            ...(answer === undefined ? {} : { answer }),
            commands: () => handle.commands(),
            on_event: (listener) => handle.on_event(listener),
            stop: () => handle.stop(),
            prompt: (text: string, images?: readonly string[]) => {
                if (blocked(text)) {
                    return Promise.resolve("queued");
                }
                this.silence_of(dir, name).hold = false;
                const queued = this.pending.get(key) ?? [];
                this.pending.delete(key);
                this.persist_pending(dir, name);
                if (queued.length > 0) {
                    this.on_consumed?.(dir, queued);
                }
                if (queued.length === 0) {
                    return handle.prompt(text, images);
                }
                const joined = `${queued.join("\n\n")}${PENDING_PROMPT_SEPARATOR}${text}`;
                return handle.prompt(joined, images);
            },
        };
    }

    /** One synthetic end per open tool call, so a live client stops drawing it as running. */
    private publish_interrupted(dir: string, name: string, log: TranscriptLog): void {
        const ts = this.now().toISOString();
        for (const chat of log.close_interrupted()) {
            this.bus.publish({
                type: "agent.event",
                ts,
                session: dir,
                agent: name,
                seq: chat.seq,
                event: chat.event,
            });
        }
    }

    private on_exit(key: string, code: number | null): void {
        const entry = this.hosted.get(key);
        if (entry === undefined) {
            return;
        }
        entry.unsubscribe();
        this.publish_interrupted(entry.dir, entry.name, entry.log);
        this.hosted.delete(key);
        this.calls.delete(key);
        remove_agent_pid(join(this.home.sessions, entry.dir), entry.name);
        if (this.shutting_down) {
            // The record's file stays: the next daemon goes on with the schedule.
            this.log(`agent ${entry.name} in ${entry.dir} stopped with the daemon`);
            return;
        }
        this.set_refusal(entry.dir, entry.name, null);
        const at = this.now().toISOString();
        const ended = entry.stopped_by === undefined
            ? { code, at }
            : { code, by: entry.stopped_by, at };
        this.record(entry.dir, entry.name, { process: "exited", ended }, true);
        this.bus.publish({
            type: "agent.exited",
            ts: this.now().toISOString(),
            session: entry.dir,
            agent: entry.name,
            process: "exited",
            code,
        });
        this.log(`agent ${entry.name} in ${entry.dir} exited with ${code ?? "a signal"}`);
    }

    private read_settings(): Settings {
        try {
            return read_settings(this.home).settings;
        } catch (error) {
            this.log(`settings: ${error instanceof Error ? error.message : String(error)}`);
            return SETTINGS_DEFAULT;
        }
    }

    /** Records the model or thinking level pi took through `POST …/model` or `…/thinking`. */
    record_setting(
        dir: string,
        name: string,
        patch: Partial<Pick<AgentSpec, "model" | "thinking">>,
    ): void {
        this.record(dir, name, patch);
    }

    /** Merges `patch` into `session.yaml`'s entry for the agent. A closed session is skipped. */
    private record(dir: string, name: string, patch: Partial<AgentSpec>, drop_pid = false): void {
        const read = read_session(this.home, dir);
        if (!read.ok) {
            return;
        }
        const session = read.summary.session;
        session.agents ??= {};
        const fresh: AgentSpec = {
            harness: HARNESS,
            model: "default",
            process: "idle",
        };
        const current = session.agents[name] ?? fresh;
        const next: AgentSpec = { ...current, ...patch };
        // `ended` tells how the last process ended; a live one, a resume included, has none.
        if (next.process !== "exited") {
            delete next.ended;
        }
        if (drop_pid) {
            delete next.pid;
            delete next.started;
        }
        session.agents[name] = next;
        write_session(read.summary);
    }

    /**
     * Writes the session's `AGENTS.md` from the session as given. An agent's start calls
     * it, and a rename of the project, whose name the addresses carry.
     */
    write_agents_file(summary: SessionSummary): void {
        const hosts = summary.session.stack?.hosts;
        const repo_paths = Object.values(summary.session.repos).map((repo) => repo.path);
        const inherited = inherited_context(summary.path, repo_paths);
        writeFileSync(
            join(summary.path, "AGENTS.md"),
            render_agents_file({
                id: summary.session.id,
                dir: summary.dir,
                path: summary.path,
                ...(hosts === undefined ? {} : { hosts }),
                ...(inherited.length === 0 ? {} : { inherited }),
            }),
        );
    }

    private silence_of(dir: string, name: string): SilenceState {
        const key = key_of(dir, name);
        const found = this.silence.get(key);
        if (found !== undefined) {
            return found;
        }
        const state = empty_silence();
        this.silence.set(key, state);
        return state;
    }

    private async apply_silence(dir: string, name: string, stall: boolean): Promise<void> {
        const state = this.silence_of(dir, name);
        if (state.hold || this.blocks_wake(dir) || !state.busy) {
            return;
        }
        const handle = this.get(dir, name);
        if (handle === null) {
            return;
        }
        if (stall) {
            state.stalled = true;
            state.busy = false;
            if (!state.notified) {
                state.notified = true;
                this.notifier?.(this.title_of(dir), stall_message(name), dir);
            }
            this.on_activity?.(dir);
            try {
                await handle.abort();
            } catch (error) {
                this.log(`stall abort ${dir}/${name}: ${String(error)}`);
            }
            return;
        }
        state.restarts += 1;
        state.restarting = true;
        assert.ok(state.restarts <= MODEL_RESTARTS_PER_TURN_MAX, "restart bound");
        this.record_note(dir, name, restart_line(this.silence_ms));
        try {
            await handle.abort();
            if (state.hold || this.blocks_wake(dir)) {
                state.restarting = false;
                return;
            }
            await handle.prompt(RESTART_PROMPT);
        } catch (error) {
            state.restarting = false;
            this.log(`model restart ${dir}/${name}: ${String(error)}`);
        }
    }

    private record_note(dir: string, name: string, text: string): void {
        const entry = this.hosted.get(key_of(dir, name));
        if (entry === undefined) {
            return;
        }
        const event = { type: "ui_notify" as const, message: text, level: "info" as const };
        const chat = entry.log.append(event);
        this.bus.publish({
            type: "agent.event",
            ts: this.now().toISOString(),
            session: dir,
            agent: name,
            ...(chat === null ? { event } : chat),
        });
    }

    private title_of(dir: string): string {
        const read = read_session(this.home, dir);
        return read.ok ? read.summary.session.title : dir;
    }

    private load_pending(session_path: string, dir: string, name: string): void {
        const key = key_of(dir, name);
        if (this.pending.has(key)) {
            return;
        }
        const texts = read_pending(session_path, name);
        if (texts.length > 0) {
            this.pending.set(key, texts.slice(0, PENDING_MAX));
        }
    }

    private persist_pending(dir: string, name: string): void {
        const read = read_session(this.home, dir);
        if (!read.ok) {
            return;
        }
        write_pending(read.summary.path, name, this.pending.get(key_of(dir, name)) ?? []);
    }
}

/**
 * Writes `agents/<name>/BRIEF.md` when the session has none: the request's text when it
 * carries one, else the default brief. An existing brief is the operator's and stays.
 */
export function ensure_brief(summary: SessionSummary, request: AddAgentRequest): string {
    const path = agent_brief_path(summary.path, request.name);
    if (existsSync(path)) {
        return path;
    }
    const text = request.brief ?? default_brief(summary, request.name, request.repo);
    assert.ok(text.trim().length > 0, "a brief must not be empty");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
    return path;
}

/** The brief the daemon writes for `name` without one, for the route and the UI form. */
export function default_brief(summary: SessionSummary, name: string, repo?: string): string {
    return render_brief({
        name,
        session: summary.session,
        ...(repo === undefined ? {} : { repo }),
        ...(role_of_agent(name) === "lead" ? { kind: "lead" as const } : {}),
    });
}

/** The worktree of `repo` when given, else the session directory. */
export function agent_cwd(summary: SessionSummary, repo: string | undefined): string {
    if (repo === undefined) {
        return summary.path;
    }
    const entry = summary.session.repos[repo];
    if (entry === undefined || entry.worktree === undefined) {
        throw new Error(`session ${summary.session.id} has no worktree for repo "${repo}"`);
    }
    return join(summary.path, entry.worktree);
}

function key_of(dir: string, name: string): string {
    return `${dir}/${name}`;
}

// A turn the fixture plays in time, so the chat can be looked at while one runs:
// `POST /fixture/turn` with a script. The events are pi's, in pi's order: a message of the
// agent streams and ends with its tool calls, each call starts and ends after its time, and
// a message sent into the turn (`…/steer`) is taken in when the calls of the running message
// ended, before the next one. A model call can fail as pi reports it: the failed message, pi's
// wait before its next try, and then the answer or the end of the turn on the error; after
// that end the fixture waits and tries again as the daemon does (`TurnRetries`).
// `server.ts` gives the player its clock and sends its events.
import {
    MODEL_RETRY_PROMPT,
    type AgentActivity,
    type ModelError,
    type ModelErrorEnd,
    type PiAssistantMessage,
    type PiEvent,
    type PiToolCall,
    type PiToolResultMessage,
    type StepState,
} from "@spinner/protocol";

/** The most steps one script holds, and the longest a tool call or a pause lasts. */
export const TURN_STEPS_MAX = 200;
export const TURN_WAIT_MS_MAX = 120_000;
/** A text streams as deltas of this many characters, this far apart. */
const DELTA_CHARS = 24;
export const DELTA_MS = 30;

export interface TurnTool {
    name: string;
    args: { command?: string; path?: string };
    /** How long the call runs. */
    ms: number;
    /** What the call answers: `ok` unless the script names its output. */
    result: string;
    /**
     * How long ago the agent's last event was, as the session view's `since` says it. Any
     * event moves that time (a message queued for the turn, a line of output), so it can
     * be much later than the call's start.
     */
    sinceAgoMs: number;
    /** How long ago the call started (`step_since`); null for a daemon that does not say. */
    stepAgoMs: number | null;
    /** The call does nothing since this long ago (`step`, `idle`); null when not so. */
    idleAgoMs: number | null;
    /** The call sleeps on purpose for this long yet (`step`, `sleeping`); null when not. */
    sleepMs: number | null;
    /** This long into the call the daemon sees it work again and `step` goes; null: never. */
    activeAfterMs: number | null;
}

/** What follows a turn that ended on a failed model call, as the daemon decides it. */
export type TurnAfter =
    /** Nothing starts the turn again. */
    | { kind: "ended"; why: ModelErrorEnd }
    /** The daemon waits and starts the turn again; `steps` is what that try plays. */
    | { kind: "try"; inMs: number; steps: TurnStep[] }
    /** The daemon waits and then stops trying: the two hours passed. */
    | { kind: "give_up"; inMs: number };

/** A model call that fails `fails` times in a row. */
export interface TurnRefusal {
    kind: "refusal";
    /** pi's text for the failure. */
    error: string;
    fails: number;
    /** How many times pi tries a failed call again, as its `auto_retry_start` says. */
    attempts: number;
    /** pi's wait before each of its tries. */
    waitMs: number;
    /** How long ago the first failure is stamped, so a line can say minutes at once. */
    spanMs: number;
    /** Null: the call answers after the failures, and the next step is that answer. */
    after: TurnAfter | null;
}

/** The error a script's refusal has when it names none: a rate limit, as a provider says it. */
const RATE_LIMITED = '429 {"type":"error","error":{"type":"rate_limit_error","message":'
    + '"Too many requests; try again later."},"retry_after_seconds":36}';
/** A refusal fails at most this often, and its tries nest at most this deep. */
const REFUSAL_FAILS_MAX = 20;
const REFUSAL_DEPTH_MAX = 5;
/** How many times pi tries a failed call again when the script does not say. */
const PI_ATTEMPTS = 8;

/** One message of the agent, or a message that Spinner or another agent sends into the turn. */
export type TurnStep =
    | TurnRefusal
    | {
          kind: "message";
          /** The model's wait before the message starts. */
          thinkMs: number;
          /** How long ago the message is stamped: a call of it then began that long ago. */
          agoMs: number;
          thinking: string;
          say: string;
          tools: TurnTool[];
      }
    | { kind: "note"; text: string };

export interface TurnScript {
    /** The operator's message that starts the turn; "" starts it without one. */
    prompt: string;
    /** How long ago the turn began, so a line can show minutes without a wait of minutes. */
    startedAgoMs: number;
    steps: TurnStep[];
}

function waitOf(value: unknown): number | null {
    const ms = value === undefined ? 0 : Number(value);
    return ms >= 0 && ms <= TURN_WAIT_MS_MAX ? ms : null;
}

/** A time ago in ms: 0 when the script names none or names what is not one. */
function agoOf(value: unknown): number {
    const ms = Number(value ?? 0);
    return ms >= 0 ? ms : 0;
}

function toolOf(value: unknown): TurnTool | null {
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const { name, command, path, ms, since_ago_ms, result, ...step } =
        value as Record<string, unknown>;
    const wait = waitOf(ms);
    if (typeof name !== "string" || name === "" || wait === null) {
        return null;
    }
    const args: TurnTool["args"] = {};
    if (typeof command === "string") {
        args.command = command;
    }
    if (typeof path === "string") {
        args.path = path;
    }
    return {
        name, args, ms: wait, sinceAgoMs: agoOf(since_ago_ms),
        result: typeof result === "string" ? result : "ok",
        stepAgoMs: agoOrNull(step["step_ago_ms"]),
        idleAgoMs: agoOrNull(step["idle_ago_ms"]),
        sleepMs: agoOrNull(step["sleep_ms"]),
        activeAfterMs: agoOrNull(step["active_after_ms"]),
    };
}

/** A time in ms the script names, or null when it names none. */
function agoOrNull(value: unknown): number | null {
    return value === undefined ? null : agoOf(value);
}

/** What the daemon's sample says of the call when it starts, or nothing. */
function stepOfTool(tool: TurnTool, now: number): StepState | undefined {
    if (tool.idleAgoMs !== null) {
        return { kind: "idle", since: new Date(now - tool.idleAgoMs).toISOString() };
    }
    if (tool.sleepMs !== null) {
        return { kind: "sleeping", until: new Date(now + tool.sleepMs).toISOString() };
    }
    return undefined;
}

const ENDS: readonly ModelErrorEnd[] = ["not_retried", "stopped", "paused", "gave_up"];

/** `then` of a refusal: `{ why }`, `{ try_in_ms, steps }` or `{ give_up_in_ms }`; else null. */
function afterOf(value: unknown, depth: number): TurnAfter | null {
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const then = value as Record<string, unknown>;
    const why = ENDS.find((end) => end === then["why"]);
    if (why !== undefined) {
        return { kind: "ended", why };
    }
    const giveUpIn = waitOf(then["give_up_in_ms"]);
    if (then["give_up_in_ms"] !== undefined && giveUpIn !== null) {
        return { kind: "give_up", inMs: giveUpIn };
    }
    const inMs = waitOf(then["try_in_ms"]);
    const raw: unknown[] = Array.isArray(then["steps"]) ? then["steps"] : [];
    const steps = raw.map((step) => stepOf(step, depth + 1));
    if (then["try_in_ms"] === undefined || inMs === null || raw.length === 0) {
        return null;
    }
    return steps.includes(null)
        ? null
        : { kind: "try", inMs, steps: steps.filter((step) => step !== null) };
}

function refusalOf(value: unknown, depth: number): TurnRefusal | null {
    if (typeof value !== "object" || value === null || depth > REFUSAL_DEPTH_MAX) {
        return null;
    }
    const refuse = value as Record<string, unknown>;
    const fails = countOf(refuse["fails"], 1);
    const attempts = countOf(refuse["attempts"], PI_ATTEMPTS);
    const waitMs = waitOf(refuse["wait_ms"]);
    const after = refuse["then"] === undefined ? null : afterOf(refuse["then"], depth);
    const understood = refuse["then"] === undefined || after !== null;
    if (fails === null || attempts === null || waitMs === null || !understood) {
        return null;
    }
    return {
        kind: "refusal",
        error: typeof refuse["error"] === "string" ? refuse["error"] : RATE_LIMITED,
        fails,
        attempts,
        waitMs,
        spanMs: agoOf(refuse["span_ms"]),
        after,
    };
}

/** A count from 1 to `REFUSAL_FAILS_MAX` the script names, `absent` for none; else null. */
function countOf(value: unknown, absent: number): number | null {
    const count = value === undefined ? absent : Number(value);
    return Number.isInteger(count) && count >= 1 && count <= REFUSAL_FAILS_MAX ? count : null;
}

function stepOf(value: unknown, depth = 0): TurnStep | null {
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const step = value as Record<string, unknown>;
    if (typeof step["note"] === "string" && step["note"] !== "") {
        return { kind: "note", text: step["note"] };
    }
    if (step["refuse"] !== undefined) {
        return refusalOf(step["refuse"], depth);
    }
    const calls: unknown[] = Array.isArray(step["tools"]) ? step["tools"] : [];
    const tools = calls.map(toolOf);
    const thinkMs = waitOf(step["think_ms"]);
    if (thinkMs === null || tools.includes(null)) {
        return null;
    }
    return {
        kind: "message",
        thinkMs,
        agoMs: agoOf(step["ago_ms"]),
        thinking: typeof step["thinking"] === "string" ? step["thinking"] : "",
        say: typeof step["say"] === "string" ? step["say"] : "",
        tools: tools.filter((tool) => tool !== null),
    };
}

/**
 * The script of a `POST /fixture/turn` body, or the sentence that says what is wrong with it:
 * `{ prompt?, started_ago_ms?, steps: [{ say?, thinking?, think_ms?, ago_ms?, tools?: [{ name,
 * command?, path?, ms?, since_ago_ms?, result?, step_ago_ms?, idle_ago_ms?, sleep_ms?,
 * active_after_ms? }] } | { note } | { refuse: { error?, fails?, attempts?, wait_ms?,
 * span_ms?, then?: { why } | { try_in_ms, steps } | { give_up_in_ms } } }] }`. A refusal with
 * `then` ends the turn, so it is the last step.
 */
export function parseTurnScript(body: Record<string, unknown>): TurnScript | string {
    const raw: unknown[] = Array.isArray(body["steps"]) ? body["steps"] : [];
    if (raw.length === 0 || raw.length > TURN_STEPS_MAX) {
        return `steps is a list of 1 to ${TURN_STEPS_MAX}`;
    }
    const steps = raw.map((step) => stepOf(step));
    const bad = steps.indexOf(null);
    if (bad !== -1) {
        return `step ${bad} is not a message, a note or a refusal, or waits over `
            + `${TURN_WAIT_MS_MAX} ms`;
    }
    const ago = Number(body["started_ago_ms"] ?? 0);
    if (!(ago >= 0)) {
        return "started_ago_ms is 0 or more";
    }
    return {
        prompt: typeof body["prompt"] === "string" ? body["prompt"] : "",
        startedAgoMs: ago,
        steps: steps.filter((step) => step !== null),
    };
}

/** What a played turn needs from the fixture: where its events go, and the time. */
export interface TurnHost {
    emit(event: PiEvent): void;
    /** What the session view says the agent does; null once the turn ended. */
    activity(now: AgentActivity | null): void;
    sleep(ms: number): Promise<void>;
    now(): number;
}

const USAGE = {
    input: 900, output: 120, cacheRead: 0, cacheWrite: 0, totalTokens: 1020,
    cost: { input: 0.004, output: 0.006, cacheRead: 0, cacheWrite: 0, total: 0.01 },
};

/** A failed call used nothing. */
const NO_USAGE = {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** A turn that ended on a failed model call: what the view says of it, and what follows. */
export interface TurnEnd {
    error: string;
    /** ISO time of the first failure. */
    since: string;
    after: TurnAfter;
}

/** The view's row of an agent whose turn ended on a model error, as the daemon sends it. */
function refusedActivity(end: TurnEnd, error: ModelError): AgentActivity {
    return { kind: "refused", since: end.since, model_error: error };
}

/** The script of a try of the daemon's: its one message, then what the try plays. */
function retryScript(steps: TurnStep[]): TurnScript {
    const note: TurnStep = { kind: "note", text: MODEL_RETRY_PROMPT };
    return { prompt: "", startedAgoMs: 0, steps: [note, ...steps] };
}

/** What a try that he starts himself plays when the script planned none: an answer. */
const ANSWERS_AGAIN: TurnStep = {
    kind: "message", thinkMs: 300, agoMs: 0, thinking: "", tools: [],
    say: "The model answers again. Here is what you asked for.",
};

/** What the tries need from the fixture: the view's row of an agent, and a turn played. */
export interface RetryHost {
    activity(dir: string, agent: string, now: AgentActivity | null): void;
    play(dir: string, agent: string, script: TurnScript): void;
}

/**
 * The daemon's own tries of turns that ended on a model error: one timer an agent, which
 * `POST …/model-retry` and the operator's message end.
 */
export class TurnRetries {
    private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly ends = new Map<string, TurnEnd>();
    private readonly host: RetryHost;

    constructor(host: RetryHost) {
        this.host = host;
    }

    /** A turn ended: says so in the view, and waits for the try the script planned. */
    plan(dir: string, agent: string, end: TurnEnd | null, now: number): void {
        if (end === null) {
            return;
        }
        const key = `${dir}/${agent}`;
        this.ends.set(key, end);
        const { after, error } = end;
        if (after.kind === "ended") {
            const ended: ModelError = { state: "ended", error, why: after.why };
            this.host.activity(dir, agent, refusedActivity(end, ended));
            return;
        }
        const at = new Date(now + after.inMs).toISOString();
        this.host.activity(dir, agent, refusedActivity(end, { state: "scheduled", error, at }));
        this.waiting.set(key, setTimeout(() => this.due(dir, agent, end), after.inMs));
    }

    private due(dir: string, agent: string, end: TurnEnd): void {
        this.waiting.delete(`${dir}/${agent}`);
        if (end.after.kind === "try") {
            this.ends.delete(`${dir}/${agent}`);
            this.host.play(dir, agent, retryScript(end.after.steps));
        } else {
            const gaveUp: ModelError = { state: "ended", error: end.error, why: "gave_up" };
            this.host.activity(dir, agent, refusedActivity(end, gaveUp));
        }
    }

    /** `try again`: the planned try now, or an answer when none was planned. */
    now(dir: string, agent: string): void {
        const end = this.ends.get(`${dir}/${agent}`);
        this.clear(dir, agent);
        const steps = end?.after.kind === "try" ? end.after.steps : [ANSWERS_AGAIN];
        this.host.play(dir, agent, retryScript(steps));
    }

    /** `stop trying`: the view says that Spinner stopped, and nothing starts by itself. */
    stop(dir: string, agent: string): void {
        const key = `${dir}/${agent}`;
        const end = this.ends.get(key);
        clearTimeout(this.waiting.get(key));
        this.waiting.delete(key);
        if (end !== undefined) {
            const stopped: ModelError = { state: "ended", error: end.error, why: "stopped" };
            this.host.activity(dir, agent, refusedActivity(end, stopped));
        }
    }

    /** His message is the next turn: the wait and the view's row go. */
    clear(dir: string, agent: string): void {
        const key = `${dir}/${agent}`;
        clearTimeout(this.waiting.get(key));
        this.waiting.delete(key);
        if (this.ends.delete(key)) {
            this.host.activity(dir, agent, null);
        }
    }
}

/** What the daemon's activity names a call by: its command or its path, else its name. */
function summaryOf(tool: TurnTool): string {
    return tool.args.command ?? tool.args.path ?? tool.name;
}

/** Thrown inside a played turn when the operator's Stop ends it. */
class TurnStopped extends Error {}

export class PlayedTurn {
    private readonly host: TurnHost;
    /** The start of each tool call's id: one fixture plays many turns into one transcript. */
    private readonly id: string;
    private calls = 0;
    private steers: string[] = [];
    private stopped = false;
    /** Ends the wait the turn is in, when he stops it. */
    private wake: () => void = () => undefined;

    constructor(host: TurnHost, id: string) {
        this.host = host;
        this.id = id;
    }

    /**
     * His Stop: the turn ends where it is, as pi's abort ends one. The running tool call
     * gets no result, so the chat reads it as interrupted.
     */
    stop(): void {
        this.stopped = true;
        this.wake();
    }

    /** Waits as the script says; a Stop ends the wait and the turn. */
    private async wait(ms: number): Promise<void> {
        const halted = new Promise<void>((resolve) => {
            this.wake = resolve;
        });
        await Promise.race([this.host.sleep(ms), halted]);
        if (this.stopped) {
            throw new TurnStopped();
        }
    }

    /** A message sent into the turn: pi keeps it until the running tool calls end. */
    steer(text: string): void {
        this.steers.push(text);
    }

    /** Plays the turn. Answers how it ended when that was a failed model call, else null. */
    async play(script: TurnScript): Promise<TurnEnd | null> {
        const { host } = this;
        host.emit({ type: "agent_start" });
        this.thinks();
        if (script.prompt !== "") {
            this.user(script.prompt, host.now() - script.startedAgoMs);
        }
        try {
            return await this.steps(script);
        } catch (error) {
            if (!(error instanceof TurnStopped)) {
                throw error;
            }
            host.emit({ type: "agent_settled", aborted: true });
            host.activity(null);
            return null;
        }
    }

    private async steps(script: TurnScript): Promise<TurnEnd | null> {
        const { host } = this;
        let end: TurnEnd | null = null;
        for (const step of script.steps) {
            if (step.kind === "note") {
                this.user(step.text, host.now());
                continue;
            }
            if (step.kind === "refusal") {
                end = await this.refusal(step);
                if (end !== null) {
                    break;
                }
                continue;
            }
            await this.message(step);
            for (const text of this.steers.splice(0)) {
                this.user(text, host.now());
            }
        }
        host.emit({ type: "agent_settled", aborted: false });
        if (end === null) {
            // After a failed call the view's row is the tries' to say (`TurnRetries`).
            host.activity(null);
        }
        return end;
    }

    /**
     * A model call that fails as pi reports it: each failure is a message with no content
     * and pi's error, then `auto_retry_start` and pi's wait, which the view's activity
     * says, then a new low-level run. The turn ends on the last failure when the step says
     * what follows it; else the next step is the answer.
     */
    private async refusal(step: TurnRefusal): Promise<TurnEnd | null> {
        const { host } = this;
        const began = host.now() - step.spanMs;
        const apart = step.fails > 1 ? step.spanMs / (step.fails - 1) : 0;
        const backdated = step.spanMs > 0;
        for (let failed = 1; failed <= step.fails; failed += 1) {
            const message: PiAssistantMessage = {
                role: "assistant", content: [],
                api: "fixture", provider: "fixture", model: "fixture", usage: NO_USAGE,
                stopReason: "error", errorMessage: step.error,
                timestamp: backdated ? began + apart * (failed - 1) : host.now(),
            };
            host.emit({ type: "message_start", message });
            host.emit({ type: "message_end", message });
            if (failed === step.fails && step.after !== null) {
                break;
            }
            host.emit({
                type: "auto_retry_start", attempt: failed, maxAttempts: step.attempts,
                delayMs: step.waitMs, errorMessage: step.error,
            });
            host.activity({
                kind: "model", since: new Date(host.now()).toISOString(),
                model_error: {
                    state: "retrying", error: step.error, attempt: failed,
                    attempts: step.attempts, at: new Date(host.now() + step.waitMs).toISOString(),
                },
            });
            await this.wait(step.waitMs);
            host.emit({ type: "agent_start" });
            this.thinks();
        }
        if (step.after === null) {
            return null;
        }
        return { error: step.error, since: new Date(began).toISOString(), after: step.after };
    }

    private thinks(): void {
        this.host.activity({ kind: "model", since: new Date(this.host.now()).toISOString() });
    }

    private user(text: string, timestamp: number): void {
        const message = { role: "user" as const, content: text, timestamp };
        this.host.emit({ type: "message_start", message });
        this.host.emit({ type: "message_end", message });
    }

    private async message(step: Extract<TurnStep, { kind: "message" }>): Promise<void> {
        const { host } = this;
        await this.wait(step.thinkMs);
        const calls: PiToolCall[] = step.tools.map((tool) => {
            this.calls += 1;
            return {
                type: "toolCall", id: `${this.id}-${this.calls}`, name: tool.name,
                arguments: tool.args,
            };
        });
        const content: PiAssistantMessage["content"] = [];
        if (step.thinking !== "") {
            content.push({ type: "thinking", thinking: step.thinking });
        }
        if (step.say !== "") {
            content.push({ type: "text", text: step.say });
        }
        content.push(...calls);
        const message: PiAssistantMessage = {
            role: "assistant", content,
            api: "fixture", provider: "fixture", model: "fixture", usage: USAGE,
            stopReason: calls.length > 0 ? "toolUse" : "stop",
            timestamp: host.now() - step.agoMs,
        };
        host.emit({ type: "message_start", message: { ...message, content: [] } });
        if (step.thinking !== "") {
            host.emit({
                type: "message_update", usage: USAGE,
                assistantMessageEvent: {
                    type: "thinking_delta", contentIndex: 0, delta: step.thinking,
                },
            });
        }
        for (let at = 0; at < step.say.length; at += DELTA_CHARS) {
            await this.wait(DELTA_MS);
            host.emit({
                type: "message_update", usage: USAGE,
                assistantMessageEvent: {
                    type: "text_delta", contentIndex: 0,
                    delta: step.say.slice(at, at + DELTA_CHARS),
                },
            });
        }
        host.emit({ type: "message_end", message });
        for (const [index, tool] of step.tools.entries()) {
            const id = calls[index]?.id ?? "";
            await this.call(id, tool);
        }
        this.thinks();
    }

    private async call(id: string, tool: TurnTool): Promise<void> {
        const { host } = this;
        const began = host.now();
        const doing: AgentActivity = {
            kind: "tool", since: new Date(began - tool.sinceAgoMs).toISOString(),
            tool: tool.name, summary: summaryOf(tool),
        };
        if (tool.stepAgoMs !== null) {
            doing.step_since = new Date(began - tool.stepAgoMs).toISOString();
        }
        const step = stepOfTool(tool, began);
        host.activity(step === undefined ? doing : { ...doing, step });
        host.emit({
            type: "tool_execution_start", toolCallId: id, toolName: tool.name, args: tool.args,
        });
        const quiet = Math.min(tool.activeAfterMs ?? tool.ms, tool.ms);
        await this.wait(quiet);
        if (quiet < tool.ms) {
            host.activity({ ...doing, since: new Date(host.now()).toISOString() });
            await this.wait(tool.ms - quiet);
        }
        host.emit({
            type: "tool_execution_end", toolCallId: id, toolName: tool.name,
            result: tool.result, isError: false,
        });
        const result: PiToolResultMessage = {
            role: "toolResult", toolCallId: id, toolName: tool.name,
            content: [{ type: "text", text: tool.result }], isError: false,
            timestamp: host.now(),
        };
        host.emit({ type: "message_end", message: result });
    }
}

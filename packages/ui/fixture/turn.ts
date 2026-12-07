// A turn the fixture plays in time, so the chat can be looked at while one runs:
// `POST /fixture/turn` with a script. The events are pi's, in pi's order: a message of the
// agent streams and ends with its tool calls, each call starts and ends after its time, and
// a message sent into the turn (`…/steer`) is taken in when the calls of the running message
// ended, before the next one. `server.ts` gives the player its clock and sends its events.
import type {
    AgentActivity,
    PiAssistantMessage,
    PiEvent,
    PiToolCall,
    PiToolResultMessage,
    StepState,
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

/** One message of the agent, or a message that Spinner or another agent sends into the turn. */
export type TurnStep =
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

function stepOf(value: unknown): TurnStep | null {
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const step = value as Record<string, unknown>;
    if (typeof step["note"] === "string" && step["note"] !== "") {
        return { kind: "note", text: step["note"] };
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
 * active_after_ms? }] } | { note }] }`.
 */
export function parseTurnScript(body: Record<string, unknown>): TurnScript | string {
    const raw: unknown[] = Array.isArray(body["steps"]) ? body["steps"] : [];
    if (raw.length === 0 || raw.length > TURN_STEPS_MAX) {
        return `steps is a list of 1 to ${TURN_STEPS_MAX}`;
    }
    const steps = raw.map(stepOf);
    const bad = steps.indexOf(null);
    if (bad !== -1) {
        return `step ${bad} is not a message or a note, or waits over ${TURN_WAIT_MS_MAX} ms`;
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

/** What the daemon's activity names a call by: its command or its path, else its name. */
function summaryOf(tool: TurnTool): string {
    return tool.args.command ?? tool.args.path ?? tool.name;
}

export class PlayedTurn {
    private readonly host: TurnHost;
    /** The start of each tool call's id: one fixture plays many turns into one transcript. */
    private readonly id: string;
    private calls = 0;
    private steers: string[] = [];

    constructor(host: TurnHost, id: string) {
        this.host = host;
        this.id = id;
    }

    /** A message sent into the turn: pi keeps it until the running tool calls end. */
    steer(text: string): void {
        this.steers.push(text);
    }

    async play(script: TurnScript): Promise<void> {
        const { host } = this;
        host.emit({ type: "agent_start" });
        this.thinks();
        if (script.prompt !== "") {
            this.user(script.prompt, host.now() - script.startedAgoMs);
        }
        for (const step of script.steps) {
            if (step.kind === "note") {
                this.user(step.text, host.now());
                continue;
            }
            await this.message(step);
            for (const text of this.steers.splice(0)) {
                this.user(text, host.now());
            }
        }
        host.emit({ type: "agent_settled", aborted: false });
        host.activity(null);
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
        await host.sleep(step.thinkMs);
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
            await host.sleep(DELTA_MS);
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
        await host.sleep(quiet);
        if (quiet < tool.ms) {
            host.activity({ ...doing, since: new Date(host.now()).toISOString() });
            await host.sleep(tool.ms - quiet);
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

// A model call that sends nothing. pi's `httpIdleTimeoutMs` (set to
// `PI_HTTP_IDLE_TIMEOUT_MS` at spawn) bounds a live silent stream and then retries. It does
// not cover a laptop that slept: on wake the socket is dead and nothing errors for up to
// two hours. This watch is that second line. A running tool is not a hang.
import assert from "node:assert/strict";
import type { AgentActivity, PiEvent } from "@spinner/protocol";
import { ACTIVITY_SUMMARY_MAX, redact, SPINNER_TEXT_PREFIX } from "@spinner/protocol";

/** No event from pi, and no tool running, for this long: the model call is hung. */
export const MODEL_SILENCE_MS = 5 * 60_000;

/** Restarts of one turn after a hang. The next silence marks the agent stalled. */
export const MODEL_RESTARTS_PER_TURN_MAX = 2;

/** A timer tick this late means the machine slept. Do not wait another silence bound. */
export const CLOCK_JUMP_MS = 60_000;

/** How often the daemon looks. A hang is noticed within one tick of the bound. */
export const WATCH_TICK_MS = 10_000;

/** The prompt that continues the same turn after an abort. */
export const RESTART_PROMPT =
    `${SPINNER_TEXT_PREFIX}the model call stalled and was restarted; continue where you stopped.`;

/** One quiet line in the chat for a restart. */
export function restart_line(silence_ms: number): string {
    const minutes = Math.max(1, Math.round(silence_ms / 60_000));
    return `model call stalled ${minutes} min; restarted`;
}

export function stall_message(agent: string): string {
    return `${agent} stalled: the model stopped answering`;
}

/** A tool call that runs. No later event moves `since`; output moves `event_at`. */
export interface OpenTool {
    id: string;
    name: string;
    summary: string;
    /** When pi said the call started. */
    since: number;
    /** When pi last sent an event of this call: its start, or output while it runs. */
    event_at: number;
}

export interface SilenceState {
    busy: boolean;
    tools: OpenTool[];
    dialog: boolean;
    last_at: number | null;
    restarts: number;
    stalled: boolean;
    /** The operator aborted or stopped this agent. Do not restart. */
    hold: boolean;
    /** An abort we started, until the restart prompt's `agent_start`. */
    restarting: boolean;
    notified: boolean;
    asked: boolean;
    last_text: string;
}

export function empty_silence(): SilenceState {
    return {
        busy: false,
        tools: [],
        dialog: false,
        last_at: null,
        restarts: 0,
        stalled: false,
        hold: false,
        restarting: false,
        notified: false,
        asked: false,
        last_text: "",
    };
}

/** What one tick should do for an agent that is waiting on the model. */
export type SilenceDue = "restart" | "stall";

/**
 * True when this agent should be restarted or marked stalled. `jump` is a clock gap: treat
 * a model wait as hung now. A tool, a dialog, a pause, or an operator stop is not a hang.
 */
export function silence_due(
    state: SilenceState,
    now: number,
    silence_ms: number,
    jump: boolean,
    blocked: boolean,
): SilenceDue | null {
    assert.ok(silence_ms > 0, "the silence bound must be positive");
    if (!state.busy || state.hold || state.dialog || state.restarting || blocked) {
        return null;
    }
    if (state.tools.length > 0 || state.stalled || state.last_at === null) {
        return null;
    }
    const silent = jump || now - state.last_at >= silence_ms;
    if (!silent) {
        return null;
    }
    return state.restarts >= MODEL_RESTARTS_PER_TURN_MAX ? "stall" : "restart";
}

/** Fold one pi event into the watch. Returns true when the card's facts changed. */
export function note_silence(
    state: SilenceState,
    event: PiEvent,
    now: number,
    env: NodeJS.ProcessEnv,
): boolean {
    const before = activity_signature(state);
    state.last_at = now;
    switch (event.type) {
        case "agent_start":
            state.busy = true;
            state.restarting = false;
            state.stalled = false;
            state.notified = false;
            state.asked = false;
            state.tools = [];
            break;
        case "agent_settled":
            state.busy = false;
            state.tools = [];
            state.dialog = false;
            if (!state.restarting) {
                state.restarts = 0;
            }
            break;
        case "tool_execution_start":
            state.tools = [
                ...state.tools.filter((tool) => tool.id !== event.toolCallId),
                {
                    id: event.toolCallId,
                    name: event.toolName,
                    summary: tool_summary(event.toolName, event.args, env),
                    since: now,
                    event_at: now,
                },
            ];
            if (event.toolName === "ask_question") {
                state.asked = true;
            }
            break;
        case "tool_execution_update":
            state.tools = state.tools.map((tool) =>
                tool.id === event.toolCallId ? { ...tool, event_at: now } : tool);
            break;
        case "tool_execution_end":
            state.tools = state.tools.filter((tool) => tool.id !== event.toolCallId);
            break;
        case "ui_prompt_start":
            state.dialog = true;
            state.asked = true;
            break;
        case "ui_prompt_end":
            state.dialog = false;
            break;
        case "message_end":
            if (event.message.role === "assistant") {
                state.last_text = assistant_text(event.message.content);
            }
            break;
        default:
            break;
    }
    return activity_signature(state) !== before;
}

/** The view field for an agent in a turn, or stalled. Null when idle and not stalled. */
export function activity_of(state: SilenceState, now: Date): AgentActivity | null {
    if (state.stalled) {
        return { kind: "stalled", since: iso(state.last_at, now) };
    }
    if (!state.busy) {
        return null;
    }
    const since = iso(state.last_at, now);
    const tool = state.tools[0];
    if (tool !== undefined) {
        return {
            kind: "tool",
            since,
            tool: tool.name,
            ...(tool.summary === "" ? {} : { summary: tool.summary }),
            step_since: new Date(tool.since).toISOString(),
        };
    }
    if (state.dialog) {
        return { kind: "waiting", since };
    }
    return { kind: "model", since };
}

function activity_signature(state: SilenceState): string {
    const tool = state.tools[0];
    return [
        state.busy ? "1" : "0",
        state.stalled ? "1" : "0",
        state.dialog ? "1" : "0",
        tool?.name ?? "",
        tool?.summary ?? "",
    ].join("|");
}

function iso(at: number | null, now: Date): string {
    return new Date(at ?? now.getTime()).toISOString();
}

function assistant_text(content: unknown): string {
    if (!Array.isArray(content)) {
        return "";
    }
    const parts: string[] = [];
    for (const part of content) {
        if (typeof part === "object" && part !== null && "type" in part && "text" in part) {
            const row = part as { type: unknown; text: unknown };
            if (row.type === "text" && typeof row.text === "string") {
                parts.push(row.text);
            }
        }
    }
    return parts.join("\n");
}

/** The command or arguments, cut and redacted, for the card. */
export function tool_summary(name: string, args: unknown, env: NodeJS.ProcessEnv): string {
    const raw = subject_of(name, args);
    const clean = redact(raw, env);
    if (clean.length <= ACTIVITY_SUMMARY_MAX) {
        return clean;
    }
    return `${clean.slice(0, ACTIVITY_SUMMARY_MAX - 1)}…`;
}

function subject_of(name: string, args: unknown): string {
    if (typeof args !== "object" || args === null) {
        return typeof args === "string" ? args : name;
    }
    const record = args as Record<string, unknown>;
    const command = record["command"];
    if (typeof command === "string" && command.length > 0) {
        return command;
    }
    for (const key of ["path", "file_path", "text", "pattern"]) {
        const value = record[key];
        if (typeof value === "string" && value.length > 0) {
            return value;
        }
    }
    const json = JSON.stringify(record);
    return json === "{}" ? name : json;
}

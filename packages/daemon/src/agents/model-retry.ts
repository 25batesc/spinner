// A turn that ended because the model call failed, and the daemon's own tries after it.
// On 2026-12-07 a provider answered 429 for longer than pi tried; two turns of the operator
// ended with no answer and the chat said `Idle. Ready for work.` His words: "i asked for
// something and it just worked and then went idle, i asked again and it just worked and
// then went idle". pi tries a failed call again by itself (`PI_RETRIES_MAX` in
// `harness.ts`). When pi has given up, the daemon starts the turn again after a wait, for
// `MODEL_RETRY_SPAN_MS` from the first failure at most. An error pi did not try again (a
// bad request, a refused key) is not tried here either.
//
// The record of one agent is a small file beside its `wakes.json`, so a restart of the
// daemon keeps the schedule. The transcript could not be the record: it does not say that
// the operator stopped the tries, nor that he was told at the two hours.
//
// THIS MODULE STOPS NOTHING. It sends no signal and aborts no turn; it only decides when
// the daemon sends `MODEL_RETRY_PROMPT`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
    AgentActivity,
    ModelError,
    ModelErrorEnd,
    PiAssistantMessage,
    PiEvent,
    PiMessage,
} from "@spinner/protocol";
import { MODEL_ERROR_MAX, MODEL_RETRY_SPAN_MS, redact } from "@spinner/protocol";

/** The wait before each of the daemon's tries, in minutes; the last one repeats. */
export const MODEL_RETRY_WAITS_MINUTES: readonly number[] = [5, 10, 20, 30];

/** The unit of the waits and of the two hours. A proof with the fake pi shortens it. */
export const MODEL_RETRY_MINUTE_MS = 60_000;

const MODEL_RETRY_SPAN_MINUTES = MODEL_RETRY_SPAN_MS / MODEL_RETRY_MINUTE_MS;

/**
 * The turns the daemon starts again after one first failure. The waits allow five inside
 * the two hours (after 5, 15, 35, 65 and 95 minutes at the earliest); this bound holds
 * also when a clock does not.
 */
export const MODEL_TRIES_MAX = 5;

/**
 * The environment variable that sets how long one minute of the schedule lasts, in ms,
 * for a proof that would otherwise take two hours. Read from the daemon's environment and
 * from nowhere else, as `SPINNER_TEST_STEP_MINUTE_MS` is.
 */
export const MODEL_RETRY_MINUTE_ENV = "SPINNER_TEST_RETRY_MINUTE_MS";

/** The schedule's minute from the environment, or undefined when it is unset or no time. */
export function retry_minute_of(env: NodeJS.ProcessEnv): number | undefined {
    const value = Number(env[MODEL_RETRY_MINUTE_ENV] ?? "");
    return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** `the model has refused for 2 h`: the one notification, after the session's title. */
export function gave_up_message(): string {
    return `the model has refused for ${MODEL_RETRY_SPAN_MINUTES / 60} h`;
}

/** The model calls of one agent since its last answer, folded from pi's events. */
export interface ModelCalls {
    /** Calls that failed in a row up to now. A call that answers sets it to 0. */
    failed: number;
    /** When the first of them failed, in ms; null with none. */
    first_at: number | null;
    /** pi's text for the newest failure. */
    error: string;
    /** pi ran its own tries on the failure and they failed too: the error may pass. */
    gave_up: boolean;
    /** pi waits before try `attempt` of `attempts`, which starts at `at` (ms); else null. */
    wait: { attempt: number; attempts: number; at: number } | null;
}

export function empty_calls(): ModelCalls {
    return { failed: 0, first_at: null, error: "", gave_up: false, wait: null };
}

function is_assistant(message: PiMessage): message is PiAssistantMessage {
    return message.role === "assistant" && "stopReason" in message;
}

/** True for the end of a model call that answered: neither an error nor an abort. */
export function model_call_answered(event: PiEvent): boolean {
    if (event.type !== "message_end" || !is_assistant(event.message)) {
        return false;
    }
    return event.message.stopReason !== "error" && event.message.stopReason !== "aborted";
}

type MessageEnd = Extract<PiEvent, { type: "message_end" }>;

/** True for the end of a model call that failed: pi's `stopReason: "error"`. */
function model_call_failed(
    event: PiEvent,
): event is MessageEnd & { message: PiAssistantMessage } {
    return event.type === "message_end" && is_assistant(event.message)
        && event.message.stopReason === "error";
}

/** Folds one pi event into `calls`. Returns true when pi's wait between tries changed. */
export function note_model_call(calls: ModelCalls, event: PiEvent, now: number): boolean {
    const waited = calls.wait !== null;
    if (event.type === "auto_retry_start") {
        calls.wait = {
            attempt: event.attempt,
            attempts: event.maxAttempts,
            at: now + event.delayMs,
        };
        calls.error = event.errorMessage;
        return true;
    }
    if (event.type === "agent_start") {
        calls.wait = null;
    } else if (event.type === "auto_retry_end") {
        calls.wait = null;
        calls.gave_up = !event.success;
    } else if (model_call_answered(event)) {
        Object.assign(calls, empty_calls());
    } else if (model_call_failed(event)) {
        calls.failed += 1;
        calls.first_at ??= now;
        calls.error = event.message.errorMessage ?? "";
    }
    return waited !== (calls.wait !== null);
}

interface RefusalFacts {
    /** pi's text for the newest failure, cut and redacted. */
    error: string;
    /** ISO time of the first failure of the row of failures. */
    first_at: string;
    /** Turns started again since then, by the daemon or by `try again`. */
    tries: number;
    /** The operator was told that the two hours passed. One notification a row. */
    notified: boolean;
}

/**
 * What the daemon holds of an agent whose turn ended on a model error: when it tries next
 * (`next_at`, ISO), or why nothing tries again (`why`).
 */
export type Refusal = RefusalFacts & ({ next_at: string } | { why: ModelErrorEnd });

function error_text(error: string, env: NodeJS.ProcessEnv): string {
    return redact(error, env).slice(0, MODEL_ERROR_MAX);
}

function facts_of(refusal: Refusal): RefusalFacts {
    const { error, first_at, tries, notified } = refusal;
    return { error, first_at, tries, notified };
}

/** `refusal` with nothing left that tries again. */
export function end_tries(refusal: Refusal, why: ModelErrorEnd): Refusal {
    return { ...facts_of(refusal), why };
}

/** The end of the two hours that started with the first failure, in ms. */
function span_end(first_at: string, minute_ms: number): number {
    return Date.parse(first_at) + MODEL_RETRY_SPAN_MINUTES * minute_ms;
}

/** When the try after `tries` tries starts: the wait from `now`, the two hours at most. */
function next_try_at(first_at: string, tries: number, now: number, minute_ms: number): string {
    const waits = MODEL_RETRY_WAITS_MINUTES;
    const wait = waits[Math.min(tries, waits.length - 1)];
    assert.ok(wait !== undefined, "the schedule has a wait");
    return new Date(Math.min(now + wait * minute_ms, span_end(first_at, minute_ms))).toISOString();
}

/**
 * The record after a turn ended on a failed model call. A row of failures the daemon
 * already tries (`held` with `next_at`) goes on from its first failure. One the operator
 * stopped, or that passed the two hours, stays so: only he starts a turn after that.
 * Anything else is a new row: tried again when pi itself tried and gave up, and not when
 * pi found the error not worth a try.
 */
export function after_failure(
    held: Refusal | null,
    calls: ModelCalls,
    now: number,
    minute_ms: number,
    env: NodeJS.ProcessEnv,
): Refusal {
    assert.ok(calls.failed > 0 && calls.first_at !== null, "the turn ended on a failed call");
    const error = error_text(calls.error, env);
    if (held !== null && "why" in held && (held.why === "stopped" || held.why === "gave_up")) {
        return { ...held, error };
    }
    const goes_on = held !== null && "next_at" in held;
    const facts: RefusalFacts = {
        error,
        first_at: goes_on ? held.first_at : new Date(calls.first_at).toISOString(),
        tries: goes_on ? held.tries : 0,
        notified: false,
    };
    if (!calls.gave_up) {
        return { ...facts, why: "not_retried" };
    }
    return { ...facts, next_at: next_try_at(facts.first_at, facts.tries, now, minute_ms) };
}

/**
 * The record at the moment a turn is started again: one more try, and the time of the one
 * after it. A try that fails moves that time; one that never starts leaves it standing.
 * A try at or after the two hours is the last one, whatever the count was.
 */
export function tried(refusal: Refusal, now: number, minute_ms: number): Refusal {
    const last = now >= span_end(refusal.first_at, minute_ms);
    const facts = {
        ...facts_of(refusal),
        tries: last ? MODEL_TRIES_MAX : refusal.tries + 1,
    };
    return { ...facts, next_at: next_try_at(facts.first_at, facts.tries, now, minute_ms) };
}

/**
 * What a tick does for a record that waits: nothing yet, one more try, or the end. The end
 * comes when the tries are used up, not when the two hours are: a machine that slept
 * through them wakes with tries left, and gets one (`tried` makes it the last) before
 * Spinner says it stopped. Awake, the fifth try is at 95 minutes, so the end is at two hours.
 */
export function retry_due(refusal: Refusal, now: number): "wait" | "try" | "give_up" {
    if (!("next_at" in refusal) || now < Date.parse(refusal.next_at)) {
        return "wait";
    }
    return refusal.tries >= MODEL_TRIES_MAX ? "give_up" : "try";
}

/** The view's row for an agent that is not in a turn and whose last one ended so. */
export function refusal_activity(refusal: Refusal): AgentActivity {
    const model_error: ModelError = "next_at" in refusal
        ? { state: "scheduled", error: refusal.error, at: refusal.next_at }
        : { state: "ended", error: refusal.error, why: refusal.why };
    return { kind: "refused", since: refusal.first_at, model_error };
}

/** The view's field while pi waits between its own tries; null when it does not. */
export function waiting_error(calls: ModelCalls, env: NodeJS.ProcessEnv): ModelError | null {
    if (calls.wait === null) {
        return null;
    }
    return {
        state: "retrying",
        error: error_text(calls.error, env),
        attempt: calls.wait.attempt,
        attempts: calls.wait.attempts,
        at: new Date(calls.wait.at).toISOString(),
    };
}

const ENDS: readonly ModelErrorEnd[] = ["not_retried", "stopped", "paused", "gave_up"];

function is_time(value: unknown): value is string {
    return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function is_refusal(value: unknown): value is Refusal {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    if (!("error" in value) || typeof value.error !== "string") {
        return false;
    }
    if (!("first_at" in value) || !is_time(value.first_at)) {
        return false;
    }
    if (!("tries" in value) || !Number.isInteger(value.tries)) {
        return false;
    }
    if (!("notified" in value) || typeof value.notified !== "boolean") {
        return false;
    }
    if ("next_at" in value) {
        return is_time(value.next_at) && !("why" in value);
    }
    return "why" in value && ENDS.some((why) => why === value.why);
}

function refusal_path(session_path: string, name: string): string {
    return join(session_path, "agents", name, "model-retry.json");
}

/** The agent's record, or null without one or with a file that is not one. */
export function read_refusal(session_path: string, name: string): Refusal | null {
    const path = refusal_path(session_path, name);
    if (!existsSync(path)) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
        return is_refusal(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/** Writes the agent's record, or removes it for null. */
export function write_refusal(session_path: string, name: string, refusal: Refusal | null): void {
    const path = refusal_path(session_path, name);
    if (refusal === null) {
        rmSync(path, { force: true });
        return;
    }
    mkdirSync(join(session_path, "agents", name), { recursive: true });
    writeFileSync(path, `${JSON.stringify(refusal)}\n`);
}

// Raises a `notify` when a session needs the operator and the existing callers do not already
// say so. Pipeline transitions and a landed PR still notify from the poller and `land`.
// This watches the bus for the rest: a question, a `needs_human` that did not change the
// stage, a failed job, and a lead turn that ran longer than the bound. Focus is not known
// here; the desktop app drops a banner for the session it is showing.
import assert from "node:assert/strict";
import type { PiAssistantMessage, PiMessage, SpinnerEvent } from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";
import { LEAD_NAME } from "../agents/lead.js";
import type { Notifier } from "./notify.js";

/** A lead turn shorter than this is quiet. Two minutes: long enough to have left the desk. */
export const LEAD_TURN_NOTIFY_MS = 2 * 60 * 1000;

const MESSAGE_CHARS_MAX = 120;

export interface Notice {
    title: string;
    message: string;
    session: string | null;
}

export interface NoticeState {
    titles: Map<string, string>;
    needs: Map<string, string | null>;
    stages: Map<string, string>;
    seen: Set<string>;
    turn_start: Map<string, number>;
}

export function empty_notice_state(): NoticeState {
    return {
        titles: new Map(),
        needs: new Map(),
        stages: new Map(),
        seen: new Set(),
        turn_start: new Map(),
    };
}

/** One notice for this event, or null. Updates `state` either way. */
export function notice_from(event: SpinnerEvent, state: NoticeState): Notice | null {
    if (event.type === "session.created" || event.type === "session.updated") {
        return notice_needs_human(event.session, event.data, state);
    }
    if (event.type === "job.finished" && !event.ok) {
        return notice_job_failed(event, state);
    }
    if (event.type !== "agent.event") {
        return null;
    }
    const pi = event.event;
    if (pi.type === "ui_prompt_start") {
        const detail = pi.prompt.message;
        const body = detail === undefined ? pi.prompt.title : `${pi.prompt.title}: ${detail}`;
        return {
            title: title_of(state, event.session),
            message: cut(`asks you: ${body}`),
            session: event.session,
        };
    }
    if (event.agent !== LEAD_NAME) {
        return null;
    }
    if (pi.type === "turn_start") {
        const started = Date.parse(event.ts);
        assert.ok(!Number.isNaN(started), "turn_start needs a timestamp");
        state.turn_start.set(event.session, started);
        return null;
    }
    if (pi.type !== "turn_end") {
        return null;
    }
    const started = state.turn_start.get(event.session);
    state.turn_start.delete(event.session);
    if (started === undefined) {
        return null;
    }
    const ended = Date.parse(event.ts);
    assert.ok(!Number.isNaN(ended), "turn_end needs a timestamp");
    if (ended - started < LEAD_TURN_NOTIFY_MS) {
        return null;
    }
    return {
        title: title_of(state, event.session),
        message: cut(`Spinner finished: ${first_line(pi.message)}`),
        session: event.session,
    };
}

export function watch_operator_notices(bus: EventBus, notify: Notifier): () => void {
    const state = empty_notice_state();
    return bus.subscribe((event) => {
        const notice = notice_from(event, state);
        if (notice === null) {
            return;
        }
        void notify(notice.title, notice.message, notice.session).catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : "the banner failed";
            console.error(`operator notice: ${reason}`);
        });
    });
}

function notice_needs_human(
    dir: string,
    data: { summary: { session: { title: string; stage: string; needs_human: string | null } } },
    state: NoticeState,
): Notice | null {
    const session = data.summary.session;
    state.titles.set(dir, session.title);
    const previous_needs = state.needs.get(dir) ?? null;
    const previous_stage = state.stages.get(dir) ?? null;
    const first = !state.seen.has(dir);
    state.seen.add(dir);
    state.needs.set(dir, session.needs_human);
    state.stages.set(dir, session.stage);
    // The first view is the baseline: a daemon start must not banner every open session.
    // A stage change is already a poller banner, which includes the needs-you line.
    if (first || session.needs_human === null || session.needs_human === previous_needs) {
        return null;
    }
    if (previous_stage !== null && previous_stage !== session.stage) {
        return null;
    }
    return {
        title: session.title,
        message: cut(`needs you: ${session.needs_human}`),
        session: dir,
    };
}

function notice_job_failed(
    event: Extract<SpinnerEvent, { type: "job.finished" }>,
    state: NoticeState,
): Notice {
    const error = event.error ?? event.data.error ?? "it failed";
    const line = head_line(error);
    const session = event.session;
    return {
        title: session === null ? "Spinner" : title_of(state, session),
        message: cut(`${event.data.action} failed: ${line}`),
        session,
    };
}

function title_of(state: NoticeState, dir: string): string {
    return state.titles.get(dir) ?? dir;
}

function is_assistant(message: PiMessage): message is PiAssistantMessage {
    return message.role === "assistant" && Array.isArray(message.content);
}

function first_line(message: PiMessage): string {
    if (!is_assistant(message)) {
        return "the lead finished";
    }
    const texts = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    const line = head_line(texts.join("")).trim();
    return line === "" ? "the lead finished" : line;
}

function head_line(text: string): string {
    const at = text.indexOf(String.fromCharCode(10));
    return at === -1 ? text : text.slice(0, at);
}

function cut(text: string): string {
    return text.length <= MESSAGE_CHARS_MAX ? text : text.slice(0, MESSAGE_CHARS_MAX);
}

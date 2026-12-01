// Goal: a question, a needs-you line, a failed job and a long lead turn each become one
// notice, and a daemon start does not banner the sessions it already has. Method: the pure
// function over bus-shaped events, then one daemon whose bus publish is what a client sees.
import { describe, expect, it } from "vitest";
import type { Job, PiAssistantMessage, SpinnerEvent } from "@spinner/protocol";
import { LEAD_TURN_NOTIFY_MS, empty_notice_state, notice_from } from "./operator-notices.js";

function view(dir: string, title: string, needs: string | null, stage = "building"): SpinnerEvent {
    return {
        type: "session.updated",
        ts: "2026-11-30T12:00:00.000Z",
        session: dir,
        data: {
            summary: {
                dir,
                path: `/tmp/${dir}`,
                session: {
                    version: 1,
                    id: "s1",
                    slug: "pay",
                    title,
                    created: "2026-11-30T00:00:00.000Z",
                    stage,
                    needs_human: needs,
                    branch: "s1",
                    repos: {},
                },
            },
            board: null,
            stack: { state: "down", services: {} },
            agents_running: [],
        },
        // SAFETY: the notice reads title, stage and needs_human only; the rest is unused.
    } as SpinnerEvent;
}

function assistant(text: string): PiAssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "openai",
        provider: "openai",
        model: "m",
        usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 0,
    };
}

describe("notice_from", () => {
    it("baselines an existing needs-you and banners only a later one, not a stage change", () => {
        const state = empty_notice_state();
        expect(notice_from(view("s1", "Pay", "land backend#1"), state)).toBeNull();
        expect(notice_from(view("s1", "Pay", "land backend#1"), state)).toBeNull();
        const raised = notice_from(view("s1", "Pay", "approve backend#1"), state);
        expect(raised).toEqual({
            title: "Pay",
            message: "needs you: approve backend#1",
            session: "s1",
        });
        expect(notice_from(view("s1", "Pay", "land backend#2", "approving"), state)).toBeNull();
    });

    it("banners a question, a failed job and a lead turn past the bound", () => {
        const state = empty_notice_state();
        notice_from(view("s1", "Pay", null), state);
        const question: SpinnerEvent = {
            type: "agent.event",
            ts: "2026-11-30T12:00:00.000Z",
            session: "s1",
            agent: "lead",
            event: {
                type: "ui_prompt_start",
                prompt: {
                    id: "q1",
                    kind: "confirm",
                    title: "Delete the stack?",
                    message: "This stops it.",
                },
            },
        };
        expect(notice_from(question, state)?.message).toBe(
            "asks you: Delete the stack?: This stops it.",
        );

        const job: Job = {
            id: "j-1",
            action: "up",
            session: "s1",
            state: "failed",
            started: "2026-11-30T12:00:00.000Z",
            finished: "2026-11-30T12:00:01.000Z",
            log: [],
            error: "port 3000 is taken",
        };
        const failed: SpinnerEvent = {
            type: "job.finished",
            ts: job.finished ?? "",
            session: "s1",
            job: job.id,
            ok: false,
            error: "port 3000 is taken",
            data: job,
        };
        expect(notice_from(failed, state)).toMatchObject({
            title: "Pay",
            message: "up failed: port 3000 is taken",
            session: "s1",
        });

        const start = Date.parse("2026-11-30T12:00:00.000Z");
        notice_from(
            {
                type: "agent.event",
                ts: new Date(start).toISOString(),
                session: "s1",
                agent: "lead",
                event: { type: "turn_start" },
            },
            state,
        );
        const short = notice_from(
            {
                type: "agent.event",
                ts: new Date(start + 1_000).toISOString(),
                session: "s1",
                agent: "lead",
                event: { type: "turn_end", message: assistant("quick"), toolResults: [] },
            },
            state,
        );
        expect(short).toBeNull();
        notice_from(
            {
                type: "agent.event",
                ts: new Date(start).toISOString(),
                session: "s1",
                agent: "lead",
                event: { type: "turn_start" },
            },
            state,
        );
        const long = notice_from(
            {
                type: "agent.event",
                ts: new Date(start + LEAD_TURN_NOTIFY_MS).toISOString(),
                session: "s1",
                agent: "worker",
                event: { type: "turn_end", message: assistant("not the lead"), toolResults: [] },
            },
            state,
        );
        expect(long).toBeNull();
        const finished = notice_from(
            {
                type: "agent.event",
                ts: new Date(start + LEAD_TURN_NOTIFY_MS).toISOString(),
                session: "s1",
                agent: "lead",
                event: {
                    type: "turn_end",
                    message: assistant("Shipped the refund.\nMore."),
                    toolResults: [],
                },
            },
            state,
        );
        expect(finished?.message).toBe("Spinner finished: Shipped the refund.");
        expect(finished?.title).toBe("Pay");
    });
});

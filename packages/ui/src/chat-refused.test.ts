// Goal: a turn that ended because the model call failed says so outside the fold, in one
// reason and true figures; pi's wait between tries and the daemon's wait read the same in
// the chat and in the rows; and whatever ends a turn, the agent's last words show. The
// operator, 2026-12-07: "i asked for something and it just worked and then went idle".
// Method: fold transcripts in pi's shapes (written here, in the form of the failed turns)
// and read the blocks and the sentences.
import { describe, expect, it } from "vitest";
import {
    MODEL_RETRY_PROMPT,
    type AgentActivity,
    type ModelError,
    type PiEvent,
    type PiMessage,
} from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import {
    agentSentence,
    chatBlocks,
    endsRefused,
    refusalReason,
    refusedLine,
    refusedStatus,
    retryWaitSentence,
    workLabel,
    workingLine,
    type ChatBlock,
} from "./chat.ts";
import { cardFace } from "./session-cards.ts";
import { needsHuman, needsOperator } from "./state.ts";
import { foldPage } from "./transcript.ts";

const USAGE = {
    input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const RATE_LIMITED = '429 {"type":"error","error":{"type":"rate_limit_error","message":'
    + '"Too many requests; try again later."},"retry_after_seconds":36}';
const REMARK = "I will check the refund route, then explain.";

const said = (message: PiMessage): PiEvent => ({ type: "message_end", message });

function user(ts: number, text: string): PiEvent {
    return said({ role: "user", content: text, timestamp: ts });
}

/** A message of the agent; with `call`, it asks for one `bash` call of that id. */
function agent(ts: number, text: string, call?: string, name = "bash"): PiEvent {
    const asked = { type: "toolCall" as const, id: call ?? "", name, arguments: { command: "ls" } };
    return said({
        role: "assistant", api: "a", provider: "p", model: "m", usage: USAGE,
        stopReason: call === undefined ? "stop" : "toolUse", timestamp: ts,
        content: [
            ...(text === "" ? [] : [{ type: "text" as const, text }]),
            ...(call === undefined ? [] : [asked]),
        ],
    });
}

function result(ts: number, id: string): PiEvent {
    return said({
        role: "toolResult", toolCallId: id, toolName: "bash", isError: false, timestamp: ts,
        content: [{ type: "text", text: "ok" }],
    });
}

/** A failed model call as pi records it: no content, `stopReason: "error"`, pi's text. */
function failed(ts: number, error = RATE_LIMITED): PiEvent {
    return said({
        role: "assistant", api: "a", provider: "p", model: "m", usage: USAGE, content: [],
        stopReason: "error", errorMessage: error, timestamp: ts,
    });
}

/** The turn of 2026-12-07: his question, one remark with a tool call, four failed calls. */
const REFUSED_TURN = [
    user(0, "why does the refund fail?"),
    agent(2_000, REMARK, "c1"),
    result(52_000, "c1"),
    failed(52_000), failed(54_000), failed(58_000), failed(66_000),
];

/** The blocks in a word each: an answer by its role, and what a text block says. */
function words(blocks: readonly ChatBlock[]): string[] {
    return blocks.map((block) => {
        if (block.kind === "answer") {
            return `${block.role}: ${block.entry.text}`;
        }
        return block.kind === "user" ? `user: ${block.entry.text}` : block.kind;
    });
}

function blocksOf(events: readonly PiEvent[], running = false): ChatBlock[] {
    return chatBlocks(foldPage(events).entries, running);
}

describe("a turn that ended on a failed model call", () => {
    it("says so after its last words, where the chat showed its work and nothing", () => {
        const blocks = blocksOf(REFUSED_TURN);
        expect(words(blocks)).toEqual([
            "user: why does the refund fail?", "work", `remark: ${REMARK}`, "refused",
        ]);
        const work = blocks[1];
        // The line he saw: the failed calls hold no text, so this was the whole turn.
        expect(work?.kind === "work" && workLabel(work)).toBe("Worked for 1m 6s · 1 step");
        const refused = blocks[3];
        expect(refused).toMatchObject({ tries: 4, ms: 14_000, error: RATE_LIMITED });
        expect(refused?.kind === "refused" && refusedLine(refused)).toBe(
            "The model refused 4 times in 14 s: rate limited by the provider. "
                + "Nothing was answered.",
        );
        expect(endsRefused(foldPage(REFUSED_TURN).entries)).toBe(true);
    });

    it("leaves the count and the span out when the transcript has none", () => {
        const once = blocksOf([user(0, "hi"), failed(1_000, "400 bad request: empty text")]);
        const refused = once[1];
        expect(refused).toMatchObject({ kind: "refused", tries: 1, ms: null });
        expect(refused?.kind === "refused" && refusedLine(refused)).toBe(
            "The model refused: 400 bad request: empty text. Nothing was answered.",
        );
        // An error that ends its own sentence, or that is cut, gets no second full stop.
        const cut = blocksOf([user(0, "hi"), failed(1_000, "Request timed out.")])[1];
        expect(cut?.kind === "refused" && refusedLine(cut)).toBe(
            "The model refused: no connection to the provider. Nothing was answered.",
        );
        const long = blocksOf([user(0, "hi"), failed(1_000, `400 ${"x".repeat(200)}`)])[1];
        expect(long?.kind === "refused" && refusedLine(long)).toBe(
            `The model refused: 400 ${"x".repeat(116)}… Nothing was answered.`,
        );
    });

    it("leaves no line when a later try of pi's answered", () => {
        const events = [user(0, "hi"), failed(1_000), failed(3_000), agent(7_000, "Hello.")];
        expect(words(blocksOf(events))).toEqual(["user: hi", "answer: Hello."]);
        expect(endsRefused(foldPage(events).entries)).toBe(false);
    });

    it("has no line while the turn runs: pi may still answer", () => {
        const live = blocksOf(REFUSED_TURN.slice(0, 5), true);
        expect(live.map((block) => block.kind)).toEqual(["user", "work", "answer"]);
        expect(live.at(-1)).toMatchObject({ role: "remark" });
    });

    it("goes on with Spinner's new try: its answer is the answer to his question", () => {
        const tried = [...REFUSED_TURN, user(366_000, MODEL_RETRY_PROMPT), failed(367_000)];
        const blocks = blocksOf(tried);
        expect(words(blocks)).toEqual([
            "user: why does the refund fail?", "work", `remark: ${REMARK}`,
            `user: ${MODEL_RETRY_PROMPT}`, "refused",
        ]);
        expect(blocks.at(-1)).toMatchObject({ tries: 5, ms: 315_000 });
        const answered = blocksOf([...tried, user(667_000, MODEL_RETRY_PROMPT),
            agent(670_000, "The refund fails on a missing reason.")]);
        // The turn has its answer now, so the remark is in the fold as in any answered turn.
        expect(words(answered)).toEqual([
            "user: why does the refund fail?", "work",
            `user: ${MODEL_RETRY_PROMPT}`, `user: ${MODEL_RETRY_PROMPT}`,
            "answer: The refund fails on a missing reason.",
        ]);
    });

    it("says the line once for a turn Spinner started, after its folded block", () => {
        const blocks = blocksOf([user(0, "Spinner: wake w1: CI. The time came."), failed(1_000)]);
        expect(blocks.map((block) => block.kind)).toEqual(["handled", "refused"]);
    });
});

describe("the reason of a failed model call", () => {
    it("is one of three that pass by themselves, else the start of pi's text", () => {
        expect(refusalReason(RATE_LIMITED)).toBe("rate limited by the provider");
        expect(refusalReason('503 {"type":"error","error":{"type":"overloaded_error"}}'))
            .toBe("the provider is overloaded");
        for (const error of [
            "Connection error.: getaddrinfo ENOTFOUND api.example.com",
            "Request timed out.",
            "terminated: read ECONNRESET",
        ]) {
            expect(refusalReason(error)).toBe("no connection to the provider");
        }
        expect(refusalReason("400 the prompt is 512 tokens too long")).toBe(
            "400 the prompt is 512 tokens too long",
        );
        expect(refusalReason("x".repeat(200))).toBe(`${"x".repeat(120)}…`);
        expect(refusalReason(" \n")).toBe("the provider gave no reason");
    });
});

const NOW = Date.parse("2026-12-07T14:20:00");
const at = (ms: number): string => new Date(NOW + ms).toISOString();

function refused(error: ModelError): AgentActivity {
    return { kind: "refused", since: at(-240_000), model_error: error };
}

const SCHEDULED = refused({ state: "scheduled", error: RATE_LIMITED, at: at(300_000) });
const GAVE_UP = refused({ state: "ended", error: RATE_LIMITED, why: "gave_up" });

describe("pi's wait between its tries", () => {
    const waiting: AgentActivity = {
        kind: "model", since: at(-28_000),
        model_error: {
            state: "retrying", error: RATE_LIMITED, attempt: 5, attempts: 8, at: at(32_000),
        },
    };

    it("counts down on the working line, and names the try alone in the rows", () => {
        const sentence = "rate limited by the provider · try 5 of 8 in 32 s";
        expect(retryWaitSentence(waiting, NOW)).toBe(sentence);
        const turn = { began: NOW - 66_000, steps: 1, doing: sentence, stepBegan: null };
        expect(workingLine(turn, NOW)).toBe(`Working 1 min · 1 step · ${sentence}`);
        // A row renews its time once a minute: a figure in seconds there would be wrong.
        for (const stale of [NOW, NOW - 40_000]) {
            expect(agentSentence(waiting, "", stale)).toBe(
                "rate limited by the provider · try 5 of 8",
            );
        }
    });

    it("is not said once the try runs", () => {
        expect(retryWaitSentence({ kind: "model", since: at(0) }, NOW)).toBeNull();
        expect(retryWaitSentence(undefined, NOW)).toBeNull();
    });
});

describe("the daemon's wait and its end, in the status line and the rows", () => {
    it("says when Spinner tries next", () => {
        expect(refusedStatus(SCHEDULED.model_error)).toBe(
            "The turn stopped on a model error. Spinner tries again at 14:25.",
        );
        expect(agentSentence(SCHEDULED, "", NOW)).toBe(
            "the model refused: rate limited by the provider · next try 14:25",
        );
    });

    it("says that Spinner stopped trying, and why", () => {
        const ended = (why: "stopped" | "paused" | "not_retried"): AgentActivity =>
            refused({ state: "ended", error: RATE_LIMITED, why });
        expect(refusedStatus(GAVE_UP.model_error)).toBe(
            "The turn stopped on a model error. Spinner tried for 2 h and has stopped trying.",
        );
        expect(agentSentence(GAVE_UP, "", NOW)).toBe(
            "the model has refused for 2 h · stopped trying",
        );
        expect(refusedStatus(ended("stopped").model_error)).toBe(
            "The turn stopped on a model error. Spinner has stopped trying.",
        );
        expect(agentSentence(ended("paused"), "", NOW)).toBe(
            "the model refused: rate limited by the provider · stopped trying",
        );
        expect(refusedStatus(ended("not_retried").model_error)).toBe(
            "The turn stopped on a model error. This error does not pass by itself, so "
                + "Spinner does not try again.",
        );
        expect(agentSentence(ended("not_retried"), "", NOW)).toBe(
            "the model refused: rate limited by the provider",
        );
        // No fact from the daemon: the transcript alone says that the turn stopped so.
        expect(refusedStatus(undefined)).toBe(
            "The turn stopped on a model error. Spinner does not try again.",
        );
    });

    it("warns in the session row, and needs him only after the two hours", () => {
        const base = session({ id: "s17", slug: "refund", title: "Refund flow", branch: "f" });
        const row = (activity: AgentActivity) => ({
            ...view("s17-refund", base, stackView("s17", "none")), activity: { bot: activity },
        });
        const waiting = row(SCHEDULED);
        expect(cardFace(waiting, new Date(NOW)).activity).toMatchObject({
            text: "the model refused: rate limited by the provider · next try 14:25",
            warn: true, needsYou: false,
        });
        expect(needsOperator(waiting)).toBe(false);
        const over = row(GAVE_UP);
        expect(cardFace(over, new Date(NOW)).activity).toMatchObject({
            text: "the model has refused for 2 h · stopped trying", warn: true, needsYou: true,
        });
        expect(needsHuman(over)).toBe("the model has refused for 2 h");
    });
});

describe("the last words of a turn that ended with no answer", () => {
    it("show after a turn that ended on a tool call, also when he then writes", () => {
        // His Stop: the call has no result, and the agent is in no turn.
        const stopped = [user(0, "run the export"), agent(1_000, "I run the export now.", "c1")];
        expect(words(blocksOf(stopped))).toEqual([
            "user: run the export", "work", "remark: I run the export now.",
        ]);
        const then = blocksOf([...stopped, user(90_000, "never mind"), agent(91_000, "Fine.")]);
        expect(words(then)).toEqual([
            "user: run the export", "work", "remark: I run the export now.",
            "user: never mind", "answer: Fine.",
        ]);
    });

    it("show after a turn that ended on a wake, and are a handled turn's brief", () => {
        const waits = [
            user(0, "tell me when CI is green"),
            agent(1_000, "CI runs. I set a wake for it.", "c1", "wake"),
            result(2_000, "c1"),
            agent(3_000, ""),
        ];
        expect(words(blocksOf(waits))).toEqual([
            "user: tell me when CI is green", "work", "remark: CI runs. I set a wake for it.",
        ]);
        const woken = blocksOf([
            ...waits,
            user(600_000, "Spinner: wake w1: CI. The time came."),
            agent(601_000, "CI still runs. I wait again.", "c2", "wake"),
            result(602_000, "c2"),
            agent(603_000, ""),
        ]);
        expect(woken.at(-1)).toMatchObject({
            kind: "handled", brief: "CI still runs. I wait again.", live: false,
        });
    });

    it("show after a turn that ended on a model error", () => {
        expect(words(blocksOf(REFUSED_TURN))).toContain(`remark: ${REMARK}`);
    });

    it("stand before a message that entered the turn, when the turn said nothing later", () => {
        const steered = [
            user(0, "run the export"),
            agent(1_000, "I run the export now.", "c1"),
            result(2_000, "c1"),
            user(3_000, "and the lint"),
            agent(4_000, "", "c2"),
        ];
        expect(words(blocksOf(steered))).toEqual([
            "user: run the export", "work", "remark: I run the export now.",
            "user: and the lint", "work",
        ]);
    });

    it("leave a turn that ended with an answer as it was", () => {
        const answered = [
            user(0, "run the export"),
            agent(1_000, "I run the export now.", "c1"),
            result(2_000, "c1"),
            user(3_000, "and the lint"),
            agent(4_000, "Lint next.", "c2"),
            result(5_000, "c2"),
            agent(6_000, "Both pass."),
        ];
        expect(words(blocksOf(answered))).toEqual([
            "user: run the export", "work", "user: and the lint", "reply: Lint next.", "work",
            "answer: Both pass.",
        ]);
    });
});

// Goal: a turn the fixture plays reads in the chat as a turn of pi's does, a message sent into
// it included. Method: play a script with a clock that does not wait, fold the events as the
// chat does, and read the blocks at chosen moments.
import type { AgentActivity, PiEvent } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { chatBlocks, workingLine, type ChatBlock } from "../src/chat.ts";
import { emptyTranscript, foldEvent } from "../src/transcript.ts";
import { parseTurnScript, PlayedTurn, type TurnHost, type TurnScript } from "./turn.ts";

/** The blocks in a word each: an answer by its role, the live work group with a star. */
function words(blocks: readonly ChatBlock[]): string[] {
    return blocks.map((block) => {
        if (block.kind === "answer") {
            return block.role;
        }
        return block.kind === "work" && block.live !== null ? "work*" : block.kind;
    });
}

/** A host that does not wait; `onEvent` may act when an event goes out, as a person would. */
function host(onEvent: (event: PiEvent) => void = () => undefined) {
    const events: PiEvent[] = [];
    const doing: (AgentActivity | null)[] = [];
    let clock = 1_000_000;
    const made: TurnHost = {
        emit: (event) => {
            events.push(event);
            onEvent(event);
        },
        activity: (now) => doing.push(now),
        sleep: (ms) => {
            clock += ms;
            return Promise.resolve();
        },
        now: () => clock,
    };
    return { made, events, doing };
}

function script(body: Record<string, unknown>): TurnScript {
    const parsed = parseTurnScript(body);
    if (typeof parsed === "string") {
        throw new Error(parsed);
    }
    return parsed;
}

const STEPS = [
    { say: "I read the route first.", tools: [{ name: "read", path: "src/refunds.ts", ms: 50 }] },
    { say: "Now the tests.", tools: [{ name: "bash", command: "pnpm test", ms: 900 }] },
    { say: "Hello. I am on the tests.", tools: [{ name: "bash", command: "pnpm lint", ms: 50 }] },
    { say: "Done: 14 tests pass." },
];

describe("a turn the fixture plays", () => {
    it("reads as his message, the folded work and the answer when it ended", async () => {
        const { made, events, doing } = host();
        await new PlayedTurn(made, "p1").play(script({ prompt: "add a reason", steps: STEPS }));
        const folded = events.reduce(foldEvent, emptyTranscript);
        expect(folded.running).toBe(false);
        expect(words(chatBlocks(folded.entries, false))).toEqual(["user", "work", "answer"]);
        // The session view named each tool call while it ran, and nothing at the end.
        expect(doing.filter((now) => now?.kind === "tool").map((now) => now?.summary)).toEqual([
            "src/refunds.ts", "pnpm test", "pnpm lint",
        ]);
        expect(doing.at(-1)).toBeNull();
    });

    it("says what the daemon's sample says of a call, and that it works again", async () => {
        const { made, doing } = host();
        const hung = {
            name: "bash", command: "node look.mjs", ms: 900, since_ago_ms: 60_000,
            step_ago_ms: 1_260_000, idle_ago_ms: 960_000, active_after_ms: 300,
        };
        const asleep = { name: "bash", command: "sleep 7200", ms: 50, sleep_ms: 3_600_000 };
        await new PlayedTurn(made, "p1").play(script({
            steps: [{ say: "I look.", tools: [hung, asleep] }, { say: "Done." }],
        }));
        const calls = doing.filter((now) => now?.kind === "tool");
        expect(calls.map((now) => now?.step?.kind)).toEqual(["idle", undefined, "sleeping"]);
        const start = Date.parse(calls[0]?.step_since ?? "");
        expect(Date.parse(calls[0]?.since ?? "") - start).toBe(1_200_000);
        expect(calls[1]?.step_since).toBe(calls[0]?.step_since);
        // A script that names no start is a daemon from before the field.
        expect(calls[2]?.step_since).toBeUndefined();
    });

    it("takes a message sent into it in when the running tool call ended", async () => {
        const seen: string[][] = [];
        const lines: string[] = [];
        let folded = emptyTranscript;
        const turn: { played?: PlayedTurn } = {};
        const { made } = host((event) => {
            folded = foldEvent(folded, event);
            const blocks = chatBlocks(folded.entries, true);
            if (event.type === "tool_execution_start" || event.type === "message_end") {
                seen.push(words(blocks));
            }
            if (event.type !== "tool_execution_start") {
                return;
            }
            const live = blocks.findLast((block) => block.kind === "work");
            if (live?.kind === "work" && live.live !== null) {
                lines.push(workingLine(live.live, made.now()));
            }
            // He writes while `pnpm test` runs.
            if (event.toolName === "bash" && lines.length === 2) {
                turn.played?.steer("hello");
            }
        });
        turn.played = new PlayedTurn(made, "p1");
        const twelve = 12 * 60_000;
        await turn.played.play(script({
            prompt: "add a reason", started_ago_ms: twelve, steps: STEPS,
        }));
        // One clock and one count for the turn; each line names the tool call that runs.
        expect(lines).toEqual([
            "Working 12 min · 1 step · read src/refunds.ts",
            "Working 12 min · 2 steps · bash pnpm test",
            "Working 12 min · 3 steps · bash pnpm lint",
        ]);
        // While it ran: the newest remark under the working line.
        expect(seen).toContainEqual(["user", "work*", "remark"]);
        // His message came in after `pnpm test`; the next text is the reply, work under it.
        expect(seen).toContainEqual(["user", "work", "user", "reply", "work*"]);
        expect(words(chatBlocks(folded.entries, false))).toEqual([
            "user", "work", "user", "reply", "work", "answer",
        ]);
    });

    it("plays a note from another agent into the turn, which gets no reply", async () => {
        const note = "Message from bot (inbox/1-bot-lead.md): #107 staged";
        const { made, events } = host();
        const steps = [STEPS[0], { note }, STEPS[2], STEPS[3]];
        await new PlayedTurn(made, "p1").play(script({ prompt: "go", steps }));
        const blocks = chatBlocks(events.reduce(foldEvent, emptyTranscript).entries, false);
        expect(words(blocks)).toEqual(["user", "work", "user", "work", "answer"]);
    });

    it("answers a tool call with the output its script names, else with ok", async () => {
        const { made, events } = host();
        const tools = [
            { name: "bash", command: "pnpm test", result: "1 passed\n2 passed" },
            { name: "read", path: "a.ts" },
        ];
        await new PlayedTurn(made, "p1").play(script({ steps: [{ tools }, { say: "Done." }] }));
        const folded = events.reduce(foldEvent, emptyTranscript);
        const results = folded.entries.map((entry) => (entry.kind === "tool" ? entry.result : ""));
        expect(results.filter((text) => text !== "")).toEqual(["1 passed\n2 passed", "ok"]);
    });

    it("refuses a script it cannot play, with the reason", () => {
        expect(parseTurnScript({})).toBe("steps is a list of 1 to 200");
        expect(parseTurnScript({ steps: ["x"] })).toContain("step 0 is not a message");
        expect(parseTurnScript({ steps: [{ tools: [{ name: "bash", ms: 1e9 }] }] })).toContain(
            "step 0",
        );
        expect(parseTurnScript({ steps: [{ say: "hi" }], started_ago_ms: -1 })).toBe(
            "started_ago_ms is 0 or more",
        );
    });
});

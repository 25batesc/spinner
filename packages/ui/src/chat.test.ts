// The chat's pure half. Method: fold a history and a live stream that overlap, as a tab that
// reopens sees them, and check each message shows once; then the tool row's summary, the
// window of drawn entries, the keys of the message box and the text with attached images.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentActivity, GoldfishView, PiEvent, PiMessage } from "@spinner/protocol";

import {
    bodyFold,
    boxRows,
    dragsFiles,
    FOLD_CLICK_WAIT_MS,
    foldClickCloses,
    linesNote,
    mergeSubagentBlocks,
    noticeOpens,
    askingParts,
    BRIEF_CHARS_MAX,
    chatBlocks,
    durationText,
    interruptOpenTools,
    isSpinnerNotice,
    restingLine,
    noticeOf,
    operatorAsk,
    splitPendingNotices,
    unconfirmedSent,
    agentSentence,
    idleStepLine,
    idleStepMs,
    sleepingSentence,
    stepBegan,
    turnWithActivity,
    echoEntry,
    sentLine,
    sentState,
    toolWords,
    messageWithFiles,
    modelLabel,
    quietLine,
    quietMs,
    quietText,
    runningCall,
    runningTool,
    stepNote,
    sendsOnKey,
    slashMatches,
    slashQuery,
    toolSummary,
    toolText,
    windowed,
    withDictation,
    workLabel,
    workingLine,
    type ChatBlock,
} from "./chat.ts";
import {
    emptyTranscript,
    foldEvent,
    foldPage,
    type Entry,
} from "./transcript.ts";

const USAGE = {
    input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
};

function user(ts: number, text: string): PiMessage {
    return { role: "user", content: text, timestamp: ts };
}

function assistant(ts: number, text: string, tool?: string): PiMessage {
    const args = { command: "ls" };
    const call = { type: "toolCall" as const, id: tool ?? "", name: "bash", arguments: args };
    return {
        role: "assistant", api: "a", provider: "p", model: "m", usage: USAGE,
        stopReason: tool === undefined ? "stop" : "toolUse", timestamp: ts,
        content: [{ type: "text", text }, ...(tool === undefined ? [] : [call])],
    };
}

function result(ts: number, id: string): PiMessage {
    return {
        role: "toolResult", toolCallId: id, toolName: "bash", isError: false, timestamp: ts,
        content: [{ type: "text", text: "a.txt" }],
    };
}

const end = (message: PiMessage): PiEvent => ({ type: "message_end", message });
const start = (message: PiMessage): PiEvent => ({ type: "message_start", message });

function tool(name: string, args: unknown): Extract<Entry, { kind: "tool" }> {
    return { kind: "tool", id: "t", name, args, state: "ok" };
}

describe("the chat's transcript", () => {
    it("folds a page in one pass: messages, tool calls with their results, the cost", () => {
        const page = foldPage([
            end(user(1, "list the files")),
            end(assistant(2, "Looking.", "call-1")),
            end(result(3, "call-1")),
            end(assistant(4, "One file: a.txt")),
        ]);
        expect(page.entries.map((entry) => entry.kind)).toEqual([
            "user", "assistant", "tool", "assistant",
        ]);
        expect(page.entries[2]).toMatchObject({ id: "call-1", state: "ok", result: "a.txt" });
        expect(page.cost).toBe(0.5);
    });

    it("gives the same entries from a page as from the live events of the same turn", () => {
        const call = { toolCallId: "call-1", toolName: "bash" };
        // Live: every event of the turn, in pi's order.
        const live = [
            start(user(1, "list")), end(user(1, "list")),
            start(assistant(2, "")), end(assistant(2, "Looking.", "call-1")),
            { type: "tool_execution_start", ...call, args: { command: "ls" } },
            { type: "tool_execution_end", ...call, result: "a.txt", isError: false },
            end(result(3, "call-1")),
            start(assistant(4, "")),
        ].reduce((state, event) => foldEvent(state, event as PiEvent), emptyTranscript);
        // The daemon's page of the same turn: finished messages, then the open one.
        const page = foldPage([
            end(user(1, "list")),
            end(assistant(2, "Looking.", "call-1")),
            end(result(3, "call-1")),
            start(assistant(4, "")),
        ]);
        expect(page.entries).toEqual(live.entries);
        expect(page.entries.map((entry) => entry.kind)).toEqual([
            "user", "assistant", "tool", "assistant",
        ]);
        expect(page.entries[2]).toMatchObject({ state: "ok", result: "a.txt" });
        expect(page.entries[3]).toMatchObject({ done: false, ts: 4 });
    });

    it("shows a tool call once, whichever of its events come", () => {
        const call = { toolCallId: "call-1", toolName: "bash", args: { command: "ls" } };
        const asked = end(assistant(2, "Looking.", "call-1"));
        const started: PiEvent = { type: "tool_execution_start", ...call };
        const tools = (events: PiEvent[]) =>
            events.reduce(foldEvent, emptyTranscript).entries.filter((e) => e.kind === "tool");
        // The message alone (a page), the message then the start (live), the start alone.
        expect(tools([asked])).toHaveLength(1);
        expect(tools([start(assistant(2, "")), asked, started])).toHaveLength(1);
        expect(tools([asked, started, end(result(3, "call-1"))])).toMatchObject([
            { id: "call-1", state: "ok" },
        ]);
        expect(tools([started])).toHaveLength(1);
    });

    it("marks an answer that ended in an error, and counts a message's images", () => {
        const failed = { ...assistant(2, ""), stopReason: "error", errorMessage: "overloaded" };
        const image = { type: "image", data: "", mimeType: "image/png" };
        const content = [{ type: "text", text: "see" }, image];
        const with_image = { role: "user", timestamp: 1, content };
        const history = foldPage([end(with_image as PiMessage), end(failed as PiMessage)]);
        expect(history.entries[0]).toMatchObject({ text: "see", images: 1 });
        expect(history.entries[1]).toMatchObject({ error: "overloaded" });
    });
});

describe("the chat's rows and box", () => {
    it("says what a tool call acts on in one line", () => {
        const bash = tool("bash", { command: "pnpm test\n  --run" });
        expect(toolSummary(bash)).toBe("pnpm test --run");
        expect(toolSummary(tool("read", { path: "src/a.ts", limit: 20 }))).toBe("src/a.ts");
        expect(toolSummary(tool("change", { command: "start", title: "Fix it" }))).toBe(
            "start · Fix it",
        );
        expect(toolSummary(tool("mission_plan", { ids: [1, 2] }))).toBe('{"ids":[1,2]}');
        expect(toolSummary(tool("session_list", {}))).toBe("");
        expect(toolSummary(tool("bash", { command: "x".repeat(300) }))).toHaveLength(141);
        expect(toolText({ a: 1 })).toBe('{\n  "a": 1\n}');
        expect(toolText("plain")).toBe("plain");
    });

    it("draws the newest entries and counts the earlier ones", () => {
        const entries = Array.from({ length: 10 }, (_, index) => index);
        expect(windowed(entries, 4)).toEqual({ entries: [6, 7, 8, 9], earlier: 6 });
        expect(windowed(entries, 50)).toEqual({ entries, earlier: 0 });
    });

    it("sends on Enter, not on Shift+Enter, and not inside an input method", () => {
        expect(sendsOnKey({ key: "Enter", shiftKey: false, isComposing: false })).toBe(true);
        expect(sendsOnKey({ key: "Enter", shiftKey: true, isComposing: false })).toBe(false);
        expect(sendsOnKey({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
        expect(sendsOnKey({ key: "a", shiftKey: false, isComposing: false })).toBe(false);
        expect(boxRows("one")).toBe(1);
        expect(boxRows("a\nb\nc")).toBe(3);
        expect(boxRows("x\n".repeat(40))).toBe(12);
    });

    it("adds each attached file's path to the message", () => {
        expect(messageWithFiles(" fix this ", [])).toBe("fix this");
        expect(messageWithFiles("fix this", ["/s/a.png", "/s/b.csv"])).toBe(
            "fix this\n\nAttached file: /s/a.png\nAttached file: /s/b.csv",
        );
        expect(messageWithFiles("", ["/s/a.png"])).toBe("Attached file: /s/a.png");
    });
});

describe("the chat's turns", () => {
    const u = (ts: number, text: string): Entry => ({ kind: "user", text, ts });
    const a = (ts: number, text: string, thinking = ""): Entry => ({
        kind: "assistant", text, thinking, done: true, ts,
    });
    const t = (id: string, state: "ok" | "error" | "running" = "ok"): Entry => ({
        kind: "tool", id, name: "bash", args: { command: `run ${id}` }, state,
    });

    it("folds a turn that Spinner or another agent started to its line and the brief", () => {
        const report = "Message from bot (inbox/1-bot-lead.md): #107 staged\n\nTwelve files.";
        const ping = "MISSION.md changed by bot: Plan (+1).\nPlan:\n  - [x] 107.";
        const long = `Handled. ${"detail ".repeat(100)}`;
        const blocks = chatBlocks(
            [
                u(1000, "is it done"),
                a(2000, "Not yet."),
                // The bot reports while the lead is idle: a turn the operator did not ask for.
                u(3000, report),
                a(4000, "", "Reading the report."),
                t("1"),
                a(5000, "bot staged #107; I checked the diff.\n\nNo action for you."),
                // Spinner pings next, and the lead answers at length.
                u(6000, ping),
                a(7000, long),
                u(8000, "thanks"),
                a(9000, "Welcome."),
            ],
            false,
        );
        expect(blocks.map((block) => block.kind)).toEqual([
            "user", "answer", "handled", "handled", "user", "answer",
        ]);
        expect(blocks[2]).toMatchObject({
            from: "bot",
            line: "#107 staged",
            text: report,
            brief: "bot staged #107; I checked the diff.\nNo action for you.",
            clipped: false,
            steps: 1,
            live: false,
        });
        // The whole turn is inside: its work, then its answer.
        const inside = blocks[2]?.kind === "handled" ? blocks[2].blocks : [];
        expect(inside.map((block) => block.kind)).toEqual(["work", "answer"]);
        const pinged = blocks[3];
        expect(pinged).toMatchObject({ from: "Spinner", steps: 0, clipped: true });
        expect(pinged?.kind === "handled" && pinged.brief).toHaveLength(BRIEF_CHARS_MAX);
    });

    it("keeps the whole brief of a folded turn that needs the operator, and only that one", () => {
        const wake = "Spinner: wake w5: check the download.";
        const commands = "```bash\ncd ~/knit && snapshot.py restore &&\nspinner up s077\n```";
        const needs = `**Needs you:** the tool is ready. ${"Detail. ".repeat(40)}\n\n${commands}`;
        const blocks = chatBlocks([u(1000, wake), t("1"), a(2000, needs)], false);
        expect(blocks[0]).toMatchObject({ kind: "handled", clipped: true, needs: needs.trim() });
        const shown = blocks[0]?.kind === "handled" ? blocks[0].needs : "";
        expect(shown).toContain("spinner up s077");
        const plain = chatBlocks([u(1000, wake), a(2000, "Needs you: run it.")], false)[0];
        expect(plain).toMatchObject({ needs: "Needs you: run it." });
        const quiet = chatBlocks([u(1000, wake), a(2000, "No action: done.")], false)[0];
        expect(quiet).toMatchObject({ needs: "", brief: "No action: done." });
        const later = chatBlocks([u(1000, wake), a(2000, "Done. Needs you: nothing.")], false)[0];
        expect(later).toMatchObject({ needs: "" });
    });

    it("leaves the operator's turn whole when a ping enters it, and marks a live one", () => {
        const ping = "Spinner autopilot: your pull request needs you.";
        // The ping follows a tool call: pi delivered it into the turn the operator started.
        const turn = [
            u(1000, "fix it"), a(2000, "Looking."), t("1"),
            u(3000, ping), t("2"), a(4000, "Fixed."),
        ];
        const steered = chatBlocks(turn, false);
        const kinds = steered.map((block) => block.kind);
        expect(kinds).toEqual(["user", "work", "user", "work", "answer"]);
        expect(steered.at(-1)).toMatchObject({ kind: "answer", entry: { text: "Fixed." } });
        // The operator's words after queued notices are the operator's turn, not a fold.
        const joined = `${ping}\n\n---\n\nis it done`;
        const queued = chatBlocks([u(1000, joined), a(2000, "Yes.")], false);
        expect(queued.map((block) => block.kind)).toEqual(["user", "answer"]);
        // A turn a ping started that still runs: live, with no brief yet.
        const live = chatBlocks([u(1000, ping), a(2000, "On it."), t("1", "running")], true);
        expect(live).toHaveLength(1);
        expect(live[0]).toMatchObject({ kind: "handled", live: true, brief: "", steps: 1 });
        // Before its first event the turn is its working line alone, inside the fold.
        const begun = chatBlocks([u(1000, ping)], true)[0];
        expect(begun).toMatchObject({ kind: "handled", live: true, blocks: [{ kind: "work" }] });
    });

    it("folds a turn's thoughts, remarks and tool calls; the last text is the answer", () => {
        const blocks = chatBlocks(
            [
                u(1000, "fix the test"),
                a(2000, "Let me look.", "The test is flaky."),
                t("1"),
                t("2", "error"),
                a(150_000, "Fixed: the clock was real.", "Done."),
                u(200_000, "thanks"),
                a(208_000, "", "Nothing to do."),
            ],
            false,
        );
        const kinds = blocks.map((block) => block.kind);
        expect(kinds).toEqual(["user", "work", "answer", "user", "work"]);
        const work = blocks[1];
        expect(work).toMatchObject({ steps: 2, failed: 1, seconds: 149, live: null });
        expect(work?.kind === "work" && work.items.map((item) => item.kind)).toEqual([
            "thinking", "remark", "tool", "tool", "thinking",
        ]);
        expect(work?.kind === "work" && workLabel(work)).toBe(
            "Worked for 2m 29s · 2 steps · 1 failed",
        );
        const thought = blocks[4];
        expect(thought?.kind === "work" && workLabel(thought)).toBe("Thought for 8s");
    });

    it("marks an open tool interrupted once the agent is not in a turn", () => {
        const aborted = (
            [
                { type: "agent_start" },
                {
                    type: "tool_execution_start",
                    toolCallId: "t1",
                    toolName: "bash",
                    args: { command: "sleep 5" },
                },
                { type: "agent_settled", aborted: true },
            ] as PiEvent[]
        ).reduce(foldEvent, emptyTranscript);
        expect(aborted.running).toBe(false);
        const blocks = chatBlocks(aborted.entries, false);
        const work = blocks[0];
        expect(work?.kind === "work" && work.items[0]).toMatchObject({
            kind: "tool",
            entry: { state: "interrupted", id: "t1" },
        });
        expect(work?.kind === "work" && work.live).toBeNull();
        expect(work?.kind === "work" && work.interrupted).toBe(1);
        expect(work?.kind === "work" && workLabel(work)).toBe("Worked · 1 step · 1 interrupted");
        // Still in the turn: the same call stays running.
        const live = chatBlocks(aborted.entries, true);
        expect(live[0]?.kind === "work" && live[0].items[0]).toMatchObject({
            entry: { state: "running" },
        });

        const replayed = foldPage([
            {
                type: "message_end",
                message: {
                    role: "assistant",
                    content: [
                        { type: "text", text: "Looking." },
                        {
                            type: "toolCall",
                            id: "t9",
                            name: "bash",
                            arguments: { command: "sleep 5" },
                        },
                    ],
                    api: "test",
                    provider: "test",
                    model: "test",
                    usage: USAGE,
                    stopReason: "aborted",
                    timestamp: 2,
                },
            },
        ]);
        expect(replayed.running).toBe(false);
        const rested = chatBlocks(replayed.entries, false);
        expect(interruptOpenTools(replayed.entries)[1]).toMatchObject({
            kind: "tool",
            state: "interrupted",
            id: "t9",
        });
        expect(rested.some((block) => block.kind === "work" && block.interrupted === 1)).toBe(
            true,
        );
    });

    /** `user`, `work*` (a live group), `answer`, `reply`, `remark`: the blocks in a word each. */
    const words = (blocks: readonly ChatBlock[]): string[] =>
        blocks.map((block) => {
            if (block.kind === "answer") {
                return block.role;
            }
            return block.kind === "work" && block.live !== null ? "work*" : block.kind;
        });
    const textOf = (block: ChatBlock | undefined): string =>
        block?.kind === "answer" ? block.entry.text : "";
    const NOW = 61_000;

    it("shows a running turn's newest remark under its working line, older ones folded", () => {
        const first = [u(1000, "go"), a(2000, "On it."), t("1", "running")];
        const blocks = chatBlocks(first, true);
        expect(words(blocks)).toEqual(["user", "work*", "remark"]);
        expect(textOf(blocks[2])).toBe("On it.");
        const work = blocks[1];
        // The remark that shows under the line is not said again inside the fold.
        expect(work?.kind === "work" && work.items.map((item) => item.kind)).toEqual(["tool"]);
        expect(work?.kind === "work" && work.live).toEqual({
            began: 1000, steps: 1, doing: "bash run 1", stepBegan: null,
        });
        expect(work?.kind === "work" && work.live !== null && workingLine(work.live, NOW)).toBe(
            "Working 1 min · 1 step · bash run 1",
        );
        // A newer remark takes its place; the older one is in the fold with the tool calls.
        const later = chatBlocks(
            [u(1000, "go"), a(2000, "On it."), t("1"), a(3000, "Tests next."), t("2")], true,
        );
        expect(words(later)).toEqual(["user", "work*", "remark"]);
        expect(textOf(later[2])).toBe("Tests next.");
        expect(later[1]?.kind === "work" && later[1].items.map((item) => item.kind)).toEqual([
            "remark", "tool", "tool",
        ]);
        expect(later[1]?.kind === "work" && later[1].live !== null
            && workingLine(later[1].live, NOW)).toBe("Working 1 min · 2 steps · thinking");
        expect(chatBlocks([], false)).toEqual([]);
        // The first tool call's row has the key it had before the older remark joined the
        // fold in front of it, so a row he opened is still open.
        const keys = (block: ChatBlock | undefined): string[] =>
            block?.kind === "work" ? block.items.map((item) => item.key) : [];
        expect(keys(later[1]).slice(1, 2)).toEqual(keys(work));
        expect(new Set(keys(later[1])).size).toBe(3);
    });

    it("keeps the text that turns out to be the answer where it stood as a remark", () => {
        // A text that streams with no tool after it is the answer, also while the turn runs;
        // the working line stays over it until the turn ends.
        const streaming = chatBlocks([u(1000, "go"), t("1"), a(3000, "Almost")], true);
        expect(words(streaming)).toEqual(["user", "work*", "answer"]);
        const ended = chatBlocks([u(1000, "go"), t("1"), a(3000, "Almost done.")], false);
        expect(words(ended)).toEqual(["user", "work", "answer"]);
        // The same keys: the chat keeps both nodes, so nothing moves and nothing is doubled.
        expect(ended.map((block) => block.key)).toEqual(streaming.map((block) => block.key));
        // A tool call after it makes it a remark, under the same key.
        const went_on = chatBlocks([u(1000, "go"), t("1"), a(3000, "Almost"), t("2")], true);
        expect(words(went_on)).toEqual(["user", "work*", "remark"]);
        expect(went_on.map((block) => block.key)).toEqual(streaming.map((block) => block.key));
    });

    it("shows the working line alone until the turn has written or done something", () => {
        expect(words(chatBlocks([u(1000, "go")], true))).toEqual(["user", "work*"]);
        const line = chatBlocks([u(1000, "go")], true)[1];
        expect(line?.kind === "work" && line.live !== null && workingLine(line.live, 9000)).toBe(
            "Working 8 s · thinking",
        );
        // A turn of text alone has no working line over it: none is left when it ends.
        expect(words(chatBlocks([u(1000, "hi"), a(2000, "Hel")], true))).toEqual([
            "user", "answer",
        ]);
        expect(words(chatBlocks([u(1000, "hi"), a(2000, "Hello.")], false))).toEqual([
            "user", "answer",
        ]);
        // Without a timestamp the line has no clock.
        const bare: Entry = { kind: "tool", id: "9", name: "read", args: {}, state: "running" };
        const untimed = chatBlocks([bare], true)[0];
        expect(untimed?.kind === "work" && untimed.live !== null
            && workingLine(untimed.live, NOW)).toBe("Working · 1 step · read");
    });

    it("draws the first text after his mid-turn message as the reply, then the work", () => {
        const turn = [
            u(1000, "fix it"), a(2000, "Looking."), t("1"), t("2"),
            // He writes while the turn runs: pi takes the message in after the tool calls.
            u(60_000, "hello"), a(61_000, "Hello. I am on the tests."), t("3"), t("4"),
        ];
        const live = chatBlocks([...turn, t("5", "running")], true);
        expect(words(live)).toEqual(["user", "work", "user", "reply", "work*"]);
        expect(textOf(live[3])).toBe("Hello. I am on the tests.");
        // One turn, one clock and one count: his message restarts neither.
        expect(live[4]?.kind === "work" && live[4].live).toEqual({
            began: 1000, steps: 5, doing: "bash run 5", stepBegan: null,
        });
        // A later remark shows under the working line; the reply stays under his message.
        const remarked = chatBlocks([...turn, a(90_000, "Two fail."), t("5", "running")], true);
        expect(words(remarked)).toEqual(["user", "work", "user", "reply", "work*", "remark"]);
        // The turn ends: the work folds under the reply and the last text is the answer.
        const ended = chatBlocks([...turn, a(120_000, "Fixed.")], false);
        expect(words(ended)).toEqual(["user", "work", "user", "reply", "work", "answer"]);
        expect(ended[4]?.kind === "work" && workLabel(ended[4])).toBe("Worked for 59s · 2 steps");
        expect(ended[1]?.kind === "work" && workLabel(ended[1])).toBe("Worked for 1s · 2 steps");
        // Work before the reply folds between his message and the reply.
        const late = chatBlocks(
            [u(1000, "go"), t("1"), u(2000, "hello"), a(3000, ""), t("2"), a(4000, "Hi."), t("3")],
            false,
        );
        expect(words(late)).toEqual(["user", "work", "user", "work", "reply", "work"]);
    });

    it("gives two messages in a row one reply, and each of two apart its own", () => {
        const both = chatBlocks(
            [
                u(1000, "go"), t("1"), u(2000, "hello"), u(2500, "are you there"),
                a(3000, "Yes, here."), t("2"), a(4000, "Done."),
            ],
            false,
        );
        expect(words(both)).toEqual(["user", "work", "user", "user", "reply", "work", "answer"]);
        const apart = chatBlocks(
            [
                u(1000, "go"), t("1"), u(2000, "hello"), a(3000, "Hello."), t("2"),
                u(4000, "how long"), a(5000, "Ten minutes."), t("3"), a(6000, "Done."),
            ],
            false,
        );
        expect(words(apart)).toEqual([
            "user", "work", "user", "reply", "work", "user", "reply", "work", "answer",
        ]);
    });

    it("makes the final answer the reply when the agent wrote nothing before it", () => {
        const unanswered = chatBlocks(
            [u(1000, "go"), t("1"), u(2000, "hello"), a(3000, ""), t("2"), a(4000, "Done.")],
            false,
        );
        expect(words(unanswered)).toEqual(["user", "work", "user", "work", "answer"]);
        // His message while its echo waits: the working line stands under it.
        const waiting = chatBlocks([u(1000, "go"), t("1", "running"), u(2000, "hello")], true);
        expect(words(waiting)).toEqual(["user", "work", "user", "work*"]);
        expect(waiting[3]?.kind === "work" && waiting[3].live?.doing).toBe("bash run 1");
    });

    it("draws no reply to a message from Spinner or another agent that entered the turn", () => {
        const ping = "Spinner autopilot: your pull request needs you.";
        const noted = chatBlocks(
            [u(1000, "go"), t("1"), u(2000, ping), a(3000, "Noted."), t("2"), a(4000, "Done.")],
            false,
        );
        expect(words(noted)).toEqual(["user", "work", "user", "work", "answer"]);
        expect(noted[3]?.kind === "work" && noted[3].items.map((item) => item.kind)).toEqual([
            "remark", "tool",
        ]);
        // A ping right after his message entered the turn too: the reply is still his.
        const mixed = chatBlocks(
            [u(1000, "go"), t("1"), u(2000, "hello"), u(2100, ping), a(3000, "Hello."), t("2")],
            false,
        );
        expect(words(mixed)).toEqual(["user", "work", "user", "user", "reply", "work"]);
    });

    it("says a duration in a few characters", () => {
        expect(durationText(8.4)).toBe("8s");
        expect(durationText(149)).toBe("2m 29s");
        expect(durationText(3840)).toBe("1h 4m");
    });

    it("completes a command after a slash, skills without their prefix", () => {
        const commands = [
            { name: "skill:pr-review", kind: "skill", description: "Review a pull request" },
            { name: "skill:principles", kind: "skill", description: "Engineering principles" },
            { name: "plan", kind: "template", description: "Plan a change" },
        ];
        expect(slashQuery("/pr")).toBe("pr");
        expect(slashQuery("/")).toBe("");
        expect(slashQuery("/plan now")).toBeNull();
        expect(slashQuery("see /plan")).toBeNull();
        expect(slashMatches(commands, "pr").map((c) => c.name)).toEqual([
            "skill:pr-review", "skill:principles",
        ]);
        expect(slashMatches(commands, "change").map((c) => c.name)).toEqual(["plan"]);
        expect(slashMatches(commands, "")).toHaveLength(3);
    });

    it("labels the model and joins dictated words to the text", () => {
        expect(modelLabel("anthropic/claude-opus-5-5")).toBe("claude-opus-5-5");
        expect(modelLabel("openrouter/anthropic/claude-fable-5.2")).toBe("claude-fable-5.2");
        expect(modelLabel(undefined)).toBe("model");
        expect(withDictation("", " fix the test ")).toBe("fix the test");
        expect(withDictation("please", "fix it")).toBe("please fix it");
        expect(withDictation("please ", "fix it")).toBe("please fix it");
        expect(withDictation("keep", "  ")).toBe("keep");
    });
});

it("tells Spinner's own messages to an agent from the operator's", () => {
    expect(isSpinnerNotice("MISSION.md changed by unknown: Log (+1).\nRe-read it.")).toBe(true);
    expect(isSpinnerNotice("Spinner autopilot: your pull request needs you.")).toBe(true);
    expect(isSpinnerNotice('Implement the plan "Exports": /p/exports.md')).toBe(true);
    expect(isSpinnerNotice("please fix the MISSION.md changed by me")).toBe(false);
    expect(isSpinnerNotice("fix the test")).toBe(false);
});

it("shows a wake, a restart, a resume and a notes change as Spinner's, old form and new", () => {
    const wake = "Spinner: wake w1: Check the admin Tests re-run. The command exited 0.";
    expect(noticeOf(wake)).toEqual({
        from: "Spinner", line: "wake w1: Check the admin Tests re-run. The command exited 0.",
    });
    // What the daemon sent before 2026-12-01; the operator saw these as his own bubbles.
    const old = [
        "Wake w2: Read admin#1044 checks.. The command exited 0, last lines:\n",
        "The model call stalled and was restarted; continue where you stopped.",
        "The session was paused at its spending limit and has been resumed; continue where "
            + "you stopped.",
        "agents/bot/NOTES.md changed.",
    ];
    for (const text of old) {
        expect(noticeOf(text)?.from, text).toBe("Spinner");
    }
    expect(isSpinnerNotice("Wake me at nine")).toBe(false);
    expect(isSpinnerNotice("The model call is slow today")).toBe(false);
});

it("names who sent a message that is not the operator's, and its one line", () => {
    const report =
        "Message from bot (inbox/154824-bot-lead.md): #107 follow-up: staged\n\nStaged in d2.";
    expect(noticeOf(report)).toEqual({ from: "bot", line: "#107 follow-up: staged" });
    expect(isSpinnerNotice(report)).toBe(true);
    // A worker's report is one muted line, not the operator's bubble; nothing of it is theirs.
    expect(splitPendingNotices(report)).toEqual({ notice: report, operator: null });
    // Queued before the operator's words, it splits from them as Spinner's notices do.
    const queued = `${report}\n\n---\n\nis it done`;
    expect(splitPendingNotices(queued)).toEqual({ notice: report, operator: "is it done" });
    const change = "MISSION.md changed by bot: Plan (+1).\nPlan:\n  - [x] 107.";
    expect(noticeOf(change)).toEqual({
        from: "Spinner",
        line: "MISSION.md changed by bot: Plan (+1).",
    });
    // The chat names Spinner itself, so the line does not say it twice.
    expect(noticeOf("Spinner autopilot: your pull request needs you.")?.line).toBe(
        "autopilot: your pull request needs you.",
    );
    // The operator's own inbox message is theirs, and so is a mention of the words.
    expect(noticeOf("Message from operator (inbox/120000-operator-lead.md): go\n\nnow")).toBeNull();
    expect(noticeOf("what does Message from bot (inbox/x.md): mean?")).toBeNull();
    expect(noticeOf("fix the test")).toBeNull();
});

it("shows no bubble when queued notices were joined to a message Spinner sent", () => {
    // s039: a mission change waited for the idle lead; the autopilot's message then took it
    // along. The part after the separator showed as the operator's bubble.
    const queued = "MISSION.md changed by bot: Roster (own row), Log (+1).\nRoster:\n  | bot |";
    const autopilot = "Spinner autopilot: your pull request needs you.\n\n4 new threads.";
    const joined = `${queued}\n\n---\n\n${autopilot}`;
    expect(splitPendingNotices(joined)).toEqual({ notice: joined, operator: null });
    // The message that started the turn names the row, not the notice that rode along.
    expect(noticeOf(joined)).toEqual({
        from: "Spinner",
        line: "autopilot: your pull request needs you.",
    });
    const report = "Message from bot (inbox/1-bot-lead.md): #112 staged\n\nEight files.";
    const reported = `${queued}\n\n---\n\n${report}`;
    expect(noticeOf(reported)).toEqual({ from: "bot", line: "#112 staged" });
    expect(splitPendingNotices(reported).operator).toBeNull();
    // The whole turn folds, as a turn nobody asked for.
    const entries: Entry[] = [
        { kind: "user", text: joined, ts: 1000 },
        { kind: "assistant", text: "Fixed T1 to T4.", thinking: "", done: true, ts: 2000 },
    ];
    expect(chatBlocks(entries, false)).toMatchObject([
        { kind: "handled", from: "Spinner", line: "autopilot: your pull request needs you." },
    ]);
    // The operator's words after queued notices are still his.
    expect(splitPendingNotices(`${queued}\n\n---\n\nis it done`).operator).toBe("is it done");
    expect(noticeOf(`${queued}\n\n---\n\nis it done`)?.line).toBe(
        "MISSION.md changed by bot: Roster (own row), Log (+1).",
    );
});

it("keeps a sent message until the transcript holds it", () => {
    const sent = [{ text: "roll up the stacks", ts: 10_000 }];
    const user = (text: string, ts: number): Entry => ({ kind: "user", text, ts });
    expect(unconfirmedSent(sent, [])).toEqual(sent);
    // An older user entry with the same words is not this message.
    expect(unconfirmedSent(sent, [user("roll up the stacks", 1_000)])).toEqual(sent);
    // pi's clock may stamp it a little before the box did.
    expect(unconfirmedSent(sent, [user("roll up the stacks", 8_000)])).toEqual([]);
    // Queued notices before it, and an image hint after it, still confirm it.
    const merged = "MISSION.md changed by x: Log (+1).\n\n---\n\nroll up the stacks\n\n[image 1]";
    expect(unconfirmedSent(sent, [user(merged, 12_000)])).toEqual([]);
    expect(unconfirmedSent(sent, [user("something else", 12_000)])).toEqual(sent);
});

it("says under a sent message what became of it, from the daemon's answer", () => {
    const steer = { text: "hello", ts: 10_000, steer: true };
    // The request has not answered.
    expect(sentState(steer)).toBe("sent");
    expect(echoEntry(steer)).toEqual({ kind: "user", text: "hello", ts: 10_000, sent: "sent" });
    // pi keeps it until the running tool calls end.
    expect(sentState({ ...steer, disposition: "queued" })).toBe("delivered");
    // The daemon holds it while pi compacts.
    expect(sentState({ ...steer, disposition: "held" })).toBe("held");
    // A message to an idle agent, and one that started a turn, say nothing.
    expect(sentState({ text: "hi", ts: 1 })).toBeNull();
    expect(sentState({ ...steer, disposition: "started" })).toBeNull();
    expect(echoEntry({ text: "hi", ts: 1, images: 2 })).toEqual({
        kind: "user", text: "hi", ts: 1, images: 2,
    });
    expect(sentLine("sent", "bash pnpm test", 40_000)).toBe("sent");
    expect(sentLine("delivered", "bash pnpm test", 40_000)).toBe(
        "delivered · read after this step: bash pnpm test · running 40 s",
    );
    // A call that has run for long will not end soon: the line says what ends the wait.
    expect(sentLine("delivered", "bash pnpm test", 9 * 60_000)).toBe(
        "delivered · read after this step: bash pnpm test · running 9 min",
    );
    expect(sentLine("delivered", "bash pnpm test", 10 * 60_000)).toBe(
        "delivered · read after this step: bash pnpm test · running 10 min. "
            + "Stop ends the turn and keeps your messages.",
    );
    expect(sentLine("delivered", "bash pnpm test", null)).toBe(
        "delivered · read after this step: bash pnpm test",
    );
    expect(sentLine("delivered", "", 40_000)).toBe("delivered · read after this step: thinking");
    expect(sentLine("held", "", null)).toBe(
        "held while the context is compacted · sent when that ends",
    );
});

it("says how long a tool call has run by the transcript, not by the daemon's restart", () => {
    // One command ran for 21 hours; the daemon had started again 11 minutes before, and
    // the status line said `has written nothing for 11 min`.
    const now = Date.parse("2026-12-06T20:14:00Z");
    const asked = now - (21 * 60 + 14) * 60_000;
    const since = new Date(now - 11 * 60_000).toISOString();
    const command = "cd /Users/x/site && node serve.mjs & node look.mjs";
    // The page the chat gets after the restart: pi's messages, each with its own time.
    const page = foldPage([
        end(user(asked - 60_000, "look at the page")),
        end({
            role: "assistant", api: "a", provider: "p", model: "m", usage: USAGE,
            stopReason: "toolUse", timestamp: asked,
            content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command } }],
        }),
    ]);
    expect(runningCall(page.entries)?.ts).toBe(asked);
    const blocks = chatBlocks(page.entries, true);
    const work = blocks.at(-1);
    const turn = work?.kind === "work" ? work.live : null;
    expect(turn).not.toBeNull();
    if (turn === null) {
        return;
    }
    expect(workingLine(turn, now)).toBe(`Working 21 h 15 min · 1 step · bash ${command}`);
    expect(stepNote(turn, now)).toBe("this step 21 h 14 min");
    // The daemon's figure is the restart's; the line says the call's.
    expect(quietText(quietMs(now, since))).toBe("11 min");
    const ran = now - asked;
    expect(quietLine("Spinner", quietMs(now, since), ran, "still running: cd /Users/x")).toBe(
        "Spinner has written nothing for 21 h 14 min (still running: cd /Users/x). "
            + "Stop to end the turn.",
    );
    expect(quietLine("Spinner", 4 * 60_000, null, "waiting on the model")).toBe(
        "Spinner has written nothing for 4 min (waiting on the model). Stop to end the turn.",
    );
    expect(sentLine("delivered", `bash ${command}`, ran)).toBe(
        `delivered · read after this step: bash ${command} · running 21 h 14 min. `
            + "Stop ends the turn and keeps your messages.",
    );
    // A short call has no time of its own on the working line; from two minutes it has.
    expect(stepNote({ ...turn, stepBegan: now - 119_000 }, now)).toBe("");
    expect(stepNote({ ...turn, stepBegan: now - 120_000 }, now)).toBe("this step 2 min");
    expect(stepNote({ ...turn, stepBegan: null }, now)).toBe("");
    // A call seen live has the time of the message that asks for it.
    const live = [
        start({ ...assistant(5000, ""), content: [] }),
        { type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: {} } as PiEvent,
    ].reduce(foldEvent, emptyTranscript);
    expect(runningCall(live.entries)?.ts).toBe(5000);
});

it("says a step that does nothing and a step that sleeps, with the call's own time", () => {
    const now = Date.parse("2026-12-07T14:00:00Z");
    const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const command = "cd /Users/x/site && node serve.mjs & node look.mjs";
    // His message was queued 11 minutes ago, which moved `since`; the call is 21 hours old.
    const call: AgentActivity = {
        kind: "tool", since: ago(11), tool: "bash", summary: command,
        step_since: ago(21 * 60 + 14),
    };
    const began = now - (21 * 60 + 14) * 60_000;
    // The row, the working line's `this step` and the quiet hint say one figure.
    expect(agentSentence(call, "", now)).toBe(`bash ${command} · 21 h 14 min`);
    expect(stepBegan(call, now - 5)).toBe(began);
    const turn = { began: began - 60_000, steps: 1, doing: `bash ${command}`, stepBegan: 7 };
    expect(stepNote(turnWithActivity(turn, call), now)).toBe("this step 21 h 14 min");
    const quiet = quietLine("Spinner", quietMs(now, call.since), now - began, "still running");
    expect(quiet).toContain("has written nothing for 21 h 14 min");
    // A daemon from before the field: the transcript's time, as before.
    const old: AgentActivity = { kind: "tool", since: ago(11), tool: "bash", summary: command };
    expect(stepBegan(old, 7)).toBe(7);
    expect(agentSentence(old, "", now)).toBe(`bash ${command} · 11 min`);
    expect(turnWithActivity(turn, undefined)).toEqual(turn);

    // Idle under the bound reads as any call; from 15 minutes it is said.
    const young: AgentActivity = { ...call, step: { kind: "idle", since: ago(14) } };
    expect(idleStepMs(young, now)).toBeNull();
    expect(agentSentence(young, "", now)).toBe(`bash ${command} · 21 h 14 min`);
    const idle: AgentActivity = { ...call, step: { kind: "idle", since: ago(16) } };
    expect(idleStepMs(idle, now)).toBe(16 * 60_000);
    expect(agentSentence(idle, "", now)).toBe(`step idle 16 min: bash ${command}`);
    expect(idleStepLine(idle, 16 * 60_000)).toBe(
        `This step has produced nothing and used no CPU for 16 min (bash ${command}). `
            + "Stop ends the turn and keeps your messages.",
    );

    // A plain sleep says when it ends, on his clock, and is never idle.
    const until = new Date(2026, 11, 7, 14, 20).toISOString();
    const asleep: AgentActivity = {
        kind: "tool", since: ago(40), tool: "bash", summary: "sleep 7200", step_since: ago(40),
        step: { kind: "sleeping", until },
    };
    expect(sleepingSentence(asleep)).toBe("sleeping until 14:20 (sleep 7200)");
    expect(agentSentence(asleep, "", now)).toBe("sleeping until 14:20 (sleep 7200)");
    expect(idleStepMs(asleep, now)).toBeNull();
    expect(sleepingSentence(call)).toBeNull();
    const sleeps = turnWithActivity({ ...turn, doing: "bash sleep 7200" }, asleep);
    expect(workingLine(sleeps, now)).toBe(
        "Working 21 h 15 min · 1 step · sleeping until 14:20 (sleep 7200)",
    );
    // While the model thinks there is no call to say anything of.
    expect(turnWithActivity({ ...turn, doing: "" }, asleep).doing).toBe("");
});

it("names a running tool call in the same words on every line", () => {
    const call: Entry = {
        kind: "tool", id: "1", name: "bash", args: { command: "pnpm test" }, state: "running",
    };
    const now = Date.parse("2026-12-06T10:00:30Z");
    const since = "2026-12-06T10:00:00Z";
    // The chat reads the transcript; the rows read the daemon's activity.
    const row = agentSentence({ kind: "tool", since, tool: "bash", summary: "pnpm test" }, "", now);
    expect(row).toBe(runningTool([call]));
    expect(row).toBe("bash pnpm test");
    expect(agentSentence({ kind: "tool", since, tool: "read", summary: "a.ts" }, "", now)).toBe(
        "read a.ts",
    );
    // The daemon's summary of a call without arguments is the tool's name: said once.
    expect(toolWords("mission_log", "mission_log")).toBe("mission_log");
    expect(toolWords("mission_log", "")).toBe("mission_log");
    expect(agentSentence({ kind: "tool", since }, "", now)).toBe("a tool");
    expect(agentSentence({ kind: "model", since }, "", now)).toBe("thinking");
});

it("splits the notices the daemon queued before the operator's words", () => {
    const notices =
        "MISSION.md changed by unknown: Log (+1).\nRe-read it.\n\n" +
        "MISSION.md changed by unknown: Log (+1).\nRe-read it.";
    const merged = `${notices}\n\n---\n\ncan you roll up all the stacks?`;
    expect(splitPendingNotices(merged)).toEqual({
        notice: notices,
        operator: "can you roll up all the stacks?",
    });
    // The operator's own `---` stays theirs: the split is only after a notice.
    const own = "first\n\n---\n\nsecond";
    expect(splitPendingNotices(own)).toEqual({ notice: null, operator: own });
    const alone = "Spinner autopilot: your pull request needs you.";
    expect(splitPendingNotices(alone)).toEqual({ notice: alone, operator: null });
});

it("takes a drag of files anywhere on the chat, and leaves a drag of text alone", () => {
    expect(dragsFiles(["Files"])).toBe(true);
    // A screenshot's drag names its file type too.
    expect(dragsFiles(["Files", "image/png"])).toBe(true);
    expect(dragsFiles(["text/plain", "text/uri-list"])).toBe(false);
    expect(dragsFiles([])).toBe(false);
});

it("says how long a working agent has been quiet and which tool call still runs", () => {
    const now = Date.parse("2026-11-13T14:35:00Z");
    expect(quietMs(now, "2026-11-13T12:21:00Z")).toBe(134 * 60_000);
    // No event known, or a daemon clock ahead of this one: not quiet.
    expect(quietMs(now, null)).toBe(0);
    expect(quietMs(now, "2026-11-13T14:36:00Z")).toBe(0);
    // The agent sent an event 5 seconds ago, so the turn is not quiet (dogfood #71).
    expect(quietMs(now, "2026-11-13T14:34:55Z")).toBe(5000);
    expect(quietText(12 * 60_000 + 30_000)).toBe("12 min");
    expect(quietText(134 * 60_000)).toBe("2 h 14 min");
    const call: Entry = {
        kind: "tool",
        id: "1",
        name: "bash",
        args: { command: "node play.mjs" },
        state: "running",
    };
    expect(runningTool([{ ...call, state: "ok" }, call])).toBe("bash node play.mjs");
    expect(runningTool([{ ...call, state: "ok" }])).toBe("");
    // A message that asked for two calls: the first that has not ended is the one that runs,
    // as the daemon's activity names it. A call an older message left open is not.
    const asked: Entry = { kind: "assistant", text: "", thinking: "", done: true };
    const lint: Entry = { ...call, id: "2", args: { command: "pnpm lint" } };
    expect(runningTool([call, asked, call, lint])).toBe("bash node play.mjs");
    expect(runningTool([call, asked, { ...call, state: "ok" }, lint])).toBe("bash pnpm lint");
    expect(runningTool([call, asked, { ...call, state: "ok" }])).toBe("");
});

describe("the part of an answer that asks the operator", () => {
    const ASK = "Which of the two do you want?";

    it("is the paragraph that starts with the waiting excerpt, taken out of the text", () => {
        const text = `Two ways exist.\n\n${ASK} I would take the first.\n\nA note after it.`;
        expect(askingParts(text, ASK)).toEqual({
            body: "Two ways exist.\n\nA note after it.",
            question: `${ASK} I would take the first.`,
        });
    });

    it("is the whole paragraph when the excerpt stands inside it", () => {
        const text = `Two ways exist.\n\nBoth pass the tests. ${ASK}`;
        expect(askingParts(text, ASK)).toEqual({
            body: "Two ways exist.", question: `Both pass the tests. ${ASK}`,
        });
    });

    it("is the list when the excerpt stands in one of its items", () => {
        const list = `- The join is ready.\n- ${ASK}`;
        expect(askingParts(`Two things are left.\n\n${list}`, ASK)).toEqual({
            body: "Two things are left.", question: list,
        });
    });

    it("is the last paragraph when the excerpt is found nowhere", () => {
        const text = "Two ways exist.\n\nSay which one.";
        expect(askingParts(text, "asks you a question")).toEqual({
            body: "Two ways exist.", question: "Say which one.",
        });
        expect(askingParts(text, "")?.question).toBe("Say which one.");
    });

    it("is the whole answer, once, when the answer is one paragraph", () => {
        expect(askingParts(`${ASK}\n`, ASK)).toEqual({ body: "", question: ASK });
    });

    it("is the last paragraph before a code block or a table, which stays in place", () => {
        const code = "```sql\nSELECT 1;\n\nSELECT 2;\n```";
        expect(askingParts(`A start.\n\n${ASK}\n${code}`, "SELECT 2;")).toEqual({
            body: `A start.\n\n${code}`, question: ASK,
        });
        const table = "| Way | Time |\n| --- | --- |\n| join | 2 s |";
        expect(askingParts(`A start.\n\n${ASK}\n\n${table}`, "| Way | Time |")).toEqual({
            body: `A start.\n\n${table}`, question: ASK,
        });
    });

    it("finds an excerpt that holds markdown, and one cut at the daemon's length", () => {
        const ask = "Should I merge **now**, or after `api#87` is green?";
        expect(askingParts(`Done.\n\n${ask}`, ask)?.question).toBe(ask);
        const long = `${"Shall I go on with the long plan as written? ".repeat(4)}Say so.`;
        expect(askingParts(`Done.\n\n${long}\n\nThanks.`, long.slice(0, 120))).toEqual({
            body: "Done.\n\nThanks.", question: long,
        });
    });

    it("is nothing for an empty answer, and for one that is only code", () => {
        expect(askingParts("", ASK)).toBeNull();
        expect(askingParts("  \n\n", ASK)).toBeNull();
        expect(askingParts("```\nls\n```", ASK)).toBeNull();
    });
});

describe("the answer that waits on the operator", () => {
    const ASK = "Which of the two do you want?";
    const waiting = { since: "2026-12-01T12:00:00Z", agent: "lead", excerpt: ASK };
    const answer = (text: string, done = true): Entry => (
        { kind: "assistant", text, thinking: "", done }
    );
    const asked: Entry[] = [{ kind: "user", text: "hello" }, answer(`Two ways.\n\n${ASK}`)];

    it("is the last answer of the agent the session names, while that agent is idle", () => {
        const blocks = chatBlocks(asked, false);
        expect(operatorAsk(blocks, waiting, "lead", false)).toEqual({
            key: 1, body: "Two ways.", question: ASK,
        });
        expect(operatorAsk(blocks, waiting, "backend", false)).toBeNull();
        expect(operatorAsk(blocks, null, "lead", false)).toBeNull();
        expect(operatorAsk(blocks, undefined, "lead", false)).toBeNull();
    });

    it("is none once he sent a message, and none while the agent works", () => {
        const sent: Entry[] = [...asked, { kind: "user", text: "the first" }];
        expect(operatorAsk(chatBlocks(sent, false), waiting, "lead", false)).toBeNull();
        expect(operatorAsk(chatBlocks(asked, true), waiting, "lead", true)).toBeNull();
    });

    it("is none beside an answer that still streams, a turn's work, or an empty chat", () => {
        const streaming: Entry[] = [asked[0] ?? answer(""), answer(`Two ways.\n\n${ASK}`, false)];
        expect(operatorAsk(chatBlocks(streaming, false), waiting, "lead", false)).toBeNull();
        const ran = tool("bash", { command: "ls" });
        const work: Entry[] = [...asked, { kind: "user", text: "go" }, ran];
        expect(operatorAsk(chatBlocks(work, false), waiting, "lead", false)).toBeNull();
        expect(operatorAsk([], waiting, "lead", false)).toBeNull();
    });
});

describe("restingLine", () => {
    const wake = "Spinner is resting. Send a message to wake Spinner up.";
    it("names an unexpected exit, and stays resting when the stop was asked for", () => {
        expect(restingLine("Spinner", undefined)).toBe(wake);
        expect(restingLine("Spinner", { code: 0, at: "2026-12-01T00:00:00.000Z" })).toBe(wake);
        expect(restingLine("Spinner", {
            code: 0,
            by: "operator",
            at: "2026-12-01T00:00:00.000Z",
        })).toBe(wake);
        expect(restingLine("Spinner", { code: 143, at: "2026-12-01T00:00:00.000Z" })).
            toBe("Spinner stopped unexpectedly (exit 143). Send a message to start it again.");
        expect(restingLine("Spinner", { code: null, at: "2026-12-01T00:00:00.000Z" })).
            toBe(
                "Spinner stopped unexpectedly (exit a signal). Send a message to start it again.",
            );
    });
});

it("folds an open level on a click on its body, but not on a control or a selection", () => {
    const on = (owner: boolean) => ({ closest: () => (owner ? {} : null) });
    expect(foldClickCloses(on(false), "", 1)).toBe(true);
    expect(foldClickCloses(null, "", 1)).toBe(true);
    // A link, a row's head or `show all` takes the click for itself.
    expect(foldClickCloses(on(true), "", 1)).toBe(false);
    // The click that ends a drag over text is a copy, not a fold.
    expect(foldClickCloses(on(false), "the refund route", 1)).toBe(false);
    expect(foldClickCloses(on(false), "  \n", 1)).toBe(true);
    // The second click of a double click and the third of a triple select: they fold nothing,
    // also where they selected nothing.
    expect(foldClickCloses(on(false), "", 2)).toBe(false);
    expect(foldClickCloses(on(false), "", 3)).toBe(false);
});

describe("the fold a click on a level's body asks for", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    /** A level's body fold with a selection the test sets, on a clock the test moves. */
    function waiting() {
        vi.useFakeTimers();
        const state = { folds: 0, selected: "" };
        const fold = bodyFold(() => { state.folds += 1; }, () => state.selected);
        return { state, fold };
    }

    it("folds after the wait and not before", () => {
        const { state, fold } = waiting();
        fold.click();
        vi.advanceTimersByTime(FOLD_CLICK_WAIT_MS - 1);
        expect(state.folds).toBe(0);
        vi.advanceTimersByTime(1);
        expect(state.folds).toBe(1);
    });

    it("is dropped by a second press inside the wait: a double click, a drag", () => {
        const { state, fold } = waiting();
        fold.click();
        vi.advanceTimersByTime(120);
        fold.drop();
        vi.advanceTimersByTime(10 * FOLD_CLICK_WAIT_MS);
        expect(state.folds).toBe(0);
        // The next single click folds as the first would have.
        fold.click();
        vi.advanceTimersByTime(FOLD_CLICK_WAIT_MS);
        expect(state.folds).toBe(1);
    });

    it("is dropped when text is selected by the end of the wait", () => {
        const { state, fold } = waiting();
        fold.click();
        state.selected = "export";
        vi.advanceTimersByTime(FOLD_CLICK_WAIT_MS);
        expect(state.folds).toBe(0);
    });

    it("waits once for two clicks that both fold", () => {
        const { state, fold } = waiting();
        fold.click();
        fold.click();
        vi.advanceTimersByTime(10 * FOLD_CLICK_WAIT_MS);
        expect(state.folds).toBe(1);
    });
});

it("says at a folded row's end how many lines it holds, from two lines up", () => {
    const output = Array.from({ length: 40 }, (_, index) => `case ${index + 1}`).join("\n");
    expect(linesNote(output)).toBe("40 lines");
    expect(linesNote(`\n${output}\n\n`)).toBe("40 lines");
    // One line is what the row shows itself, and a call that has not ended has no output.
    expect(linesNote("ok")).toBe("");
    expect(linesNote("")).toBe("");
});

it("opens a notice only when its text holds more than its one line", () => {
    expect(noticeOpens("Spinner: the stack is up", "the stack is up")).toBe(false);
    expect(noticeOpens("Spinner: wake w3: Build c7\n\nBuild it.", "wake w3: Build c7")).toBe(true);
    // A long line is cut in its row, so the row opens to the whole of it.
    const long = "x".repeat(61);
    expect(noticeOpens(`Spinner: ${long}`, long)).toBe(true);
});

describe("mergeSubagentBlocks", () => {
    const base = Date.UTC(2026, 11, 7, 10, 0, 0);
    const iso = (sec: number) => new Date(base + sec * 1000).toISOString();
    const u = (sec: number, text: string): Entry => ({
        kind: "user", text, ts: base + sec * 1000,
    });
    const a = (sec: number, text: string): Entry => ({
        kind: "assistant", text, thinking: "", done: true, ts: base + sec * 1000,
    });
    const t = (sec: number, id: string): Entry => ({
        kind: "tool", id, name: "subagent", args: { agent: "builder" }, state: "ok",
        ts: base + sec * 1000,
    });
    const fish = (
        run: string,
        step: number,
        startedSec: number | null,
        state: GoldfishView["state"] = "done",
    ): GoldfishView => ({
        run, step, agent: "builder", persona: null, state,
        model: "google/gemini-4-neon", tokens: 12_000, usd: 0.25,
        started: startedSec === null ? null : iso(startedSec),
        ended: state === "running" || startedSec === null ? null : iso(startedSec + 120),
        last_activity: startedSec === null ? null : iso(startedSec + 60),
        transcript: true,
    });
    const tags = (items: ReturnType<typeof mergeSubagentBlocks>) => items.map((item) => {
        if (item.kind === "subagent") {
            return `sub:${item.key}`;
        }
        if (item.kind === "subagent-group") {
            return `group(${item.items.length})`;
        }
        return item.kind;
    });

    it("places subagents before first page, inside a turn, between turns, and at end", () => {
        const blocks = chatBlocks([
            u(100, "start"),
            t(110, "t1"),
            a(140, "launched first"),
            u(300, "next"),
            t(310, "t2"),
            a(340, "launched second"),
        ], false);
        const subs = [
            fish("after", 0, 400, "running"),
            fish("between", 0, 200),
            fish("before", 0, 20),
            fish("inside", 0, 120),
        ];
        const merged = mergeSubagentBlocks(blocks, subs);
        expect(tags(merged)).toEqual([
            "sub:before/0",
            "user", "work", "sub:inside/0", "answer",
            "sub:between/0",
            "user", "work", "answer",
            "sub:after/0",
        ]);
        // Reversing input order yields the exact same placement (stable across reloads).
        expect(tags(mergeSubagentBlocks(blocks, [...subs].reverse()))).toEqual(tags(merged));
    });

    it("places a subagent started during a running turn outside its folded Working line", () => {
        const blocks = chatBlocks([u(100, "go"), t(110, "t1")], true);
        const merged = mergeSubagentBlocks(blocks, [fish("live", 0, 115, "running")]);
        expect(tags(merged)).toEqual(["user", "work", "sub:live/0"]);
    });

    it("shows up to 3 subagents of one launch as consecutive lines and folds 4 or more", () => {
        const blocks = chatBlocks([u(100, "fan out"), t(110, "t1"), a(140, "done")], false);
        const three = [fish("p", 0, 112), fish("p", 1, 113), fish("p", 2, 114)];
        expect(tags(mergeSubagentBlocks(blocks, three))).toEqual([
            "user", "work", "sub:p/0", "sub:p/1", "sub:p/2", "answer",
        ]);
        const four = [...three, fish("p", 3, 115)];
        expect(tags(mergeSubagentBlocks(blocks, four))).toEqual([
            "user", "work", "group(4)", "answer",
        ]);
    });

    it("handles subagents without started timestamps: finished at top, running at end", () => {
        const blocks = chatBlocks([u(100, "hi"), a(120, "hello")], false);
        const subs = [fish("old", 0, null, "done"), fish("now", 0, null, "running")];
        expect(tags(mergeSubagentBlocks(blocks, subs))).toEqual([
            "sub:old/0", "user", "answer", "sub:now/0",
        ]);
    });
});

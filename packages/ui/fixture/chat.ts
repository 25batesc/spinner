// A finished exchange for one agent of the fixture, so that a chat shows a request, the
// agent's steps and its answer before anyone types. The shapes are pi's `message_end`
// events, as `GET .../transcript` returns them.
import type {
    PiAssistantMessage,
    PiEvent,
    PiToolCall,
    PiToolResultMessage,
} from "@spinner/protocol";

import { SUBAGENTS_SESSION_DIR, subagentsDemoAnchors } from "./goldfish.ts";

/** `<dir>/<agent>` of the seeded chat: the hosted agent of the Refund flow session. */
export const SEEDED_CHAT_KEY = "s17-refund-flow/backend";
/** `<dir>/<agent>` of the subagents showcase session's lead. */
export const SUBAGENTS_CHAT_KEY = `${SUBAGENTS_SESSION_DIR}/lead`;

const USAGE = {
    input: 4200, output: 610, cacheRead: 0, cacheWrite: 0, totalTokens: 4810,
    cost: { input: 0.21, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.41 },
};

function call(id: string, name: string, args: PiToolCall["arguments"]): PiToolCall {
    return { type: "toolCall", id, name, arguments: args };
}

/** The start of the exchange, and each message's time as seconds after it. */
const START_MS = Date.UTC(2026, 10, 30, 14, 2, 0);

function at(seconds: number): number {
    return START_MS + seconds * 1000;
}

function assistant(
    seconds: number,
    text: string,
    calls: PiToolCall[],
    thinking = "",
): PiEvent {
    const message: PiAssistantMessage = {
        role: "assistant",
        content: [
            ...(thinking === "" ? [] : [{ type: "thinking" as const, thinking }]),
            ...(text === "" ? [] : [{ type: "text" as const, text }]),
            ...calls,
        ],
        api: "fixture", provider: "fixture", model: "fixture", usage: USAGE,
        stopReason: calls.length > 0 ? "toolUse" : "stop", timestamp: at(seconds),
    };
    return { type: "message_end", message };
}

function result(seconds: number, id: string, name: string, text: string): PiEvent {
    const message: PiToolResultMessage = {
        role: "toolResult", toolCallId: id, toolName: name,
        content: [{ type: "text", text }], isError: false, timestamp: at(seconds),
    };
    return { type: "message_end", message };
}

const REQUEST = "A refund needs a reason. Add a reason to POST /refunds: one of the four "
    + "values the form offers, required, and stored with the refund. Keep api#87 green.";

const ANSWER = [
    "The reason is in, and api#87 is green.",
    "",
    "- `POST /refunds` refuses a request without a `reason`, or with one outside the four "
        + "values, with a 422 that names the field.",
    "- The refund row stores the reason. The migration adds the column with no default, "
        + "so an old row reads as `unknown`.",
    "- 14 tests pass; 3 are new.",
    "",
    "One thing is yours: the wording of the four reasons on the form. The frontend shows "
        + "them as the API names them today. My notes for the team are in "
        + "`artifacts/team-writeup.md`.",
].join("\n");

function user(seconds: number, text: string): PiEvent {
    const message = { role: "user" as const, content: text, timestamp: at(seconds) };
    return { type: "message_end", message };
}

/** `<dir>/<agent>` of the long chat whose agent asked the operator and waits. */
export const WAITING_CHAT_KEY = "s17-refund-flow/lead";
/** `<dir>/<agent>` of the chat whose agent is in the middle of a turn. */
export const WORKING_CHAT_KEY = "s17-refund-flow/worker";

/** The asking paragraph of the long answer; its start is the session's waiting excerpt. */
export const WAITING_QUESTION = "Which of the 4 do you want me to build, and has the data "
    + "team agreed to the one-table change?";

const LONG_ANSWER = [
    "The export is slow because it reads each order's refunds one order at a time. For the "
        + "12,000 orders of a normal month that is 12,001 queries, and the report takes about "
        + "41 seconds. Nothing else in the path is slow: the CSV writer and the upload take "
        + "under a second together.",
    "",
    "## Options",
    "",
    "1. **Join in one query.** Replace the loop in `export_orders()` with one `LEFT JOIN` "
        + "on `refunds.order_id`. It needs no schema change and no new job. The report drops "
        + "to about 2 seconds, and the change is about 40 lines with its tests.",
    "2. **Read in batches.** Keep the loop and fetch the refunds of 500 orders at a time with "
        + "`WHERE order_id IN (...)`. It is the smallest diff, but the report still takes "
        + "about 6 seconds and the batch size becomes a setting someone has to own.",
    "3. **One table for the report.** Write `order_refund_totals` when a refund is saved and "
        + "let the export read only that table. It is the fastest to read, but every writer of "
        + "`refunds` has to keep it right, and the data team reads `refunds` directly today.",
    "4. **Export in the background.** Leave the query as it is, run the export as a job and "
        + "send a link when the file is ready. Nobody waits on the page, but the report is "
        + "not faster and the job needs a place to keep the file.",
    "",
    "| Option | Report time | Schema change | Size |",
    "| --- | --- | --- | --- |",
    "| 1. Join | about 2 s | none | 40 lines |",
    "| 2. Batches | about 6 s | none | 25 lines |",
    "| 3. One table | under 1 s | one table, one trigger | 160 lines |",
    "| 4. Background | 41 s, not on the page | one table for jobs | 220 lines |",
    "",
    "### What option 1 looks like",
    "",
    "```sql",
    "SELECT o.id, o.placed_at, o.total_cents,",
    "       COALESCE(SUM(r.amount_cents), 0) AS refunded_cents",
    "FROM orders o",
    "LEFT JOIN refunds r ON r.order_id = o.id",
    "WHERE o.placed_at >= $1 AND o.placed_at < $2",
    "GROUP BY o.id",
    "ORDER BY o.placed_at;",
    "```",
    "",
    "### What I checked",
    "",
    "- The 41 seconds are the median of five runs against last month's orders on the "
        + "session's stack. The slowest run took 44 seconds.",
    "- `EXPLAIN ANALYZE` of the joined query uses `refunds_order_id_idx`, so it needs no "
        + "new index.",
    "- The CSV has the same 9 columns in the same order in all four options.",
    "",
    "I would build option 1 now. It removes the cause, it changes no table, and it does not "
        + "close the way to option 3 later if the report grows. Option 3 is the only one that "
        + "touches what the data team reads, so it needs their word before I start. Service "
        + "boundaries are documented in `docs/architecture.md`.",
    "",
    WAITING_QUESTION,
].join("\n");

export function waitingChat(): PiEvent[] {
    return [
        user(300, "hello"),
        assistant(300, "", [
            call("w1", "read", { path: "notes.md" }),
            call("w2", "read", { path: "artifacts/team-writeup.md" }),
            call("w3", "bash", { command: "gh pr list --state open" }),
            call("w4", "read", { path: "repos/api/src/export.ts" }),
            call("w5", "bash", { command: "git -C repos/api log --oneline -5" }),
        ]),
        result(300, "w1", "read", "# Refund flow"),
        result(300, "w2", "read", "## Notes for the team"),
        result(300, "w3", "bash", "412  Refund button and form\n87  POST /refunds"),
        result(300, "w4", "read", "export async function export_orders(range) {"),
        result(300, "w5", "bash", "a1b2c3d refunds: store the reason"),
        assistant(300, "Hello. I read the session's notes and the two open pull requests. "
            + "Say what you need.", []),
        user(420, "what are our options for the slow orders export? keep it short"),
        assistant(435, LONG_ANSWER, [], "The export loops over orders and queries refunds for "
            + "each. Four ways out: a join, batches, a summary table, a background job."),
    ];
}

export function workingChat(): PiEvent[] {
    return [
        user(600, "build option 1 and run the export tests"),
        assistant(604, "I replace the loop with one join and keep the CSV writer as it is.", [
            call("k1", "read", { path: "repos/api/src/export.ts" }),
            call("k2", "edit", { path: "repos/api/src/export.ts" }),
        ]),
        result(605, "k1", "read", "export async function export_orders(range) {"),
        result(611, "k2", "edit", "ok"),
        assistant(640, "The query is one join now. Two tests of the old loop no longer apply; "
            + "I rewrite them against the joined rows.", []),
        user(700, "keep the column order of the CSV as it is today"),
        assistant(706, "", [
            call("k3", "edit", { path: "repos/api/test/export.test.ts" }),
            call("k4", "bash", { command: "pnpm --filter api test export" }),
        ]),
        result(709, "k3", "edit", "ok"),
    ];
}

export function subagentsChat(nowMs = Date.now()): PiEvent[] {
    const anchors = subagentsDemoAnchors(nowMs);
    const makeUser = (ts: number, text: string): PiEvent => ({
        type: "message_end",
        message: { role: "user", content: text, timestamp: ts },
    });
    const makeAssistant = (
        ts: number,
        text: string,
        calls: PiToolCall[] = [],
    ): PiEvent => ({
        type: "message_end",
        message: {
            role: "assistant",
            content: [...(text === "" ? [] : [{ type: "text" as const, text }]), ...calls],
            api: "fixture", provider: "fixture", model: "anthropic/claude-opus-5-5", usage: USAGE,
            stopReason: calls.length > 0 ? "toolUse" : "stop", timestamp: ts,
        },
    });
    const makeResult = (ts: number, id: string, name: string, text: string): PiEvent => ({
        type: "message_end",
        message: {
            role: "toolResult", toolCallId: id, toolName: name,
            content: [{ type: "text", text }], isError: false, timestamp: ts,
        },
    });
    const t1 = anchors.todayDoneStart;
    const t2 = anchors.todayFailedStart;
    const t3 = anchors.liveStart;
    return [
        makeUser(t1 - 90_000, "Inspect the payment retry queue and map out the backoff change."),
        makeAssistant(t1 - 45_000, "", [
            call("sa1", "subagent", { agent: "scout", task: "Map payment retry handlers" }),
        ]),
        makeResult(t1 - 30_000, "sa1", "subagent", "started scout"),
        makeAssistant(
            t1 + 30_000,
            "I sent a scout to map every retry caller before we touch the backoff.",
        ),
        makeUser(t2 - 90_000, "Go ahead and build the exponential backoff with jitter."),
        makeAssistant(t2 - 45_000, "", [
            call("sa2", "subagent", { agent: "builder", task: "Implement retry backoff" }),
        ]),
        makeResult(t2 - 30_000, "sa2", "subagent", "started builder"),
        makeAssistant(
            t2 + 30_000,
            "I launched a builder on the backoff change. The first attempt hit a test failure in "
                + "the clock mock.",
        ),
        makeUser(t3 - 60_000, "Fix the fake clock in the retry test and re-run the builder."),
        makeAssistant(t3 - 30_000, "", [
            call("sa3", "subagent", { agent: "builder", task: "Fix retry clock test and verify" }),
        ]),
        makeResult(t3 - 15_000, "sa3", "subagent", "started builder"),
        makeAssistant(
            t3 + 15_000,
            "I started a builder on the retry clock fix. I will report back once its tests pass.",
        ),
    ];
}

export function seededChat(): PiEvent[] {
    return [
        { type: "message_end", message: { role: "user", content: REQUEST, timestamp: at(0) } },
        assistant(6, "I read the route and its tests first.", [
            call("s1", "read", { path: "packages/api/src/refunds.ts" }),
            call("s2", "read", { path: "packages/api/test/refunds.test.ts" }),
        ]),
        result(7, "s1", "read", "export async function post_refund(request) {"),
        result(7, "s2", "read", "describe(\"POST /refunds\", () => {"),
        assistant(48, "", [
            call("s3", "edit", { path: "packages/api/src/refunds.ts" }),
            call("s4", "write", { path: "packages/api/migrations/0042_refund_reason.sql" }),
            call("s5", "bash", { command: "pnpm --filter api test refunds" }),
        ]),
        result(49, "s3", "edit", "ok"),
        result(49, "s4", "write", "ok"),
        result(118, "s5", "bash", "Tests  14 passed (14)"),
        assistant(124, "", [
            call("s6", "bash", { command: "git push origin feat/eng-2688-refund" }),
        ]),
        result(131, "s6", "bash", "feat/eng-2688-refund -> feat/eng-2688-refund"),
        assistant(149, ANSWER, []),
    ];
}

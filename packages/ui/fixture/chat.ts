// A finished exchange for one agent of the fixture, so that a chat shows a request, the
// agent's steps and its answer before anyone types. The shapes are pi's `message_end`
// events, as `GET .../transcript` returns them.
import type {
    PiAssistantMessage,
    PiEvent,
    PiToolCall,
    PiToolResultMessage,
} from "@spinner/protocol";

/** `<dir>/<agent>` of the seeded chat: the hosted agent of the Refund flow session. */
export const SEEDED_CHAT_KEY = "s17-refund-flow/backend";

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

function assistant(seconds: number, text: string, calls: PiToolCall[]): PiEvent {
    const message: PiAssistantMessage = {
        role: "assistant",
        content: [...(text === "" ? [] : [{ type: "text" as const, text }]), ...calls],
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

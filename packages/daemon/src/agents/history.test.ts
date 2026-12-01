import { describe, expect, it } from "vitest";
import type { PiEvent } from "@spinner/protocol";
import { interrupted_tool_ends } from "./history.js";

describe("interrupted_tool_ends", () => {
    it("closes a call a turn left open, and not one that already ended", () => {
        const open: PiEvent = {
            type: "tool_execution_start",
            toolCallId: "t1",
            toolName: "bash",
            args: { command: "sleep 5" },
        };
        const ended: PiEvent = {
            type: "tool_execution_end",
            toolCallId: "t2",
            toolName: "bash",
            result: "ok",
            isError: false,
        };
        const ends = interrupted_tool_ends([
            open,
            { type: "tool_execution_start", toolCallId: "t2", toolName: "bash", args: {} },
            ended,
            { type: "agent_settled", aborted: true },
        ]);
        expect(ends).toEqual([
            {
                type: "tool_execution_end",
                toolCallId: "t1",
                toolName: "bash",
                result: "interrupted",
                isError: false,
                interrupted: true,
            },
        ]);
        expect(interrupted_tool_ends(ends)).toEqual([]);
    });
});

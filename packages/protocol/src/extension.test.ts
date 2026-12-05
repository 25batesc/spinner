// Goal: keep the runtime manifest and the typed tool list in step, and keep every route a
// tool calls in `ROUTES`, so the extension and the daemon cannot drift apart silently.
// Method: compare names, check each route string against the route table, and check that
// every required parameter is declared.
import { describe, expect, it } from "vitest";
import { ROUTES } from "./api.js";
import {
    EXTENSION_ROLES,
    EXTENSION_MANIFEST,
    EXTENSION_TOOLS,
    SUBAGENTS_TEMP_ROOT_ENV,
    SUBAGENT_CHILD_ENV,
    role_of_agent,
    type ExtensionToolArgs,
} from "./extension.js";

describe("extension manifest", () => {
    it("names the pi-subagents variables by value", () => {
        expect(SUBAGENT_CHILD_ENV).toBe("PI_SUBAGENT_CHILD");
        expect(SUBAGENTS_TEMP_ROOT_ENV).toBe("PI_SUBAGENTS_TEMP_ROOT");
    });

    it("lists every tool once, in order", () => {
        expect(EXTENSION_MANIFEST.tools.map((tool) => tool.name)).toEqual([...EXTENSION_TOOLS]);
    });

    it("calls only routes the API declares", () => {
        for (const tool of EXTENSION_MANIFEST.tools) {
            expect(Object.keys(ROUTES)).toContain(tool.route);
        }
    });

    it("declares every required parameter", () => {
        for (const tool of EXTENSION_MANIFEST.tools) {
            for (const name of tool.required) {
                expect(Object.keys(tool.parameters)).toContain(name);
            }
        }
    });

    it("takes `entry` on mission_plan", () => {
        const plan = EXTENSION_MANIFEST.tools.find((tool) => tool.name === "mission_plan");
        expect(plan).toBeDefined();
        expect(Object.keys(plan?.parameters ?? {})).toContain("entry");
        expect(plan?.required).not.toContain("entry");
        const args: ExtensionToolArgs["mission_plan"] = { command: "add", text: "x", entry: "2.3" };
        expect(args.entry).toBe("2.3");
    });

    it("types the thread tools' arguments, and gives them to the lead only", () => {
        const args: ExtensionToolArgs["thread_resolve"] = { thread: "T1", pr: "backend" };
        expect(args.thread).toBe("T1");
        const thread_tools = EXTENSION_MANIFEST.tools.filter(
            (tool) => tool.name.startsWith("thread_"),
        );
        expect(thread_tools.every((tool) => tool.roles.join() === "lead")).toBe(true);
        expect(thread_tools.map((tool) => tool.name)).toEqual([
            "thread_list",
            "thread_reply",
            "thread_resolve",
            "thread_flag",
        ]);
    });

    it("gives every tool a role, and none to a role that no longer exists", () => {
        for (const tool of EXTENSION_MANIFEST.tools) {
            expect(tool.roles.length).toBeGreaterThan(0);
            for (const role of tool.roles) {
                expect(EXTENSION_ROLES).toContain(role);
            }
        }
        expect(EXTENSION_ROLES).toEqual(["worker", "lead"]);
    });

    it("gives the lead the mission, thread and comment tools, agent_add, adopt", () => {
        const lead_tools = EXTENSION_MANIFEST.tools
            .filter((tool) => tool.roles.includes("lead"))
            .map((tool) => tool.name);
        expect(lead_tools).toEqual([
            "mission_roster",
            "mission_log",
            "mission_contract",
            "message",
            "stack",
            "pr",
            "change",
            "project",
            "thread_list",
            "thread_reply",
            "thread_resolve",
            "thread_flag",
            "agent_add",
            "agent_steer",
            "session_title",
            "mission_goal",
            "mission_done_when",
            "mission_plan",
            "adopt",
            "comments_list",
            "comment_reply",
            "comment_suggest_resolve",
            "wake",
            "screenshot",
        ]);
        // `session` is optional for the two shared tools: the lead acts on its own session.
        for (const name of ["agent_add", "agent_steer"]) {
            const tool = EXTENSION_MANIFEST.tools.find((entry) => entry.name === name);
            expect(tool?.required).not.toContain("session");
        }
        expect(role_of_agent("lead")).toBe("lead");
        // An agent that an old session named `fixer` is a worker now.
        expect(role_of_agent("fixer")).toBe("worker");
        expect(role_of_agent("backend")).toBe("worker");
    });

    it("gives every role `screenshot`, in a description of at most 200 characters", () => {
        const tool = EXTENSION_MANIFEST.tools.find((entry) => entry.name === "screenshot");
        expect(tool?.roles).toEqual(["worker", "lead"]);
        expect(tool?.required).toEqual([]);
        expect(tool?.description.length).toBeLessThanOrEqual(200);
        for (const word of ["service", "HTML file", "URL", "`selector`", "artifacts/shots/"]) {
            expect(tool?.description).toContain(word);
        }
        const args: ExtensionToolArgs["screenshot"] = { file: "artifacts/page.html", scale: 2 };
        expect(args.scale).toBe(2);
    });
});

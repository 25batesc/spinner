// Goal: what the plugins add to an agent reaches it through the extension (docs/PLUGINS.md):
// their prompt lines are in the prompt section, and a `bash` command that matches a
// plugin's trigger is asked of the daemon before it runs. An ordinary command pays no round
// trip, and a daemon that does not answer refuses the command. Method: a fake `pi` that
// keeps the handlers, and a `fetch` written here that answers the session's view and the
// guard's route and records every call.
import { describe, expect, it } from "vitest";
import { EXTENSION_ENV, type AgentSeamView } from "@spinner/protocol";
import { refuse_approval_answer, triggers_bash_guard } from "./guard.js";
import { register, register_plugin_tools } from "./index.js";
import type {
    BeforeAgentStartEvent, ExtensionAPI, ToolCallEvent, ToolCallResult, ToolDefinition,
} from "./pi-api.js";
import type { Fetch } from "./tools.js";

const SEAM: AgentSeamView = {
    prompt_lines: ["Tracker: tickets are read-only for you."],
    bash_triggers: [{ plugin: "tracker", trigger: "(^|\\s)tracker(\\s|$)" }],
};

interface Agent {
    /** `method path` of every request the extension made. */
    requests: string[];
    /** The `spinner_session` prompt section of a run that starts now. */
    prompt(): Promise<string>;
    bash(command: string): Promise<ToolCallResult | undefined> | ToolCallResult | undefined;
}

/** An agent whose daemon answers the view with `seam` and the guard with `verdict`. */
function agent(seam: AgentSeamView | undefined, verdict: () => Response): Agent {
    const requests: string[] = [];
    const fetch_: Fetch = async (input, init) => {
        const path = new URL(String(input)).pathname;
        requests.push(`${init?.method ?? "GET"} ${path}`);
        if (path.endsWith("/bash-guard")) {
            return verdict();
        }
        return Response.json({ session: { stack: { services: [] }, agent_seam: seam } });
    };
    const handlers = new Map<string, (event: never, ctx: never) => unknown>();
    // SAFETY: the extension uses these three members of pi's API and no other here.
    const pi = {
        registerTool: () => undefined,
        registerCommand: () => undefined,
        on: (event: string, handler: (event: never, ctx: never) => unknown) => {
            handlers.set(event, handler);
        },
    } as ExtensionAPI;
    register(pi, {
        fetch: fetch_,
        env: {
            [EXTENSION_ENV.session_dir]: "/nowhere/sessions/s1-x",
            [EXTENSION_ENV.agent]: "alpha",
            [EXTENSION_ENV.daemon_url]: "http://127.0.0.1:1",
            [EXTENSION_ENV.role]: "worker",
        },
    });
    const ctx = { cwd: "/repo", hasUI: false, ui: { notify: () => undefined } };
    return {
        requests,
        prompt: async () => {
            const event: BeforeAgentStartEvent = {
                messageType: "user", systemPromptOptions: { sections: {}, cwd: "/repo" },
            };
            await handlers.get("before_agent_start")?.(event as never, ctx as never);
            return event.systemPromptOptions.sections["spinner_session"] ?? "";
        },
        bash: (command) => {
            const event: ToolCallEvent = { toolName: "bash", input: { command } };
            // SAFETY: the handler answers a verdict, at once or as a promise.
            return handlers.get("tool_call")?.(event as never, ctx as never) as
                ReturnType<Agent["bash"]>;
        },
    };
}

describe("a plugin's prompt lines", () => {
    it("are in the prompt section, and absent without a plugin that adds any", async () => {
        const with_lines = await agent(SEAM, () => Response.json({})).prompt();
        expect(with_lines.split("\n")).toContain("Tracker: tickets are read-only for you.");
        const without = await agent(undefined, () => Response.json({})).prompt();
        expect(without).not.toContain("Tracker");
    });
});

describe("a plugin's bash guard", () => {
    it("asks the daemon about a command the trigger matches, and blocks what it refuses",
        async () => {
            const worker = agent(SEAM, () => Response.json({ refuse: "No drop." }));
            await worker.prompt();
            expect(await worker.bash("tracker drop all"))
                .toEqual({ block: true, reason: "No drop." });
            expect(worker.requests.at(-1)).toBe("POST /sessions/s1-x/bash-guard");
        });

    it("lets a command run that the daemon allows", async () => {
        const worker = agent(SEAM, () => Response.json({}));
        await worker.prompt();
        expect(await worker.bash("tracker list")).toBeUndefined();
    });

    it("pays no round trip for a command no trigger matches", async () => {
        const worker = agent(SEAM, () => Response.json({ refuse: "No." }));
        await worker.prompt();
        const before = worker.requests.length;
        // Answered at once, not as a promise: nothing was asked.
        expect(worker.bash("git status")).toBeUndefined();
        expect(worker.requests).toHaveLength(before);
    });

    it("refuses the command when the daemon does not answer the check", async () => {
        const failing = agent(SEAM, () => new Response("down", { status: 503 }));
        await failing.prompt();
        const blocked = await failing.bash("tracker list");
        expect(blocked?.reason).toBe(
            "Spinner's daemon did not answer the check of this command, so it is refused. " +
                "Run it again; if it is refused again, tell the operator.",
        );
    });

    it("lets the base's own refusals answer first, without a request", async () => {
        const worker = agent(SEAM, () => Response.json({}));
        await worker.prompt();
        const before = worker.requests.length;
        const blocked = await worker.bash("pkill tracker");
        expect(blocked?.reason).toContain("`pkill` is refused for every agent");
        expect(worker.requests).toHaveLength(before);
    });

    it("has no trigger before a view arrived, and treats a broken one as a match", () => {
        const fresh = agent(SEAM, () => Response.json({ refuse: "No." }));
        expect(fresh.bash("tracker drop all")).toBeUndefined();
        expect(triggers_bash_guard(["("], "ls")).toBe(true);
        expect(triggers_bash_guard([], "tracker drop all")).toBe(false);
    });
});

describe("a plugin's tools", () => {
    const TOOLS: AgentSeamView = {
        prompt_lines: [],
        bash_triggers: [],
        tools: [
            {
                name: "tracker_close", description: "Ask the operator to close a ticket.",
                parameters: { ticket: { type: "string", description: "The ticket's id." } },
                required: ["ticket"], roles: ["lead"],
            },
            {
                name: "tracker_peek", description: "Read a ticket.",
                parameters: {}, required: [], roles: ["lead", "worker"],
            },
        ],
    };

    /** The tools an agent of `role` has after the load, and what the daemon was sent. */
    async function loaded(role: "lead" | "worker", answer: () => Response) {
        const sent: unknown[] = [];
        const fetch_: Fetch = async (input, init) => {
            if (new URL(String(input)).pathname.endsWith("/plugin-tool")) {
                sent.push(JSON.parse(String(init?.body)));
                return answer();
            }
            return Response.json({ session: { stack: { services: [] }, agent_seam: TOOLS } });
        };
        const tools: ToolDefinition[] = [];
        // SAFETY: the load uses `registerTool` and no other member of pi's API.
        const pi = {
            registerTool: (tool: ToolDefinition) => {
                tools.push(tool);
            },
            registerCommand: () => undefined,
            on: () => undefined,
        } as ExtensionAPI;
        const env = {
            session_dir: "/nowhere/sessions/s1-x", dir: "s1-x", agent: role === "lead" ? "lead"
                : "alpha",
            daemon_url: "http://127.0.0.1:1", role, github: "guarded" as const,
        };
        const names = await register_plugin_tools(pi, env, fetch_);
        return { names, tools, sent };
    }

    it("are registered at load for the roles each names", async () => {
        expect((await loaded("lead", () => Response.json({}))).names)
            .toEqual(["tracker_close", "tracker_peek"]);
        expect((await loaded("worker", () => Response.json({}))).names)
            .toEqual(["tracker_peek"]);
    });

    it("call the daemon with the agent and the arguments, and answer its text", async () => {
        const lead = await loaded("lead", () => Response.json({ text: "Asked. He must approve." }));
        const result = await lead.tools[0]?.execute(
            "t1", { ticket: "T-7", stray: { nested: true } }, undefined, undefined,
            { cwd: "/repo" },
        );
        expect(result?.content).toEqual([{ type: "text", text: "Asked. He must approve." }]);
        expect(lead.sent).toEqual([
            { tool: "tracker_close", agent: "lead", args: { ticket: "T-7" } },
        ]);
    });

    it("throw the plugin's sentence when the tool refused", async () => {
        const lead = await loaded("lead", () =>
            Response.json({ text: "No ticket T-9.", error: true }));
        await expect(lead.tools[0]?.execute("t1", {}, undefined, undefined, { cwd: "/repo" }))
            .rejects.toThrow("No ticket T-9.");
    });
});

describe("the approvals routes", () => {
    it("are refused in an agent's shell, whatever program names them", async () => {
        const worker = agent(SEAM, () => Response.json({}));
        const refused = "A call that would approve an approval is refused for every agent: " +
            "an approval is the operator's answer. Say what waits for the operator and stop.";
        const curl = "curl -s -X POST http://127.0.0.1:7777/approvals/a-3/approve";
        expect((await worker.bash(curl))?.reason).toBe(refused);
        expect(refuse_approval_answer("wget --post-data '' $URL/approvals/a-3/refuse"))
            .toContain("would refuse an approval");
        // A read of the list answers no approval.
        expect(refuse_approval_answer("curl http://127.0.0.1:7777/approvals")).toBeNull();
    });
});

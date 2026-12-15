// Goal: the harness starts pi with the session's flags (session dir, session id, model, the
// brief), the manager records the agent in session.yaml and turns pi's records into
// agent.spawned, agent.event, agent.settled and agent.exited, and a stopped agent resumes
// with the same transcript id. Method: a fake pi (test/fixtures/fake-pi.mjs) that speaks the
// RPC protocol without a model, a temporary home, and a recording bus.
import { execFileSync } from "node:child_process";
import {
    existsSync,
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Session, SpinnerEvent } from "@spinner/protocol";
import { EventBus } from "../event-bus.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session } from "../store/session-store.js";
import { down } from "../actions.js";
import { agent_pid_path, process_alive } from "../stack/host-service.js";
import {
    PI_RETRIES_MAX, PiRpcHarness, SPINNER_SUBAGENTS_KEY, default_extension_path,
    pi_idle_overlay, pi_spawn_plan, refresh_pi_overlays, with_subagent_defaults,
} from "./harness.js";
import { events_of_transcript } from "./history.js";
import { AgentManager, ensure_brief } from "./manager.js";
import { MODELS_RETRY_MS, ModelCatalog, models_of } from "./models.js";
import { child_env, model_args, resolve_pi_binary, spawn_pi } from "./pi-rpc.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let home: SpinnerHome;

interface Spawned {
    argv: string[];
    cwd: string;
    env: Record<string, string>;
}

beforeEach(() => {
    chmodSync(FAKE_PI, 0o755);
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-agents-")) });
});

afterEach(() => {
    rmSync(home.root, { recursive: true, force: true });
});

function until(check: () => boolean): Promise<void> {
    return new Promise((resolve_, reject) => {
        let polls = 0;
        const timer = setInterval(() => {
            polls += 1;
            if (check()) {
                clearInterval(timer);
                resolve_();
            } else if (polls > 200) {
                clearInterval(timer);
                reject(new Error("condition not met in time"));
            }
        }, 10);
    });
}

describe("spawn_pi", () => {
    it("starts the child, answers commands and forwards events", async () => {
        const pi = await spawn_pi({
            pi: FAKE_PI,
            cwd: home.root,
            session_dir: join(home.root, "pi"),
            session_id: "t",
        });
        const events: string[] = [];
        pi.on_event((event) => events.push(event.type));
        // pi leads a process group of its own, in its own session: what it or its tools do
        // with a terminal cannot stop the daemon's group, and a Ctrl-Z there does not reach it.
        const group_of = (pid: number): number =>
            Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }));
        expect(group_of(pi.pid)).toBe(pi.pid);
        expect(group_of(pi.pid)).not.toBe(group_of(process.pid));
        const response = await pi.send({ type: "prompt", message: "hi" });
        expect(response.data).toEqual({ disposition: "started" });
        await until(() => events.includes("agent_settled"));
        expect(events).toEqual([
            "agent_start",
            "message_start",
            "message_end",
            "turn_start",
            "message_start",
            "message_update",
            "message_end",
            "turn_end",
            "agent_end",
            "agent_settled",
        ]);
        await expect(pi.send({ type: "prompt", message: "fail" })).rejects.toThrow("no");
        expect(await pi.stop()).toBe(0);
        await expect(pi.send({ type: "get_state" })).rejects.toThrow(/exited/);
    });

    it("model_args splits provider/model once; resolve_pi_binary honours SPINNER_PI", () => {
        expect(model_args(undefined)).toEqual([]);
        expect(model_args("sonnet")).toEqual(["--model", "sonnet"]);
        expect(model_args("openrouter/anthropic/claude-sonnet-4.5")).toEqual([
            "--provider",
            "openrouter",
            "--model",
            "anthropic/claude-sonnet-4.5",
        ]);
        expect(resolve_pi_binary({ SPINNER_PI: FAKE_PI })).toBe(FAKE_PI);
        expect(() => resolve_pi_binary({ SPINNER_PI: "/nope/pi" })).toThrow(/does not exist/);
        expect(() => resolve_pi_binary({ PATH: "/nope" })).toThrow(/not on PATH/);
    });

    it("models_of keeps the four picker fields", () => {
        const models = models_of({
            models: [{ provider: "a", id: "m", contextWindow: 10, reasoning: true, extra: 1 }, {}],
        });
        expect(models).toEqual([{ provider: "a", id: "m", contextWindow: 10, reasoning: true }]);
    });

    // Dogfood #45: the view asks for a window without waiting; the first ask loads the list.
    it("ModelCatalog answers windows without waiting and loads the list once", async () => {
        let fetches = 0;
        let loaded = 0;
        let fail = true;
        let clock = 0;
        const catalog = new ModelCatalog(
            () => {
                fetches += 1;
                if (fail) {
                    return Promise.reject(new Error("no pi"));
                }
                return Promise.resolve([
                    {
                        provider: "anthropic",
                        id: "claude-x",
                        contextWindow: 200_000,
                        reasoning: true,
                    },
                    { provider: "fake", id: "none", contextWindow: 0, reasoning: false },
                ]);
            },
            { on_loaded: () => (loaded += 1), now: () => clock },
        );
        expect(catalog.window_of("anthropic/claude-x")).toBeNull();
        expect(catalog.window_of("anthropic/claude-x")).toBeNull();
        await Promise.resolve();
        await Promise.resolve();
        expect(fetches).toBe(1);
        // A failed fetch is asked again only after the retry delay, not on every view.
        expect(catalog.window_of("anthropic/claude-x")).toBeNull();
        expect(fetches).toBe(1);
        clock = MODELS_RETRY_MS;
        fail = false;
        expect(catalog.window_of("anthropic/claude-x")).toBeNull();
        expect(fetches).toBe(2);
        expect((await catalog.current()).models).toHaveLength(2);
        expect(loaded).toBe(1);
        expect(catalog.window_of("anthropic/claude-x")).toBe(200_000);
        expect(catalog.window_of("fake/none")).toBeNull();
        expect(catalog.window_of("openai/unknown")).toBeNull();
        await catalog.current();
        expect(fetches).toBe(2);
    });

    it("ModelCatalog treats a throw from the fetch as a failed list", async () => {
        const lines: string[] = [];
        const catalog = new ModelCatalog(
            () => {
                throw new Error("pi is not on PATH");
            },
            { log: (line) => lines.push(line), now: () => 0 },
        );
        expect(catalog.window_of("anthropic/claude-x")).toBeNull();
        await expect(catalog.current()).rejects.toThrow(/not on PATH/);
        expect(lines).toEqual(["models: the list did not load (pi is not on PATH)"]);
        expect(catalog.window_of("anthropic/claude-x")).toBeNull();
    });
});

describe("ensure_brief", () => {
    it("writes the default brief from the session, or the request's text, once", async () => {
        const summary = create_session(home, { title: "Briefs" });
        summary.session.repos = {
            backend: { path: "/code/backend", worktree: "worktrees/backend", changed: true },
            web: { path: "/code/web", changed: false },
        };
        summary.session.stack = { state: "down", hosts: { api: "api.s001.localhost" } };
        summary.session.agents = { other: { harness: "pi", model: "default", process: "idle" } };

        const path = ensure_brief(summary, { name: "backend-api", repo: "backend" });
        expect(path).toBe(join(summary.path, "agents", "backend-api", "BRIEF.md"));
        const brief = readFileSync(path, "utf8");
        expect(brief).toContain("# backend-api\n\nRole: engineer for session s001 (Briefs).");
        expect(brief).toContain("- `backend` (worktree `worktrees/backend`, branch `feat/briefs`)");
        expect(brief).toContain("- The other repos: `web`.");
        expect(brief).toContain("- What `other` owns (its Roster row).");
        expect(brief).toContain("- api: http://api.s001.localhost");
        expect(brief).toContain("1. The mission is the file `.spinner/MISSION.md`.");
        expect(brief).toContain("`HH:MM backend-api: <what>`");
        expect(brief).toContain("4. Put an API change under Contracts before you implement it.");
        expect(brief).toContain("runs sandboxed in the");
        expect(brief).toContain("Images and media too.");
        expect(brief).toContain("## Finish");
        expect(brief).not.toContain("- `web` (");

        // Without a repo, every repo of the session is in Owns, and nothing is excluded by repo.
        const all = readFileSync(ensure_brief(summary, { name: "solo" }), "utf8");
        expect(all).toContain("- `backend` (worktree");
        expect(all).toContain("- `web` (no worktree yet, branch `feat/briefs`).");
        expect(all).not.toContain("The other repos");

        // The request's text wins over the default; an existing brief is never replaced.
        const own = ensure_brief(summary, { name: "custom", brief: "# custom\nDo X." });
        expect(readFileSync(own, "utf8")).toBe("# custom\nDo X.\n");
        ensure_brief(summary, { name: "custom", brief: "# other text" });
        expect(readFileSync(own, "utf8")).toBe("# custom\nDo X.\n");
        ensure_brief(summary, { name: "backend-api", brief: "# replaced?" });
        expect(readFileSync(path, "utf8")).toBe(brief);
        expect(() => ensure_brief(summary, { name: "blank", brief: "  " })).toThrow(/empty/);
    });
});

describe("AgentManager with PiRpcHarness", () => {
    it("adds an agent from its brief, records it, forwards events, resumes", async () => {
        const summary = create_session(home, { title: "Agents" });
        mkdirSync(join(summary.path, "agents", "backend"), { recursive: true });
        writeFileSync(join(summary.path, "agents", "backend", "BRIEF.md"), "# backend\n");
        const args_file = join(home.root, "args.json");
        process.env["FAKE_PI_ARGS_FILE"] = args_file;
        const bus = new EventBus();
        const events: SpinnerEvent[] = [];
        bus.subscribe((event) => events.push(event));
        const manager = new AgentManager(
            home,
            new PiRpcHarness({ pi: () => FAKE_PI }),
            bus,
        );

        const no_worktree = manager.add(summary, { name: "nobody", repo: "zz" });
        await expect(no_worktree).rejects.toThrow(/no worktree for repo "zz"/);
        const handle = await manager.add(summary, { name: "backend", model: "anthropic/claude-x" });
        expect(manager.running(summary.dir)).toEqual(["backend"]);
        expect(handle.pi_session_id).toBe("backend");
        const spawned = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
        expect(realpathSync(spawned.cwd)).toBe(realpathSync(summary.path));
        expect(spawned.argv).toEqual([
            "--mode",
            "rpc",
            "--approve",
            "--session-dir",
            join(summary.path, "agents", "backend", "pi"),
            "--session-id",
            "backend",
            "--provider",
            "anthropic",
            "--model",
            "claude-x",
            "--extension",
            default_extension_path(),
        ]);
        expect(spawned.env).toMatchObject({
            SPINNER_SESSION_DIR: summary.path,
            SPINNER_AGENT: "backend",
            SPINNER_ROLE: "worker",
            SPINNER_GITHUB: "guarded",
        });
        const agents_file = readFileSync(join(summary.path, "AGENTS.md"), "utf8");
        expect(agents_file).toContain(`${summary.path}/MISSION.md`);
        await expect(manager.add(summary, { name: "backend" })).rejects.toThrow(/already running/);

        expect(await handle.prompt("hello")).toBe("started");
        await until(() => events.some((event) => event.type === "agent.settled"));
        const types = events.map((event) => event.type);
        expect(types[0]).toBe("agent.spawned");
        // The user's message (start, end), then the eight events of the answer.
        expect(types.filter((type) => type === "agent.event")).toHaveLength(10);
        const text = events.find(
            (event) => event.type === "agent.event" && event.event.type === "message_update",
        );
        expect(text).toMatchObject({
            agent: "backend",
            event: { assistantMessageEvent: { type: "text_delta", delta: "echo: hello" } },
        });
        const yaml = parse(readFileSync(join(summary.path, "session.yaml"), "utf8")) as Session;
        expect(yaml.agents["backend"]).toMatchObject({
            harness: "rpc",
            model: "anthropic/claude-x",
            process: "idle",
            pid: handle.pid,
        });
        // The turn is over: a steer that arrives now starts one instead of waiting in pi's
        // queue for a turn nobody starts.
        expect(await handle.steer("more")).toBe("started");
        await handle.abort();

        await manager.stop(summary.dir, "backend");
        await until(() => events.some((event) => event.type === "agent.exited"));
        expect(manager.running(summary.dir)).toEqual([]);
        const after = parse(readFileSync(join(summary.path, "session.yaml"), "utf8")) as Session;
        expect(after.agents["backend"]).toEqual({
            harness: "rpc",
            model: "anthropic/claude-x",
            thinking: "off",
            process: "exited",
            ended: { code: 0, by: "operator", at: expect.any(String) },
        });
        await expect(manager.stop(summary.dir, "backend")).rejects.toThrow(/not running/);

        // Resume: the model comes from session.yaml when the request names none.
        const resumed = await manager.add(summary, { name: "backend" });
        const again = JSON.parse(readFileSync(args_file, "utf8")) as { argv: string[] };
        expect(again.argv).toContain("claude-x");
        expect(again.argv).toContain("backend");
        await manager.stop_all();
        await resumed.exited;
        delete process.env["FAKE_PI_ARGS_FILE"];
    });

    // A worktree is under the session directory, so pi does not read the files above the
    // repo. The start of an agent copies them into the session file.
    it("copies the context file above a session's repo into the session file", async () => {
        const summary = create_session(home, { title: "Inherited" });
        mkdirSync(join(summary.path, "agents", "lead"), { recursive: true });
        writeFileSync(join(summary.path, "agents", "lead", "BRIEF.md"), "# lead\n");
        const acme = join(realpathSync(home.root), "acme");
        mkdirSync(join(acme, "backend"), { recursive: true });
        writeFileSync(join(acme, "AGENTS.md"), "Do not write to the production database.\n");
        summary.session.repos["backend"] = { path: join(acme, "backend"), changed: false };
        const manager = new AgentManager(
            home,
            new PiRpcHarness({ pi: () => FAKE_PI }),
            new EventBus(),
        );

        await manager.add(summary, { name: "lead" });
        const agents_file = readFileSync(join(summary.path, "AGENTS.md"), "utf8");
        expect(agents_file).toContain(`## Instructions from \`${join(acme, "AGENTS.md")}\``);
        expect(agents_file).toContain("Do not write to the production database.");
        expect(agents_file).toContain(`${summary.path}/MISSION.md`);
        await manager.stop_all();
    });

    // R9: the Agents view tells done from failed from stopped by `ended`; a resume clears it.
    it("records how a process ended, and clears it on resume", async () => {
        const summary = create_session(home, { title: "Ended" });
        const bus = new EventBus();
        const events: SpinnerEvent[] = [];
        bus.subscribe((event) => events.push(event));
        const now = () => new Date("2026-11-04T10:00:00Z");
        const manager = new AgentManager(
            home,
            new PiRpcHarness({ pi: () => FAKE_PI }),
            bus,
            { now },
        );
        const agent = () =>
            (parse(readFileSync(join(summary.path, "session.yaml"), "utf8")) as Session)
                .agents["worker"];

        const handle = await manager.add(summary, { name: "worker" });
        expect(await handle.prompt("exit")).toBe("started");
        await until(() => events.some((event) => event.type === "agent.exited"));
        expect(agent()?.ended).toEqual({ code: 0, at: "2026-11-04T10:00:00.000Z" });

        const resumed = await manager.add(summary, { name: "worker" });
        expect(agent()?.process).toBe("idle");
        expect(agent()?.ended).toBeUndefined();
        await manager.stop_all();
        await resumed.exited;
    });

    it("down leaves a hosted lead running", async () => {
        const summary = create_session(home, { title: "Down keeps lead" });
        const manager = new AgentManager(
            home,
            new PiRpcHarness({ pi: () => FAKE_PI }),
            new EventBus(),
            {},
        );
        const handle = await manager.add(summary, { name: "lead" });
        try {
            const record = readFileSync(agent_pid_path(summary.path, "lead"), "utf8");
            expect(record).toContain(String(handle.pid));
            expect(record).toContain("started");
            await down(
                { home, cwd: home.root, gh: () => Promise.reject(new Error("no gh")) },
                summary,
                () => undefined,
            );
            expect(manager.running(summary.dir)).toEqual(["lead"]);
            expect(process_alive(handle.pid)).toBe(true);
        } finally {
            await manager.stop_all();
            await handle.exited;
        }
        expect(existsSync(agent_pid_path(summary.path, "lead"))).toBe(false);
    });

    it("notify_all starts a turn of an idle agent and enters the turn of a busy one", async () => {
        const summary = create_session(home, { title: "Notice" });
        mkdirSync(join(summary.path, "agents", "backend"), { recursive: true });
        writeFileSync(join(summary.path, "agents", "backend", "BRIEF.md"), "# backend\n");
        const bus = new EventBus();
        const said: string[] = [];
        let settled = 0;
        bus.subscribe((event) => {
            if (event.type === "agent.settled") {
                settled += 1;
            }
            if (event.type === "agent.event" && event.event.type === "message_end") {
                said.push(JSON.stringify(event.event.message.content));
            }
        });
        const harness = new PiRpcHarness({ pi: () => FAKE_PI, extension: null });
        const manager = new AgentManager(home, harness, bus);
        const handle = await manager.add(summary, { name: "backend" });

        // Idle: the notice starts a turn, alone. A text that waits for the operator's next
        // prompt does not ride on it.
        manager.queue_for_next_prompt(summary.dir, "backend", "a queued note");
        expect(await manager.notify_all(summary.dir, "the stack job failed")).toEqual(["backend"]);
        await until(() => settled === 1);
        expect(said.at(-1)).toContain('"echo: the stack job failed"');
        expect(manager.pending_for(summary.dir, "backend")).toEqual(["a queued note"]);

        // Busy: the notice enters the running turn; the fake lists what it was steered with.
        expect(await handle.steer("slow work")).toBe("started");
        expect(await manager.notify_all(summary.dir, "the doc changed")).toEqual(["backend"]);
        await until(() => settled === 2);
        await handle.steer("steers?");
        await until(() => settled === 3);
        expect(said.at(-1)).toContain(String.raw`steers: [\"the doc changed\"]`);
        expect(await manager.notify_all("other-session", "x")).toEqual([]);
        await manager.stop_all();
    });

    it("appends the brief itself without an extension; the lead gets its role", async () => {
        const summary = create_session(home, { title: "Plain" });
        mkdirSync(join(summary.path, "agents", "lead"), { recursive: true });
        writeFileSync(join(summary.path, "agents", "lead", "BRIEF.md"), "# lead\n");
        const args_file = join(home.root, "args.json");
        process.env["FAKE_PI_ARGS_FILE"] = args_file;
        const harness = new PiRpcHarness({ pi: () => FAKE_PI, extension: null });
        const manager = new AgentManager(home, harness, new EventBus());
        await manager.add(summary, { name: "lead" });
        const spawned = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
        expect(spawned.argv).toContain("--append-system-prompt");
        expect(spawned.argv).not.toContain("--extension");
        expect(spawned.env["SPINNER_ROLE"]).toBe("lead");
        await manager.stop_all();
        delete process.env["FAKE_PI_ARGS_FILE"];
    });

    it("applies settings.yaml: default_model comes before config.yaml", async () => {
        const summary = create_session(home, { title: "Settings" });
        mkdirSync(join(summary.path, "agents", "backend"), { recursive: true });
        writeFileSync(join(summary.path, "agents", "backend", "BRIEF.md"), "# backend\n");
        writeFileSync(
            join(home.root, "settings.yaml"),
            "theme: system\ndefault_model: openai/gpt-s\nagents:\n  harness: tty\n",
        );
        const args_file = join(home.root, "args.json");
        process.env["FAKE_PI_ARGS_FILE"] = args_file;
        // An `agents.harness` an old settings file still carries chooses nothing.
        const harness = new PiRpcHarness({ pi: () => FAKE_PI, default_model: "x/config" });
        const manager = new AgentManager(home, harness, new EventBus());
        await manager.add(summary, { name: "backend" });
        const spawned = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
        expect(spawned.argv).toContain("gpt-s");
        expect(spawned.argv).not.toContain("config");
        const yaml = parse(readFileSync(join(summary.path, "session.yaml"), "utf8")) as Session;
        expect(yaml.agents["backend"]).toMatchObject({ harness: "rpc", model: "openai/gpt-s" });
        await manager.stop_all();

        // The request's model still wins over the setting.
        await manager.add(summary, { name: "backend", model: "anthropic/claude-r" });
        const again = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
        expect(again.argv).toContain("claude-r");
        await manager.stop_all();
        delete process.env["FAKE_PI_ARGS_FILE"];
    });

    it("gives an unnamed worker the subagent model, and the lead the default", async () => {
        const summary = create_session(home, { title: "Subagent model" });
        for (const name of ["backend", "lead"]) {
            mkdirSync(join(summary.path, "agents", name), { recursive: true });
            writeFileSync(join(summary.path, "agents", name, "BRIEF.md"), `# ${name}\n`);
        }
        writeFileSync(
            join(home.root, "settings.yaml"),
            [
                "theme: system",
                "default_model: openai/gpt-s",
                "default_thinking: low",
                "subagent_model: openrouter/openai/gpt-sub",
                "subagent_thinking: high",
                "",
            ].join("\n"),
        );
        const args_file = join(home.root, "args.json");
        process.env["FAKE_PI_ARGS_FILE"] = args_file;
        const harness = new PiRpcHarness({ pi: () => FAKE_PI });
        const manager = new AgentManager(home, harness, new EventBus());
        await manager.add(summary, { name: "backend" });
        const worker = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
        expect(worker.argv).toContain("openai/gpt-sub");
        await manager.add(summary, { name: "lead" });
        const lead = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
        expect(lead.argv).toContain("gpt-s");
        expect(lead.argv).not.toContain("openai/gpt-sub");
        const yaml = parse(readFileSync(join(summary.path, "session.yaml"), "utf8")) as Session;
        expect(yaml.agents["backend"]).toMatchObject({ thinking: "high" });
        expect(yaml.agents["lead"]).toMatchObject({ thinking: "low" });
        await manager.stop_all();
        delete process.env["FAKE_PI_ARGS_FILE"];
    });
});

// Goal: a lead's pi-subagents children take the operator's subagent choice, and a running
// agent takes a changed choice without a restart. Method: build the overlay from a pi
// config dir with routing overrides, then refresh it, and read what pi-subagents would read.
describe("the subagent choice in an agent's pi settings", () => {
    const saved = process.env["PI_CODING_AGENT_DIR"];
    let dir = "";
    const user_settings = {
        theme: "dark",
        subagents: {
            agentOverrides: {
                builder: { model: "x/routed", thinking: "medium", fallbackModels: ["x/b"] },
                scout: { tools: "read" },
            },
        },
    };

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "spinner-pi-subagents-"));
        process.env["PI_CODING_AGENT_DIR"] = join(dir, "user");
        mkdirSync(join(dir, "user"));
        writeFileSync(join(dir, "user", "settings.json"), JSON.stringify(user_settings));
    });

    afterEach(() => {
        if (saved === undefined) {
            delete process.env["PI_CODING_AGENT_DIR"];
        } else {
            process.env["PI_CODING_AGENT_DIR"] = saved;
        }
        rmSync(dir, { recursive: true, force: true });
    });

    function overlay_settings(overlay: string): Record<string, unknown> {
        return JSON.parse(readFileSync(join(overlay, "settings.json"), "utf8")) as Record<
            string,
            unknown
        >;
    }

    it("keeps the operator's routing when there is no choice", () => {
        const settings = overlay_settings(pi_idle_overlay(join(dir, "agent")));
        expect(settings["subagents"]).toEqual(user_settings.subagents);
        expect(settings[SPINNER_SUBAGENTS_KEY]).toBeUndefined();
    });

    it("gives every child the choice, each override too, and drops the old fallbacks", () => {
        const choice = { model: "openrouter/openai/gpt-sub", thinking: "high" as const };
        const settings = overlay_settings(pi_idle_overlay(join(dir, "agent"), choice));
        expect(settings["subagents"]).toEqual({
            defaultModel: "openrouter/openai/gpt-sub",
            defaultThinking: "high",
            agentOverrides: {
                builder: { model: "openrouter/openai/gpt-sub", thinking: "high" },
                scout: { tools: "read", model: "openrouter/openai/gpt-sub", thinking: "high" },
            },
        });
        expect(settings[SPINNER_SUBAGENTS_KEY]).toEqual(choice);
        expect(settings["theme"]).toBe("dark");
        expect(settings["retry"]).toEqual({ maxRetries: PI_RETRIES_MAX });
    });

    it("sets only the thinking level when only that is chosen", () => {
        const settings = with_subagent_defaults(user_settings, { thinking: "xhigh" });
        expect(settings["subagents"]).toEqual({
            defaultThinking: "xhigh",
            agentOverrides: {
                builder: { model: "x/routed", thinking: "xhigh", fallbackModels: ["x/b"] },
                scout: { tools: "read", thinking: "xhigh" },
            },
        });
    });

    it("rewrites the overlays of the sessions given, and skips a session without agents", () => {
        const session = join(dir, "session");
        const overlay = pi_idle_overlay(join(session, "agents", "lead", "pi"));
        mkdirSync(join(dir, "empty"));
        const written = refresh_pi_overlays([session, join(dir, "empty")], {
            model: "a/changed",
        });
        expect(written).toBe(1);
        expect(overlay_settings(overlay)[SPINNER_SUBAGENTS_KEY]).toEqual({ model: "a/changed" });
        refresh_pi_overlays([session], {});
        expect(overlay_settings(overlay)[SPINNER_SUBAGENTS_KEY]).toBeUndefined();
    });
});

describe("the subagent run directory of a lead", () => {
    it("pi_spawn_plan adds the exclusion and the run directory only when one is given", () => {
        const summary = create_session(home, { title: "Plan" });
        const brief = join(summary.path, "BRIEF.md");
        writeFileSync(brief, "# lead\n");
        const input = {
            name: "lead",
            cwd: summary.path,
            model: undefined,
            role: "lead" as const,
            brief,
            pi_dir: join(summary.path, "agents", "lead", "pi"),
            session_dir: summary.path,
        };
        const options = { pi: () => FAKE_PI, extension: null };
        const runs = join(summary.path, "egm-runs");
        const plan = pi_spawn_plan({ ...input, subagent_runs: runs }, options);
        const exclude_at = plan.extra_args.indexOf("--exclude-tools");
        expect(plan.extra_args[exclude_at + 1]).toBe("subagents_enable");
        expect(plan.env).toMatchObject({ PI_SUBAGENTS_TEMP_ROOT: runs });
        const plain = pi_spawn_plan(input, options);
        expect(plain.extra_args).not.toContain("--exclude-tools");
        expect(Object.keys(plain.env ?? {})).not.toContain("PI_SUBAGENTS_TEMP_ROOT");
        // Nothing of the EGM time is passed any more.
        expect(plan.extra_args).not.toContain("--skill");
        expect(Object.keys(plan.env ?? {}).filter((key) => key.includes("EGM"))).toEqual([]);
    });

    it("AgentManager gives it to a lead whose pi has pi-subagents, never to a worker", async () => {
        const pi_dir = mkdtempSync(join(tmpdir(), "spinner-pi-"));
        writeFileSync(join(pi_dir, "settings.json"), '{"packages":["npm:pi-subagents"]}');
        const saved = process.env["PI_CODING_AGENT_DIR"];
        process.env["PI_CODING_AGENT_DIR"] = pi_dir;
        const args_file = join(home.root, "args.json");
        process.env["FAKE_PI_ARGS_FILE"] = args_file;
        try {
            const summary = create_session(home, { title: "Runs" });
            const harness = new PiRpcHarness({ pi: () => FAKE_PI });
            const manager = new AgentManager(home, harness, new EventBus());
            await manager.add(summary, { name: "lead", brief: "# lead" });
            const lead = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
            expect(lead.argv).toContain("subagents_enable");
            const runs = join(summary.path, "egm-runs");
            expect(lead.env).toMatchObject({ PI_SUBAGENTS_TEMP_ROOT: runs });
            expect(existsSync(runs)).toBe(true);
            // The session's AGENTS.md names no EGM directory any more.
            expect(readFileSync(join(summary.path, "AGENTS.md"), "utf8")).not.toContain("EGM");

            await manager.add(summary, { name: "backend", brief: "# backend" });
            const worker = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
            expect(worker.argv).not.toContain("subagents_enable");
            expect(Object.keys(worker.env)).not.toContain("PI_SUBAGENTS_TEMP_ROOT");
            await manager.stop_all();

            // Without pi-subagents in the pi settings the lead gets neither.
            writeFileSync(join(pi_dir, "settings.json"), '{"packages":[]}');
            const bare = create_session(home, { title: "Bare" });
            await manager.add(bare, { name: "lead", brief: "# lead" });
            const plain = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
            expect(plain.argv).not.toContain("subagents_enable");
            expect(existsSync(join(bare.path, "egm-runs"))).toBe(false);
            await manager.stop_all();
        } finally {
            delete process.env["FAKE_PI_ARGS_FILE"];
            if (saved === undefined) {
                delete process.env["PI_CODING_AGENT_DIR"];
            } else {
                process.env["PI_CODING_AGENT_DIR"] = saved;
            }
        }
    });
});

describe("the environment of a spawned agent", () => {
    it("drops another agent's inherited variables and keeps the daemon's settings", async () => {
        // A daemon started inside a pi-subagents child inherits the first three; with them
        // every agent's Spinner extension would stay off. A daemon started from a lead's
        // shell inherits the rest: the lead's run directory (r3.7).
        const inherited = {
            PI_SUBAGENT_CHILD: "1",
            PI_SUBAGENT_PARENT_SESSION: "parent",
            PI_SUBAGENT_EXTRA_AGENT_DIRS: "/inherited/agents",
            PI_SUBAGENTS_TEMP_ROOT: "/lead/egm-runs",
        };
        const kept = { SPINNER_PI: "/opt/pi", SPINNER_HOME: "/daemon/home" };
        const saved = { ...process.env };
        Object.assign(process.env, inherited, kept);
        const args_file = join(home.root, "args.json");
        process.env["FAKE_PI_ARGS_FILE"] = args_file;
        try {
            const summary = create_session(home, { title: "Child" });
            const harness = new PiRpcHarness({ pi: () => FAKE_PI });
            const bus = new EventBus();
            const manager = new AgentManager(home, harness, bus);
            await manager.add(summary, { name: "backend", brief: "# backend" });
            const spawned = JSON.parse(readFileSync(args_file, "utf8")) as Spawned;
            for (const key of Object.keys(inherited)) {
                expect(Object.keys(spawned.env)).not.toContain(key);
            }
            // The child gets an overlay of the daemon's pi dir with the idle timeout set.
            const overlay = spawned.env["PI_CODING_AGENT_DIR"] ?? "";
            expect(overlay).toContain("idle-config");
            const settings = JSON.parse(readFileSync(join(overlay, "settings.json"), "utf8")) as {
                httpIdleTimeoutMs?: number;
                retry?: { maxRetries?: number };
            };
            expect(settings.httpIdleTimeoutMs).toBe(240_000);
            // A provider's rate limit outlasts pi's three tries; the agent gets eight.
            expect(settings.retry?.maxRetries).toBe(8);
            expect(spawned.env["SPINNER_ROLE"]).toBe("worker");
            expect(spawned.env).toMatchObject(kept);
            await manager.stop_all();
        } finally {
            const keys = [...Object.keys(inherited), ...Object.keys(kept), "FAKE_PI_ARGS_FILE"];
            for (const key of keys) {
                if (saved[key] === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = saved[key];
                }
            }
        }
    });

    it("keeps the PI_SUBAGENTS_TEMP_ROOT the plan sets for a lead", () => {
        process.env["PI_SUBAGENTS_TEMP_ROOT"] = "/inherited/runs";
        process.env["PI_SUBAGENT_CHILD"] = "1";
        try {
            const summary = create_session(home, { title: "Lead" });
            const brief = join(summary.path, "BRIEF.md");
            writeFileSync(brief, "# lead\n");
            const runs = join(summary.path, "egm-runs");
            const plan = pi_spawn_plan(
                {
                    name: "lead",
                    cwd: summary.path,
                    model: undefined,
                    role: "lead",
                    brief,
                    pi_dir: join(summary.path, "agents", "lead", "pi"),
                    session_dir: summary.path,
                    subagent_runs: runs,
                },
                { pi: () => FAKE_PI, extension: null },
            );
            const env = child_env(plan);
            expect(env["PI_SUBAGENTS_TEMP_ROOT"]).toBe(runs);
            expect(Object.keys(env)).not.toContain("PI_SUBAGENT_CHILD");
        } finally {
            delete process.env["PI_SUBAGENTS_TEMP_ROOT"];
            delete process.env["PI_SUBAGENT_CHILD"];
        }
    });
});

// Goal: an agent's pi tries a failed model call long enough for a rate limit to pass, and
// the operator's own retry settings still win. Method: write a pi config dir, build the
// overlay from it, and read the settings the agent would get.
describe("the retry count in an agent's pi settings", () => {
    const saved = process.env["PI_CODING_AGENT_DIR"];
    let dir = "";

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "spinner-pi-config-"));
        process.env["PI_CODING_AGENT_DIR"] = join(dir, "user");
        mkdirSync(join(dir, "user"));
    });

    afterEach(() => {
        if (saved === undefined) {
            delete process.env["PI_CODING_AGENT_DIR"];
        } else {
            process.env["PI_CODING_AGENT_DIR"] = saved;
        }
        rmSync(dir, { recursive: true, force: true });
    });

    function overlay_retry(user_settings: string | null): unknown {
        if (user_settings !== null) {
            writeFileSync(join(dir, "user", "settings.json"), user_settings);
        }
        const overlay = pi_idle_overlay(join(dir, "agent"));
        const settings = JSON.parse(readFileSync(join(overlay, "settings.json"), "utf8")) as {
            retry?: unknown;
        };
        return settings.retry;
    }

    it("is eight when the operator set none, with or without a settings file", () => {
        expect(PI_RETRIES_MAX).toBe(8);
        expect(overlay_retry(null)).toEqual({ maxRetries: 8 });
        expect(overlay_retry('{"theme":"dark"}')).toEqual({ maxRetries: 8 });
    });

    it("keeps the operator's own count and his other retry settings", () => {
        expect(overlay_retry('{"retry":{"maxRetries":2,"baseDelayMs":500}}'))
            .toEqual({ maxRetries: 2, baseDelayMs: 500 });
        expect(overlay_retry('{"retry":{"baseDelayMs":500}}'))
            .toEqual({ maxRetries: 8, baseDelayMs: 500 });
    });

    it("reads a retry block of another shape as none", () => {
        expect(overlay_retry('{"retry":"often"}')).toEqual({ maxRetries: 8 });
    });
});

describe("events_of_transcript", () => {
    it("keeps user, assistant and toolResult messages as message_end, drops the rest", () => {
        const text = [
            JSON.stringify({ type: "session", version: 3 }),
            JSON.stringify({ type: "model_change", provider: "a" }),
            JSON.stringify({ type: "message", message: { role: "system", content: "s" } }),
            JSON.stringify({
                type: "message",
                message: { role: "user", content: "u", timestamp: 1 },
            }),
            "not json",
            "",
        ].join("\n");
        expect(events_of_transcript(text)).toEqual([
            { type: "message_end", message: { role: "user", content: "u", timestamp: 1 } },
        ]);
    });
});

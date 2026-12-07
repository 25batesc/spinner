// Goal: the daemon notices a tool call that does nothing and says so once; a plain sleep
// reads as one and raises nothing; nothing is ever stopped (the operator, 2026-12-06:
// "1.yes 2. yes. 3. yes." to tell-only and no automatic stop). Method: the fake pi with a
// call that stays open, a clock seam, a process-table seam and `tick_steps`; one test with
// the real `ps` and a real shell below the fake pi.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STEP_IDLE_NOTICE_MS } from "@spinner/protocol";
import { EventBus } from "../event-bus.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session } from "../store/session-store.js";
import { PiRpcHarness } from "./harness.js";
import { AgentManager, type AgentManagerOptions } from "./manager.js";
import { activity_of, empty_silence, note_silence } from "./silence.js";
import { read_process_table, type ProcessRow } from "./step-watch.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const MINUTE = 60_000;

let home: SpinnerHome;
let now = 0;
let aborts = "";
/** What the process seam answers; null is a `ps` that failed. */
let table: ProcessRow[] | null = [];
let samples = 0;

beforeEach(() => {
    chmodSync(FAKE_PI, 0o755);
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-step-")) });
    now = 1_000_000;
    table = [];
    samples = 0;
    aborts = join(home.root, "aborts");
    process.env["FAKE_PI_ABORTS_FILE"] = aborts;
});

afterEach(() => {
    delete process.env["FAKE_PI_ABORTS_FILE"];
    rmSync(home.root, { recursive: true, force: true });
});

function manager(options: AgentManagerOptions = {}): {
    agents: AgentManager;
    notices: string[];
    published: string[];
} {
    const notices: string[] = [];
    const published: string[] = [];
    const agents = new AgentManager(home, new PiRpcHarness({ pi: () => FAKE_PI }), new EventBus(), {
        now: () => new Date(now),
        watch_ms: 0,
        log: () => undefined,
        sample_processes: () => {
            samples += 1;
            return Promise.resolve(table);
        },
        ...options,
    });
    agents.set_notifier((title, message) => notices.push(`${title}: ${message}`));
    agents.set_on_activity((dir) => published.push(dir));
    return { agents, notices, published };
}

async function until(check: () => boolean): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > 5_000) {
            throw new Error("condition not met");
        }
        await new Promise((resolve_) => setTimeout(resolve_, 10));
    }
}

/** A session whose lead is in a tool call that stays open; answers the dir and pi's pid. */
async function held(agents: AgentManager, prompt = "hold-tool"): Promise<[string, number]> {
    const summary = create_session(home, { title: "Look" });
    const handle = await agents.add(summary, { name: "lead", brief: "# lead\n" });
    await handle.prompt(prompt);
    await until(() => agents.activity(summary.dir)["lead"]?.kind === "tool");
    return [summary.dir, handle.pid];
}

/** A shell below `pi` and a script below the shell, with the script's CPU time so far. */
function hung(pi: number, cpu_ms: number): ProcessRow[] {
    return [
        { pid: 9001, ppid: pi, cpu_ms: 10, started: now, command: "/bin/sh -c node look.mjs" },
        { pid: 9002, ppid: 9001, cpu_ms, started: now, command: "node look.mjs" },
    ];
}

async function minutes(agents: AgentManager, count: number): Promise<void> {
    for (let minute = 0; minute < count; minute += 1) {
        now += MINUTE;
        await agents.tick_steps();
    }
}

describe("the start of a step", () => {
    it("is the call's own start, which no later event moves", () => {
        const state = empty_silence();
        note_silence(state, { type: "agent_start" }, 1_000, {});
        const call = { toolCallId: "c1", toolName: "bash", args: { command: "node look.mjs" } };
        note_silence(state, { type: "tool_execution_start", ...call }, 2_000, {});
        // pi says `queue_update` when the operator's message is queued for the turn.
        note_silence(state, { type: "queue_update", steering: ["hello"], followUp: [] }, 9_000, {});
        const partialResult = { content: [] };
        note_silence(state, { type: "tool_execution_update", ...call, partialResult }, 9_500, {});
        const row = activity_of(state, new Date(10_000));
        expect(row?.since).toBe(new Date(9_500).toISOString());
        expect(row?.step_since).toBe(new Date(2_000).toISOString());
        expect(state.tools[0]?.event_at).toBe(9_500);
    });

    it("stays when a message is queued for the running turn", async () => {
        const { agents } = manager();
        const [dir] = await held(agents);
        const began = agents.activity(dir)["lead"]?.step_since;
        expect(began).toBe(new Date(now).toISOString());
        now += 20 * MINUTE;
        await agents.get(dir, "lead")?.steer("are you there?");
        await until(() => agents.activity(dir)["lead"]?.since === new Date(now).toISOString());
        expect(agents.activity(dir)["lead"]?.step_since).toBe(began);
        await agents.stop_all();
    });
});

describe("a step that does nothing", () => {
    it("is not looked at while the agent rests or the call is young", async () => {
        const { agents } = manager();
        await agents.tick_steps();
        const [dir] = await held(agents);
        now += MINUTE;
        await agents.tick_steps();
        expect(samples).toBe(0);
        expect(agents.activity(dir)["lead"]?.step).toBeUndefined();
        now += MINUTE;
        await agents.tick_steps();
        expect(samples).toBe(1);
        await agents.stop_all();
    });

    it("reads idle with the time, tells him once at the bound, and stops nothing", async () => {
        const { agents, notices, published } = manager();
        const [dir, pi] = await held(agents);
        table = hung(pi, 500);
        await minutes(agents, 2);
        const first = now;
        expect(agents.activity(dir)["lead"]?.step).toBeUndefined();
        const shown = published.length;
        await minutes(agents, 1);
        expect(agents.activity(dir)["lead"]?.step).toEqual({
            kind: "idle", since: new Date(first).toISOString(),
        });
        expect(published.length).toBe(shown + 1);
        await minutes(agents, STEP_IDLE_NOTICE_MS / MINUTE - 2);
        expect(notices).toEqual([]);
        await minutes(agents, 1);
        expect(notices).toEqual(["Look: a step has done nothing for 15 min"]);
        await minutes(agents, 30);
        expect(notices).toHaveLength(1);
        // Tell only: the turn runs, the call is open, and pi was never asked to abort.
        expect(agents.is_busy(dir, "lead")).toBe(true);
        expect(agents.activity(dir)["lead"]?.kind).toBe("tool");
        expect(existsSync(aborts)).toBe(false);
        expect(spawnSync("ps", ["-p", String(pi)]).status).toBe(0);
        await agents.stop_all();
    });

    it("loses the warning by itself when activity returns, and is not told twice", async () => {
        const { agents, notices, published } = manager();
        const [dir, pi] = await held(agents);
        table = hung(pi, 500);
        await minutes(agents, 20);
        expect(notices).toHaveLength(1);
        const shown = published.length;
        table = hung(pi, 30_500);
        await minutes(agents, 1);
        expect(agents.activity(dir)["lead"]?.step).toBeUndefined();
        expect(published.length).toBe(shown + 1);
        const active = now;
        await minutes(agents, 20);
        expect(agents.activity(dir)["lead"]?.step).toEqual({
            kind: "idle", since: new Date(active).toISOString(),
        });
        expect(notices).toHaveLength(1);
        await agents.stop_all();
    });

    it("is not known when the process table cannot be read", async () => {
        const { agents, notices } = manager();
        const [dir, pi] = await held(agents);
        table = hung(pi, 500);
        await minutes(agents, 5);
        expect(agents.activity(dir)["lead"]?.step?.kind).toBe("idle");
        table = null;
        await minutes(agents, 30);
        expect(agents.activity(dir)["lead"]?.step).toBeUndefined();
        expect(notices).toEqual([]);
        await agents.stop_all();
    });

    it("is forgotten when the call ends", async () => {
        const { agents } = manager();
        const [dir, pi] = await held(agents);
        table = hung(pi, 500);
        await minutes(agents, 5);
        await agents.get(dir, "lead")?.abort();
        await until(() => !agents.is_busy(dir, "lead"));
        expect(agents.activity(dir)["lead"]).toBeUndefined();
        await agents.tick_steps();
        expect(samples).toBe(4);
        await agents.stop_all();
    });
});

describe("a step that sleeps on purpose", () => {
    it("reads sleeping until its end and raises nothing, then idle like any other", async () => {
        const { agents, notices } = manager();
        const [dir, pi] = await held(agents);
        const began = now;
        table = [
            { pid: 9001, ppid: pi, cpu_ms: 0, started: began, command: "/bin/sh -c sleep 7200; x" },
            { pid: 9002, ppid: 9001, cpu_ms: 0, started: began, command: "sleep 7200" },
        ];
        await minutes(agents, 3);
        expect(agents.activity(dir)["lead"]?.step).toEqual({
            kind: "sleeping", until: new Date(began + 7_200_000).toISOString(),
        });
        await minutes(agents, 116);
        expect(agents.activity(dir)["lead"]?.step?.kind).toBe("sleeping");
        expect(notices).toEqual([]);
        await minutes(agents, 2);
        expect(agents.activity(dir)["lead"]?.step?.kind).toBe("idle");
        await minutes(agents, 16);
        expect(notices).toEqual(["Look: a step has done nothing for 15 min"]);
        await agents.stop_all();
    });
});

const has_ps = spawnSync("ps", ["-p", String(process.pid)]).status === 0;

describe.skipIf(!has_ps)("with the real process table", () => {
    it("reads a real sleep below the fake pi as sleeping", async () => {
        // A minute of 150 ms: the call is looked at from 300 ms on.
        const { agents, notices } = manager({
            now: () => new Date(), step_minute_ms: 150, sample_processes: read_process_table,
        });
        const [dir] = await held(agents, "hold-bash sleep 30 & wait");
        const state = (): string => agents.activity(dir)["lead"]?.step?.kind ?? "none";
        const look = async (): Promise<void> => {
            await new Promise((resolve_) => setTimeout(resolve_, 160));
            await agents.tick_steps();
        };
        const deadline = Date.now() + 5_000;
        while (state() !== "sleeping" && Date.now() < deadline) {
            await look();
        }
        expect(state()).toBe("sleeping");
        expect(notices).toEqual([]);
        await agents.stop_all();
    }, 15_000);
});

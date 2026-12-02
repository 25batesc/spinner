// Goal: a model call with no events is aborted and continued; a tool call is left alone;
// two restarts then stall with one notice; a clock jump restarts at once; a paused session
// is not restarted. Method: a fake pi, an injected clock, and `tick_watch`.
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SpinnerEvent } from "@spinner/protocol";
import { EventBus } from "../event-bus.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session } from "../store/session-store.js";
import { PiRpcHarness } from "./harness.js";
import { AgentManager } from "./manager.js";
import { MODEL_SILENCE_MS, RESTART_PROMPT } from "./silence.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const SILENCE_MS = 50;

let home: SpinnerHome;
let now = 0;

beforeEach(() => {
    chmodSync(FAKE_PI, 0o755);
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-stall-")) });
    now = 1_000_000;
});

afterEach(() => {
    rmSync(home.root, { recursive: true, force: true });
});

function manager(blocks: (dir: string) => boolean = () => false): {
    agents: AgentManager;
    events: SpinnerEvent[];
    notices: string[];
} {
    const bus = new EventBus();
    const events: SpinnerEvent[] = [];
    bus.subscribe((event) => events.push(event));
    const notices: string[] = [];
    const agents = new AgentManager(home, new PiRpcHarness({ pi: () => FAKE_PI }), bus, {
        now: () => new Date(now),
        silence_ms: SILENCE_MS,
        watch_ms: 0,
        log: () => undefined,
    });
    agents.set_blocks_wake(blocks);
    agents.set_notifier((_title, message) => notices.push(message));
    return { agents, events, notices };
}

/** fake-pi's stdout is a real child. 5 s covers scheduling on a loaded machine. */
async function until(check: () => boolean): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > 5_000) {
            throw new Error("condition not met");
        }
        await new Promise((resolve_) => setTimeout(resolve_, 10));
    }
}

async function add(agents: AgentManager, name = "lead"): Promise<string> {
    const summary = create_session(home, { title: "Stall" });
    await agents.add(summary, { name, brief: `# ${name}\n` });
    return summary.dir;
}

describe("the model watchdog", () => {
    it("aborts a silent model call and continues the turn", async () => {
        const { agents, events } = manager();
        const dir = await add(agents);
        await agents.get(dir, "lead")?.prompt("hold-model");
        await until(() => agents.is_busy(dir, "lead"));
        now += SILENCE_MS;
        await agents.tick_watch();
        await until(() => events.some((event) =>
            event.type === "agent.event" &&
            event.event.type === "ui_notify" &&
            event.event.message.includes("restarted")));
        await until(() => events.some((event) =>
            event.type === "agent.event" &&
            event.event.type === "message_end" &&
            JSON.stringify(event.event).includes(RESTART_PROMPT)));
        await agents.stop_all();
        agents.close_watch();
    });

    it("leaves a long tool call alone", async () => {
        const { agents, notices } = manager();
        const dir = await add(agents);
        await agents.get(dir, "lead")?.prompt("hold-tool");
        await until(() => agents.is_busy(dir, "lead"));
        // `agent_start` marks the turn busy before the tool event is folded. Waiting on
        // busy alone races the activity kind.
        await until(() => agents.activity(dir)["lead"]?.kind === "tool");
        now += MODEL_SILENCE_MS;
        await agents.tick_watch();
        expect(agents.is_busy(dir, "lead")).toBe(true);
        expect(notices).toEqual([]);
        expect(agents.activity(dir)["lead"]?.kind).toBe("tool");
        await agents.stop_all();
        agents.close_watch();
    });

    it("restarts twice, then marks stalled and notifies once", async () => {
        const { agents, notices } = manager();
        const dir = await add(agents);
        await agents.get(dir, "lead")?.prompt("hold-model");
        await until(() => agents.is_busy(dir, "lead"));
        now += SILENCE_MS;
        await agents.tick_watch();
        await until(() => agents.is_busy(dir, "lead"));
        now += SILENCE_MS;
        await agents.tick_watch();
        await until(() => agents.is_busy(dir, "lead"));
        now += SILENCE_MS;
        await agents.tick_watch();
        await until(() => notices.length === 1);
        expect(notices).toEqual(["lead stalled: the model stopped answering"]);
        expect(agents.activity(dir)["lead"]?.kind).toBe("stalled");
        now += SILENCE_MS;
        await agents.tick_watch();
        expect(notices).toHaveLength(1);
        await agents.stop_all();
        agents.close_watch();
    });

    it("treats a clock jump as a hang at once", async () => {
        const { agents, events } = manager();
        const dir = await add(agents);
        await agents.get(dir, "lead")?.prompt("hold-model");
        await until(() => agents.is_busy(dir, "lead"));
        await agents.tick_watch();
        now += 120_000;
        await agents.tick_watch();
        await until(() => events.some((event) =>
            event.type === "agent.event" && event.event.type === "ui_notify"));
        await agents.stop_all();
        agents.close_watch();
    });

    it("does not restart a paused session", async () => {
        const { agents, notices, events } = manager(() => true);
        const dir = await add(agents);
        await agents.get(dir, "lead")?.prompt("hold-model");
        await until(() => agents.is_busy(dir, "lead"));
        const before = events.length;
        now += SILENCE_MS * 4;
        await agents.tick_watch();
        expect(events.length).toBe(before);
        expect(notices).toEqual([]);
        expect(agents.is_busy(dir, "lead")).toBe(true);
        await agents.stop_all();
        agents.close_watch();
    });
});

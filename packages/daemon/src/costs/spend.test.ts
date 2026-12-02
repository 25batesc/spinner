// Goal: a session with no spending limit behaves as before. When a turn's cost reaches the
// limit the turn is interrupted, the session is paused, and one notice is raised. While
// paused an operator prompt is refused, and an inbox wake and an agent steer do not start a
// turn; they are delivered in order after the limit is raised. A limit at or below the cost
// is refused. The 80% notice fires once. A restart keeps the pause. A session's own `none`
// beats the default. An idle session over the limit is paused only when a turn would start.
// Method: a daemon on a scratch home with the fake pi, transcripts the ledger prices, and
// the fake's abort file.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { Session, SessionResponse, SpinnerEvent } from "@spinner/protocol";
import { SPEND_RESUME_NOTICE } from "../costs/spend.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session } from "../store/session-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let events: SpinnerEvent[];
let banners: string[];
let aborts: string;

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "spinner-spend-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home") });
    mkdirSync(home.root, { recursive: true });
    aborts = join(root, "aborts.txt");
    writeFileSync(aborts, "");
    process.env["FAKE_PI_ABORTS_FILE"] = aborts;
    banners = [];
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        notify: async (_title, message) => {
            banners.push(message);
        },
        ui_dir: null,
        observe_interval_ms: 60_000,
        usage_interval_ms: 60_000,
        costs_refold_ms: 60_000,
        pi: FAKE_PI,
        cwd: root,
    });
    base = `http://127.0.0.1:${daemon.port}`;
    events = [];
    daemon.bus.subscribe((event) => events.push(event));
});

afterEach(async () => {
    delete process.env["FAKE_PI_ABORTS_FILE"];
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function until(check: () => boolean): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > 5_000) {
            throw new Error("timed out");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

function yaml_of(dir: string): Session {
    return parse(readFileSync(join(home.sessions, dir, "session.yaml"), "utf8")) as Session;
}

function write_cost(dir: string, agent: string, usd: number): void {
    const folder = join(home.sessions, dir, "agents", agent, "pi");
    mkdirSync(folder, { recursive: true });
    const line = {
        type: "message",
        timestamp: "2026-11-30T12:00:00.000Z",
        message: {
            role: "assistant",
            content: [{ type: "text", text: "ok" }],
            provider: "anthropic",
            model: "claude-x",
            timestamp: 1,
            usage: {
                input: 1,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd },
            },
        },
    };
    writeFileSync(join(folder, "spend.jsonl"), `${JSON.stringify(line)}\n`);
}

async function add(dir: string, name = "lead"): Promise<void> {
    const response = await call("POST", `/sessions/${dir}/agents`, { name });
    expect(response.status).toBe(201);
}

async function refold(): Promise<void> {
    const response = await call("GET", "/costs");
    expect(response.status).toBe(200);
}

async function session_of(dir: string): Promise<SessionResponse> {
    const response = await call("GET", `/sessions/${dir}`);
    return (await response.json()) as SessionResponse;
}

function echoes(): string[] {
    const lines: string[] = [];
    for (const event of events) {
        if (event.type !== "agent.event" || event.event.type !== "message_update") {
            continue;
        }
        const delta = event.event.assistantMessageEvent;
        if (delta.type === "text_delta") {
            lines.push(delta.delta);
        }
    }
    return lines;
}

// These tests stop and start a daemon and wait on timers. On a loaded machine one of them can
// take longer than the 5 s default, so the bound is wider here.
describe("spending limit", { timeout: 20_000 }, () => {
    it("changes nothing when no limit is set", async () => {
        const summary = create_session(home, { title: "Open" });
        await add(summary.dir);
        write_cost(summary.dir, "lead", 50);
        await refold();
        const prompt = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "hello",
            source: "operator",
        });
        expect(prompt.status).toBe(200);
        expect(yaml_of(summary.dir).paused).toBeUndefined();
        expect(banners).toEqual([]);
        const view = await session_of(summary.dir);
        expect(view.session.summary.session.paused).toBeUndefined();
        expect(view.session.spend_limit_usd).toBeNull();
    });

    it("interrupts a turn that crosses the limit, writes paused, and notifies once", async () => {
        const summary = create_session(home, { title: "Hot" });
        await add(summary.dir);
        const started = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "hold",
            source: "operator",
        });
        expect(started.status).toBe(200);
        await until(() => events.some(
            (event) => event.type === "agent.event" && event.event.type === "agent_start",
        ));
        write_cost(summary.dir, "lead", 4);
        const saved = await call("PUT", "/settings", {
            theme: "system",
            sessions: { spend_limit_usd: 2 },
        });
        expect(saved.status).toBe(200);
        await until(() => yaml_of(summary.dir).paused !== undefined);
        const paused = yaml_of(summary.dir).paused;
        expect(paused).toMatchObject({ reason: "spend", cost_usd: 4, limit_usd: 2 });
        expect(paused?.interrupted).toEqual(["lead"]);
        await until(() => readFileSync(aborts, "utf8").includes("abort"));
        const view = await session_of(summary.dir);
        expect(view.session.summary.session.paused?.reason).toBe("spend");
        const updated = events.some((event) => event.type === "session.updated"
            && event.session === summary.dir
            && event.data.summary.session.paused?.reason === "spend");
        expect(updated).toBe(true);
        const paused_banners = banners.filter((line) => line.startsWith("Paused at"));
        expect(paused_banners).toEqual(["Paused at its spending limit: $4.00 of $2.00"]);
        await refold();
        expect(banners.filter((line) => line.startsWith("Paused"))).toHaveLength(1);
    });

    it("holds an inbox wake and a steer, then delivers them after a raise", async () => {
        const summary = create_session(home, { title: "Held" });
        await add(summary.dir);
        write_cost(summary.dir, "lead", 3);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 1 } });
        await refold();
        expect(yaml_of(summary.dir).paused).toBeUndefined();
        const refused = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "spend more",
            source: "operator",
        });
        expect(refused.status).toBe(409);
        const refusal = await refused.text();
        expect(refusal).toMatch(/paused at its spending limit/i);
        expect(refusal).toMatch(/spend-limit/);
        expect(yaml_of(summary.dir).paused?.reason).toBe("spend");
        const before = echoes().length;
        const inbox = await call("POST", `/sessions/${summary.dir}/inbox`, {
            from: "lead",
            to: "lead",
            subject: "handoff",
            text: "the queued handoff",
        });
        expect(inbox.status).toBe(201);
        const steer = await call("POST", `/sessions/${summary.dir}/agents/lead/steer`, {
            text: "the queued steer",
        });
        expect(steer.status).toBe(200);
        expect(await steer.json()).toMatchObject({ disposition: "queued" });
        expect(echoes()).toHaveLength(before);
        expect(yaml_of(summary.dir).paused?.held?.map((item) => item.text)).toEqual([
            expect.stringContaining("the queued handoff"),
            "the queued steer",
        ]);
        const low = await call("POST", `/sessions/${summary.dir}/spend-limit`, { limit_usd: 3 });
        expect(low.status).toBe(400);
        expect(await low.text()).toMatch(/above this session's current cost/);
        expect(yaml_of(summary.dir).paused?.reason).toBe("spend");
        const raised = await call("POST", `/sessions/${summary.dir}/spend-limit`, {
            limit_usd: 20,
        });
        expect(raised.status).toBe(200);
        expect(yaml_of(summary.dir).paused).toBeUndefined();
        expect(yaml_of(summary.dir).spend_limit_usd).toBe(20);
        const again = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "continue",
            source: "operator",
        });
        expect(again.status).toBe(200);
        await until(() => echoes().some((line) => line.includes("continue")));
        const joined = echoes().join("\n");
        const handoff = joined.indexOf("the queued handoff");
        const steered = joined.indexOf("the queued steer");
        const next = joined.indexOf("continue");
        expect(handoff).toBeGreaterThanOrEqual(0);
        expect(steered).toBeGreaterThan(handoff);
        expect(next).toBeGreaterThan(steered);
    });

    it("lifts the pause when the limit is removed", async () => {
        const summary = create_session(home, { title: "Clear" });
        await add(summary.dir);
        write_cost(summary.dir, "lead", 2);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 1 } });
        const refused = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "no",
            source: "operator",
        });
        expect(refused.status).toBe(409);
        const cleared = await call("POST", `/sessions/${summary.dir}/spend-limit`, {
            limit_usd: null,
        });
        expect(cleared.status).toBe(200);
        expect(yaml_of(summary.dir).paused).toBeUndefined();
        expect(yaml_of(summary.dir).spend_limit_usd).toBe("none");
        const prompt = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "go",
            source: "operator",
        });
        expect(prompt.status).toBe(200);
    });

    it("notifies at 80% once per limit value", async () => {
        const summary = create_session(home, { title: "Warm" });
        await add(summary.dir);
        write_cost(summary.dir, "lead", 8.5);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 10 } });
        await refold();
        // The notice is sent when the limit is applied to a cost already folded. Waiting on
        // the banner, not on the PUT returning, covers the notifier's own turn.
        await until(() => banners.length > 0);
        expect(banners).toEqual(["80 % of its spending limit: $8.50 of $10.00"]);
        expect(yaml_of(summary.dir).paused).toBeUndefined();
        await refold();
        expect(banners).toHaveLength(1);
        const view = await session_of(summary.dir);
        expect(view.session.spend_limit_usd).toBe(10);
    });

    it("keeps the pause across a restart and does not deliver on adopt", async () => {
        const summary = create_session(home, { title: "Restart" });
        await add(summary.dir);
        write_cost(summary.dir, "lead", 6);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 1 } });
        expect((await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "no",
            source: "operator",
        })).status).toBe(409);
        await call("POST", `/sessions/${summary.dir}/inbox`, {
            from: "lead", to: "lead", subject: "later", text: "after restart",
        });
        expect(yaml_of(summary.dir).paused?.held).toHaveLength(1);
        await daemon.close();
        events = [];
        daemon = await start_daemon({
            home,
            port: 0,
            log: () => undefined,
            poll_seconds: 0,
            notify: async (_title, message) => {
                banners.push(message);
            },
            ui_dir: null,
            observe_interval_ms: 60_000,
            pi: FAKE_PI,
            cwd: root,
        });
        base = `http://127.0.0.1:${daemon.port}`;
        daemon.bus.subscribe((event) => events.push(event));
        await until(() => yaml_of(summary.dir).agents["lead"]?.process !== "exited");
        expect(yaml_of(summary.dir).paused?.reason).toBe("spend");
        const refused = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "still no",
            source: "operator",
        });
        expect(refused.status).toBe(409);
        expect(echoes().some((line) => line.includes("after restart"))).toBe(false);
        const lifted = await call("POST", `/sessions/${summary.dir}/spend-limit`, {
            limit_usd: null,
        });
        expect(lifted.status).toBe(200);
        await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "now",
            source: "operator",
        });
        await until(() => echoes().some((line) => line.includes("now")));
        expect(echoes().join("\n")).toContain("after restart");
    });

    it("lets a session's own none beat the default", async () => {
        const summary = create_session(home, { title: "Exempt" });
        await add(summary.dir);
        write_cost(summary.dir, "lead", 9);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 1 } });
        const cleared = await call("POST", `/sessions/${summary.dir}/spend-limit`, {
            limit_usd: null,
        });
        expect(cleared.status).toBe(200);
        await refold();
        const prompt = await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "free",
            source: "operator",
        });
        expect(prompt.status).toBe(200);
        expect(yaml_of(summary.dir).paused).toBeUndefined();
        expect(yaml_of(summary.dir).spend_limit_usd).toBe("none");
    });

    it("asks a running subagent to stop when the session pauses", async () => {
        const summary = create_session(home, { title: "Child" });
        await add(summary.dir);
        const run = join(summary.path, "egm-runs", "async-subagent-runs", "r-1");
        mkdirSync(run, { recursive: true });
        writeFileSync(join(run, "status.json"), JSON.stringify({
            runId: "r-1",
            state: "running",
            steps: [{ status: "running", agent: "scout" }],
        }));
        write_cost(summary.dir, "lead", 3);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 1 } });
        expect((await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "go",
            source: "operator",
        })).status).toBe(409);
        const stop = join(run, "control", "stop-requests");
        const names = (await import("node:fs")).readdirSync(stop);
        expect(names.some((name) => name.endsWith(".json"))).toBe(true);
        const body = JSON.parse(readFileSync(join(stop, names[0] ?? ""), "utf8")) as {
            type: string;
        };
        expect(body.type).toBe("stop");
    });

    it("puts the resume notice on the next prompt of an interrupted agent", async () => {
        const summary = create_session(home, { title: "Resume" });
        await add(summary.dir);
        expect((await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "ask confirm",
            source: "operator",
        })).status).toBe(200);
        await until(() => events.some(
            (event) => event.type === "agent.event" && event.event.type === "agent_start",
        ));
        write_cost(summary.dir, "lead", 5);
        await call("PUT", "/settings", { theme: "system", sessions: { spend_limit_usd: 1 } });
        await until(() => readFileSync(aborts, "utf8").includes("abort"));
        const lifted = await call("POST", `/sessions/${summary.dir}/spend-limit`, {
            limit_usd: 40,
        });
        expect(lifted.status).toBe(200);
        await call("POST", `/sessions/${summary.dir}/agents/lead/prompt`, {
            text: "onward",
            source: "operator",
        });
        await until(() => echoes().some((line) => line.includes("onward")));
        const joined = echoes().join("\n");
        expect(joined).toContain(SPEND_RESUME_NOTICE);
        expect(joined.indexOf(SPEND_RESUME_NOTICE)).toBeLessThan(joined.indexOf("onward"));
    });
});

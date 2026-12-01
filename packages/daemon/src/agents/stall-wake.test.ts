// Goal: each wake kind starts a turn with the right text; timeout, cancel and the bound of
// 5 hold; a wake survives restart; a paused session does not check; a hung command is killed;
// a wake during a turn is delivered after it. Method: the public route, the fake pi, a temp home.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import type { Session, SpinnerEvent } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon, type DaemonOptions } from "../server.js";
import { create_session, type SessionSummary } from "../store/session-store.js";
import { asking_excerpt, OPERATOR_ASK_PHRASES } from "./waiting.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let events: SpinnerEvent[];
let now = Date.parse("2026-11-30T18:00:00Z");

function options(extra: Partial<DaemonOptions> = {}): DaemonOptions {
    return {
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        pi: FAKE_PI,
        extension: null,
        now: () => new Date(now),
        watch_ms: 0,
        wake_tick_ms: 0,
        wake_kill_ms: 200,
        ...extra,
    };
}

async function boot(extra: Partial<DaemonOptions> = {}): Promise<void> {
    daemon = await start_daemon(options(extra));
    events = [];
    daemon.bus.subscribe((event) => events.push(event));
}

afterEach(async () => {
    if (daemon !== undefined) {
        await daemon.close();
    }
    daemon = undefined as unknown as Daemon;
    if (root !== undefined) {
        rmSync(root, { recursive: true, force: true });
    }
    root = undefined as unknown as string;
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`http://127.0.0.1:${daemon.port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function until(check: () => boolean): Promise<void> {
    for (let poll = 0; poll < 200; poll += 1) {
        if (check()) {
            return;
        }
        await new Promise((resolve_) => setTimeout(resolve_, 15));
    }
    throw new Error("condition not met");
}

function echo(agent: string): string {
    let text = "";
    for (const event of events) {
        const mine = event.type === "agent.event" && event.agent === agent;
        if (!mine || event.event.type !== "message_end") {
            continue;
        }
        const message = event.event.message;
        const first = Array.isArray(message.content) ? message.content[0] : undefined;
        if (message.role === "assistant" && first?.type === "text") {
            text = first.text;
        }
    }
    return text;
}

async function lead(): Promise<SessionSummary> {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-wake-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home") });
    await boot();
    const summary = create_session(home, { title: "Wake" });
    const added = await call("POST", `/sessions/${summary.dir}/agents`, {
        name: "lead",
        brief: "# lead\n",
    });
    expect(added.status).toBe(201);
    await until(() => !daemon.agents.is_busy(summary.dir, "lead"));
    return summary;
}

async function wake(dir: string, body: Record<string, unknown>): Promise<Response> {
    return call("POST", `/sessions/${dir}/agents/lead/wake`, body);
}

// These tests stop and start a daemon and wait on timers. On a loaded machine one of them can
// take longer than the 5 s default, so the bound is wider here.
describe("wake", { timeout: 20_000 }, () => {
    it("fires a file, a command and a time, and the timeout", async () => {
        const summary = await lead();
        const file = join(summary.path, "LOOP_DONE");
        expect((await wake(summary.dir, {
            command: "when", when: "file", path: file, note: "replay done",
        })).status).toBe(200);
        writeFileSync(file, "done\n");
        await daemon.wakes.tick();
        await until(() => echo("lead").includes("Spinner: wake w1: replay done. The file exists."));

        expect((await wake(summary.dir, {
            command: "when", when: "command", run: "printf 'ok\\n'", note: "checks",
        })).status).toBe(200);
        await until(() => !daemon.agents.is_busy(summary.dir, "lead"));
        await daemon.wakes.tick();
        await until(() => echo("lead").includes("The command exited 0"));
        expect(echo("lead")).toContain("ok");

        expect((await wake(summary.dir, {
            command: "when", when: "at", in_minutes: 0, note: "the hour",
        })).status).toBe(200);
        await until(() => !daemon.agents.is_busy(summary.dir, "lead"));
        await daemon.wakes.tick();
        await until(() => echo("lead").includes("The time came."));

        expect((await wake(summary.dir, {
            command: "when", when: "at", in_minutes: 30, note: "later", timeout_minutes: 1,
        })).status).toBe(200);
        await until(() => !daemon.agents.is_busy(summary.dir, "lead"));
        now += 2 * 60_000;
        await daemon.wakes.tick();
        await until(() => echo("lead").includes("Timed out after"));
    });

    it("cancels, refuses a sixth, and survives a restart", async () => {
        const summary = await lead();
        for (let count = 0; count < 5; count += 1) {
            const sent = await wake(summary.dir, {
                command: "when", when: "at", in_minutes: 30, note: `n${count}`,
            });
            expect(sent.status).toBe(200);
        }
        expect((await wake(summary.dir, {
            command: "when", when: "at", in_minutes: 30, note: "sixth",
        })).status).toBe(400);
        const cancelled = await wake(summary.dir, { command: "cancel", id: "w1" });
        expect(await cancelled.json()).toMatchObject({ text: "Cancelled w1." });
        const file = join(summary.path, "marker");
        expect((await wake(summary.dir, {
            command: "when", when: "file", path: file, note: "after restart",
        })).status).toBe(200);
        await daemon.close();
        writeFileSync(file, "x\n");
        await boot();
        await until(() => daemon.agents.running(summary.dir).includes("lead"));
        await daemon.wakes.tick();
        const page = await call("GET", `/sessions/${summary.dir}/agents/lead/transcript`);
        const body = await page.text();
        const seen = echo("lead").includes("after restart") || body.includes("after restart");
        expect(seen).toBe(true);
    });

    it("does not check a paused session, kills a hung command, and waits out a turn", async () => {
        const summary = await lead();
        const file = join(summary.path, "session.yaml");
        const session = parse(readFileSync(file, "utf8")) as Session;
        session.paused = { reason: "spend", at: "2026-11-30T18:00:00Z", cost_usd: 9, limit_usd: 1 };
        writeFileSync(file, stringify(session));
        expect((await wake(summary.dir, {
            command: "when", when: "command", run: "printf hi", note: "paused",
        })).status).toBe(200);
        await daemon.wakes.tick();
        expect(echo("lead")).not.toContain("paused");
        delete session.paused;
        writeFileSync(file, stringify(session));
        expect((await wake(summary.dir, { command: "cancel", id: "w1" })).status).toBe(200);

        expect((await wake(summary.dir, {
            command: "when", when: "command", run: "sleep 30", note: "hung",
        })).status).toBe(200);
        const started = Date.now();
        await daemon.wakes.tick();
        await until(() => Date.now() - started > 250);
        expect(echo("lead")).not.toContain("hung");

        await until(() => !daemon.agents.is_busy(summary.dir, "lead"));
        const marker = join(summary.path, "mid");
        expect((await wake(summary.dir, {
            command: "when", when: "file", path: marker, note: "after the turn",
        })).status).toBe(200);
        await daemon.agents.get(summary.dir, "lead")?.prompt("hold");
        await until(() => daemon.agents.is_busy(summary.dir, "lead"));
        writeFileSync(marker, "x\n");
        await daemon.wakes.tick();
        expect(echo("lead")).not.toContain("after the turn");
        await call("POST", `/sessions/${summary.dir}/agents/lead/abort`, {});
        await until(() => echo("lead").includes("after the turn"));
    });
});

describe("asking the operator", () => {
    it("matches the measured endings", () => {
        const samples: [string, boolean][] = [
            [
                "Nothing wakes me when it finishes, so send me status after 22:50 UTC " +
                    "if you have not heard from me",
                true,
            ],
            ["Which do you want?", true],
            ["Should I land it", true],
            ["Do you want the short fix?", true],
            ["Let me know when the box is free.", true],
            ["Tell me which branch.", true],
            ["Waiting for you to pick.", true],
            ["Your call on the name.", true],
            ["The tests are green.", false],
        ];
        for (const [text, asks] of samples) {
            const excerpt = asking_excerpt({ asked: false, text });
            expect(excerpt !== null).toBe(asks);
        }
        expect(OPERATOR_ASK_PHRASES).toContain("send me");
    });
});

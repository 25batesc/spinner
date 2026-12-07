// Goal: the session view carries the fact of a turn that ended on a model error, so a row
// can say it for a chat that was never opened; `POST …/model-retry` starts the turn again
// or ends the daemon's tries; and the operator's own message ends them. Method: a daemon
// on a temporary home with the fake pi, through its routes.
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    MODEL_RETRY_PROMPT,
    type AgentActivity,
    type SessionsResponse,
    type SpinnerEvent,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session } from "../store/session-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const START = Date.parse("2026-12-07T10:00:00.000Z");

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let events: SpinnerEvent[];
let now = START;

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-refused-routes-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home") });
    now = START;
    daemon = await start_daemon({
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
    });
    events = [];
    daemon.bus.subscribe((event) => events.push(event));
});

afterEach(async () => {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`http://127.0.0.1:${daemon.port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
    for (let poll = 0; poll < 300; poll += 1) {
        if (await check()) {
            return;
        }
        await new Promise((resolve_) => setTimeout(resolve_, 15));
    }
    throw new Error("condition not met");
}

/** What `GET /sessions` says the lead of `dir` does. */
async function shown(dir: string): Promise<AgentActivity | undefined> {
    const body = (await (await call("GET", "/sessions")).json()) as SessionsResponse;
    return body.sessions.find((view) => view.summary.dir === dir)?.activity?.["lead"];
}

function sent(text: string): number {
    return events.filter((event) =>
        event.type === "agent.event" &&
        event.event.type === "message_end" &&
        event.event.message.role === "user" &&
        JSON.stringify(event.event.message.content).includes(text)).length;
}

/** A session whose lead's turn ended on a rate limit that pi gave up on. */
async function refused(prompt = "outage 4"): Promise<string> {
    const { dir } = create_session(home, { title: "Refund flow" });
    const added = await call("POST", `/sessions/${dir}/agents`, {
        name: "lead", brief: "# lead\n", message: prompt,
    });
    expect(added.status).toBe(201);
    await until(async () => (await shown(dir))?.kind === "refused");
    return dir;
}

describe("POST /sessions/:dir/agents/:name/model-retry", { timeout: 20_000 }, () => {
    it("starts the turn again now, and the view then says nothing of the error", async () => {
        const dir = await refused();
        expect(await shown(dir)).toMatchObject({
            kind: "refused",
            model_error: {
                state: "scheduled", at: new Date(START + 5 * 60_000).toISOString(),
            },
        });
        const retry = `/sessions/${dir}/agents/lead/model-retry`;
        expect((await call("POST", retry, { command: "later" })).status).toBe(400);
        expect((await call("POST", "/sessions/none/agents/lead/model-retry", {
            command: "now",
        })).status).toBe(404);
        const started = await call("POST", retry, { command: "now" });
        expect(await started.json()).toEqual({ ok: true, disposition: "started" });
        await until(() => sent(MODEL_RETRY_PROMPT) === 1);
        await until(async () => (await shown(dir)) === undefined);
    });

    it("ends the daemon's tries, and a stopped agent is a 409", async () => {
        const dir = await refused();
        const retry = `/sessions/${dir}/agents/lead/model-retry`;
        expect((await call("POST", retry, { command: "stop" })).status).toBe(200);
        expect((await shown(dir))?.model_error).toMatchObject({ state: "ended", why: "stopped" });
        now += 3 * 60 * 60_000;
        await daemon.agents.tick_retries();
        expect(sent(MODEL_RETRY_PROMPT)).toBe(0);
        expect((await call("POST", `/sessions/${dir}/agents/lead/stop`)).status).toBe(200);
        const stopped = await call("POST", retry, { command: "now" });
        expect(stopped.status).toBe(409);
        expect(await shown(dir)).toBeUndefined();
    });
});

describe("the operator's message to an agent the daemon tries again", { timeout: 20_000 }, () => {
    it("is the next turn: the tries end, and his Stop ends them too", async () => {
        const spoke = await refused();
        const prompt = await call("POST", `/sessions/${spoke}/agents/lead/prompt`, {
            text: "are you there?", source: "operator",
        });
        expect(prompt.status).toBe(200);
        await until(() => sent("are you there?") === 1);
        await until(async () => (await shown(spoke)) === undefined);
        const held = await refused();
        expect((await call("POST", `/sessions/${held}/agents/lead/abort`)).status).toBe(200);
        expect((await shown(held))?.model_error).toMatchObject({ state: "ended", why: "stopped" });
        now += 3 * 60 * 60_000;
        await daemon.agents.tick_retries();
        expect(sent(MODEL_RETRY_PROMPT)).toBe(0);
    });
});

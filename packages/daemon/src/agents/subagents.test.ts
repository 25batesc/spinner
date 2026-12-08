// Goal: the watcher of the lead's subagents reads pi-subagents' files: a documented
// `status.json` parses, missing step fields get their defaults, each status word maps to its
// row state, `read_runs` keeps the newest 200 runs, the steps list as rows with their cost,
// and the poll timer stops after the settle window. Also the two shapes pi-subagents 0.84.0
// writes: a workflow run whose steps are their own child runs shows each step once, and a
// foreground run (only `subagent-artifacts/`) shows as running, done, or stopped once the
// lead's turn ended.
// Also: the run directory a lead gets (only with pi-subagents in the pi settings), and the
// route that serves one step's transcript.
// Method: real files in a scratch home made by `create_session`; the lead's busy flag is a
// stub `is_busy`, the clock is a fake `now`, and the timer is driven by `tick` calls.
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionSummary } from "@spinner/protocol";
import { GOLDFISH_RUNS_MAX, GOLDFISH_SETTLE_POLL_MS } from "@spinner/protocol";
import { EventBus } from "../event-bus.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session } from "../store/session-store.js";
import {
    chip_state,
    child_key,
    GoldfishWatcher,
    mount_subagent_routes,
    parse_status,
    subagent_runs_dir,
    subagent_views,
    subagents_installed,
    read_runs,
    session_runs,
} from "./subagents.js";

let root: string;
let home: SpinnerHome;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spinner-goldfish-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home") });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

/** A status file in the documented shape (`docs/observability.md`), one step per agent. */
function status(run: string, state: string, steps: Record<string, unknown>[]): unknown {
    return {
        lifecycleArtifactVersion: 3,
        runId: run,
        mode: "single",
        state,
        startedAt: 1000,
        steps,
    };
}

function write_run(session: string, run: string, json: unknown, mtime_s = 1000): void {
    const dir = join(session, "egm-runs", "async-subagent-runs", run);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "status.json"), JSON.stringify(json));
    utimesSync(dir, mtime_s, mtime_s);
}

function session_with(title: string): SessionSummary {
    return create_session(home, { title: `CSV ${title}` });
}

describe("parse_status", () => {
    it("reads a documented status file with one step", () => {
        const step = {
            agent: "egm-zoom-out",
            status: "running",
            model: "anthropic/claude",
            tokens: { input: 10, output: 90, total: 100 },
            startedAt: 1001,
            lastActivityAt: 1500,
            sessionFile: "/s/agents/lead/pi/x/run-0/session.jsonl",
        };
        expect(parse_status(status("r-1", "running", [step]))).toEqual({
            run: "r-1",
            state: "running",
            started: 1000,
            ended: null,
            foreground: false,
            steps: [
                {
                    index: 0,
                    agent: "egm-zoom-out",
                    status: "running",
                    model: "anthropic/claude",
                    tokens: 100,
                    started: 1001,
                    ended: null,
                    last_activity: 1500,
                    session_file: "/s/agents/lead/pi/x/run-0/session.jsonl",
                    child_run: null,
                },
            ],
        });
    });

    it("gives a bare step the defaults; refuses a file without runId or steps", () => {
        const parsed = parse_status({ id: "r-2", steps: [{}] });
        expect(parsed?.run).toBe("r-2");
        expect(parsed?.state).toBe("");
        expect(parsed?.ended).toBeNull();
        expect(parsed?.steps[0]).toEqual({
            index: 0,
            agent: "",
            status: "",
            model: null,
            tokens: 0,
            started: null,
            ended: null,
            last_activity: null,
            session_file: null,
            child_run: null,
        });
        expect(parse_status({ steps: [] })).toBeNull();
        expect(parse_status({ runId: "r-3" })).toBeNull();
        expect(parse_status("text")).toBeNull();
    });

    it("reads endedAt from the run and per step", () => {
        const parsed = parse_status({
            runId: "r-done",
            state: "complete",
            startedAt: 10_000,
            endedAt: 70_000,
            steps: [{ agent: "builder", status: "complete", startedAt: 10_000, endedAt: 65_000 }],
        });
        expect(parsed?.ended).toBe(70_000);
        expect(parsed?.steps[0]?.ended).toBe(65_000);
    });
});

describe("chip_state", () => {
    it("maps each pi-subagents word, and an unknown word by the run's state", () => {
        const table: [string, string, string][] = [
            ["queued", "running", "queued"],
            ["pending", "running", "queued"],
            ["running", "complete", "running"],
            ["complete", "complete", "done"],
            ["completed", "running", "done"],
            ["failed", "failed", "failed"],
            ["rejected", "complete", "failed"],
            ["stopped", "stopped", "stopped"],
            ["paused", "running", "stopped"],
            ["launching", "running", "running"],
            ["launching", "complete", "failed"],
            ["", "", "failed"],
        ];
        for (const [word, run_state, expected] of table) {
            expect(chip_state(word, run_state), `${word} in ${run_state}`).toBe(expected);
        }
        expect(child_key("r-1", 2)).toBe("r-1/2");
    });
});

describe("read_runs", () => {
    it("keeps the newest 200 run directories and skips unreadable files", () => {
        const session = join(root, "s");
        for (let index = 0; index < GOLDFISH_RUNS_MAX + 5; index += 1) {
            const run = `run-${String(index).padStart(3, "0")}`;
            const json = {
                ...(status(run, "complete", [{ agent: "egm-style" }]) as object),
                startedAt: index,
            };
            write_run(session, run, json, 1000 + index);
        }
        const broken = join(session, "egm-runs", "async-subagent-runs", "broken");
        mkdirSync(broken, { recursive: true });
        writeFileSync(join(broken, "status.json"), "{ not json");
        utimesSync(broken, 5000, 5000);
        const runs = read_runs(join(session, "egm-runs"));
        expect(runs).toHaveLength(GOLDFISH_RUNS_MAX - 1);
        expect(runs[0]?.run).toBe("run-204");
        expect(runs.some((run) => run.run === "run-005")).toBe(false);
        expect(read_runs(join(root, "absent", "egm-runs"))).toEqual([]);
    });

    it("shows each Goldfish of a workflow run once, under its own child run", () => {
        const session = join(root, "s");
        const steps = ["c-1", "c-2"].map((child) => ({
            agent: "egm-design",
            status: "completed",
            runId: child,
        }));
        write_run(session, "w-1", { runId: "w-1", mode: "workflow", state: "complete", steps });
        write_run(
            session,
            "c-1",
            status("c-1", "complete", [{ agent: "egm-design", status: "complete" }]),
        );
        const runs = read_runs(join(session, "egm-runs"));
        const ids = runs.flatMap((run) => run.steps.map((step) => child_key(run.run, step.index)));
        // c-2 has no directory yet, so the workflow's step 1 stands for it.
        expect(ids.sort()).toEqual(["c-1/0", "w-1/1"]);
    });

    it("reads a foreground run from the lead's artifacts: running, then done", () => {
        const summary = session_with("brainstorm");
        const pi = join(summary.path, "agents", "lead", "pi");
        const artifacts = join(pi, "subagent-artifacts");
        mkdirSync(artifacts, { recursive: true });
        const run = "59746629-755b-4973-b0ec-284528ff557f";
        writeFileSync(join(artifacts, `${run}_egm-zoom-out_0_transcript.jsonl`), "{}\n");
        const child = join(pi, "2026-11-03T01-39-57-647Z_lead", run, "run-0");
        mkdirSync(child, { recursive: true });
        writeFileSync(join(child, "session.jsonl"), "{}\n");
        let runs = session_runs(summary.path, true);
        expect(runs).toHaveLength(1);
        expect(runs[0]?.foreground).toBe(true);
        expect(runs[0]?.steps[0]?.agent).toBe("egm-zoom-out");
        expect(runs[0]?.steps[0]?.session_file).toBe(join(child, "session.jsonl"));
        expect(chip_state(runs[0]?.steps[0]?.status ?? "", runs[0]?.state ?? "")).toBe("running");
        // The lead's turn ended without the meta file: the step must not count as live.
        runs = session_runs(summary.path, false);
        expect(chip_state(runs[0]?.steps[0]?.status ?? "", runs[0]?.state ?? "")).toBe("stopped");
        const meta = { runId: run, exitCode: 0, model: "m/x", usage: { input: 5, output: 7 } };
        writeFileSync(join(artifacts, `${run}_egm-zoom-out_0_meta.json`), JSON.stringify(meta));
        runs = session_runs(summary.path, false);
        expect(runs[0]?.steps[0]).toMatchObject({ status: "complete", model: "m/x", tokens: 12 });
    });

    it("skips the artifacts of an async run, which its status file already shows", () => {
        const summary = session_with("brainstorm");
        const run = "aa5e8c51-7f3b-460b-aef8-c493dea09ea3";
        write_run(summary.path, run, status(run, "complete", [{ agent: "egm-zoom-out" }]));
        const artifacts = join(summary.path, "agents", "lead", "pi", "subagent-artifacts");
        mkdirSync(artifacts, { recursive: true });
        writeFileSync(join(artifacts, `${run}_egm-zoom-out_0_transcript.jsonl`), "{}\n");
        const runs = session_runs(summary.path, true);
        expect(runs.map((entry) => [entry.run, entry.foreground])).toEqual([[run, false]]);
    });
});

describe("GoldfishWatcher", () => {
    function watcher_with(
        busy: Set<string>,
        clock: { now: number },
        changes: string[],
    ): GoldfishWatcher {
        return new GoldfishWatcher({
            home,
            agents: { is_busy: (dir) => busy.has(dir) },
            bus: new EventBus(),
            on_change: async (dir) => {
                changes.push(dir);
            },
            log: () => undefined,
            now: () => clock.now,
        });
    }

    it("reports a change once per session, and lists the steps as rows", async () => {
        const a = session_with("brainstorm");
        const b = session_with("review");
        write_run(
            a.path,
            "a-1",
            status("a-1", "running", [{ agent: "egm-design", status: "running" }]),
        );
        const two = [
            { agent: "egm-style", status: "running" },
            { agent: "egm-critic", status: "queued" },
        ];
        write_run(b.path, "b-1", status("b-1", "running", two));
        const changes: string[] = [];
        const watcher = watcher_with(new Set([a.dir, b.dir]), { now: 0 }, changes);
        watcher.wake(a.dir);
        watcher.wake(b.dir);
        await watcher.tick(a.dir);
        await watcher.tick(b.dir);
        // The first tick of each session saw a change; the repeated ticks saw none.
        await watcher.tick(a.dir);
        expect(changes.sort()).toEqual([a.dir, b.dir]);
        watcher.close();
        expect(watcher.watching(a.dir)).toBe(false);
        // The agents table: one row per step, priced from the ledger's rows by `run/step`.
        const rows = subagent_views(b.path, true, { "b-1/0": { usd: 0.25 } });
        expect(rows.map((row) => [row.agent, row.persona, row.state, row.usd])).toEqual([
            ["egm-style", "style", "running", 0.25],
            ["egm-critic", "critic", "queued", 0],
        ]);
        // A step that is not an EGM persona is a subagent like any other.
        const done = [{ agent: "scout", status: "complete" }];
        write_run(a.path, "a-2", status("a-2", "complete", done));
        const scout = subagent_views(a.path, false, {}).find((row) => row.run === "a-2");
        expect(scout).toMatchObject({ agent: "scout", persona: null, state: "done", ended: null });
    });

    it("reports ended for done and failed runs, and null while running or absent", () => {
        const summary = session_with("end-times");
        const t0 = Date.UTC(2026, 11, 7, 10, 0, 0);
        const t1 = Date.UTC(2026, 11, 7, 10, 4, 0);
        const t2 = Date.UTC(2026, 11, 7, 10, 12, 0);
        // Running: ended stays null even if a stray endedAt exists on the file.
        write_run(summary.path, "r-running", {
            runId: "r-running", state: "running", startedAt: t0, endedAt: t1,
            steps: [{ agent: "builder", status: "running", startedAt: t0, lastActivityAt: t1 }],
        }, 1004);
        // Done: step endedAt wins over run endedAt; a step without one inherits run endedAt.
        write_run(summary.path, "r-done", {
            runId: "r-done", state: "complete", startedAt: t0, endedAt: t2,
            steps: [
                { agent: "builder", status: "complete", startedAt: t0, endedAt: t1 },
                { agent: "scout", status: "complete", startedAt: t0 },
            ],
        }, 1003);
        // Failed: reports endedAt from status.json.
        write_run(summary.path, "r-failed", {
            runId: "r-failed", state: "failed", startedAt: t0, endedAt: t1,
            steps: [{ agent: "builder", status: "failed", startedAt: t0, endedAt: t1 }],
        }, 1002);
        // Finished run with no endedAt: ended is null.
        write_run(summary.path, "r-no-end", {
            runId: "r-no-end", state: "complete", startedAt: t0,
            steps: [{
                agent: "builder", status: "complete", startedAt: t0, lastActivityAt: t1,
            }],
        }, 1001);
        // Old status.json shape (uses `id` and no endedAt): ended is null, not lastActivityAt.
        write_run(summary.path, "r-old", {
            id: "r-old", state: "complete", startedAt: t0,
            steps: [{ agent: "scout", status: "complete", lastActivityAt: t2 }],
        }, 1000);

        const rows = subagent_views(summary.path, true, {});
        const by_key = Object.fromEntries(rows.map((row) => [child_key(row.run, row.step), row]));
        expect(by_key["r-running/0"]?.ended).toBeNull();
        expect(by_key["r-done/0"]?.ended).toBe(new Date(t1).toISOString());
        expect(by_key["r-done/1"]?.ended).toBe(new Date(t2).toISOString());
        expect(by_key["r-failed/0"]?.ended).toBe(new Date(t1).toISOString());
        expect(by_key["r-no-end/0"]?.ended).toBeNull();
        expect(by_key["r-old/0"]?.ended).toBeNull();
    });

    it("stops the timer: lead idle, nothing running, settle window over", async () => {
        const summary = session_with("brainstorm");
        write_run(
            summary.path,
            "r-1",
            status("r-1", "complete", [{ agent: "egm-design", status: "complete" }]),
        );
        const clock = { now: 100_000 };
        const busy = new Set([summary.dir]);
        const bus = new EventBus();
        const watcher = new GoldfishWatcher({
            home,
            agents: { is_busy: (dir) => busy.has(dir) },
            bus,
            on_change: async () => undefined,
            log: () => undefined,
            now: () => clock.now,
        });
        const ts = new Date().toISOString();
        bus.publish({ type: "agent.settled", ts, session: summary.dir, agent: "lead" });
        expect(watcher.watching(summary.dir)).toBe(true);
        busy.clear();
        clock.now += GOLDFISH_SETTLE_POLL_MS - 1;
        await watcher.tick(summary.dir);
        expect(watcher.watching(summary.dir)).toBe(true);
        clock.now += 2;
        await watcher.tick(summary.dir);
        expect(watcher.watching(summary.dir)).toBe(false);
        watcher.close();
    });
});

describe("the lead's run directory", () => {
    /** A pi agent dir whose settings list `packages`; no settings file when undefined. */
    function pi_env(packages: unknown): NodeJS.ProcessEnv {
        const dir = mkdtempSync(join(root, "pi-"));
        if (packages !== undefined) {
            writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages }));
        }
        return { PI_CODING_AGENT_DIR: dir };
    }

    it("reads the packages list of the pi settings", () => {
        const installed = (packages: unknown): boolean => subagents_installed(pi_env(packages));
        expect(installed(["npm:pi-subagents"])).toBe(true);
        expect(installed(["npm:pi-subagents@0.83.0"])).toBe(true);
        expect(installed([{ source: "npm:pi-subagents" }])).toBe(true);
        expect(installed(["npm:pi-subagents-extra"])).toBe(false);
        expect(installed(["npm:@acme/pi-subagents-x"])).toBe(false);
        expect(installed([])).toBe(false);
        expect(installed(undefined)).toBe(false);
    });

    it("is made for a lead whose pi has pi-subagents, and only then", () => {
        const summary = session_with("runs");
        expect(subagent_runs_dir(summary, pi_env([]))).toBeNull();
        expect(existsSync(join(summary.path, "egm-runs"))).toBe(false);
        const dir = subagent_runs_dir(summary, pi_env(["npm:pi-subagents"]));
        expect(dir).toBe(join(summary.path, "egm-runs"));
        expect(existsSync(join(summary.path, "egm-runs"))).toBe(true);
    });
});

describe("GET /sessions/:dir/subagents/:run/:step/events", () => {
    it("answers a step's transcript, and 404 for what is not one of the session's", async () => {
        const summary = session_with("events");
        const pi = join(summary.path, "agents", "lead", "pi");
        mkdirSync(pi, { recursive: true });
        const inside = join(pi, "child.jsonl");
        const message = { role: "assistant", content: [{ type: "text", text: "found one" }] };
        writeFileSync(inside, `${JSON.stringify({ type: "message", message })}\n`);
        const outside = join(root, "outside.jsonl");
        writeFileSync(outside, "{}\n");
        const steps = [
            { agent: "scout", status: "complete", sessionFile: inside },
            { agent: "scout", status: "complete", sessionFile: outside },
        ];
        write_run(summary.path, "r-1", status("r-1", "complete", steps));
        const app = new Hono();
        mount_subagent_routes(app, home);
        const get = (path: string) => app.request(`/sessions/${path}`);

        const found = await get(`${summary.dir}/subagents/r-1/0/events`);
        expect(found.status).toBe(200);
        const body = (await found.json()) as { events: { type: string }[] };
        expect(body.events.map((event) => event.type)).toEqual(["message_end"]);
        // A transcript outside the session's `agents/` is never served.
        expect((await get(`${summary.dir}/subagents/r-1/1/events`)).status).toBe(404);
        expect((await get(`${summary.dir}/subagents/r-1/9/events`)).status).toBe(404);
        expect((await get(`${summary.dir}/subagents/nope/0/events`)).status).toBe(404);
        expect((await get("s999-none/subagents/r-1/0/events")).status).toBe(404);
    });
});


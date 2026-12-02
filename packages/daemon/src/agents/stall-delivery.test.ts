// Goal: a note past the wake bound, and a note to an agent that is not hosted, still arrives
// after a daemon restart. Old inbox files are not replayed. Method: public routes, a temp
// home, and a second daemon on that home.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { SpinnerEvent } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon, type DaemonOptions } from "../server.js";
import { create_session } from "../store/session-store.js";
import { INBOX_WAKES_MAX } from "./delivery.js";
import { read_delivery, undelivered_files } from "./delivery-disk.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let home: SpinnerHome;
let daemon: Daemon;
let events: SpinnerEvent[];
let now = Date.parse("2026-11-30T12:00:00Z");

function options(): DaemonOptions {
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
        inbox_window_ms: 60_000,
        on_bus: (bus) => {
            events = [];
            bus.subscribe((event) => events.push(event));
        },
    };
}

async function boot(): Promise<void> {
    daemon = await start_daemon(options());
}

afterEach(async () => {
    await daemon.close();
    rmSync(home.root, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`http://127.0.0.1:${daemon.port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/**
 * Waits on a real fake-pi child. A restart's turn is scheduled with the rest of the suite;
 * 15 s covers a 4-core runner and still fails when the note is never delivered.
 */
async function until(check: () => boolean): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > 15_000) {
            throw new Error("condition not met");
        }
        await new Promise((resolve_) => setTimeout(resolve_, 15));
    }
}

function echo(agent: string): string {
    let text = "";
    for (const event of events) {
        if (event.type !== "agent.event" || event.agent !== agent) {
            continue;
        }
        if (event.event.type !== "message_end") {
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

async function add(dir: string, name: string): Promise<void> {
    const added = await call("POST", `/sessions/${dir}/agents`, { name, brief: `# ${name}\n` });
    expect(added.status).toBe(201);
    await until(() => !daemon.agents.is_busy(dir, name));
}

// These tests stop and start a daemon and wait on timers. On a loaded machine one of them can
// take longer than the 5 s default, so the bound is wider here.
describe("durable inbox delivery", { timeout: 20_000 }, () => {
    it("delivers a note held past the wake bound after a restart", async () => {
        chmodSync(FAKE_PI, 0o755);
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-notes-")) });
        await boot();
        const summary = create_session(home, { title: "Notes" });
        await add(summary.dir, "lead");
        const subjects: string[] = [];
        for (let count = 0; count < INBOX_WAKES_MAX + 1; count += 1) {
            const subject = `report ${count}`;
            subjects.push(subject);
            const sent = await call("POST", `/sessions/${summary.dir}/inbox`, {
                from: "bot",
                to: "lead",
                subject,
                text: "done",
            });
            expect(sent.status).toBe(201);
            if (count < INBOX_WAKES_MAX) {
                await until(() => echo("lead").includes(subject));
            }
        }
        expect(echo("lead")).not.toContain(subjects[INBOX_WAKES_MAX]);
        await daemon.close();
        events = [];
        await boot();
        await until(() => daemon.agents.running(summary.dir).includes("lead"));
        await until(() => echo("lead").includes("report 6"));
        expect(echo("lead")).toContain("report 6");
        expect(echo("lead")).not.toContain("report 0");
    }, 30_000);

    it("does not replay inbox files older than the first cursor", async () => {
        chmodSync(FAKE_PI, 0o755);
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-old-")) });
        const summary = create_session(home, { title: "Old" });
        mkdirSync(join(summary.path, "inbox"), { recursive: true });
        const old = join(summary.path, "inbox", "120000-bot-lead.md");
        writeFileSync(old, "old note\n\nreplays done\n");
        utimesSync(old, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
        now = Date.now();
        await boot();
        await add(summary.dir, "lead");
        // The cursor is written at boot. An old file is not a delivery, so there is nothing
        // to wait for: a sleep here only hid a late echo.
        const record = read_delivery(summary.path);
        expect(record?.files ?? []).not.toContain("120000-bot-lead.md");
        expect(undelivered_files(summary.path)).not.toContain("120000-bot-lead.md");
        expect(echo("lead")).not.toContain("old note");
        now += 1_000;
        const sent = await call("POST", `/sessions/${summary.dir}/inbox`, {
            from: "bot",
            to: "lead",
            subject: "new note",
            text: "now",
        });
        expect(sent.status).toBe(201);
        await until(() => echo("lead").includes("new note"));
    });
});

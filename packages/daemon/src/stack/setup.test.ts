// Goal: the lead is hosted and has its first message before installs finish; setup steps
// advance; a failure skips the rest of that repo, tells the lead once, and retry runs only
// what failed; a restart marks a running setup interrupted; nothing to install is done at
// once; an old session.yaml without `setup` still loads.
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job, SessionView, SpinnerEvent } from "@spinner/protocol";
import { SETUP_INTERRUPTED } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { run_ok } from "./shell.js";
import { create_session, read_session, write_session } from "../store/session-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let events: SpinnerEvent[];

async function boot(): Promise<void> {
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        pi: FAKE_PI,
        cwd: root,
    });
    base = `http://127.0.0.1:${daemon.port}`;
    events = [];
    daemon.bus.subscribe((event) => events.push(event));
}

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-setup-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home") });
    await boot();
});

afterEach(async () => {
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

async function until(check: () => boolean, label: string): Promise<void> {
    for (let poll = 0; poll < 400; poll += 1) {
        if (check()) {
            return;
        }
        await new Promise((resolve_) => setTimeout(resolve_, 25));
    }
    throw new Error(`${label} not met`);
}

function job_finished(id: string): Job | null {
    const found = events.find((event) => event.type === "job.finished" && event.job === id);
    return found?.type === "job.finished" ? found.data : null;
}

function echo_has(text: string): boolean {
    return events.some((event) => {
        if (event.type !== "agent.event" || event.event.type !== "message_end") {
            return false;
        }
        const message = event.event.message;
        const first = Array.isArray(message.content) ? message.content[0] : undefined;
        return message.role === "assistant" && first?.type === "text" && first.text.includes(text);
    });
}

async function make_repo(path: string, lock: string): Promise<void> {
    await run_ok("git", ["init", "--quiet", "--initial-branch", "main", path]);
    await run_ok("git", ["-C", path, "config", "user.email", "t@example.com"]);
    await run_ok("git", ["-C", path, "config", "user.name", "t"]);
    writeFileSync(join(path, "package-lock.json"), `${lock}\n`);
    writeFileSync(join(path, "README.md"), "hi\n");
    await run_ok("git", ["-C", path, "add", "README.md", "package-lock.json"]);
    await run_ok("git", ["-C", path, "commit", "--quiet", "-m", "init"]);
    mkdirSync(join(path, "node_modules"));
    writeFileSync(join(path, "node_modules", ".keep"), "x\n");
    writeFileSync(join(path, "package-lock.json"), `${lock}-dirty\n`);
}

function write_project(name: string, spec: string): void {
    const dir = join(home.root, "projects", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "spinner.yaml"), spec);
}

describe("setup beside the lead", { timeout: 45_000 }, () => {
    it("hosts the lead before the install ends, then marks setup done", async () => {
        const hold = join(root, "hold");
        await make_repo(join(root, "web"), "lock-web");
        const install = `sh -c 'while [ ! -f ${hold} ]; do sleep 0.05; done; echo ok'`;
        write_project("demo", [
            "name: demo",
            "base: main",
            "repos:",
            `  web: { path: ${join(root, "web")}, seed_links: [node_modules] }`,
            "services:",
            "  web:",
            "    repo: web",
            "    image: spinner/test",
            `    install: "${install}"`,
            "",
        ].join("\n"));
        const started = Date.now();
        const response = await call("POST", "/sessions", { text: "Add a slide.", project: "demo" });
        expect(response.status).toBe(202);
        const { job } = (await response.json()) as { job: Job };
        const dir = job.session as string;
        await until(() => job_finished(job.id)?.state === "ok", "new job");
        const hosted = Date.now();
        expect(hosted - started).toBeLessThan(15_000);
        // The job can finish before fake-pi's echo is on the bus. The paste still has to
        // arrive while the install is held, which is what this test proves.
        await until(() => echo_has("Add a slide."), "lead echo");
        expect(existsSync(hold)).toBe(false);
        const mid = read_session(home, dir);
        expect(mid.ok).toBe(true);
        if (!mid.ok) {
            return;
        }
        expect(mid.summary.session.setup?.state).toBe("running");
        expect(mid.summary.session.setup?.steps[0]?.state).toBe("running");
        expect(mid.summary.session.agents["lead"]?.process).not.toBe("exited");
        const setup_job = events.find(
            (event) => event.type === "job.started" && event.data.action === "setup",
        );
        expect(setup_job?.type === "job.started" ? setup_job.data.session : null).toBe(dir);
        writeFileSync(hold, "go\n");
        await until(() => {
            const read = read_session(home, dir);
            return read.ok && read.summary.session.setup?.state === "done";
        }, "setup done");
        expect(existsSync(join(mid.summary.path, "log", "setup.done"))).toBe(true);
        const done = read_session(home, dir);
        expect(done.ok && done.summary.session.setup?.steps[0]?.state).toBe("done");
    });

    it("fails one repo, continues the other, and retries only what failed", async () => {
        const fail = join(root, "fail");
        const gate = join(root, "gate");
        await make_repo(join(root, "web"), "lock-web");
        await make_repo(join(root, "api"), "lock-api");
        const web = join(root, "web");
        mkdirSync(join(web, "vendor"));
        writeFileSync(join(web, "vendor", "keep"), "x\n");
        await run_ok("git", ["-C", web, "add", "vendor/keep"]);
        await run_ok("git", ["-C", web, "commit", "--quiet", "-m", "vendor"]);
        writeFileSync(join(web, "vendor", "package-lock.json"), "vendor-dirty\n");
        mkdirSync(join(web, "vendor", "node_modules"));
        const web_fail = `sh -c 'while [ ! -f ${gate} ]; do sleep 0.05; done; `
            + `if [ -f ${fail} ]; then echo boom >&2; exit 1; fi; echo ok'`;
        const web_skip = "sh -c 'echo skipped-ran; exit 0'";
        write_project("demo", [
            "name: demo",
            "base: main",
            "repos:",
            "  web: { path: " + join(root, "web") +
                ", seed_links: [node_modules, vendor/node_modules] }",
            `  api: { path: ${join(root, "api")}, seed_links: [node_modules] }`,
            "services:",
            "  web:",
            "    repo: web",
            "    image: spinner/test",
            `    install: "${web_fail}"`,
            "  vendor:",
            "    repo: web",
            "    image: spinner/test",
            "    workdir: vendor",
            `    install: "${web_skip}"`,
            "  api:",
            "    repo: api",
            "    image: spinner/test",
            "    install: \"sh -c 'echo api-ok'\"",
            "",
        ].join("\n"));
        const response = await call("POST", "/sessions", {
            text: "Plan the change.", project: "demo",
        });
        expect(response.status).toBe(202);
        const { job } = (await response.json()) as { job: Job };
        const dir = job.session as string;
        await until(() => echo_has("Plan the change."), "first message");
        writeFileSync(fail, "1\n");
        writeFileSync(gate, "go\n");
        await until(() => {
            const read = read_session(home, dir);
            return read.ok && read.summary.session.setup?.state === "failed";
        }, "setup failed");
        const failed = read_session(home, dir);
        expect(failed.ok).toBe(true);
        if (!failed.ok) {
            return;
        }
        const steps = failed.summary.session.setup?.steps ?? [];
        expect(steps.map((step) => [step.repo, step.state])).toEqual([
            ["web", "failed"],
            ["web", "skipped"],
            ["api", "done"],
        ]);
        expect(existsSync(join(failed.summary.path, "log", "setup.failed"))).toBe(true);
        await until(() => echo_has("Spinner: setup failed") && echo_has("web"), "failure notice");
        expect(echo_has("Spinner: setup failed")).toBe(true);
        rmSync(fail);
        rmSync(gate);
        const retry = await call("POST", `/sessions/${dir}/setup/retry`);
        expect(retry.status).toBe(202);
        const again = await call("POST", `/sessions/${dir}/setup/retry`);
        expect(again.status).toBe(409);
        writeFileSync(gate, "go\n");
        await until(() => {
            const read = read_session(home, dir);
            return read.ok && read.summary.session.setup?.state === "done";
        }, "retry done");
        const after = read_session(home, dir);
        expect(after.ok && after.summary.session.setup?.steps.map((step) => step.state)).toEqual([
            "done", "done", "done",
        ]);
        const api_ran = events.filter(
            (event) => event.type === "job.log" && event.line === "  api-ok",
        ).length;
        expect(api_ran).toBe(1);
    });

    it("marks a setup left running by a dead daemon as interrupted", async () => {
        await daemon.close();
        const summary = create_session(home, { title: "Left running" });
        summary.session.setup = {
            state: "running",
            started: "2026-12-01T00:00:00.000Z",
            steps: [{
                repo: "web", what: "install", command: "npm install", state: "running",
            }],
        };
        write_session(summary);
        await boot();
        const read = read_session(home, summary.dir);
        expect(read.ok).toBe(true);
        if (!read.ok) {
            return;
        }
        expect(read.summary.session.setup?.state).toBe("failed");
        expect(read.summary.session.setup?.steps[0]?.error).toBe(SETUP_INTERRUPTED);
        expect(read.summary.session.setup?.steps[0]?.state).toBe("failed");
    });

    it("is done at once with no project or nothing to install, and an old file loads", async () => {
        const bare = await call("POST", "/sessions", { text: "Just talk." });
        expect(bare.status).toBe(202);
        const bare_job = ((await bare.json()) as { job: Job }).job;
        const bare_dir = bare_job.session as string;
        await until(() => job_finished(bare_job.id)?.state === "ok", "bare new");
        const bare_read = read_session(home, bare_dir);
        expect(bare_read.ok && bare_read.summary.session.setup?.state).toBe("done");
        expect(events.some((event) => event.type === "job.started" && event.data.action === "setup"
            && event.data.session === bare_dir)).toBe(false);

        await make_repo(join(root, "plain"), "same");
        writeFileSync(join(root, "plain", "package-lock.json"), "same\n");
        write_project("plain", [
            "name: plain",
            "base: main",
            "repos:",
            `  plain: { path: ${join(root, "plain")} }`,
            "services: {}",
            "",
        ].join("\n"));
        const quiet = await call("POST", "/sessions", { text: "No install.", project: "plain" });
        const quiet_job = ((await quiet.json()) as { job: Job }).job;
        const quiet_dir = quiet_job.session as string;
        await until(() => job_finished(quiet_job.id)?.state === "ok", "plain new");
        const quiet_read = read_session(home, quiet_dir);
        expect(quiet_read.ok && quiet_read.summary.session.setup?.state).toBe("done");
        expect(events.some((event) => event.type === "job.started" && event.data.action === "setup"
            && event.data.session === quiet_dir)).toBe(false);

        const old = create_session(home, { title: "Old file" });
        const text = readFileSync(join(old.path, "session.yaml"), "utf8");
        expect(text).not.toContain("setup:");
        const loaded = read_session(home, old.dir);
        expect(loaded.ok).toBe(true);
        const viewed = await call("GET", `/sessions/${old.dir}`);
        const body = (await viewed.json()) as { session: SessionView };
        expect(body.session.setup?.state).toBe("done");
    });
});

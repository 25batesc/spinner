// Goal: a session with no project can hold a stack spec of its own and run a stack from it:
// the write is checked and read back, each refusal is a sentence, `up` starts a service from
// the session's `artifacts/`, the view shows it like any stack, `down` stops it, and a
// session of a project is refused the write. Method: a real daemon on port 0 with a
// temporary home, called with `fetch`; a stand-in `docker` first on PATH that answers only
// what a stack of host services asks (so no real Docker command runs), a stand-in proxy on a
// free port, and a host service that is a real node web server the test stops.
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as create_tcp_server, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type {
    Job,
    JobResponse,
    SessionResponse,
    SessionStackSpecResponse,
    SessionsResponse,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, type SessionSummary } from "../store/session-store.js";
import { process_alive } from "./host-service.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const PAGE = "<h1>the demo of the session</h1>\n";

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let proxy: Server;
let proxy_port: number;
let path_before: string | undefined;
let docker_log: string;

/**
 * A port of a session's range that nothing listens on, and the session number that owns it.
 * `addresses.test.ts` looks from s370 up: the two files run at the same time, and with one
 * range both found s300 free and their services answered each other's requests.
 */
async function free_session_number(): Promise<number> {
    for (let number = 300; number < 370; number += 1) {
        const free = await new Promise<boolean>((done) => {
            const probe = create_tcp_server();
            probe.once("error", () => done(false));
            probe.listen(20_000 + 100 * number, "127.0.0.1", () => probe.close(() => done(true)));
        });
        if (free) {
            return number;
        }
    }
    throw new Error("no free session port between s300 and s369");
}

beforeAll(() => {
    path_before = process.env["PATH"];
});

afterAll(() => {
    process.env["PATH"] = path_before;
});

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-own-stack-"));
    // The proxy directory is machine-wide unless it is named: the routes of this test go
    // to a directory of its own, never to the one a real proxy watches.
    home = resolve_home({
        SPINNER_HOME: join(root, "home"),
        SPINNER_PROXY_DIR: join(root, "proxy"),
    });
    mkdirSync(home.proxy, { recursive: true });
    // The next session gets a number whose first port is free: an archive entry is the floor.
    const number = await free_session_number();
    mkdirSync(join(home.archive, `s${number - 1}-floor`), { recursive: true });
    docker_log = join(root, "docker.log");
    const bin = join(root, "bin");
    mkdirSync(bin);
    // Not Docker: a running proxy that watches this home's directory, a session network the
    // proxy is on, and a failure for every command that would make or change a container.
    writeFileSync(join(bin, "docker"), [
        "#!/bin/sh",
        // The command and its subcommand: `compose` has its own after the project and file.
        `if [ "$1" = compose ]; then echo "compose $6"; else echo "$1 $2"; fi >> ${docker_log}`,
        'if [ "$1" = inspect ] && [ "$4" = spinner-proxy ]; then',
        `    echo "true traefik:v3.6 traefik:v3.6|-v|${home.proxy}:/dynamic:ro|x"`,
        "    exit 0",
        "fi",
        'if [ "$1" = network ] && [ "$2" = inspect ]; then echo spinner-proxy; exit 0; fi',
        'if [ "$1" = network ] || [ "$1" = compose ] || [ "$1" = ps ]; then exit 0; fi',
        "exit 1",
        "",
    ].join("\n"));
    chmodSync(join(bin, "docker"), 0o755);
    process.env["PATH"] = `${bin}:${path_before ?? ""}`;
    proxy = createServer((_request, response) => response.end("routed"));
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    // SAFETY: a server listening on a TCP port has an AddressInfo, not a pipe name.
    proxy_port = (proxy.address() as AddressInfo).port;
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        pi: FAKE_PI,
        extension: null,
        cwd: root,
    });
});

afterEach(async () => {
    await daemon.close();
    await new Promise((done) => proxy.close(done));
    rmSync(root, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`http://127.0.0.1:${daemon.port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function define(dir: string, spec: string): Promise<{ status: number; error: string }> {
    const response = await call("PUT", `/sessions/${dir}/stack-spec`, { spec });
    const body = (await response.json()) as { error?: string };
    return { status: response.status, error: body.error ?? "" };
}

/** Starts the job of `path` and waits for its end, at most 60 s. */
async function run_job(path: string): Promise<Job> {
    const started = (await (await call("POST", path, {})).json()) as JobResponse;
    for (let poll = 0; poll < 600; poll += 1) {
        const polled = await call("GET", `/jobs/${started.job.id}`);
        const { job } = (await polled.json()) as JobResponse;
        if (job.state !== "running") {
            return job;
        }
        await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`the job of ${path} did not end in time`);
}

async function view_of(dir: string): Promise<SessionResponse["session"]> {
    return ((await (await call("GET", `/sessions/${dir}`)).json()) as SessionResponse).session;
}

/** A session with no project whose `artifacts/demo` holds a page and a server for it. */
function demo_session(): SessionSummary {
    const summary = create_session(home, { title: "Demo" });
    const demo = join(summary.path, "artifacts", "demo");
    mkdirSync(demo);
    writeFileSync(join(demo, "index.html"), PAGE);
    writeFileSync(join(demo, "server.js"), [
        'const { createServer } = require("node:http");',
        'const { readFileSync } = require("node:fs");',
        'createServer((_q, r) => r.end(readFileSync("index.html")))',
        '    .listen(Number(process.env.PORT), "127.0.0.1");',
        "",
    ].join("\n"));
    return summary;
}

function demo_spec(): string {
    return [
        "services:",
        "  web:",
        "    runtime: host",
        "    command: node server.js",
        "    workdir: demo",
        "    host: web",
        "    healthcheck: GET /",
        `proxy: { http_port: ${proxy_port} }`,
        "",
    ].join("\n");
}

/** A project with one repo, a git checkout with a commit, and no service to start. */
function project_dir(): string {
    const repo = join(root, "repo");
    execFileSync("git", ["init", "--quiet", "--initial-branch", "main", repo]);
    execFileSync("git", ["-C", repo, "config", "user.email", "t@example.com"]);
    execFileSync("git", ["-C", repo, "config", "user.name", "t"]);
    execFileSync("git", ["-C", repo, "commit", "--quiet", "--allow-empty", "-m", "init"]);
    const dir = join(root, "webshop");
    mkdirSync(dir);
    writeFileSync(join(dir, "spinner.yaml"), [
        "name: webshop",
        "base: main",
        `repos: { app: { path: ${repo} } }`,
        "services: { api: { repo: app, runtime: host, command: sleep 1 } }",
        "",
    ].join("\n"));
    return dir;
}

describe("a session's own stack spec", () => {
    it("is written through the daemon, read back, and shown as a stack that is down", async () => {
        const summary = demo_session();
        const before = await call("GET", `/sessions/${summary.dir}/stack-spec`);
        expect(await before.json()).toEqual({ owner: null, spec: null });

        expect(await define(summary.dir, demo_spec())).toEqual({ status: 200, error: "" });
        const read = await call("GET", `/sessions/${summary.dir}/stack-spec`);
        const body = (await read.json()) as SessionStackSpecResponse;
        expect(body.owner).toBe("session");
        expect(body.spec).toContain("command: node server.js");
        expect(body.spec).not.toMatch(/name:|base:|repos:/);
        // What is read back is what the write takes.
        expect((await define(summary.dir, body.spec ?? "")).status).toBe(200);

        // The file is a whole stack spec named after the session, so every reader loads it.
        const file = readFileSync(join(summary.path, "stack", "spinner.yaml"), "utf8");
        expect(file).toContain(`name: ${summary.session.id}`);
        const view = await view_of(summary.dir);
        expect(view.summary.session.project).toBeUndefined();
        expect(view.stack.state).toBe("down");
        expect(view.stack.services.map((service) => [service.name, service.where, service.url]))
            .toEqual([["web", "host", `http://web.${summary.session.id}.localhost:${proxy_port}`]]);
    });

    it("refuses what belongs to a project, each with its sentence", async () => {
        const summary = demo_session();
        const own = "a session's own stack spec";
        const service = (extra: string): string =>
            `services:\n  web:\n    runtime: host\n    command: node server.js\n${extra}`;
        expect(await define(summary.dir, `repos: {}\n${demo_spec()}`)).toEqual({
            status: 400,
            error: `\`repos\` belongs to a project; ${own} has no \`repos\`.`,
        });
        expect(await define(summary.dir, service("    repo: app\n"))).toEqual({
            status: 400,
            error: `\`services.web.repo\` belongs to a project; ${own} has no \`repo\`.`,
        });
        expect(await define(summary.dir, service("    workdir: ../../x\n"))).toEqual({
            status: 400,
            error:
                "services.web.workdir leaves `artifacts/`: a service of a session's own " +
                "stack runs from `artifacts/` or a folder under it.",
        });
        const account = "accounts: { dev: { label: x, fields: [email] } }\n";
        expect(await define(summary.dir, `${account}${demo_spec()}`)).toEqual({
            status: 400,
            error: `\`accounts\` belongs to a project; ${own} has no \`accounts\`.`,
        });
        expect((await define(summary.dir, "services: [")).error).toMatch(
            /^The stack spec is not YAML: /,
        );
        // Two problems are two sentences.
        const two = await define(summary.dir, `name: demo\n${service("    port: 8000\n")}`);
        expect(two.error.split("\n")).toHaveLength(2);
        const unknown = await call("PUT", "/sessions/s999-none/stack-spec", { spec: "x" });
        expect(unknown.status).toBe(404);
        expect((await call("PUT", `/sessions/${summary.dir}/stack-spec`, {})).status).toBe(400);
        // Nothing was written.
        expect(existsSync(join(summary.path, "stack", "spinner.yaml"))).toBe(false);
    });

    it("is refused for a session that has a project, whose copy stays the project's", async () => {
        const created = await call("POST", "/sessions", { title: "Shop", project: project_dir() });
        const { job } = (await created.json()) as JobResponse;
        for (let poll = 0; poll < 300; poll += 1) {
            const now = (await (await call("GET", `/jobs/${job.id}`)).json()) as JobResponse;
            if (now.job.state !== "running") {
                expect(now.job.state).toBe("ok");
                break;
            }
            await new Promise((done) => setTimeout(done, 100));
        }
        const { sessions } = (await (await call("GET", "/sessions")).json()) as SessionsResponse;
        const dir = sessions[0]?.summary.dir ?? "";
        const copy = join(home.sessions, dir, "stack", "spinner.yaml");
        const before = readFileSync(copy, "utf8");
        expect(await define(dir, demo_spec())).toEqual({
            status: 409,
            error:
                "This session's stack spec is its project's: change the stack spec of the " +
                "project webshop.",
        });
        expect(readFileSync(copy, "utf8")).toBe(before);
        const read = await call("GET", `/sessions/${dir}/stack-spec`);
        expect(await read.json()).toEqual({ owner: "project", spec: null });
    });
});

describe("the stack of a session's own stack spec", () => {
    const slow = { timeout: 90_000 };

    it("comes up from artifacts/, shows like any stack, and goes down", slow, async () => {
        const summary = demo_session();
        expect((await define(summary.dir, demo_spec())).status).toBe(200);
        const up = await run_job(`/sessions/${summary.dir}/up`);
        expect(up.error ?? "").toBe("");
        expect(up.state).toBe("ok");

        const view = await view_of(summary.dir);
        expect(view.stack.state).toBe("up");
        const process_info = view.summary.session.stack.processes?.["web"];
        expect(process_info).toBeDefined();
        const port = process_info?.port ?? 0;
        const pid = process_info?.pid ?? 0;
        // The service runs in `artifacts/demo`: it answers the file that lies there.
        expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe(PAGE);
        // The proxy's route file sends the preview address to that port.
        const routes = readFileSync(
            join(home.proxy, `spinner-${summary.session.id}.yaml`),
            "utf8",
        );
        expect(routes).toContain(`web.${summary.session.id}.localhost`);
        expect(routes).toContain(`:${port}`);
        const { sessions } = (await (await call("GET", "/sessions")).json()) as SessionsResponse;
        expect(sessions.map((entry) => entry.stack.state)).toEqual(["up"]);

        // What a stack is does not change under it, and a project does not replace it.
        expect(await define(summary.dir, demo_spec())).toEqual({
            status: 409,
            error:
                `The stack of ${summary.dir} is up; spin it down, then define the stack ` +
                "spec again.",
        });
        const attach = await call("POST", `/sessions/${summary.dir}/attach`, {
            project: project_dir(),
        });
        expect(attach.status).toBe(409);
        expect(((await attach.json()) as { error: string }).error).toBe(
            `${summary.dir} runs a stack of its own; spin it down, then attach the project`,
        );

        const logs = await call("GET", `/sessions/${summary.dir}/stack/logs/web`);
        expect(logs.status).toBe(200);

        const down = await run_job(`/sessions/${summary.dir}/down`);
        expect(down.state).toBe("ok");
        expect(process_alive(pid)).toBe(false);
        expect((await view_of(summary.dir)).stack.state).toBe("down");

        // No command that makes or changes a container ran: the stand-in saw only reads,
        // and the stop of a compose project that has no container.
        const commands = new Set(readFileSync(docker_log, "utf8").trim().split("\n"));
        commands.delete("ps --all");
        expect([...commands].sort()).toEqual([
            "compose stop",
            "inspect --format",
            "network inspect",
        ]);
    });

    it("says both ways when the session has neither a project nor a stack spec", async () => {
        const summary = create_session(home, { title: "Neither" });
        const job = await run_job(`/sessions/${summary.dir}/up`);
        expect(job.state).toBe("failed");
        expect(job.error).toBe(
            `${summary.dir} has no stack spec: attach a project (\`project\` \`attach\`, or ` +
                "spinner new --project), or give the session a stack spec of its own " +
                "(the lead's `stack` `define`)",
        );
    });
});

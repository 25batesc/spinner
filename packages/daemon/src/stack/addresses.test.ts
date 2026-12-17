// Goal: a session's services answer on a readable address beside the one with the id: the
// short name is given once at the first spin up and made unique, the operator changes it
// only while the stack is down, both names are routed, `${SESSION_HOST}` reaches a service,
// a stack spec that writes `${SESSION_ID}.localhost` keeps the id address as the shown one,
// and a session an older build left up keeps its addresses. Method: a real daemon on port 0
// with a temporary home, called with `fetch`; a stand-in `docker` first on PATH (so no real
// Docker command runs), a stand-in proxy that routes by Host from the route files the
// daemon writes, and a host service that is a real node web server.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync }
    from "node:fs";
import { createServer, request as http_request, type Server } from "node:http";
import { createServer as create_tcp_server, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { Job, JobResponse, SessionResponse, UpRequest } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, read_session, write_session, type SessionSummary }
    from "../store/session-store.js";
import { give_short_name } from "./addresses.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let proxy: Server;
let proxy_port: number;
let path_before: string | undefined;

interface RouteFile {
    http: {
        routers: Record<string, { rule: string; service: string }>;
        services: Record<string, { loadBalancer: { servers: { url: string }[] } }>;
    };
}

/** The port the route files send `host` to, as the proxy would: by its `Host()` rules. */
function routed_port(host: string): number | null {
    for (const name of readdirSync(home.proxy).filter((entry) => entry.endsWith(".yaml"))) {
        // SAFETY: the daemon wrote the file; `write_proxy_routes` gives this shape.
        const file = parse(readFileSync(join(home.proxy, name), "utf8")) as RouteFile;
        for (const router of Object.values(file.http.routers)) {
            if (router.rule.includes(`Host(\`${host}\`)`) && !router.rule.includes("PathPrefix")) {
                const url = file.http.services[router.service]?.loadBalancer.servers[0]?.url;
                return Number(new URL(url ?? "http://x:0").port);
            }
        }
    }
    return null;
}

/** One request to the stand-in proxy with a `Host` header, as the daemon's own probes ask. */
function through_proxy(host: string, path = "/"): Promise<{ status: number; body: string }> {
    return new Promise((done) => {
        const request = http_request(
            { host: "127.0.0.1", port: proxy_port, path, headers: { Host: host } },
            (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => done({
                    status: response.statusCode ?? 0,
                    body: Buffer.concat(chunks).toString("utf8"),
                }));
            },
        );
        request.on("error", () => done({ status: 0, body: "" }));
        request.end();
    });
}

/**
 * A session number whose first port is free. `session-spec.test.ts` looks in s300 to s369:
 * the two files run at the same time, and with one range both found s300 free and their
 * services answered each other's requests.
 */
async function free_session_number(): Promise<number> {
    for (let number = 370; number < 440; number += 1) {
        const free = await new Promise<boolean>((done) => {
            const probe = create_tcp_server();
            probe.once("error", () => done(false));
            probe.listen(20_000 + 100 * number, "127.0.0.1", () => probe.close(() => done(true)));
        });
        if (free) {
            return number;
        }
    }
    throw new Error("no free session port between s370 and s439");
}

beforeAll(() => {
    path_before = process.env["PATH"];
});

afterAll(() => {
    process.env["PATH"] = path_before;
});

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-addresses-"));
    // The proxy directory is machine-wide unless it is named: the routes of this test go
    // to a directory of its own, never to the one a real proxy watches.
    home = resolve_home({
        SPINNER_HOME: join(root, "home"),
        SPINNER_PROXY_DIR: join(root, "proxy"),
    });
    mkdirSync(home.proxy, { recursive: true });
    const number = await free_session_number();
    mkdirSync(join(home.archive, `s${number - 1}-floor`), { recursive: true });
    const bin = join(root, "bin");
    mkdirSync(bin);
    // Not Docker: a running proxy that watches this home's directory, a session network the
    // proxy is on, and a failure for every command that would make or change a container.
    writeFileSync(join(bin, "docker"), [
        "#!/bin/sh",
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
    proxy = createServer((request, response) => {
        const port = routed_port((request.headers.host ?? "").replace(/:\d+$/, ""));
        if (port === null) {
            response.writeHead(404);
            response.end("404 page not found\n");
            return;
        }
        const upstream = http_request(
            { host: "127.0.0.1", port, path: request.url },
            (answer) => {
                response.writeHead(answer.statusCode ?? 502);
                answer.pipe(response);
            },
        );
        upstream.on("error", () => {
            response.writeHead(502);
            response.end();
        });
        upstream.end();
    });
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

async function rename(dir: string, short_name: string): Promise<{ status: number; error: string }> {
    const response = await call("PUT", `/sessions/${dir}/short-name`, { short_name });
    const body = (await response.json()) as { error?: string };
    return { status: response.status, error: body.error ?? "" };
}

async function run_job(path: string, body: UpRequest = {}): Promise<Job> {
    const started = (await (await call("POST", path, body)).json()) as JobResponse;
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

/**
 * A session with no project whose own stack spec has one host service: a web server that
 * answers the address it was given in `SESSION_URL`. `env` is that variable's text.
 */
async function demo_session(title: string, env: string): Promise<SessionSummary> {
    const summary = create_session(home, { title });
    const demo = join(summary.path, "artifacts", "demo");
    mkdirSync(demo);
    writeFileSync(join(demo, "server.js"), [
        'const { createServer } = require("node:http");',
        "createServer((_q, r) => r.end(process.env.SESSION_URL))",
        '    .listen(Number(process.env.PORT), "127.0.0.1");',
        "",
    ].join("\n"));
    const spec = [
        "services:",
        "  web:",
        "    runtime: host",
        "    command: node server.js",
        "    workdir: demo",
        "    host: web",
        "    healthcheck: GET /",
        `    env: { SESSION_URL: "${env}" }`,
        `proxy: { http_port: ${proxy_port} }`,
        "",
    ].join("\n");
    const defined = await call("PUT", `/sessions/${summary.dir}/stack-spec`, { spec });
    expect(defined.status).toBe(200);
    return summary;
}

describe("the short name of a session", () => {
    it("is made unique among the live sessions of one project, not across projects", () => {
        const names = ["atlas", "atlas", "atlas", "acme"].map((project) => {
            const summary = create_session(home, { title: "Pricing evals" });
            summary.session.project = project;
            write_session(summary);
            give_short_name(home, summary);
            return summary.session.short_name;
        });
        expect(names).toEqual([
            "pricing-evals", "pricing-evals-2", "pricing-evals-3", "pricing-evals",
        ]);
    });

    it("is not a project's name for a session with no project", () => {
        // `sample` is the project of `examples/sample-stack` in this checkout.
        const summary = create_session(home, { title: "Sample" });
        give_short_name(home, summary);
        expect(summary.session.short_name).toBe("sample-2");
    });

    it("stays the one a session has", () => {
        const summary = create_session(home, { title: "Gear drops" });
        give_short_name(home, summary);
        summary.session.title = "Loot tables";
        give_short_name(home, summary);
        expect(summary.session.short_name).toBe("gear-drops");
        const read = read_session(home, summary.dir);
        expect(read.ok && read.summary.session.short_name).toBe("gear-drops");
    });
});

describe("the addresses of a stack", () => {
    const slow = { timeout: 120_000 };

    it("restarts the service on the same address with the new code", slow, async () => {
        const { dir, path } = await demo_session("Editor", "http://web.${SESSION_HOST}");
        const up = `/sessions/${dir}/up`;
        expect((await call("POST", up, { restart: "yes" })).status).toBe(400);
        expect((await call("POST", up, { restart: true, change: "a" })).status).toBe(400);
        try {
            expect((await run_job(up)).state).toBe("ok");
            const host = "web.editor.localhost";
            expect((await through_proxy(host)).body).toBe(`http://${host}`);
            const script = join(path, "artifacts", "demo", "server.js");
            const source = readFileSync(script, "utf8");
            writeFileSync(script, source.replace("process.env.SESSION_URL", "'updated'"));
            // A plain up reuses the process. Only a restart should load the edit.
            expect((await run_job(up)).state).toBe("ok");
            expect((await through_proxy(host)).body).toBe(`http://${host}`);
            expect((await run_job(up, { restart: true })).state).toBe("ok");
            expect((await through_proxy(host)).body).toBe("updated");
        } finally {
            await run_job(`/sessions/${dir}/down`);
        }
    });

    it("names the session, keeps the id's, and changes only while down", slow, async () => {
        const { dir, session } = await demo_session("Platformer", "http://web.${SESSION_HOST}");
        const id = session.id;
        // Before the first spin up the session has no short name: the id address shows.
        expect((await view_of(dir)).stack.services[0]?.host).toBe(`web.${id}.localhost`);

        expect((await run_job(`/sessions/${dir}/up`)).error ?? "").toBe("");
        let view = await view_of(dir);
        expect(view.summary.session.short_name).toBe("platformer");
        expect(view.stack.shown_address).toBe("name");
        expect(view.stack.services[0]).toMatchObject({
            host: "web.platformer.localhost",
            other_hosts: [`web.${id}.localhost`],
            url: `http://web.platformer.localhost:${proxy_port}`,
        });
        // Both names reach the service, which was told the readable one; a third does not.
        const said = "http://web.platformer.localhost";
        expect((await through_proxy("web.platformer.localhost")).body).toBe(said);
        expect((await through_proxy(`web.${id}.localhost`)).body).toBe(said);
        expect((await through_proxy("web.other.localhost")).status).toBe(404);

        // A new title does not change the name, and nor may the operator while it is up.
        const titled = await call("PUT", `/sessions/${dir}/title`, { title: "Racer" });
        expect(titled.status).toBe(200);
        expect(await rename(dir, "racer")).toEqual({
            status: 409,
            error:
                `The stack of ${id} is up, and its addresses carry the short name; spin it ` +
                "down, then change the short name.",
        });
        expect((await view_of(dir)).summary.session.short_name).toBe("platformer");

        expect((await run_job(`/sessions/${dir}/down`)).state).toBe("ok");
        expect(await rename(dir, "Racer!")).toMatchObject({ status: 400 });
        expect(await rename(dir, "s1")).toEqual({
            status: 400,
            error: "s1 reads as a session's id; pick another short name.",
        });
        const other = create_session(home, { title: "Racer" });
        give_short_name(home, other);
        expect(await rename(dir, "racer")).toEqual({
            status: 409,
            error: `the session ${other.session.id} has the short name racer; pick another.`,
        });
        expect(await rename(dir, "kart")).toEqual({ status: 200, error: "" });
        view = await view_of(dir);
        expect(view.stack.services[0]?.host).toBe("web.kart.localhost");

        expect((await run_job(`/sessions/${dir}/up`)).error ?? "").toBe("");
        expect((await through_proxy("web.kart.localhost")).body).toBe("http://web.kart.localhost");
        expect((await through_proxy(`web.${id}.localhost`)).status).toBe(200);
        expect((await through_proxy("web.platformer.localhost")).status).toBe(404);
        expect((await run_job(`/sessions/${dir}/down`)).state).toBe("ok");
    });

    it("keeps the id address shown for a stack spec that writes it", slow, async () => {
        const env = "http://web.${SESSION_ID}.localhost and ${SESSION_HOST}";
        const { dir, session } = await demo_session("Gear drops", env);
        const id = session.id;
        expect((await run_job(`/sessions/${dir}/up`)).error ?? "").toBe("");
        const view = await view_of(dir);
        expect(view.summary.session.short_name).toBe("gear-drops");
        expect(view.stack.shown_address).toBe("id");
        expect(view.stack.services[0]).toMatchObject({
            host: `web.${id}.localhost`,
            other_hosts: ["web.gear-drops.localhost"],
        });
        // `${SESSION_HOST}` follows the shown address, so the page and its API agree.
        const said = `http://web.${id}.localhost and ${id}.localhost`;
        expect((await through_proxy(`web.${id}.localhost`)).body).toBe(said);
        expect((await through_proxy("web.gear-drops.localhost")).body).toBe(said);
        expect((await run_job(`/sessions/${dir}/down`)).state).toBe("ok");
    });

    it("leaves a stack an older build brought up as it is", async () => {
        const { dir, session, path } = await demo_session("Old one", "x");
        // What an older build wrote: no short name, the stack up under the id's address.
        const read = read_session(home, dir);
        expect(read.ok && read.summary.session.short_name).toBe(undefined);
        const file = join(path, "session.yaml");
        writeFileSync(file, readFileSync(file, "utf8").replace("state: down", "state: up"));
        const view = await view_of(dir);
        expect(view.stack.state).toBe("up");
        expect(view.stack.shown_address).toBe("id");
        expect(view.stack.services[0]).toMatchObject({
            host: `web.${session.id}.localhost`,
            other_hosts: [],
        });
        expect((await rename(dir, "old")).status).toBe(409);
        expect(readFileSync(file, "utf8")).not.toContain("short_name");
    });
});

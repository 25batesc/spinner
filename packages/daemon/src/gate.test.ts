// Goal: every route refuses a page that is not Spinner's, and a caller with no Origin
// still reaches the handler. Method: one daemon on a temp home, the registered route
// list as the table, and a side-effect snapshot after every refused write.
import { request as http_request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tcp_connect } from "node:net";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import assert from "node:assert/strict";
import type { DaemonPlugin, PluginContext } from "@spinner/protocol";
import {
    EXTRA_ORIGINS_MAX,
    RefusalLog,
    REFUSAL_LOG_WINDOW_MS,
    REFUSAL_ORIGINS_MAX,
    extra_origins,
    refusal_sentence,
    LOGIN_REFUSED,
    LOGIN_ROUTE_PROBE_PATH,
    SPINNER_PATH_PREFIX,
    gate_request,
    login_step,
    site_read,
} from "./gate.js";
import { resolve_home, type SpinnerHome } from "./home.js";
import { start_daemon, type Daemon } from "./server.js";
import { create_session } from "./store/session-store.js";

const FAMILIES = [
    "GET /skills",
    "POST /skills/installed/:id/switch",
    "POST /skills/sources/:id/refresh",
    "POST /skills/packages/install",
    "GET /health",
    "GET /sessions",
    "GET /sessions/:dir",
    "POST /sessions/:dir/agents/:name/prompt",
    "GET /jobs",
    "GET /jobs/:id",
    "GET /settings",
    "PUT /settings",
    "GET /sessions/:dir/files/text",
    "GET /sessions/:dir/files/raw",
    "GET /sessions/:dir/files/site/:token/*",
    "GET /sessions/:dir/library",
    "GET /sessions/:dir/library/text",
    "GET /sessions/:dir/library/raw",
    "GET /sessions/:dir/library/site/:token/*",
    "GET /projects/:name/library",
    "GET /projects/:name/library/site/:token/*",
    "GET /integrations",
    "POST /sessions/:dir/gateplug/count",
    "GET /archive",
    "GET /sessions/:dir/terminals",
    "POST /sessions/:dir/terminals",
    "DELETE /sessions/:dir/terminals/:id",
    "GET /sessions/:dir/database",
    "GET /sessions/:dir/database/tables/:schema/:table/rows",
    "POST /sessions/:dir/database/query",
];

interface Reply {
    status: number;
    body: string;
    headers: IncomingHttpHeaders;
}

interface Probe {
    method: string;
    route: string;
    path: string;
}

describe("gate parsing", () => {
    it("reads at most eight origins, exact and trimmed", () => {
        const named = extra_origins({ SPINNER_UI_ORIGINS: " http://127.0.0.1:5173 ,," });
        expect(named).toEqual(["http://127.0.0.1:5173"]);
        const nine = Array.from({ length: 9 }, (_item, index) => `http://127.0.0.1:${9000 + index}`);
        const read = extra_origins({ SPINNER_UI_ORIGINS: nine.join(",") });
        expect(read).toHaveLength(EXTRA_ORIGINS_MAX);
        expect(read).not.toContain("http://127.0.0.1:9008");
    });

    it("logs one origin once a minute and drops the oldest past the bound", () => {
        const log = new RefusalLog();
        expect(log.note("http://evil.example", "no", 0)).toMatch(/^refused /);
        expect(log.note("http://evil.example", "no", 1)).toBeNull();
        expect(log.note("http://evil.example", "no", REFUSAL_LOG_WINDOW_MS)).toMatch(/^refused /);
        for (let index = 0; index < REFUSAL_ORIGINS_MAX; index += 1) {
            log.note(`http://o${index}.example`, "no", 10);
        }
        expect(log.note("http://fresh.example", "no", 10)).toMatch(/fresh/);
        expect(log.note("http://o0.example", "no", 11)).toMatch(/o0/);
    });
});

describe("the API gate", { timeout: 60_000 }, () => {
    let home: SpinnerHome;
    let daemon: Daemon;
    let dir: string;
    let logged: string[];

    afterEach(async () => {
        delete process.env["SPINNER_UI_ORIGINS"];
        if (daemon !== undefined) {
            await daemon.close().catch(() => undefined);
        }
        if (home !== undefined) {
            rmSync(home.root, { recursive: true, force: true });
        }
    });

    async function boot(): Promise<void> {
        logged = [];
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-gate-")) });
        daemon = await start_daemon({
            home,
            port: 0,
            log: (line) => logged.push(line),
            poll_seconds: 0,
            ui_dir: null,
            pi: "/bin/false",
            notify: async () => undefined,
            gh: () => Promise.reject(new Error("no gh")),
            observe_interval_ms: 60_000,
            // The Skills routes read `~/.agents/skills` of this home, never the operator's.
            user_home: home.root,
            plugins: {
                plugins: [{ plugin: gate_plugin(), default_enabled: true }],
                failures: [],
            },
        });
        dir = create_session(home, { title: "Gate" }).dir;
        const root = join(home.sessions, dir);
        mkdirSync(join(root, "artifacts", "demo"), { recursive: true });
        writeFileSync(join(root, "artifacts", "note.txt"), "kept");
        writeFileSync(join(root, "artifacts", "demo", "index.html"), "<p>site</p>");
    }

    it("covers every registered route, and a refused write does not run", async () => {
        await boot();
        const routes = registered(daemon);
        for (const family of FAMILIES) {
            expect(routes, family).toContain(family);
        }
        const probes = routes.map((route) => probe_of(route, dir));
        expect(probes.map((probe) => probe.route).sort()).toEqual([...routes].sort());
        const before = snapshot(home, dir);
        for (const probe of probes) {
            for (const spec of DENY) {
                const body = probe.method === "POST" || probe.method === "PUT" ? "{}" : undefined;
                const reply = await call(daemon.port, probe, spec.headers(daemon.port), body);
                const label = `${probe.method} ${probe.path} ${spec.name}`;
                const exempt = site_read(probe.method, probe.path) && spec.name !== "foreign-host";
                if (exempt) {
                    expect(reply.status, label).not.toBe(403);
                } else {
                    expect(reply.status, label).toBe(403);
                    if (probe.method !== "HEAD") {
                        expect(reply.body, label).toContain("is not ");
                    }
                    expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
                }
            }
        }
        expect(snapshot(home, dir)).toEqual(before);
        const jobs = await call(daemon.port, probe_of("GET /jobs", dir), {});
        expect(jobs.body).toContain('"jobs":[]');
        expect(logged.filter((line) => line.includes("http://evil.example"))).toHaveLength(1);
        expect(logged.join("\n")).not.toContain("kept");

        for (const probe of probes) {
            for (const spec of ALLOW) {
                const reply = await call(
                    daemon.port,
                    { ...probe, path: allow_path(probe, dir) },
                    spec.headers(daemon.port),
                );
                // A sign-in path passes by a live token alone: Spinner's own page has none.
                const by_token = probe.path.startsWith(SPINNER_PATH_PREFIX);
                if (by_token) {
                    expect(reply.status, `${probe.route} ${spec.name}`).toBe(403);
                } else {
                    expect(reply.status, `${probe.route} ${spec.name}`).not.toBe(403);
                }
            }
            const opaque = await call(daemon.port, probe, { origin: "null" });
            const exempt = site_read(probe.method, probe.path);
            expect(opaque.status, probe.route).toBe(exempt ? 404 : 403);
        }
        const health = await call(daemon.port, probe_of("GET /health", dir), {});
        expect(health.status).toBe(200);
        const listed = await call(daemon.port, probe_of("GET /sessions", dir), {
            origin: `http://127.0.0.1:${daemon.port}`,
        });
        expect(listed.status).toBe(200);
        expect(listed.headers["access-control-allow-origin"]).toBe(`http://127.0.0.1:${daemon.port}`);
        expect(listed.headers["access-control-allow-credentials"]).toBeUndefined();
    });

    it("refuses a form POST before a session exists, and echoes an allowed preflight", async () => {
        await boot();
        const posted = await call(daemon.port, probe_of("POST /sessions", dir), {
            origin: "http://evil.example",
            "content-type": "text/plain",
        }, "title=stolen");
        expect(posted.status).toBe(403);
        expect(readdirSync(home.sessions).filter((name) => name !== dir)).toEqual([]);
        const allowed = await call(daemon.port, probe_of("OPTIONS /sessions", dir), {
            origin: `http://127.0.0.1:${daemon.port}`,
            "access-control-request-method": "POST",
        });
        expect(allowed.status).toBe(204);
        expect(allowed.headers["access-control-allow-origin"]).toBe(`http://127.0.0.1:${daemon.port}`);
        expect(allowed.headers["vary"]).toBe("Origin");
        expect(String(allowed.headers["access-control-allow-methods"])).toContain("POST");
        expect(String(allowed.headers["access-control-allow-headers"])).toContain("content-type");
        expect(allowed.headers["access-control-allow-origin"]).not.toBe("*");
        const foreign = await call(daemon.port, probe_of("OPTIONS /sessions", dir), {
            origin: "http://evil.example",
        });
        expect(foreign.status).toBe(403);
        const same_site = await call(daemon.port, probe_of("GET /sessions", dir), {
            "sec-fetch-site": "same-site",
        });
        expect(same_site.status).toBe(403);
        const owned = await call(daemon.port, probe_of("GET /sessions", dir), {
            origin: `http://127.0.0.1:${daemon.port}`,
            "sec-fetch-site": "same-site",
        });
        expect(owned.status).toBe(200);
        const listed = await call(daemon.port, probe_of(`GET /sessions/${dir}`, dir), {});
        const token = (JSON.parse(listed.body) as {
            session: { files_site_token?: string };
        }).session.files_site_token ?? "";
        const site = {
            method: "GET",
            route: "site",
            path: `/sessions/${dir}/files/site/${token}/artifacts/demo/index.html`,
        };
        const artifact = await call(daemon.port, site, {
            origin: "null",
            "sec-fetch-site": "cross-site",
        });
        expect(artifact.status).toBe(200);
        expect(artifact.headers["access-control-allow-origin"]).toBe("*");
        const guessed = await call(daemon.port, {
            ...site,
            path: `/sessions/${dir}/files/site/${"b".repeat(32)}/artifacts/demo/index.html`,
        }, { origin: "null", "sec-fetch-site": "cross-site" });
        expect(guessed.status).toBe(404);
    });

    it("accepts a named dev origin exactly, and refuses the ninth", async () => {
        const nine = Array.from(
            { length: 9 },
            (_item, index) => `http://127.0.0.1:${9100 + index}`,
        );
        process.env["SPINNER_UI_ORIGINS"] = nine.join(",");
        await boot();
        const named = nine[0] ?? "";
        const first = await call(daemon.port, probe_of("GET /health", dir), { origin: named });
        expect(first.status).toBe(200);
        expect(first.headers["access-control-allow-origin"]).toBe(nine[0]);
        const last = await call(daemon.port, probe_of("GET /health", dir), {
            origin: "http://127.0.0.1:9108",
        });
        expect(last.status).toBe(403);
        const slash = await call(daemon.port, probe_of("GET /health", dir), {
            origin: `${nine[0]}/`,
        });
        expect(slash.status).toBe(403);
    });

    it("refuses a foreign events socket and accepts the page and no Origin", async () => {
        await boot();
        const evil = await upgrade(daemon.port, "/events", { origin: "http://evil.example" });
        expect(evil.startsWith("HTTP/1.1 403")).toBe(true);
        expect(evil).toContain(refusal_sentence("http://evil.example", daemon.port));
        const own = await open_events(daemon.port, { origin: `http://127.0.0.1:${daemon.port}` });
        create_session(home, { title: "Second" });
        expect(await own).toContain("session.created");
        const bare = await open_events(daemon.port);
        create_session(home, { title: "Third" });
        expect(await bare).toContain("session.created");
    });
});

const DENY: { name: string; headers: (port: number) => Record<string, string> }[] = [
    { name: "evil", headers: () => ({ origin: "http://evil.example" }) },
    { name: "preview", headers: (port) => ({ origin: `http://web.s17.localhost:${port}` }) },
    { name: "other-port", headers: (port) => ({ origin: `http://localhost:${port + 1}` }) },
    { name: "foreign-host", headers: () => ({ host: "evil.example" }) },
    { name: "cross-site", headers: () => ({ "sec-fetch-site": "cross-site" }) },
];

const ALLOW: { name: string; headers: (port: number) => Record<string, string> }[] = [
    { name: "no-origin", headers: () => ({}) },
    {
        name: "own-origin",
        headers: (port) => ({ origin: `http://127.0.0.1:${port}` }),
    },
];

/** Writes use a missing session so an allowed call cannot start a job or a shell. */
function allow_path(probe: Probe, dir: string): string {
    if (!writes(probe.method)) {
        return probe.path;
    }
    return probe.path.replace(`/${dir}/`, "/no-such-session/");
}

function registered(daemon: Daemon): string[] {
    return daemon.app.routes
        .filter((route) => route.method !== "ALL")
        .map((route) => `${route.method} ${route.path}`);
}

function probe_of(route: string, dir: string): Probe {
    const space = route.indexOf(" ");
    const method = route.slice(0, space);
    const path = route.slice(space + 1);
    return { method, route, path: fill(path, dir) };
}

function fill(path: string, dir: string): string {
    const filled = path
        .replaceAll(":dir", dir)
        .replaceAll(":name", "lead")
        .replaceAll(":id", "no-such-id")
        .replaceAll(":service", "web")
        .replaceAll(":account", "dev")
        .replaceAll(":run", "r1")
        .replaceAll(":step", "0")
        .replaceAll(":group", "g1")
        .replaceAll(":schema", "public")
        .replaceAll(":table", "items")
        .replaceAll(":repo", "web")
        .replaceAll(":token", "a".repeat(32))
        .replace("/*", "/artifacts/demo/index.html");
    if (filled.includes(":") || filled.includes("*")) {
        throw new Error(`unfilled route ${path}`);
    }
    return filled;
}

function snapshot(home: SpinnerHome, dir: string): string {
    const sessions = readdirSync(home.sessions).sort();
    const agents = existsSync(join(home.sessions, dir, "agents"))
        ? readdirSync(join(home.sessions, dir, "agents")).sort()
        : [];
    const file = readFileSync(join(home.sessions, dir, "artifacts", "note.txt"), "utf8");
    const yaml = readFileSync(join(home.sessions, dir, "session.yaml"), "utf8");
    const settings = join(home.root, "settings.yaml");
    const settings_text = existsSync(settings) ? readFileSync(settings, "utf8") : "";
    return JSON.stringify({ sessions, agents, file, yaml, settings_text });
}

function call(
    port: number,
    probe: Probe,
    headers: Record<string, string>,
    body?: string,
): Promise<Reply> {
    const host = headers["host"] ?? `127.0.0.1:${port}`;
    const payload = body;
    return new Promise((resolve, reject) => {
        const req = http_request({
            hostname: "127.0.0.1",
            port,
            path: probe.path,
            method: probe.method,
            headers: {
                ...headers,
                host,
                ...(payload === undefined
                    ? {}
                    : { "content-type": headers["content-type"] ?? "application/json" }),
            },
        }, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8"),
                headers: res.headers,
            }));
        });
        req.on("error", reject);
        if (payload !== undefined) {
            req.write(payload);
        }
        req.end();
    });
}

function writes(method: string): boolean {
    return method === "POST" || method === "PUT" || method === "DELETE" || method === "PATCH";
}

function upgrade(port: number, path: string, headers: { origin?: string }): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = tcp_connect(port, "127.0.0.1", () => {
            const lines = [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`];
            if (headers.origin !== undefined) {
                lines.push(`Origin: ${headers.origin}`);
            }
            lines.push("Connection: Upgrade", "Upgrade: websocket", "", "");
            socket.write(lines.join("\r\n"));
        });
        let data = "";
        socket.on("data", (chunk) => {
            data += chunk.toString("utf8");
            if (data.includes("\r\n\r\n")) {
                socket.end();
                resolve(data);
            }
        });
        socket.setTimeout(3_000, () => {
            socket.destroy();
            reject(new Error("upgrade timed out"));
        });
        socket.on("error", reject);
    });
}

function open_events(port: number, headers?: { origin: string }): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/events`, {
            ...(headers === undefined ? {} : { headers }),
        });
        const timer = setTimeout(() => {
            socket.close();
            reject(new Error("no event"));
        }, 3_000);
        socket.once("message", (raw) => {
            clearTimeout(timer);
            socket.close();
            resolve(String(raw));
        });
        socket.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

function gate_plugin(): DaemonPlugin {
    let context: PluginContext | undefined;
    return {
        id: "gateplug",
        label: "Gate plug",
        env: [],
        check_settings: () => ({}),
        start: (ctx) => {
            context = ctx;
            return {
                after_pr_sync: async () => undefined,
                routes: [{
                    method: "POST",
                    path: "/sessions/:dir/gateplug/count",
                    handle: async (request) => {
                        assert.ok(context !== undefined, "the plugin was not started");
                        const session = request.params["dir"] ?? "";
                        if (context.session(session) === null) {
                            return { status: 404, error: `no session ${session}` };
                        }
                        context.write_block(session, { sent: true });
                        return { status: 200, session };
                    },
                }],
                integration_status: () => ({
                    id: "gateplug",
                    name: "Gate plug",
                    enabled: true,
                    state: "on",
                    detail: "fine",
                }),
                session_view: () => undefined,
                project_summary: () => undefined,
            };
        },
    };
}


describe("the sign-in path of a preview", () => {
    const token = "ab".repeat(32);
    const from_app = {
        method: "GET",
        path: `/__spinner/login/${token}`,
        origin: undefined,
        host: "web.s017.localhost",
        content_type: undefined,
        port: 7777,
    };

    it("names the step by method and path alone", () => {
        expect(login_step("GET", `/__spinner/login/${token}`)).toEqual({ step: "page", token });
        expect(login_step("POST", `/__spinner/login/${token}/done`)).toEqual({
            step: "report",
            token,
        });
        expect(login_step("POST", `/__spinner/login/${token}`)).toBeNull();
        expect(login_step("GET", `/__spinner/login/${token}/done`)).toBeNull();
        expect(login_step("HEAD", `/__spinner/login/${token}`)).toBeNull();
        expect(login_step("GET", `/__spinner/login/${token.slice(2)}`)).toBeNull();
        expect(login_step("GET", `/__spinner/login/${token.toUpperCase()}`)).toBeNull();
        expect(login_step("GET", `/x/__spinner/login/${token}`)).toBeNull();
    });

    it("passes a foreign Host only when the caller found the token live", () => {
        expect(gate_request({ ...from_app, login_admitted: true })).toEqual({
            ok: true,
            origin: undefined,
        });
        const log_key = "sign-in address";
        const refused = { ok: false, status: 403, error: LOGIN_REFUSED, log_key };
        expect(gate_request(from_app)).toEqual(refused);
        expect(gate_request({ ...from_app, login_admitted: false })).toEqual(refused);
        // The daemon's own question to the proxy is refused the same and not logged.
        expect(gate_request({ ...from_app, path: LOGIN_ROUTE_PROBE_PATH })).toEqual({
            ...refused,
            log_key: undefined,
        });
    });

    it("answers nothing under the prefix without a live token, from the daemon's Host too", () => {
        const paths = ["/__spinner", "/__spinner/", "/__spinner/health", "/__spinner/login/"];
        for (const path of paths) {
            const result = gate_request({ ...from_app, path, host: "127.0.0.1:7777" });
            expect(result).toMatchObject({ ok: false, status: 403, error: LOGIN_REFUSED });
        }
    });

    it("leaves every other path from a service's Host to the Host rule", () => {
        const result = gate_request({ ...from_app, path: "/health", login_admitted: true });
        expect(result).toMatchObject({ ok: false, status: 403 });
        expect(result.ok === false && result.error).toContain("is not the daemon");
    });
});

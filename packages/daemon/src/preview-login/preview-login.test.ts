// Goal: an account is entered once and never comes back out; a preview's sign-in address
// opens one page, for the service's own host, once; nothing else of the daemon answers that
// host; and no value reaches a file or a log line but the accounts file. Method: a daemon
// on a temp home with a clock the test moves, a project made through the API, and a session
// whose file says its stack is up (the seam every stack test uses: `session.yaml` and the
// spec copy, no Docker). A request "through the proxy" is `node:http` with the service's
// Host header, which is all the proxy adds.
import { execFileSync } from "node:child_process";
import { request as http_request } from "node:http";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    PreviewLoginResponse,
    ProjectAccountsResponse,
    ProjectCheckResponse,
    ProjectExportResponse,
    ProjectInspectResponse,
    SessionResponse,
    SpinnerEvent,
} from "@spinner/protocol";
import { ACCOUNT_VALUE_CHARS_MAX } from "@spinner/protocol";
import { accounts_path } from "../accounts.js";
import { LOGIN_REFUSED } from "../gate.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { SESSION_SPEC } from "../stack/runner.js";
import { read_session_spec, write_session_routes } from "../stack/runner.js";
import { create_session, read_session, write_session } from "../store/session-store.js";
import { session_login_routes, session_logins } from "./live.js";
import { LOGIN_TOKENS_MAX, LOGIN_TOKEN_MS } from "./tokens.js";

const PASSWORD = "c0rrect-horse-battery";
const EMAIL = "dev@acme.example";
const WEB_HOST = "web.s001.localhost";

let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let logged: string[];
let events: SpinnerEvent[];
let clock: { ms: number };
/** The proxy as the daemon sees it: its directory (null: none runs) and if the route answers. */
let proxy: { dir: string | null; live: () => boolean; asked: string[] };

function spec_text(name: string, extra = ""): string {
    return [
        `name: ${name}`,
        "base: main",
        "repos:",
        `  app: { path: ${join(root, "app")} }`,
        "accounts:",
        "  dev:",
        "    label: Your acme dev account",
        "    fields: [email, password]",
        "  unused:",
        "    label: Nobody signs in with this",
        "    fields: [pin]",
        "services:",
        "  web:",
        "    image: acme/web",
        "    port: 3000",
        "    host: web",
        "    login:",
        "      account: dev",
        "      page: /auth/signIn",
        "      fill:",
        "        - { field: email, into: 'input[type=\"email\"]' }",
        "        - { field: password, into: 'input[type=\"password\"]' }",
        "      submit: button.sign-in",
        "      left: /auth",
        "  admin:",
        "    image: acme/admin",
        "    port: 3001",
        "    host: admin",
        "pass_env: [ACME_TOKEN]",
        extra,
        "",
    ].join("\n");
}

interface Answer {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
}

/** One request with the headers as given: `fetch` would drop `Host`. */
function ask(
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: string,
): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const request = http_request(
            { host: "127.0.0.1", port: daemon.port, method, path, headers },
            (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => {
                    resolve({
                        status: response.statusCode ?? 0,
                        headers: response.headers,
                        text: Buffer.concat(chunks).toString("utf8"),
                    });
                });
            },
        );
        request.on("error", reject);
        request.end(body);
    });
}

function send(method: string, path: string, body?: object): Promise<Response> {
    return fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function sentence(response: Response): Promise<[number, string]> {
    return [response.status, ((await response.json()) as { error: string }).error];
}

async function accounts(project = "acme"): Promise<ProjectAccountsResponse["accounts"]> {
    const response = await send("GET", `/projects/${project}/accounts`);
    expect(response.status).toBe(200);
    return ((await response.json()) as ProjectAccountsResponse).accounts;
}

function enter(project = "acme"): Promise<Response> {
    const values = { email: EMAIL, password: PASSWORD };
    return send("PUT", `/projects/${project}/accounts/dev`, { values });
}

/** A session of the project whose file says the stack is up, with the spec copy beside it. */
function session_up(project = "acme", state: "up" | "down" = "up"): string {
    const summary = create_session(home, { title: "Shop work" });
    mkdirSync(join(summary.path, "stack"), { recursive: true });
    const spec = readFileSync(join(home.root, "projects", project, "spinner.yaml"), "utf8");
    writeFileSync(join(summary.path, SESSION_SPEC), spec);
    summary.session.project = project;
    summary.session.stack = {
        state,
        hosts: { web: WEB_HOST, admin: "admin.s001.localhost" },
    };
    write_session(summary);
    return summary.dir;
}

async function login_url(dir: string, body?: object): Promise<URL> {
    const response = await send("POST", `/sessions/${dir}/services/web/login`, body);
    expect(response.status).toBe(200);
    return new URL(((await response.json()) as PreviewLoginResponse).url);
}

function page(url: URL, host = url.host, method = "GET"): Promise<Answer> {
    return ask(method, `${url.pathname}${url.search}`, { Host: host });
}

/** Every regular file under `dir`, for the search for a value. */
function files_under(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            found.push(...files_under(path));
        } else if (entry.isFile()) {
            found.push(path);
        }
    }
    return found;
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "spinner-login-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
    mkdirSync(home.root);
    mkdirSync(join(root, "app"));
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: join(root, "app") });
    logged = [];
    events = [];
    clock = { ms: Date.parse("2026-12-03T12:00:00Z") };
    proxy = { dir: join(root, "proxy"), live: () => true, asked: [] };
    daemon = await start_daemon({
        home,
        port: 0,
        log: (line) => logged.push(line),
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => {},
        ui_dir: null,
        observe_interval_ms: 60_000,
        now: () => new Date(clock.ms),
        login_proxy: {
            dir: async () => proxy.dir,
            route_live: async (host, port) => {
                proxy.asked.push(`${host} ${port}`);
                return proxy.live();
            },
            wait_ms: 600,
        },
        on_bus: (bus) => bus.subscribe((event) => events.push(event)),
        probes: {
            env: { ACME_TOKEN: "t" },
            docker: async () => ({ answers: true, detail: "Docker 1" }),
            proxy_port: async () => "free",
            image_exists: async () => true,
            database: async () => ({ answers: true, template: true }),
            seed_rebuild: async () => {},
            build_image: async () => {},
        },
    });
    base = `http://127.0.0.1:${daemon.port}`;
    expect((await send("POST", "/projects", { spec: spec_text("acme") })).status).toBe(201);
});

afterEach(async () => {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

describe("a project's accounts", () => {
    it("lists what the spec asks for and never a value", async () => {
        expect(await accounts()).toEqual([
            {
                name: "dev",
                label: "Your acme dev account",
                fields: ["email", "password"],
                services: ["web"],
                entered: false,
            },
            {
                name: "unused",
                label: "Nobody signs in with this",
                fields: ["pin"],
                services: [],
                entered: false,
            },
        ]);
        const put = await enter();
        expect(put.status).toBe(200);
        const put_text = await put.text();
        const get_text = await (await send("GET", "/projects/acme/accounts")).text();
        for (const text of [put_text, get_text]) {
            expect(text).not.toContain(PASSWORD);
            expect(text).not.toContain(EMAIL);
        }
        expect((await accounts())[0]?.entered).toBe(true);
    });

    it("keeps the values in one file only this user can read, written by a rename", async () => {
        await enter();
        const path = accounts_path(home, "acme");
        expect(path).toBe(join(home.root, "accounts", "acme.json"));
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(statSync(join(home.root, "accounts")).mode & 0o777).toBe(0o700);
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
            dev: { email: EMAIL, password: PASSWORD },
        });
        // The rename left no temporary file, and a second write replaces the file whole.
        expect(readdirSync(join(home.root, "accounts"))).toEqual(["acme.json"]);
        const inode = statSync(path).ino;
        await enter();
        expect(statSync(path).ino).not.toBe(inode);
        expect(readdirSync(join(home.root, "accounts"))).toEqual(["acme.json"]);
    });

    it("refuses a missing field, a field the account lacks and a value too long", async () => {
        const put = (values: object) => send("PUT", "/projects/acme/accounts/dev", { values });
        expect(await sentence(await put({ email: EMAIL }))).toEqual([
            400,
            "`values.password` is required: the account has email, password",
        ]);
        const long = "x".repeat(ACCOUNT_VALUE_CHARS_MAX + 1);
        const [status, said] = await sentence(await put({ email: EMAIL, password: long }));
        expect(status).toBe(400);
        expect(said).toBe(
            `\`values.password\` is longer than ${ACCOUNT_VALUE_CHARS_MAX} characters`,
        );
        expect(said).not.toContain("xxxx");
        expect(await sentence(await put({ email: EMAIL, password: "p", pin: "1" }))).toEqual([
            400,
            'the account has no field "pin"',
        ]);
        const exact = "y".repeat(ACCOUNT_VALUE_CHARS_MAX);
        expect((await put({ email: EMAIL, password: exact })).status).toBe(200);
        expect(await sentence(await send("PUT", "/projects/acme/accounts/nope", {}))).toEqual([
            404,
            'the project acme has no account "nope"',
        ]);
        expect((await send("GET", "/projects/nope/accounts")).status).toBe(404);
    });

    it("removes an account, and the file with the last one", async () => {
        await enter();
        const gone = await send("DELETE", "/projects/acme/accounts/dev");
        expect(gone.status).toBe(200);
        expect((await accounts())[0]?.entered).toBe(false);
        expect(existsSync(accounts_path(home, "acme"))).toBe(false);
        expect((await send("DELETE", "/projects/acme/accounts/nope")).status).toBe(404);
    });

    it("keeps a linked project's accounts under the project's name", async () => {
        const elsewhere = join(root, "elsewhere", "linked");
        mkdirSync(elsewhere, { recursive: true });
        writeFileSync(join(elsewhere, "spinner.yaml"), spec_text("linked"));
        mkdirSync(join(home.root, "projects"), { recursive: true });
        symlinkSync(elsewhere, join(home.root, "projects", "linked"));
        expect((await enter("linked")).status).toBe(200);
        expect((await accounts("linked"))[0]?.entered).toBe(true);
        expect(existsSync(join(home.root, "accounts", "linked.json"))).toBe(true);
        expect(readdirSync(elsewhere)).toEqual(["spinner.yaml"]);
        expect((await accounts("acme"))[0]?.entered).toBe(false);
    });

    it("says in the check which account is missing, after the env lines", async () => {
        const check = async () =>
            ((await (await send("GET", "/projects/acme/check")).json()) as ProjectCheckResponse)
                .lines;
        const before = await check();
        const ids = before.map((line) => line.id);
        expect(ids.slice(ids.indexOf("env.ACME_TOKEN"), ids.indexOf("docker") + 1)).toEqual([
            "env.ACME_TOKEN",
            "account.dev",
            "docker",
        ]);
        expect(before.find((line) => line.id === "account.dev")).toEqual({
            id: "account.dev",
            name: "account dev",
            state: "missing",
            detail: "not entered; signs in to web",
            help: "Enter it under Accounts on the project's page.",
        });
        await enter();
        expect((await check()).find((line) => line.id === "account.dev")).toEqual({
            id: "account.dev",
            name: "account dev",
            state: "ok",
            detail: "entered; signs in to web",
        });
    });

    it("tells a session's view whether a service's account is entered", async () => {
        const dir = session_up();
        const service = async () => {
            const body = (await (await send("GET", `/sessions/${dir}`)).json()) as SessionResponse;
            return body.session.stack.services;
        };
        const [web, admin] = await service();
        expect(web?.login).toEqual({
            account: "dev",
            label: "Your acme dev account",
            entered: false,
        });
        expect(admin !== undefined && "login" in admin).toBe(false);
        await enter();
        expect((await service())[0]?.login?.entered).toBe(true);
    });

    it("keeps the keys in an export and names the accounts in an inspect", async () => {
        await enter();
        const exported = (await (
            await send("GET", "/projects/acme/export")
        ).json()) as ProjectExportResponse;
        expect(exported.text).toContain("accounts:\n  dev:\n    label: Your acme dev account");
        expect(exported.text).toContain("      submit: button.sign-in");
        expect(exported.text).not.toContain(PASSWORD);
        expect(exported.text).not.toContain(EMAIL);
        const inspected = (await (
            await send("POST", "/projects/import/inspect", { text: exported.text })
        ).json()) as ProjectInspectResponse;
        expect(inspected.problems).toEqual([]);
        expect(inspected.accounts.map((account) => [account.name, account.services])).toEqual([
            ["dev", ["web"]],
            ["unused", []],
        ]);
        expect(inspected.commands.some((command) => command.source.includes("login"))).toBe(false);
    });
});

describe("POST /sessions/:dir/services/:service/login", () => {
    it("answers an address on the service's host that holds a token and no value", async () => {
        await enter();
        const dir = session_up();
        const url = await login_url(dir, { next: "/orders?tab=open" });
        expect(url.origin).toBe(`http://${WEB_HOST}`);
        expect(url.pathname).toMatch(/^\/__spinner\/login\/[0-9a-f]{64}$/);
        expect(url.searchParams.get("next")).toBe("/orders?tab=open");
        expect(url.href).not.toContain(PASSWORD);
        expect(url.href).not.toContain(encodeURIComponent(EMAIL));
        expect((await login_url(dir)).searchParams.get("next")).toBe("/");
    });

    it("refuses with a sentence: no login, no account, no stack, a bad next", async () => {
        const dir = session_up();
        const login = (service: string, body?: object) =>
            send("POST", `/sessions/${dir}/services/${service}/login`, body);
        expect(await sentence(await login("admin"))).toEqual([
            409,
            "The service admin has no `login` in the project file.",
        ]);
        expect(await sentence(await login("web"))).toEqual([
            409,
            "The account dev is not entered; enter it under Accounts on the project's page.",
        ]);
        await enter();
        for (const next of ["https://evil.example/", "//evil.example", "orders", "/a b", 7]) {
            expect(await sentence(await login("web", { next }))).toEqual([
                400,
                "`next` must be a path on the service's host, such as /orders",
            ]);
        }
        expect((await login("nope")).status).toBe(404);
        expect((await send("POST", "/sessions/s999/services/web/login")).status).toBe(404);
        const down = session_up("acme", "down");
        const refused = await send("POST", `/sessions/${down}/services/web/login`);
        expect(await sentence(refused)).toEqual([
            409,
            "The stack of s002 is not up; start it, then sign in.",
        ]);
    });

    it("is behind the gate like every route", async () => {
        await enter();
        const dir = session_up();
        const path = `/sessions/${dir}/services/web/login`;
        const from_app = await ask("POST", path, {
            Host: `127.0.0.1:${daemon.port}`,
            Origin: `http://${WEB_HOST}`,
        });
        expect(from_app.status).toBe(403);
        expect((await ask("POST", path, { Host: WEB_HOST })).status).toBe(403);
    });
});

describe("GET /__spinner/login/<token>", () => {
    it("answers the page once to the service's host, with its headers", async () => {
        await enter();
        const url = await login_url(session_up(), { next: "/orders" });
        const answer = await page(url);
        expect(answer.status).toBe(200);
        expect(answer.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(answer.headers["cache-control"]).toBe("no-store");
        expect(answer.headers["referrer-policy"]).toBe("no-referrer");
        expect(answer.headers["x-robots-tag"]).toBe("noindex");
        expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
        const csp = String(answer.headers["content-security-policy"]);
        const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1] ?? "";
        expect(nonce.length).toBeGreaterThan(20);
        expect(csp).toBe(
            `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
                "frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
        );
        expect(answer.text).toContain("Signing in to web…");
        expect(answer.text).toContain('<iframe id="app" src="/auth/signIn"');
        expect(answer.text).toContain(`<script nonce="${nonce}">`);
        expect(answer.text.match(/<script/g)).toHaveLength(1);
        // The values are in the page, which is the app's own origin, and nowhere else.
        expect(answer.text).toContain(JSON.stringify(PASSWORD));
        expect(answer.text).toContain('"next":"/orders"');
        expect(answer.text).toContain('"left":"/auth"');
        const again = await page(url);
        expect([again.status, JSON.parse(again.text)]).toEqual([403, { error: LOGIN_REFUSED }]);
    });

    it("answers on both addresses of a session with a short name, and on no third", async () => {
        await enter();
        const dir = session_up();
        const read = read_session(home, dir);
        if (!read.ok) {
            throw new Error(read.error);
        }
        read.summary.session.short_name = "shop";
        read.summary.session.stack.hosts = { web: "web.shop.acme.localhost" };
        write_session(read.summary);
        // The address is on the shown host; the gate lets the page through on that one and
        // on the one with the id, and on no other host of the project or the machine.
        const first = await login_url(dir);
        expect(first.host).toBe("web.shop.acme.localhost");
        for (const third of ["web.other.acme.localhost", "web.shop.localhost", "acme.localhost"]) {
            const refused = await page(first, third);
            expect([refused.status, JSON.parse(refused.text)]).toEqual([
                403, { error: LOGIN_REFUSED },
            ]);
        }
        expect((await page(first)).status).toBe(200);
        const second = await login_url(dir);
        expect((await page(second, WEB_HOST)).status).toBe(200);
    });

    it("answers 403 and the same sentence to every other request", async () => {
        await enter();
        const dir = session_up();
        const refused = async (answer: Promise<Answer>): Promise<void> => {
            const got = await answer;
            expect([got.status, got.text]).toEqual([403, JSON.stringify({ error: LOGIN_REFUSED })]);
            expect(got.text).not.toContain(PASSWORD);
        };
        const url = await login_url(dir);
        await refused(page(url, "admin.s001.localhost"));
        await refused(page(url, "web.s002.localhost"));
        await refused(page(url, `127.0.0.1:${daemon.port}`));
        await refused(page(url, `${WEB_HOST}:8080`));
        await refused(page(url, WEB_HOST, "POST"));
        expect((await page(url, WEB_HOST, "HEAD")).status).toBe(403);
        const dead = "0".repeat(64);
        await refused(ask("GET", `/__spinner/login/${dead}`, { Host: WEB_HOST }));
        const others = ["/__spinner/", "/__spinner", "/__spinner/health", "/__spinner/login/x"];
        for (const path of others) {
            await refused(ask("GET", path, { Host: WEB_HOST }));
            await refused(ask("GET", path, { Host: `127.0.0.1:${daemon.port}` }));
        }
        // None of that used the token up.
        expect((await page(url)).status).toBe(200);
    });

    it("is dead a minute after it was made, by the daemon's clock", async () => {
        await enter();
        const url = await login_url(session_up());
        clock.ms += LOGIN_TOKEN_MS;
        expect((await page(url)).status).toBe(403);
    });

    it("drops the oldest address when more than the bound are open", async () => {
        await enter();
        const dir = session_up();
        const first = await login_url(dir);
        for (let made = 0; made < LOGIN_TOKENS_MAX; made += 1) {
            await login_url(dir);
        }
        expect((await page(first)).status).toBe(403);
    });

    it("is dead once the account was removed", async () => {
        await enter();
        const url = await login_url(session_up());
        await send("DELETE", "/projects/acme/accounts/dev");
        expect((await page(url)).status).toBe(403);
    });

    it("uses the proxy's port in the address and the Host it asks for", async () => {
        const with_port = spec_text("ported", "proxy: { http_port: 8080 }");
        expect((await send("POST", "/projects", { spec: with_port })).status).toBe(201);
        await enter("ported");
        const url = await login_url(session_up("ported"));
        expect(url.host).toBe(`${WEB_HOST}:8080`);
        expect((await page(url, WEB_HOST)).status).toBe(403);
        expect((await page(url)).status).toBe(200);
    });

    it("still refuses every other route to a service's host", async () => {
        await enter();
        const dir = session_up();
        await login_url(dir);
        const routes = ["/health", "/sessions", "/projects/acme/accounts", `/sessions/${dir}`];
        for (const path of routes) {
            const answer = await ask("GET", path, { Host: WEB_HOST });
            expect(answer.status).toBe(403);
            expect(answer.text).toContain("is not the daemon");
        }
    });
});

describe("POST /__spinner/login/<token>/done", () => {
    const done = (url: URL, body: object, host = url.host) =>
        ask("POST", `${url.pathname}/done`, { Host: host, "content-type": "application/json" },
            JSON.stringify(body));

    it("takes one report after the page, logs a line and publishes the event", async () => {
        await enter();
        const dir = session_up();
        const url = await login_url(dir);
        expect((await done(url, { result: "signed-in" })).status).toBe(403);
        await page(url);
        expect((await done(url, { result: "signed-in" }, "admin.s001.localhost")).status).toBe(403);
        expect((await done(url, { result: "made-up" })).status).toBe(403);
        const by_hand = await login_url(dir);
        await page(by_hand);
        expect((await done(by_hand, { result: "by-hand", reason: "stayed" })).status).toBe(204);
        expect((await done(by_hand, { result: "by-hand", reason: "stayed" })).status).toBe(403);
        expect(logged).toContain(`preview sign-in ${dir}/web: by-hand (stayed)`);
        const event = events.find((entry) => entry.type === "preview.login");
        expect(event).toMatchObject({
            type: "preview.login",
            session: dir,
            service: "web",
            result: "by-hand",
            reason: "stayed",
        });
    });

    it("keeps a reason it does not know out of the log and the event", async () => {
        await enter();
        const dir = session_up();
        const url = await login_url(dir);
        await page(url);
        const answer = await done(url, { result: "already", reason: `x ${PASSWORD}` });
        expect(answer.status).toBe(204);
        expect(logged).toContain(`preview sign-in ${dir}/web: already`);
    });
});

describe("where a value is after the whole flow", () => {
    it("is in the accounts file and in no other file, log line or event", async () => {
        await enter();
        const dir = session_up();
        const url = await login_url(dir, { next: "/orders" });
        expect((await page(url)).text).toContain(PASSWORD);
        await ask("POST", `${url.pathname}/done`, { Host: url.host }, '{"result":"signed-in"}');
        await send("GET", "/projects/acme/check");
        await send("GET", "/projects/acme/export");
        await send("GET", `/sessions/${dir}`);
        await send("PUT", "/projects/acme/accounts/dev", { values: { email: EMAIL } });
        await page(await login_url(dir), "admin.s001.localhost");
        const holders = files_under(root).filter((path) =>
            readFileSync(path).includes(PASSWORD),
        );
        expect(holders).toEqual([accounts_path(home, "acme")]);
        const said = [...logged, ...events.map((event) => JSON.stringify(event))].join("\n");
        expect(said).not.toContain(PASSWORD);
        expect(said).not.toContain(EMAIL);
        expect(said).toContain("projects: account dev of acme entered");
    });
});

/** The project's file as it is now: what an edit after the session was made changes. */
function live_spec_path(project = "acme"): string {
    return join(home.root, "projects", project, "spinner.yaml");
}

function edit_live_spec(change: (text: string) => string): void {
    writeFileSync(live_spec_path(), change(readFileSync(live_spec_path(), "utf8")));
}

async function services_of(dir: string): Promise<SessionResponse["session"]["stack"]["services"]> {
    const body = (await (await send("GET", `/sessions/${dir}`)).json()) as SessionResponse;
    return body.session.stack.services;
}

describe("the project's spec as it is now", () => {
    const admin_login = [
        "    host: admin",
        "    login:",
        "      account: dev",
        "      page: /admin/login",
        "      fill:",
        "        - { field: email, into: '#user' }",
        "      submit: '#go'",
    ].join("\n");

    it("signs in by a login that was added after the session was made", async () => {
        await enter();
        const dir = session_up();
        const login = () => send("POST", `/sessions/${dir}/services/admin/login`);
        expect((await login()).status).toBe(409);
        edit_live_spec((text) => text.replace("    host: admin", admin_login));
        // The session's own copy still has no login for admin.
        expect(readFileSync(join(home.sessions, dir, SESSION_SPEC), "utf8")).not.toContain("#user");
        expect((await services_of(dir))[1]?.login).toEqual({
            account: "dev",
            label: "Your acme dev account",
            entered: true,
        });
        const answer = await login();
        expect(answer.status).toBe(200);
        const url = new URL(((await answer.json()) as PreviewLoginResponse).url);
        expect(url.host).toBe("admin.s001.localhost");
        const text = (await page(url)).text;
        expect(text).toContain('<iframe id="app" src="/admin/login"');
        expect(text).toContain('"into":"#user"');
    });

    it("fills by a selector that was changed after the address was made", async () => {
        await enter();
        const url = await login_url(session_up());
        edit_live_spec((text) => text.replace("submit: button.sign-in", "submit: '#new-button'"));
        const text = (await page(url)).text;
        expect(text).toContain('"submit":"#new-button"');
        expect(text).not.toContain("button.sign-in");
    });

    it("has no login once the login was removed from the spec", async () => {
        await enter();
        const dir = session_up();
        const url = await login_url(dir);
        // The `login:` line of `web` and every line under it, which are indented deeper.
        edit_live_spec((text) => text.replace(/ {4}login:\n( {6,}.*\n)+/, ""));
        expect(readFileSync(live_spec_path(), "utf8")).not.toContain("login:");
        expect(await sentence(await send("POST", `/sessions/${dir}/services/web/login`))).toEqual([
            409,
            "The service web has no `login` in the project file.",
        ]);
        const [web] = await services_of(dir);
        expect(web !== undefined && "login" in web).toBe(false);
        expect((await page(url)).status).toBe(403);
    });

    it("ignores a login of a service the session's own stack does not have", async () => {
        await enter();
        const dir = session_up();
        const extra = admin_login.replace("host: admin", "host: later");
        edit_live_spec((text) =>
            text.replace(
                "pass_env:",
                `  later:\n    image: acme/later\n    port: 1\n${extra}\npass_env:`,
            ),
        );
        expect((await services_of(dir)).map((service) => service.name)).toEqual(["web", "admin"]);
        expect((await send("POST", `/sessions/${dir}/services/later/login`)).status).toBe(404);
        await login_url(dir);
        const routes = readFileSync(join(root, "proxy", "spinner-s001.yaml"), "utf8");
        expect(routes).toContain("spinner-s001-web-login");
        expect(routes).not.toContain("later");
    });

    it("has no login, and says so in one sentence, when the project is gone", async () => {
        await enter();
        const dir = session_up();
        const url = await login_url(dir);
        rmSync(join(home.root, "projects", "acme"), { recursive: true });
        expect(await sentence(await send("POST", `/sessions/${dir}/services/web/login`))).toEqual([
            409,
            "The project acme of this session was not found, so its previews have no sign-in.",
        ]);
        const [web] = await services_of(dir);
        expect(web?.host).toBe(WEB_HOST);
        expect(web !== undefined && "login" in web).toBe(false);
        expect((await page(url)).status).toBe(403);
    });

    it("has no login when the project's spec no longer loads", async () => {
        await enter();
        const dir = session_up();
        edit_live_spec(() => "name: acme\nbase: [\n");
        expect(await sentence(await send("POST", `/sessions/${dir}/services/web/login`))).toEqual([
            409,
            "The spec of the project acme does not load, so its previews have no sign-in.",
        ]);
        expect((await send("GET", `/sessions/${dir}`)).status).toBe(200);
    });
});

describe("the proxy route of a stack that is already up", () => {
    const route_file = () => join(root, "proxy", "spinner-s001.yaml");

    /** What `up` writes for the session, into another directory: the same writer. */
    function written_by_up(dir: string): string {
        const read = read_session(home, dir);
        if (!read.ok) {
            throw new Error(read.error);
        }
        const { spec } = read_session_spec(read.summary);
        const logins = session_logins(home, process.cwd(), read.summary, spec);
        const routes = session_login_routes(logins, spec, daemon.port);
        const other = join(root, "as-up-writes");
        const processes = read.summary.session.stack.processes ?? {};
        write_session_routes(other, read.summary, spec, processes, routes);
        return readFileSync(join(other, "spinner-s001.yaml"), "utf8");
    }

    it("gets the route on the first sign-in request; the second leaves the file", async () => {
        await enter();
        const dir = session_up();
        // An older build's `up` wrote no route file for a stack of containers only.
        expect(existsSync(route_file())).toBe(false);
        await login_url(dir);
        const text = readFileSync(route_file(), "utf8");
        expect(text).toContain("rule: Host(`web.s001.localhost`) && PathPrefix(`/__spinner/`)");
        expect(text).toContain(`url: http://host.docker.internal:${daemon.port}`);
        expect(text).toBe(written_by_up(dir));
        expect(proxy.asked).toEqual([`${WEB_HOST} 80`]);
        const before = statSync(route_file());
        await login_url(dir);
        const after = statSync(route_file());
        expect(readFileSync(route_file(), "utf8")).toBe(text);
        expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
        expect(readdirSync(join(root, "proxy"))).toEqual(["spinner-s001.yaml"]);
    });

    it("keeps the routes an older build wrote and adds the sign-in route to them", async () => {
        const host_service = [
            "  api:",
            "    repo: app",
            "    runtime: host",
            "    command: serve",
            "    host: api",
            "pass_env:",
        ].join("\n");
        edit_live_spec((text) => text.replace("pass_env:", host_service));
        await enter();
        const dir = session_up();
        const read = read_session(home, dir);
        if (!read.ok) {
            throw new Error(read.error);
        }
        const api = { pid: 1, port: 20100, log: "logs/api.log" };
        read.summary.session.stack.processes = { api };
        write_session(read.summary);
        // The file as the older build's `up` left it: the host route, no sign-in route.
        const { spec } = read_session_spec(read.summary);
        const processes = read.summary.session.stack.processes;
        write_session_routes(join(root, "proxy"), read.summary, spec, processes, []);
        const old = readFileSync(route_file(), "utf8");
        expect(old).toContain("http://host.docker.internal:20100");
        expect(old).not.toContain("__spinner");
        await login_url(dir);
        const text = readFileSync(route_file(), "utf8");
        expect(text).toContain("http://host.docker.internal:20100");
        expect(text).toContain("spinner-s001-web-login");
        expect(text).toBe(written_by_up(dir));
    });

    it("answers 409 with one sentence when no proxy directory is found", async () => {
        await enter();
        const dir = session_up();
        proxy.dir = null;
        expect(await sentence(await send("POST", `/sessions/${dir}/services/web/login`))).toEqual([
            409,
            "The proxy of s001 was not found; run up again, then sign in.",
        ]);
        expect(existsSync(route_file())).toBe(false);
    });

    it("waits for the proxy to take the new file, within its bound", async () => {
        await enter();
        const dir = session_up();
        // The proxy reads the file a moment after it was written: the third question passes.
        proxy.live = () => proxy.asked.length >= 3;
        await login_url(dir);
        expect(proxy.asked).toHaveLength(3);
        proxy.asked = [];
        proxy.live = () => false;
        const started = Date.now();
        expect(await sentence(await send("POST", `/sessions/${dir}/services/web/login`))).toEqual([
            409,
            "The proxy does not send the sign-in path of web.s001.localhost to Spinner yet; " +
                "try again in a moment, or run up again.",
        ]);
        expect(Date.now() - started).toBeLessThan(3_000);
        expect(proxy.asked.length).toBeGreaterThan(1);
    });
});

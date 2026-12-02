// Goal: a terminal is a shell in one session, refused outside it, refused to a page that
// is not the daemon's UI, and alive across a daemon restart because it lives in the
// terminal host process. Method: a daemon on a free port and a temp home, the real host
// started from source with a real pty forced to /bin/sh, and WebSocket upgrades with the
// headers a browser would send. `afterEach` ends the home's host by its record.
import { randomBytes } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TerminalInfo, TerminalsResponse } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { stack_down } from "../stack/runner.js";
import { create_session, write_session } from "../store/session-store.js";
import { HOST_LOG_BYTES_MAX, SESSION_TERMINALS_MAX } from "./bounds.js";
import { env_file_names, shell_env } from "./env.js";
import { OLDER_HOST } from "./host.js";
import {
    end_host_of,
    FAKE_OLD_HOST,
    HOST_COMMAND,
    HOST_COMMAND_NO_PTY,
    open_socket,
    ps_alive,
    read_until,
    until,
} from "./host-fixture.js";
import { HostLink } from "./link.js";
import { host_log_path, live_record, record_path, terminal_protected_pids } from "./record.js";
import { extra_origins, origin_allowed } from "./security.js";
import { HOST_PROTOCOL } from "./wire.js";

const SECRET = "s3cret-from-env-file";

describe("terminal gates", () => {
    it("accepts the daemon's own page and refuses every other page of this machine", () => {
        expect(origin_allowed(undefined, 7806)).toBe(true);
        expect(origin_allowed("http://localhost:7806", 7806)).toBe(true);
        expect(origin_allowed("http://127.0.0.1:7806", 7806)).toBe(true);
        // The app a session builds, on its own port: a page of this machine, not Spinner's.
        expect(origin_allowed("http://localhost:3000", 7806)).toBe(false);
        expect(origin_allowed("http://127.0.0.1:5173", 7806)).toBe(false);
        expect(origin_allowed("https://localhost:7806", 7806)).toBe(false);
        expect(origin_allowed("http://localhost:7806.evil.example", 7806)).toBe(false);
        expect(origin_allowed("http://web.s17.localhost:7806", 7806)).toBe(false);
        expect(origin_allowed("http://evil.example", 7806)).toBe(false);
        expect(origin_allowed("null", 7806)).toBe(false);
        // A dev server in front of a real daemon is named by the operator, exactly.
        const extra = extra_origins({ SPINNER_UI_ORIGINS: " http://127.0.0.1:5173 ,," });
        expect(extra).toEqual(["http://127.0.0.1:5173"]);
        expect(origin_allowed("http://127.0.0.1:5173", 7806, extra)).toBe(true);
        expect(origin_allowed("http://127.0.0.1:5174", 7806, extra)).toBe(false);
    });

    it("reads env-file names and drops them, PI_* and SPINNER_*", () => {
        const names = env_file_names("# c\nexport LEAKED_TOKEN=x\nPLAIN=1\n");
        expect(names).toEqual(["LEAKED_TOKEN", "PLAIN"]);
        const env = shell_env(
            { PATH: "/bin", LEAKED_TOKEN: SECRET, PI_MODEL: "m", SPINNER_PORT: "1" },
            names,
            "s001",
            "abc",
        );
        expect(env["LEAKED_TOKEN"]).toBeUndefined();
        expect(env["PI_MODEL"]).toBeUndefined();
        expect(env["SPINNER_PORT"]).toBeUndefined();
        expect(env["SPINNER_SESSION"]).toBe("s001");
        expect(env["SPINNER_TERMINAL"]).toBe("abc");
        expect(env["TERM"]).toBe("xterm-256color");
        expect(env["PATH"]).toBe("/bin");
    });
});

describe("terminals", { timeout: 60_000 }, () => {
    let home: SpinnerHome;
    let daemon: Daemon;
    let base: string;

    afterEach(async () => {
        delete process.env["LEAKED_TOKEN"];
        delete process.env["PI_MODEL"];
        if (daemon !== undefined) {
            await daemon.close().catch(() => undefined);
        }
        if (home !== undefined) {
            await end_host_of(home.root);
            rmSync(home.root, { recursive: true, force: true });
        }
    });

    async function start(command: string[] = HOST_COMMAND, idle_ms?: number): Promise<void> {
        daemon = await start_daemon({
            home,
            port: 0,
            log: () => undefined,
            poll_seconds: 0,
            ui_dir: null,
            pi: "/usr/bin/true",
            notify: async () => undefined,
            gh: () => Promise.reject(new Error("no gh")),
            terminal_shell: "/bin/sh",
            terminal_args: [],
            terminal_host_command: command,
            ...(idle_ms === undefined ? {} : { terminal_host_idle_ms: idle_ms }),
        });
        base = `http://127.0.0.1:${daemon.port}`;
    }

    async function boot(command?: string[]): Promise<void> {
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-term-")) });
        await start(command);
    }

    async function list(dir: string): Promise<TerminalsResponse> {
        const response = await fetch(`${base}/sessions/${dir}/terminals`);
        return (await response.json()) as TerminalsResponse;
    }

    it("refuses a foreign origin, a null origin, a preview host and a foreign Host", async () => {
        await boot();
        const dir = create_session(home, { title: "Term" }).dir;
        const id = randomBytes(16).toString("hex");
        const path = `/sessions/${dir}/terminals/${id}/socket`;
        const evil = await upgrade(daemon.port, path, { origin: "http://evil.example" });
        expect(evil.startsWith("HTTP/1.1 403")).toBe(true);
        const opaque = await upgrade(daemon.port, path, { origin: "null" });
        expect(opaque.startsWith("HTTP/1.1 403")).toBe(true);
        const preview = await upgrade(daemon.port, path, {
            origin: "http://web.s17.localhost:7805",
        });
        expect(preview.startsWith("HTTP/1.1 403")).toBe(true);
        // Another page of this machine, such as the app the session builds on its own port.
        const local = await upgrade(daemon.port, path, { origin: "http://localhost:3000" });
        expect(local.startsWith("HTTP/1.1 403")).toBe(true);
        const rebound = await upgrade(daemon.port, path, { host: "evil.example" });
        expect(rebound.startsWith("HTTP/1.1 403")).toBe(true);
        const foreign = {
            origin: "http://evil.example",
            host: `127.0.0.1:${daemon.port}`,
            "content-type": "application/json",
        };
        const posted = await fetch(`${base}/sessions/${dir}/terminals`, {
            method: "POST",
            headers: foreign,
            body: "{}",
        });
        expect(posted.status).toBe(403);
        const moved = await fetch(`${base}/sessions/${dir}/terminals/${id}/slot`, {
            method: "POST",
            headers: foreign,
            body: "{\"slot\":\"terminal-2\"}",
        });
        expect(moved.status).toBe(403);
        const ended = await fetch(`${base}/terminals`, { method: "DELETE", headers: foreign });
        expect(ended.status).toBe(403);
        const typeless = await fetch(`${base}/terminals`, { method: "DELETE" });
        expect(typeless.status).toBe(415);
        expect((await list(dir)).terminals).toEqual([]);
        // Nothing above reached a shell: no host was even started on this home.
        expect(existsSync(record_path(home.root))).toBe(false);
    });

    it("accepts no Origin and the daemon's own origin, and runs a shell", async () => {
        await boot();
        writeFileSync(join(home.root, "env"), `LEAKED_TOKEN=${SECRET}\n`);
        process.env["LEAKED_TOKEN"] = SECRET;
        process.env["PI_MODEL"] = "hidden-model";
        const dir = create_session(home, { title: "Term" }).dir;
        // A log left by an earlier host, past the bound: the new host empties it.
        mkdirSync(join(home.root, "log"), { recursive: true });
        writeFileSync(host_log_path(home.root), "x".repeat(HOST_LOG_BYTES_MAX + 1024));
        const created = await fetch(`${base}/sessions/${dir}/terminals`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ cols: 80, rows: 24 }),
        });
        expect(created.status).toBe(201);
        const terminal = ((await created.json()) as { terminal: TerminalInfo }).terminal;
        expect(terminal.id).toMatch(/^[0-9a-f]{32}$/);
        expect(terminal.where).toBe("session");
        expect(terminal.slot).toBe("terminal");
        expect(statSync(host_log_path(home.root)).size).toBeLessThan(HOST_LOG_BYTES_MAX);
        expect(readFileSync(host_log_path(home.root), "utf8")).toContain(`terminal ${terminal.id}`);
        expect(statSync(join(home.root, "run")).mode & 0o777).toBe(0o700);
        expect(statSync(record_path(home.root)).mode & 0o777).toBe(0o600);
        const record = live_record(home.root);
        expect(record?.protocol).toBe(HOST_PROTOCOL);
        expect(statSync(record?.socket ?? "").mode & 0o777).toBe(0o600);
        // The host is no child of the daemon's group: it leads its own.
        expect(record?.pid).not.toBe(process.pid);

        const owned = await open_socket(daemon.port, dir, terminal.id, {
            origin: `http://127.0.0.1:${daemon.port}`,
        });
        owned.socket.close();
        const client = await open_socket(daemon.port, dir, terminal.id);
        client.socket.send(Buffer.from("echo hi-$((6*7))\n"));
        const first = await read_until(client, (text) => text.includes("hi-42"));
        expect(first).toContain("hi-42");

        client.socket.send(JSON.stringify({ type: "resize", cols: 40, rows: 12 }));
        client.socket.send(Buffer.from("stty size\n"));
        const sized = await read_until(client, (text) => text.includes("12 40"));
        expect(sized).toContain("12 40");

        const second = await open_socket(daemon.port, dir, terminal.id);
        const replay = await read_until(second, (text, frames) => {
            const done = frames.some((frame) => frame === '{"type":"replay_done"}');
            return done && text.includes("hi-42");
        });
        expect(replay).toContain("hi-42");
        // Live output reaches both windows once, after the replay.
        client.socket.send(Buffer.from("echo twice-$((1+1))\n"));
        await read_until(second, (text) => text.includes("twice-2"));
        expect(second.text.split("twice-2").length).toBe(2);

        client.socket.send(Buffer.from(
            "printf '%s\\n' \"$LEAKED_TOKEN\" \"$PI_MODEL\" \"$SPINNER_SESSION\"\n",
        ));
        const env = await read_until(client, (text) => text.includes(`\n${dir}`));
        expect(env).not.toContain(SECRET);
        expect(env).not.toContain("hidden-model");
        expect(env).toContain(dir);
        // The host process itself does not hold the secret either.
        const host_env = spawnSync_text("ps", ["eww", "-o", "command=", "-p", String(record?.pid)]);
        expect(host_env).toContain("host-main");
        expect(host_env).not.toContain(SECRET);

        client.socket.send(Buffer.from("exit 3\n"));
        const exit = await read_until(client, (_text, frames) =>
            frames.some((frame) => frame.includes("\"type\":\"exit\"")),
        );
        expect(exit).toContain("\"code\":3");
        const listed = await list(dir);
        expect(listed.terminals[0]?.state).toBe("exited");
        expect(listed.terminals[0]?.exit_code).toBe(3);
        expect(listed.places[0]).toEqual({ where: "session", label: "session" });
    });

    it("ends a sleep on DELETE, refuses a place outside, and keeps a terminal's slot", async () => {
        await boot();
        const summary = create_session(home, { title: "Term" });
        const outside = mkdtempSync(join(tmpdir(), "spinner-outside-"));
        mkdirSync(join(summary.path, "worktrees"), { recursive: true });
        symlinkSync(outside, join(summary.path, "worktrees", "out"));
        summary.session.repos = {
            out: { path: outside, worktree: "worktrees/out", changed: false },
        };
        write_session(summary);
        const refused = await post(base, summary.dir, { where: "out" });
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain("outside the session");
        const unknown = await post(base, summary.dir, { where: "session", slot: "terminal-99" });
        expect(unknown.status).toBe(400);
        expect(((await unknown.json()) as { error: string }).error).toBe(
            "No Terminal panel \"terminal-99\".",
        );

        const created = await post_terminal(base, summary.dir, "session", "terminal-2");
        expect(created.slot).toBe("terminal-2");
        const moved = await fetch(`${base}/sessions/${summary.dir}/terminals/${created.id}/slot`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ slot: "terminal-3" }),
        });
        expect(moved.status).toBe(200);
        expect((await list(summary.dir)).terminals.map((one) => one.slot)).toEqual(["terminal-3"]);
        const slot_url = `${base}/sessions/${summary.dir}/terminals/${created.id}/slot`;
        const nowhere = await fetch(slot_url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ slot: "files" }),
        });
        expect(nowhere.status).toBe(400);

        const client = await open_socket(daemon.port, summary.dir, created.id);
        client.socket.send(Buffer.from("sleep 600 &\necho SLEEP:$!\n"));
        const started = await read_until(client, (text) => /SLEEP:\d+/.test(text));
        const pid = Number(/SLEEP:(\d+)/.exec(started)?.[1]);
        expect(pid).toBeGreaterThan(1);
        const removed = await fetch(`${base}/sessions/${summary.dir}/terminals/${created.id}`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
        });
        expect(removed.status).toBe(200);
        await until(() => !ps_alive(pid));
        await until(() => client.closed !== null);
        expect(client.closed?.reason).toBe("terminal closed");
        expect((await list(summary.dir)).terminals).toEqual([]);
        rmSync(outside, { recursive: true, force: true });
    });

    it("stops at the session limit with a sentence, and DELETE /terminals ends all", async () => {
        await boot();
        const first = create_session(home, { title: "Many" });
        const other = create_session(home, { title: "Other" });
        for (let n = 0; n < SESSION_TERMINALS_MAX; n += 1) {
            expect((await post_terminal(base, first.dir, "session")).state).toBe("running");
        }
        const over = await post(base, first.dir, { where: "session" });
        expect(over.status).toBe(409);
        expect(await over.text()).toContain(
            `This session already has ${SESSION_TERMINALS_MAX} terminals. End one first.`,
        );
        // Another session is not at its limit.
        await post_terminal(base, other.dir, "session");
        const host = live_record(home.root);
        const shells = terminal_protected_pids(home.root).shells;
        expect(shells.length).toBe(SESSION_TERMINALS_MAX + 1);

        const ended = await fetch(`${base}/terminals`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
        });
        expect(ended.status).toBe(200);
        expect(await ended.json()).toEqual({ ok: true, ended: SESSION_TERMINALS_MAX + 1 });
        expect(ps_alive(host?.pid ?? 0)).toBe(false);
        expect(shells.filter((pid) => ps_alive(pid))).toEqual([]);
        expect(existsSync(record_path(home.root))).toBe(false);
        expect((await list(first.dir)).terminals).toEqual([]);
        // The next terminal starts a new host.
        await post_terminal(base, other.dir, "session");
        expect(live_record(home.root)?.pid).not.toBe(host?.pid);
    });

    it("keeps a shell across a daemon restart, with its scrollback and its children", async () => {
        await boot();
        const summary = create_session(home, { title: "Term" });
        const running = await post_terminal(base, summary.dir);
        const client = await open_socket(daemon.port, summary.dir, running.id);
        client.socket.send(Buffer.from("sleep 600 & echo started-$!\necho SHELL:$$\n"));
        const before = await read_until(client, (text) => /SHELL:\d+/.test(text));
        const sleeper = Number(/started-(\d+)/.exec(before)?.[1]);
        const shell = Number(/SHELL:(\d+)/.exec(before)?.[1]);
        const host = live_record(home.root)?.pid ?? 0;
        expect(ps_alive(sleeper) && ps_alive(shell) && ps_alive(host)).toBe(true);

        await daemon.close();
        expect(ps_alive(sleeper) && ps_alive(shell) && ps_alive(host)).toBe(true);
        await start();
        expect(live_record(home.root)?.pid).toBe(host);
        expect((await list(summary.dir)).terminals.map((one) => one.id)).toEqual([running.id]);

        const again = await open_socket(daemon.port, summary.dir, running.id);
        const replay = await read_until(again, (_text, frames) => frames.includes(REPLAY_DONE));
        expect(replay).toContain(`started-${sleeper}`);
        again.socket.send(Buffer.from("echo after-$((1+1))-restart\n"));
        await read_until(again, (text) => text.includes("after-2-restart"));
        expect(ps_alive(sleeper) && ps_alive(shell)).toBe(true);

        // A stack stop by the NEW daemon knows the host and the shell from `<home>/run/`.
        expect(terminal_protected_pids(home.root)).toEqual({ host, shells: [shell] });
        await stack_down(home, summary, () => undefined);
        expect(ps_alive(sleeper) && ps_alive(shell) && ps_alive(host)).toBe(true);

        const closing = await fetch(`${base}/sessions/${summary.dir}/close`, { method: "POST" });
        expect(closing.status).toBe(202);
        await until(() => !ps_alive(shell) && !ps_alive(sleeper));
        // The host stays for the next terminal; only the session's shells ended.
        expect(ps_alive(host)).toBe(true);
    });

    it("tells the page when the host connection drops, and serves it again", async () => {
        await boot();
        const summary = create_session(home, { title: "Term" });
        const running = await post_terminal(base, summary.dir);
        const client = await open_socket(daemon.port, summary.dir, running.id);
        client.socket.send(Buffer.from("echo kept-$((2+2))\n"));
        await read_until(client, (text) => text.includes("kept-4"));
        // A second client takes the host: the host's rule is that the newest greeting wins.
        const record = live_record(home.root);
        const thief = await HostLink.connect(record?.socket ?? "", {
            on_event: () => undefined,
            on_closed: () => undefined,
        });
        await thief?.request({ t: "hello", protocol: HOST_PROTOCOL, build: "test" });
        await until(() => client.closed !== null);
        expect(client.closed).toEqual({ code: 1013, reason: "terminal host disconnected" });
        thief?.close();
        // The page reconnects, as it does after the close: the daemon finds the host again.
        const again = await open_socket(daemon.port, summary.dir, running.id);
        const replay = await read_until(again, (_text, frames) => frames.includes(REPLAY_DONE));
        expect(replay).toContain("kept-4");

        // A host that died takes its shells with it; the list says so instead of failing.
        process.kill(record?.pid ?? 0, "SIGKILL");
        await until(() => again.closed !== null);
        await until(() => live_record(home.root) === null);
        expect((await list(summary.dir)).terminals).toEqual([]);
        await post_terminal(base, summary.dir);
        expect(live_record(home.root)?.pid).not.toBe(record?.pid);
    });

    it("leaves the terminals of a host of another protocol alone until the operator ends them",
        async () => {
            home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-term-")) });
            const old = spawn(process.execPath, [FAKE_OLD_HOST, home.root], { stdio: "ignore" });
            await until(() => live_record(home.root) !== null);
            await start();
            const dir = create_session(home, { title: "Term" }).dir;
            const listed = await list(dir);
            expect(listed.terminals).toEqual([]);
            expect(listed.older_host).toEqual({ count: 3 });
            const refused = await post(base, dir, {});
            expect(refused.status).toBe(409);
            expect(await refused.text()).toContain(OLDER_HOST);
            // The daemon ended nothing by itself.
            expect(ps_alive(old.pid ?? 0)).toBe(true);

            const ended = await fetch(`${base}/terminals`, {
                method: "DELETE",
                headers: { "content-type": "application/json" },
            });
            expect(await ended.json()).toEqual({ ok: true, ended: 3 });
            expect(ps_alive(old.pid ?? 0)).toBe(false);
            const fresh = await post_terminal(base, dir);
            expect(fresh.state).toBe("running");
            expect((await list(dir)).older_host).toBeUndefined();
        },
    );

    it("lets the host exit by itself once it has no terminal and no daemon", async () => {
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-term-")) });
        await start(HOST_COMMAND, 400);
        const dir = create_session(home, { title: "Term" }).dir;
        const terminal = await post_terminal(base, dir);
        const host = live_record(home.root)?.pid ?? 0;
        // Past the idle time with a daemon connected and a terminal held: the host stays.
        await new Promise((done) => setTimeout(done, 900));
        expect(ps_alive(host)).toBe(true);
        const removed = await fetch(`${base}/sessions/${dir}/terminals/${terminal.id}`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
        });
        expect(removed.status).toBe(200);
        await daemon.close();
        await until(() => !ps_alive(host));
        expect(existsSync(record_path(home.root))).toBe(false);
    });

    it("answers 503 when node-pty does not load in the host", async () => {
        await boot(HOST_COMMAND_NO_PTY);
        const dir = create_session(home, { title: "Term" }).dir;
        const response = await post(base, dir, {});
        expect(response.status).toBe(503);
        const body = await response.text();
        expect(body).toContain("The terminal needs node-pty, which did not load: missing binary.");
        expect(body).toContain("Run pnpm install in the Spinner checkout.");
    });

    it("answers 503 with the log's path when the host cannot start", async () => {
        await boot([process.execPath, "-e", "process.exit(1)"]);
        const dir = create_session(home, { title: "Term" }).dir;
        const response = await post(base, dir, {});
        expect(response.status).toBe(503);
        expect(await response.text()).toContain(
            `The terminal host did not start. Its log is ${host_log_path(home.root)}.`,
        );
    });
});

const REPLAY_DONE = '{"type":"replay_done"}';

function spawnSync_text(command: string, args: string[]): string {
    return spawnSync(command, args, { encoding: "utf8" }).stdout;
}

function post(base: string, dir: string, body: object): Promise<Response> {
    return fetch(`${base}/sessions/${dir}/terminals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

async function post_terminal(
    base: string,
    dir: string,
    where?: string,
    slot?: string,
): Promise<TerminalInfo> {
    const response = await post(base, dir, {
        ...(where === undefined ? {} : { where }),
        ...(slot === undefined ? {} : { slot }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { terminal: TerminalInfo }).terminal;
}

function upgrade(
    port: number,
    path: string,
    headers: { origin?: string; host?: string },
): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => {
            const host = headers.host ?? `127.0.0.1:${port}`;
            const lines = [`GET ${path} HTTP/1.1`, `Host: ${host}`];
            if (headers.origin !== undefined) {
                lines.push(`Origin: ${headers.origin}`);
            }
            lines.push("Connection: Upgrade", "Upgrade: websocket", "", "");
            socket.write(lines.join("\r\n"));
        });
        let data = "";
        socket.on("data", (chunk) => {
            data += chunk.toString("utf8");
            if (data.includes("\r\n")) {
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

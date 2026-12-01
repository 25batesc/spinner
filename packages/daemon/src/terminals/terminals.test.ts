// Goal: a terminal is a shell in one session, refused outside it, and refused to a page
// that is not the daemon's UI. Method: a daemon on a free port and a temp home, a real
// pty forced to /bin/sh, and WebSocket upgrades with the headers a browser would send.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import type { TerminalInfo, TerminalsResponse } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { stack_down } from "../stack/runner.js";
import { create_session, write_session } from "../store/session-store.js";
import { load_node_pty, type PtyModule } from "./pty.js";
import { env_file_names, shell_env } from "./env.js";
import { extra_origins, origin_allowed } from "./security.js";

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

describe("terminals", { timeout: 30_000 }, () => {
    let home: SpinnerHome;
    let daemon: Daemon;
    let base: string;
    let spawns = 0;

    afterEach(async () => {
        delete process.env["LEAKED_TOKEN"];
        delete process.env["PI_MODEL"];
        if (daemon !== undefined) {
            await daemon.close().catch(() => undefined);
        }
        if (home !== undefined) {
            rmSync(home.root, { recursive: true, force: true });
        }
    });

    async function boot(loader?: () => Promise<PtyModule>): Promise<void> {
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-term-")) });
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
            ...(loader === undefined ? {} : { pty_loader: loader }),
        });
        base = `http://127.0.0.1:${daemon.port}`;
    }

    function counting_loader(): () => Promise<PtyModule> {
        return async () => {
            const real = await load_node_pty();
            return {
                spawn(file, args, options) {
                    spawns += 1;
                    return real.spawn(file, args, options);
                },
            };
        };
    }

    it("refuses a foreign origin, a null origin, a preview host and a foreign Host", async () => {
        spawns = 0;
        await boot(counting_loader());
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
        const posted = await fetch(`${base}/sessions/${dir}/terminals`, {
            method: "POST",
            headers: {
                origin: "http://evil.example",
                host: `127.0.0.1:${daemon.port}`,
                "content-type": "application/json",
            },
            body: "{}",
        });
        expect(posted.status).toBe(403);
        expect(spawns).toBe(0);
        const listed = await fetch(`${base}/sessions/${dir}/terminals`);
        expect(listed.status).toBe(200);
        expect(((await listed.json()) as TerminalsResponse).terminals).toEqual([]);
    });

    it("accepts no Origin and the daemon's own origin, and runs a shell", async () => {
        spawns = 0;
        await boot(counting_loader());
        writeFileSync(join(home.root, "env"), `LEAKED_TOKEN=${SECRET}\n`);
        process.env["LEAKED_TOKEN"] = SECRET;
        process.env["PI_MODEL"] = "hidden-model";
        const dir = create_session(home, { title: "Term" }).dir;
        const created = await fetch(`${base}/sessions/${dir}/terminals`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ cols: 80, rows: 24 }),
        });
        expect(created.status).toBe(201);
        const terminal = ((await created.json()) as { terminal: TerminalInfo }).terminal;
        expect(terminal.id).toMatch(/^[0-9a-f]{32}$/);
        expect(terminal.where).toBe("session");
        expect(spawns).toBe(1);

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

        client.socket.send(Buffer.from(
            "printf '%s\\n' \"$LEAKED_TOKEN\" \"$PI_MODEL\" \"$SPINNER_SESSION\"\n",
        ));
        const env = await read_until(client, (text) => text.includes(dir));
        expect(env).not.toContain(SECRET);
        expect(env).not.toContain("hidden-model");
        expect(env).toContain(dir);

        client.socket.send(Buffer.from("exit 3\n"));
        const exit = await read_until(client, (_text, frames) =>
            frames.some((frame) => frame.includes("\"type\":\"exit\"")),
        );
        expect(exit).toContain("\"code\":3");
        const listed = (await (await fetch(`${base}/sessions/${dir}/terminals`))
            .json()) as TerminalsResponse;
        expect(listed.terminals[0]?.state).toBe("exited");
        expect(listed.terminals[0]?.exit_code).toBe(3);
        expect(listed.places[0]).toEqual({ where: "session", label: "session" });
    });

    it("ends a sleep on DELETE, refuses a place outside, and stops at eight", async () => {
        await boot();
        const summary = create_session(home, { title: "Term" });
        const outside = mkdtempSync(join(tmpdir(), "spinner-outside-"));
        mkdirSync(join(summary.path, "worktrees"), { recursive: true });
        symlinkSync(outside, join(summary.path, "worktrees", "out"));
        summary.session.repos = {
            out: { path: outside, worktree: "worktrees/out", changed: false },
        };
        write_session(summary);
        const refused = await fetch(`${base}/sessions/${summary.dir}/terminals`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ where: "out" }),
        });
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain("outside the session");

        const created = await post_terminal(base, summary.dir, "session");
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
        await until(() => !pid_alive(pid));
        expect(pid_alive(pid)).toBe(false);

        for (let n = 0; n < 8; n += 1) {
            const one = await post_terminal(base, summary.dir, "session");
            expect(one.state).toBe("running");
        }
        const ninth = await fetch(`${base}/sessions/${summary.dir}/terminals`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ where: "session" }),
        });
        expect(ninth.status).toBe(409);
        rmSync(outside, { recursive: true, force: true });
    });

    it("leaves the shell on stack down, ends it on archive and on server close", async () => {
        await boot();
        const summary = create_session(home, { title: "Term" });
        const running = await post_terminal(base, summary.dir);
        const client = await open_socket(daemon.port, summary.dir, running.id);
        client.socket.send(Buffer.from("echo PID:$$\nsleep 600\n"));
        const started = await read_until(client, (text) => /PID:\d+/.test(text));
        const pid = Number(/PID:(\d+)/.exec(started)?.[1]);
        expect(pid_alive(pid)).toBe(true);

        await stack_down(home, summary, () => undefined);
        expect(pid_alive(pid)).toBe(true);

        const closing = await fetch(`${base}/sessions/${summary.dir}/close`, { method: "POST" });
        expect(closing.status).toBe(202);
        await until(() => !pid_alive(pid));
        expect(pid_alive(pid)).toBe(false);

        const again = create_session(home, { title: "After" });
        const second = await post_terminal(base, again.dir);
        const other = await open_socket(daemon.port, again.dir, second.id);
        other.socket.send(Buffer.from("echo PID:$$\nsleep 600\n"));
        const marked = await read_until(other, (text) => /PID:\d+/.test(text));
        const leftover = Number(/PID:(\d+)/.exec(marked)?.[1]);
        await daemon.close();
        await until(() => !pid_alive(leftover));
        expect(pid_alive(leftover)).toBe(false);
        const restarted = await start_daemon({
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
        });
        daemon = restarted;
        base = `http://127.0.0.1:${daemon.port}`;
        const listed = await fetch(`${base}/sessions/${again.dir}/terminals`);
        expect(((await listed.json()) as TerminalsResponse).terminals).toEqual([]);
    });

    it("answers 503 when node-pty does not load", async () => {
        await boot(() => Promise.reject(new Error("missing binary")));
        const dir = create_session(home, { title: "Term" }).dir;
        const response = await fetch(`${base}/sessions/${dir}/terminals`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
        });
        expect(response.status).toBe(503);
        const body = await response.text();
        expect(body).toContain("The terminal needs node-pty, which did not load: missing binary.");
        expect(body).toContain("Run pnpm install in the Spinner checkout.");
    });
});

function socket_path(dir: string, id: string): string {
    return `/sessions/${dir}/terminals/${id}/socket`;
}

async function post_terminal(
    base: string,
    dir: string,
    where?: string,
): Promise<TerminalInfo> {
    const response = await fetch(`${base}/sessions/${dir}/terminals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(where === undefined ? {} : { where }),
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

interface WatchedSocket {
    socket: WebSocket;
    text: string;
    frames: string[];
}

function open_socket(
    port: number,
    dir: string,
    id: string,
    headers?: { origin: string },
): Promise<WatchedSocket> {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}${socket_path(dir, id)}`, {
            ...(headers === undefined ? {} : { headers }),
        });
        const watched: WatchedSocket = { socket, text: "", frames: [] };
        socket.on("message", (data, is_binary) => {
            const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
            if (is_binary) {
                watched.text += bytes.toString("utf8");
            } else {
                watched.frames.push(bytes.toString("utf8"));
            }
        });
        socket.once("open", () => resolve(watched));
        socket.once("error", reject);
    });
}

async function read_until(
    watched: WatchedSocket,
    done: (text: string, frames: string[]) => boolean,
): Promise<string> {
    const ready = () => done(watched.text, watched.frames);
    if (ready()) {
        return watched.text + watched.frames.join("\n");
    }
    return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            watched.socket.off("message", on_message);
            const seen = JSON.stringify(watched.text).slice(0, 240);
            reject(new Error(`timed out with ${seen} frames ${watched.frames.join("|")}`));
        }, 5_000);
        const on_message = () => {
            if (ready()) {
                clearTimeout(timer);
                watched.socket.off("message", on_message);
                resolve(watched.text + watched.frames.join("\n"));
            }
        };
        watched.socket.on("message", on_message);
    });
}

async function until(check: () => boolean): Promise<void> {
    for (let poll = 0; poll < 80; poll += 1) {
        if (check()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("condition not met in time");
}

function pid_alive(pid: number): boolean {
    const result = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
    return result.stdout.includes(String(pid));
}

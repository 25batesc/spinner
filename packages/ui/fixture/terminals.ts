// A fake shell for the Terminal panel. It echoes a line, and a few words drive the
// states the page has to show, without a daemon or a pty.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import type { TerminalInfo, TerminalPlace, TerminalsResponse } from "@spinner/protocol";
import type { WebSocket } from "ws";

const SESSION_MAX = 8;
const SCROLL_MAX = 256 * 1024;

type FixtureSession = {
    summary: { session: { repos: Record<string, { worktree?: string }> } };
};

export interface SessionLookup {
    has(dir: string): boolean;
    get(dir: string): FixtureSession | undefined;
}

interface FakeShell {
    info: TerminalInfo;
    buffer: string;
    line: string;
    peers: Set<WebSocket>;
}

export class FixtureTerminals {
    private readonly shells = new Map<string, FakeShell>();

    handle(
        method: string,
        path: string,
        sessions: SessionLookup,
        response: ServerResponse,
        body: Record<string, unknown>,
    ): boolean {
        const list = /^\/sessions\/([^/]+)\/terminals$/.exec(path);
        const one = /^\/sessions\/([^/]+)\/terminals\/([^/]+)$/.exec(path);
        if (list === null && one === null) {
            return false;
        }
        const dir = list?.[1] ?? one?.[1] ?? "";
        if (!sessions.has(dir)) {
            send(response, { error: `No session ${dir}.` }, 404);
            return true;
        }
        if (method === "GET" && list !== null) {
            send(response, this.listed(dir, sessions.get(dir)));
            return true;
        }
        if (method === "POST" && list !== null) {
            this.create(dir, sessions.get(dir), body, response);
            return true;
        }
        if (method === "DELETE" && one !== null) {
            const id = one[2] ?? "";
            const shell = this.shells.get(id);
            if (shell === undefined) {
                send(response, { error: `No terminal ${id} in this session.` }, 404);
                return true;
            }
            this.end(shell, 0);
            this.shells.delete(id);
            send(response, { ok: true });
            return true;
        }
        return false;
    }

    upgrade(
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer,
        sessions: SessionLookup,
        accept: (
            request: IncomingMessage,
            socket: Duplex,
            head: Buffer,
            on: (ws: WebSocket) => void,
        ) => void,
    ): boolean {
        const path = (request.url ?? "").split("?")[0] ?? "";
        const match = /^\/sessions\/([^/]+)\/terminals\/([0-9a-f]{32})\/socket$/.exec(path);
        if (match === null) {
            return false;
        }
        const dir = match[1] ?? "";
        const id = match[2] ?? "";
        const shell = this.shells.get(id);
        if (!sessions.has(dir) || shell === undefined || shell.info.where === "") {
            socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
            socket.destroy();
            return true;
        }
        accept(request, socket, head, (ws) => this.attach(shell, ws));
        return true;
    }

    private listed(dir: string, view: FixtureSession | undefined): TerminalsResponse {
        const places = placesOf(view);
        const terminals = [...this.shells.values()]
            .filter((shell) => shell.info.cwd.includes(dir))
            .map((shell) => shell.info);
        return { terminals, places };
    }

    private create(
        dir: string,
        view: FixtureSession | undefined,
        body: Record<string, unknown>,
        response: ServerResponse,
    ): void {
        const owned = [...this.shells.values()].filter((shell) => shell.info.cwd.includes(dir));
        if (owned.length >= SESSION_MAX) {
            const full = "This session already has 8 terminals. Close one first.";
            send(response, { error: full }, 409);
            return;
        }
        const places = placesOf(view);
        const asked = typeof body["where"] === "string"
            ? body["where"]
            : places[1]?.where ?? "session";
        const place = places.find((item) => item.where === asked) ?? places[0];
        if (place === undefined) {
            send(response, { error: `No place "${asked}" in this session.` }, 400);
            return;
        }
        const id = randomBytes(16).toString("hex");
        const info: TerminalInfo = {
            id,
            title: place.label,
            where: place.where,
            cwd: `/home/fixture/.spinner/sessions/${dir}/${place.where}`,
            created: new Date().toISOString(),
            state: "running",
            cols: 80,
            rows: 24,
            busy: false,
        };
        const shell: FakeShell = { info, buffer: "", line: "", peers: new Set() };
        this.shells.set(id, shell);
        this.write(shell, `fixture:${place.where} $ `);
        send(response, { terminal: info }, 201);
    }

    private attach(shell: FakeShell, ws: WebSocket): void {
        shell.peers.add(ws);
        if (shell.buffer.length > 0) {
            ws.send(Buffer.from(shell.buffer));
        }
        ws.send(JSON.stringify({ type: "replay_done" }));
        if (shell.info.state === "exited") {
            ws.send(JSON.stringify({ type: "exit", code: shell.info.exit_code ?? 0 }));
        }
        ws.on("message", (data, isBinary) => {
            if (!isBinary) {
                this.resize(shell, String(data));
                return;
            }
            this.type(shell, Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
        });
        ws.on("close", () => shell.peers.delete(ws));
    }

    private resize(shell: FakeShell, text: string): void {
        try {
            const value = JSON.parse(text) as { type?: string; cols?: number; rows?: number };
            if (value.type === "resize" && value.cols !== undefined && value.rows !== undefined) {
                shell.info = { ...shell.info, cols: value.cols, rows: value.rows };
            }
        } catch {
            // A frame that is not a resize is ignored.
        }
    }

    private type(shell: FakeShell, text: string): void {
        for (const char of text) {
            if (char === "\r" || char === "\n") {
                const line = shell.line;
                shell.line = "";
                this.write(shell, "\r\n");
                this.command(shell, line.trim());
                continue;
            }
            shell.line += char;
            this.write(shell, char);
        }
    }

    private command(shell: FakeShell, line: string): void {
        if (line === "exit") {
            this.end(shell, 0);
            return;
        }
        if (line === "colors") {
            this.write(shell, colorBlocks());
        } else if (line === "big") {
            const rows = Array.from({ length: 2000 }, (_item, index) => String(index + 1));
            this.write(shell, `${rows.join("\r\n")}\r\n`);
        } else if (line.startsWith("title ")) {
            this.write(shell, `\u001b]0;${line.slice("title ".length)}\u0007`);
        } else if (line !== "") {
            this.write(shell, `${line}\r\n`);
        }
        if (shell.info.state === "running") {
            this.write(shell, `fixture:${shell.info.where} $ `);
        }
    }

    private end(shell: FakeShell, code: number): void {
        shell.info = { ...shell.info, state: "exited", exit_code: code };
        const frame = JSON.stringify({ type: "exit", code });
        for (const peer of shell.peers) {
            peer.send(frame);
        }
    }

    private write(shell: FakeShell, text: string): void {
        shell.buffer = (shell.buffer + text).slice(-SCROLL_MAX);
        const bytes = Buffer.from(text);
        for (const peer of shell.peers) {
            peer.send(bytes);
        }
    }
}

function placesOf(view: FixtureSession | undefined): TerminalPlace[] {
    const places: TerminalPlace[] = [{ where: "session", label: "session" }];
    const repos = view?.summary.session.repos ?? {};
    for (const name of Object.keys(repos)) {
        places.push({ where: name, label: name });
    }
    return places;
}

function colorBlocks(): string {
    const names = [
        "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
        "bright black", "bright red", "bright green", "bright yellow",
        "bright blue", "bright magenta", "bright cyan", "bright white",
    ];
    const blocks = names.map((name, index) => {
        const code = index < 8 ? 30 + index : 90 + index - 8;
        return `\u001b[${code}m██ ${name}\u001b[0m`;
    });
    return `${blocks.join("\r\n")}\r\n`;
}

function send(response: ServerResponse, body: unknown, status = 200): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
}

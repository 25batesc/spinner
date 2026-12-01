// The operator's shells. They live in this process: a restart lists none. A session
// close ends them first. A stack stop does not: their pids are protected.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { WebSocket } from "ws";
import type {
    SessionSummary,
    TerminalInfo,
    TerminalsResponse,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { find_session } from "../store/session-store.js";
import {
    EXITED_KEEP_MS,
    SESSION_TERMINALS_MAX,
    TERMINALS_TOTAL_MAX,
    TITLE_CHARS_MAX,
} from "./bounds.js";
import { clamp_size } from "./bounds.js";
import { names_in_env_file, shell_env } from "./env.js";
import { end_group } from "./kill.js";
import { resolve_place, terminal_places } from "./place.js";
import {
    load_node_pty,
    pty_sentence,
    type PtyLoader,
    type PtyModule,
    type SpawnedPty,
} from "./pty.js";
import { protect_terminal, unprotect_terminal } from "./registry.js";
import { ByteRing } from "./ring.js";
import { attach_socket, broadcast, send_exit } from "./socket.js";

export interface TerminalOptions {
    home: SpinnerHome;
    log?: (line: string) => void;
    load_pty?: PtyLoader;
    shell?: string;
    shell_args?: string[];
    /** The environment the shell is copied from. Tests pass a copy. */
    env?: NodeJS.ProcessEnv;
}

interface LiveTerminal {
    id: string;
    dir: string;
    where: string;
    label: string;
    cwd: string;
    created: string;
    cols: number;
    rows: number;
    state: "running" | "exited";
    exit_code?: number;
    pid: number;
    ring: ByteRing;
    peers: Set<WebSocket>;
    pty: SpawnedPty | null;
    timer: ReturnType<typeof setTimeout> | null;
}

type OkBody = TerminalsResponse | { terminal: TerminalInfo } | { ok: true };

export type TerminalAnswer =
    | { ok: true; status: 200 | 201; body: OkBody }
    | { ok: false; status: number; error: string };

export class TerminalHost {
    private readonly terminals = new Map<string, LiveTerminal>();
    private failure: string | null = null;
    private module: PtyModule | null = null;
    private readonly log: (line: string) => void;
    private readonly load: PtyLoader;
    private readonly shell: string;
    private readonly shell_args: string[];
    private readonly env: NodeJS.ProcessEnv;

    constructor(private readonly options: TerminalOptions) {
        this.log = options.log ?? (() => undefined);
        this.load = options.load_pty ?? load_node_pty;
        this.shell = options.shell ?? process.env["SHELL"] ?? "/bin/zsh";
        this.shell_args = options.shell_args ?? ["-l"];
        this.env = options.env ?? process.env;
    }

    async list(dir: string): Promise<TerminalAnswer> {
        const summary = this.session(dir);
        if (summary === null) {
            return { ok: false, status: 404, error: `No session ${dir}.` };
        }
        const blocked = await this.ensure();
        if (blocked !== null) {
            return { ok: false, status: 503, error: blocked };
        }
        return {
            ok: true,
            status: 200,
            body: {
                terminals: this.of(dir).map((item) => this.info(item)),
                places: terminal_places(summary),
            },
        };
    }

    async create(
        dir: string,
        where: string | undefined,
        cols: number | undefined,
        rows: number | undefined,
    ): Promise<TerminalAnswer> {
        const summary = this.session(dir);
        if (summary === null) {
            return { ok: false, status: 404, error: `No session ${dir}.` };
        }
        const place = resolve_place(summary, where);
        if (!place.ok) {
            return { ok: false, status: 400, error: place.error };
        }
        const limited = this.reserve(dir);
        if (limited !== null) {
            return { ok: false, status: 409, error: limited };
        }
        const size = clamp_size(cols, rows);
        const id = randomBytes(16).toString("hex");
        const live = this.blank(id, dir, place.place, size);
        this.terminals.set(id, live);
        try {
            const pty = await this.spawn(live);
            this.arm(live, pty);
        } catch (error) {
            this.terminals.delete(id);
            const reason = error instanceof Error ? error.message : String(error);
            if (this.failure !== null) {
                return { ok: false, status: 503, error: pty_sentence(this.failure) };
            }
            return { ok: false, status: 500, error: `The terminal did not start: ${reason}.` };
        }
        this.log(`terminal ${id} started in ${dir}`);
        return { ok: true, status: 201, body: { terminal: this.info(live) } };
    }

    async remove(dir: string, id: string): Promise<TerminalAnswer> {
        if (this.session(dir) === null) {
            return { ok: false, status: 404, error: `No session ${dir}.` };
        }
        const live = this.terminals.get(id);
        if (live === undefined || live.dir !== dir) {
            return { ok: false, status: 404, error: `No terminal ${id} in this session.` };
        }
        await this.forget(live);
        return { ok: true, status: 200, body: { ok: true } };
    }

    has(dir: string, id: string): boolean {
        const live = this.terminals.get(id);
        return live !== undefined && live.dir === dir;
    }

    attach(dir: string, id: string, socket: WebSocket): boolean {
        const live = this.terminals.get(id);
        if (live === undefined || live.dir !== dir) {
            socket.close(4404, "no such terminal");
            return false;
        }
        attach_socket(socket, {
            write: (data) => live.pty?.write(data),
            resize: (cols, rows) => this.resize(live, cols, rows),
            replay: () => live.ring.tail(),
            exited: () => live.state === "exited" ? { code: live.exit_code ?? 0 } : null,
        }, live.peers);
        return true;
    }

    async end_session(dir: string): Promise<void> {
        const owned = this.of(dir);
        for (const live of owned) {
            await this.forget(live);
        }
    }

    async shutdown(): Promise<void> {
        const owned = [...this.terminals.values()];
        for (const live of owned) {
            await this.forget(live);
        }
    }

    private session(dir: string): SessionSummary | null {
        return find_session(this.options.home, dir);
    }

    private of(dir: string): LiveTerminal[] {
        return [...this.terminals.values()].filter((item) => item.dir === dir);
    }

    private reserve(dir: string): string | null {
        if (this.of(dir).length >= SESSION_TERMINALS_MAX) {
            return `This session already has ${SESSION_TERMINALS_MAX} terminals. Close one first.`;
        }
        if (this.terminals.size >= TERMINALS_TOTAL_MAX) {
            return `Spinner already has ${TERMINALS_TOTAL_MAX} terminals. Close one first.`;
        }
        return null;
    }

    private blank(
        id: string,
        dir: string,
        place: { where: string; label: string; cwd: string },
        size: { cols: number; rows: number },
    ): LiveTerminal {
        return {
            id,
            dir,
            where: place.where,
            label: place.label.slice(0, TITLE_CHARS_MAX),
            cwd: place.cwd,
            created: new Date().toISOString(),
            cols: size.cols,
            rows: size.rows,
            state: "running",
            pid: 0,
            ring: new ByteRing(),
            peers: new Set(),
            pty: null,
            timer: null,
        };
    }

    private async spawn(live: LiveTerminal): Promise<SpawnedPty> {
        const blocked = await this.ensure();
        if (blocked !== null || this.module === null) {
            throw new Error(this.failure ?? "node-pty did not load");
        }
        const stripped = names_in_env_file(join(this.options.home.root, "env"));
        return this.module.spawn(this.shell, this.shell_args, {
            name: "xterm-256color",
            cols: live.cols,
            rows: live.rows,
            cwd: live.cwd,
            env: shell_env(this.env, stripped, live.dir, live.id),
        });
    }

    private arm(live: LiveTerminal, pty: SpawnedPty): void {
        live.pty = pty;
        live.pid = pty.pid;
        protect_terminal(pty.pid);
        pty.onData((data) => this.on_data(live, data));
        pty.onExit((event) => this.on_exit(live, event.exitCode));
    }

    private on_data(live: LiveTerminal, data: string): void {
        const bytes = Buffer.from(data, "utf8");
        live.ring.push(bytes);
        broadcast(live.peers, bytes);
    }

    private on_exit(live: LiveTerminal, code: number): void {
        if (live.state === "exited") {
            return;
        }
        live.state = "exited";
        live.exit_code = code;
        live.pty = null;
        unprotect_terminal(live.pid);
        send_exit(live.peers, code);
        live.timer = setTimeout(() => {
            this.terminals.delete(live.id);
        }, EXITED_KEEP_MS);
        this.log(`terminal ${live.id} exited ${code}`);
    }

    private resize(live: LiveTerminal, cols: number, rows: number): void {
        live.cols = cols;
        live.rows = rows;
        try {
            live.pty?.resize(cols, rows);
        } catch {
            // The shell already exited between the frame and the resize.
        }
    }

    private async forget(live: LiveTerminal): Promise<void> {
        if (live.timer !== null) {
            clearTimeout(live.timer);
            live.timer = null;
        }
        this.terminals.delete(live.id);
        unprotect_terminal(live.pid);
        for (const socket of live.peers) {
            socket.close(1000, "terminal closed");
        }
        live.peers.clear();
        if (live.pid > 1 && live.state === "running") {
            await end_group(live.pid);
        }
        live.pty = null;
        live.state = "exited";
    }

    private info(live: LiveTerminal): TerminalInfo {
        const info: TerminalInfo = {
            id: live.id,
            title: live.label,
            where: live.where,
            cwd: live.cwd,
            created: live.created,
            state: live.state,
            cols: live.cols,
            rows: live.rows,
            busy: false,
        };
        if (live.exit_code !== undefined) {
            info.exit_code = live.exit_code;
        }
        return info;
    }

    private async ensure(): Promise<string | null> {
        if (this.failure !== null) {
            return pty_sentence(this.failure);
        }
        if (this.module !== null) {
            return null;
        }
        try {
            this.module = await this.load();
            return null;
        } catch (error) {
            this.failure = error instanceof Error ? error.message : String(error);
            return pty_sentence(this.failure);
        }
    }
}

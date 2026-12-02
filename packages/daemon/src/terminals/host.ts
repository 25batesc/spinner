// The daemon's side of the operator's shells. The shells live in the terminal host
// process (`pty-host.ts`); this class finds or starts that process, mirrors its list and
// passes bytes between it and the browser sockets. A daemon restart reconnects. A session
// close ends that session's shells first. A stack stop does not: their pids are protected.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebSocket } from "ws";
import {
    TERMINAL_SLOT,
    terminal_slot_number,
    type SessionSummary,
    type TerminalInfo,
    type TerminalsEndedResponse,
    type TerminalsResponse,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { find_session } from "../store/session-store.js";
import {
    clamp_size,
    GROUP_POLL_MS,
    GROUP_POLLS_MAX,
    HOST_PING_MS,
    HOST_RECONNECT_TRIES_MAX,
    HOST_RECONNECT_WAIT_MS,
    HOST_START_POLL_MS,
    HOST_START_POLLS_MAX,
    TITLE_CHARS_MAX,
} from "./bounds.js";
import { names_in_env_file, shell_env, without_names } from "./env.js";
import { pid_alive } from "./kill.js";
import { HostLink } from "./link.js";
import { resolve_place, terminal_places } from "./place.js";
import {
    ensure_run_dir,
    host_log_path,
    live_record,
    read_record,
    type HostRecord,
} from "./record.js";
import {
    broadcast,
    CLOSE_FULL,
    CLOSE_HOST_AWAY,
    has_room,
    listen_socket,
    send_exit,
    send_replay,
} from "./socket.js";
import { HOST_PROTOCOL, type HostEvent, type HostReply, type HostTerminal } from "./wire.js";

export interface TerminalOptions {
    home: SpinnerHome;
    log?: (line: string) => void;
    /** This daemon's commit: sent in `hello`, and the build of a host it starts. */
    build?: string | null;
    /** The argv that starts the host. Tests run the host from source with it. */
    host_command?: string[];
    /** The host's idle exit. Tests shorten it. */
    host_idle_ms?: number;
    shell?: string;
    shell_args?: string[];
    /** The environment the shell is copied from. Tests pass a copy. */
    env?: NodeJS.ProcessEnv;
}

type OkBody =
    | TerminalsResponse
    | { terminal: TerminalInfo }
    | { ok: true }
    | TerminalsEndedResponse;

export type TerminalAnswer =
    | { ok: true; status: 200 | 201; body: OkBody }
    | { ok: false; status: number; error: string };

/** The body of `POST …/terminals`, each field as the page sent it or absent. */
export interface CreateRequest {
    where: string | undefined;
    slot: string | undefined;
    cols: number | undefined;
    rows: number | undefined;
}

type Reach =
    | { kind: "link"; link: HostLink }
    | { kind: "absent" }
    | { kind: "error"; error: string };

/** The sockets on one shell. `live` ones have had their replay and take output. */
interface Watch {
    all: Set<WebSocket>;
    live: Set<WebSocket>;
}

export const OLDER_HOST =
    "These terminals run in an older Spinner terminal host. End them to use new terminals.";

const HOST_SILENT =
    "The terminal host does not answer. Use End all terminals in the Terminal panel's menu.";

const NO_BODY = Buffer.alloc(0);
/** WebSocket "try again later": the page reconnects by itself. */
const CLOSE_TRY_AGAIN = 1013;

function default_command(): string[] {
    const here = dirname(fileURLToPath(import.meta.url));
    return [process.execPath, join(here, "host-main.js")];
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function no_session(dir: string): TerminalAnswer {
    return { ok: false, status: 404, error: `No session ${dir}.` };
}

function refusal(reply: HostReply): TerminalAnswer {
    const status = reply.code === "limit" ? 409
        : reply.code === "pty" ? 503
        : reply.code === "missing" ? 404
        : 500;
    return { ok: false, status, error: reply.error ?? "The terminal host refused." };
}

export class TerminalHost {
    private readonly mirror = new Map<string, HostTerminal>();
    private readonly watches = new Map<string, Watch>();
    private readonly options: TerminalOptions;
    private readonly log: (line: string) => void;
    private link: HostLink | null = null;
    private host_pid = 0;
    /** Set while the connected host speaks another protocol: how many terminals it holds. */
    private older: number | null = null;
    private queue: Promise<void> = Promise.resolve();
    private ping: ReturnType<typeof setInterval> | null = null;
    /** True after the host said `bye` or was asked to stop: the daemon does not reconnect. */
    private parted = false;
    private closed = false;

    constructor(options: TerminalOptions) {
        this.options = options;
        this.log = options.log ?? (() => undefined);
    }

    /** At daemon start: connects to the host a former daemon left. Starts none. */
    async adopt(): Promise<void> {
        const reached = await this.reach(false);
        if (reached.kind === "error") {
            this.log(`terminals: ${reached.error}`);
        } else if (reached.kind === "link") {
            this.log(`terminals: found the host with ${this.mirror.size} terminals`);
        }
    }

    async list(dir: string): Promise<TerminalAnswer> {
        const summary = this.session(dir);
        if (summary === null) {
            return no_session(dir);
        }
        const reached = await this.reach(false);
        if (reached.kind === "error") {
            return { ok: false, status: 503, error: reached.error };
        }
        const body: TerminalsResponse = {
            terminals: this.of(dir).map((meta) => info(meta)),
            places: terminal_places(summary),
            total: this.older ?? this.mirror.size,
        };
        if (this.older !== null) {
            body.older_host = { count: this.older };
        }
        return { ok: true, status: 200, body };
    }

    async create(dir: string, request: CreateRequest): Promise<TerminalAnswer> {
        const summary = this.session(dir);
        if (summary === null) {
            return no_session(dir);
        }
        const place = resolve_place(summary, request.where);
        if (!place.ok) {
            return { ok: false, status: 400, error: place.error };
        }
        const slot = request.slot ?? TERMINAL_SLOT;
        if (terminal_slot_number(slot) === null) {
            return { ok: false, status: 400, error: `No Terminal panel "${slot}".` };
        }
        const reached = await this.reach(true);
        if (reached.kind !== "link") {
            const error = reached.kind === "error" ? reached.error : this.not_started();
            return { ok: false, status: 503, error };
        }
        if (this.older !== null) {
            return { ok: false, status: 409, error: OLDER_HOST };
        }
        const id = randomBytes(16).toString("hex");
        const stripped = names_in_env_file(join(this.options.home.root, "env"));
        const { reply } = await reached.link.request({
            t: "create",
            terminal: {
                id,
                dir,
                slot,
                where: place.place.where,
                title: place.place.label.slice(0, TITLE_CHARS_MAX),
                cwd: place.place.cwd,
                ...clamp_size(request.cols, request.rows),
            },
            shell: this.options.shell ?? process.env["SHELL"] ?? "/bin/zsh",
            args: this.options.shell_args ?? ["-l"],
            env: shell_env(this.options.env ?? process.env, stripped, dir, id),
        });
        if (!reply.ok || reply.terminal === undefined) {
            return refusal(reply);
        }
        this.mirror.set(id, reply.terminal);
        this.log(`terminal ${id} started in ${dir}`);
        return { ok: true, status: 201, body: { terminal: info(reply.terminal) } };
    }

    async remove(dir: string, id: string): Promise<TerminalAnswer> {
        const missing = this.missing(dir, id);
        if (missing !== null) {
            return missing;
        }
        const reached = await this.reach(false);
        if (reached.kind !== "link") {
            return { ok: false, status: 503, error: this.away(reached) };
        }
        const { reply } = await reached.link.request({ t: "end", id });
        return reply.ok ? { ok: true, status: 200, body: { ok: true } } : refusal(reply);
    }

    /** Shows the terminal in another Terminal panel. The host keeps the assignment. */
    async move(dir: string, id: string, slot: string | undefined): Promise<TerminalAnswer> {
        const missing = this.missing(dir, id);
        if (missing !== null) {
            return missing;
        }
        if (slot === undefined || terminal_slot_number(slot) === null) {
            return { ok: false, status: 400, error: `No Terminal panel "${slot ?? ""}".` };
        }
        const reached = await this.reach(false);
        if (reached.kind !== "link") {
            return { ok: false, status: 503, error: this.away(reached) };
        }
        const { reply } = await reached.link.request({ t: "slot", id, slot });
        if (!reply.ok || reply.terminal === undefined) {
            return refusal(reply);
        }
        this.mirror.set(id, reply.terminal);
        return { ok: true, status: 200, body: { terminal: info(reply.terminal) } };
    }

    /**
     * Ends every shell of every session and the host with them, whatever its protocol.
     * The next terminal starts a host of this build.
     */
    async end_all(): Promise<TerminalAnswer> {
        const reached = await this.reach(false);
        if (reached.kind === "absent") {
            return { ok: true, status: 200, body: { ok: true, ended: 0 } };
        }
        this.parted = true;
        let ended = this.mirror.size;
        let pid = this.host_pid;
        if (reached.kind === "link") {
            const { reply } = await reached.link.request({ t: "shutdown" });
            ended = reply.ended ?? ended;
        } else {
            // The host does not answer its socket. The record of THIS home, checked by pid
            // and start time on the line before, says which process to ask by signal.
            const record = live_record(this.options.home.root);
            pid = record?.pid ?? 0;
            if (record !== null) {
                process.kill(record.pid, "SIGTERM");
            }
        }
        const polls_max = GROUP_POLLS_MAX * 3;
        for (let poll = 0; poll < polls_max && pid_alive(pid); poll += 1) {
            await sleep(GROUP_POLL_MS);
        }
        if (pid_alive(pid)) {
            return { ok: false, status: 500, error: "The terminal host did not stop in time." };
        }
        this.link?.close();
        this.forget_all();
        this.log(`terminals: ended all ${ended} and stopped the host`);
        return { ok: true, status: 200, body: { ok: true, ended } };
    }

    has(dir: string, id: string): boolean {
        return this.mirror.get(id)?.dir === dir;
    }

    attach(dir: string, id: string, socket: WebSocket): boolean {
        if (!this.has(dir, id)) {
            socket.close(4404, "no such terminal");
            return false;
        }
        const watch = this.watches.get(id) ?? { all: new Set(), live: new Set() };
        if (!has_room(watch.all)) {
            socket.close(1008, CLOSE_FULL);
            return false;
        }
        this.watches.set(id, watch);
        watch.all.add(socket);
        listen_socket(socket, {
            write: (data) => this.link?.tell({ t: "input", id }, data),
            resize: (cols, rows) => this.resize(id, cols, rows),
            closed: () => this.leave(id, socket),
        });
        void this.join(id, socket);
        return true;
    }

    async end_session(dir: string): Promise<void> {
        const reached = await this.reach(false);
        if (reached.kind !== "link") {
            return;
        }
        if (this.older !== null) {
            this.log(`terminals: an older host holds the shells of ${dir}; they keep running`);
            return;
        }
        await reached.link.request({ t: "end", dir });
    }

    /** The daemon stops; the host and every shell keep running for the next daemon. */
    close(): void {
        this.closed = true;
        this.link?.close();
    }

    private session(dir: string): SessionSummary | null {
        return find_session(this.options.home, dir);
    }

    private of(dir: string): HostTerminal[] {
        return [...this.mirror.values()].filter((meta) => meta.dir === dir);
    }

    /** The 404 for a session or a terminal that is not there, or null when both are. */
    private missing(dir: string, id: string): TerminalAnswer | null {
        if (this.session(dir) === null) {
            return no_session(dir);
        }
        if (!this.has(dir, id)) {
            return { ok: false, status: 404, error: `No terminal ${id} in this session.` };
        }
        return null;
    }

    private not_started(): string {
        const log = host_log_path(this.options.home.root);
        return `The terminal host did not start. Its log is ${log}.`;
    }

    private away(reached: Exclude<Reach, { kind: "link" }>): string {
        return reached.kind === "error" ? reached.error : "The terminal host is not running.";
    }

    /** One at a time: two requests must not both start a host. */
    private reach(start: boolean): Promise<Reach> {
        const run = this.queue.then(() => this.open(start));
        this.queue = run.then(() => undefined, () => undefined);
        return run;
    }

    private async open(start: boolean): Promise<Reach> {
        if (this.link !== null) {
            return { kind: "link", link: this.link };
        }
        if (this.closed) {
            return { kind: "absent" };
        }
        const root = this.options.home.root;
        let record = live_record(root);
        if (record === null && !start) {
            this.forget_all();
            return { kind: "absent" };
        }
        record ??= await this.start_host();
        if (record === null) {
            return { kind: "error", error: this.not_started() };
        }
        const link = await this.connect(record);
        if (link === null) {
            return { kind: "error", error: HOST_SILENT };
        }
        return this.greet(link);
    }

    /** Starts the host detached, in its own session, and waits for its record. */
    private async start_host(): Promise<HostRecord | null> {
        const root = this.options.home.root;
        ensure_run_dir(root);
        const log_path = host_log_path(root);
        mkdirSync(dirname(log_path), { recursive: true });
        const [command, ...args] = this.options.host_command ?? default_command();
        if (command === undefined) {
            return null;
        }
        args.push("--home", root, "--build", this.options.build ?? "unknown");
        if (this.options.host_idle_ms !== undefined) {
            args.push("--idle-ms", String(this.options.host_idle_ms));
        }
        const stripped = names_in_env_file(join(root, "env"));
        const log_fd = openSync(log_path, "a");
        // `detached` gives the host its own session and process group, so the daemon's
        // exit, or a signal to the daemon's group, does not reach it.
        const child = spawn(command, args, {
            cwd: root,
            env: without_names(this.options.env ?? process.env, stripped),
            detached: true,
            stdio: ["ignore", log_fd, log_fd],
        });
        closeSync(log_fd);
        let exited = false;
        child.once("exit", () => {
            exited = true;
        });
        child.once("error", (error) => {
            exited = true;
            this.log(`terminals: the host did not start: ${error.message}`);
        });
        child.unref();
        for (let poll = 0; poll < HOST_START_POLLS_MAX && !exited; poll += 1) {
            if (read_record(root)?.pid === child.pid) {
                break;
            }
            await sleep(HOST_START_POLL_MS);
        }
        // Also the record of another host that claimed the home a moment earlier.
        return live_record(root);
    }

    /** The record is claimed a moment before the host listens, so the first tries may miss. */
    private async connect(record: HostRecord): Promise<HostLink | null> {
        for (let poll = 0; poll < HOST_START_POLLS_MAX; poll += 1) {
            const link = await HostLink.connect(record.socket, {
                on_event: (event, body) => this.on_event(event, body),
                on_closed: (closed) => this.on_closed(closed),
            });
            if (link !== null) {
                return link;
            }
            if (live_record(record.home)?.pid !== record.pid) {
                return null;
            }
            await sleep(HOST_START_POLL_MS);
        }
        return null;
    }

    private async greet(link: HostLink): Promise<Reach> {
        const build = this.options.build ?? "unknown";
        const hello = (await link.request({ t: "hello", protocol: HOST_PROTOCOL, build })).reply;
        if (!hello.ok || hello.protocol === undefined) {
            link.close();
            return { kind: "error", error: "The terminal host did not answer the greeting." };
        }
        this.mirror.clear();
        this.older = null;
        if (hello.protocol !== HOST_PROTOCOL) {
            this.older = hello.count ?? 0;
            this.log(`terminals: the host speaks protocol ${hello.protocol}, not ${HOST_PROTOCOL}`);
        } else {
            const listed = (await link.request({ t: "list" })).reply;
            for (const meta of listed.terminals ?? []) {
                this.mirror.set(meta.id, meta);
            }
            if (hello.build !== build) {
                this.log(`terminals: the host is build ${hello.build ?? "unknown"}, same protocol`);
            }
        }
        this.link = link;
        this.host_pid = hello.pid ?? 0;
        this.parted = false;
        this.ping = setInterval(() => {
            // No answer within the reply wait closes the link, and recovery starts.
            link.call({ t: "ping" }, NO_BODY, () => undefined);
        }, HOST_PING_MS);
        this.ping.unref();
        return { kind: "link", link };
    }

    private on_event(event: HostEvent, body: Buffer): void {
        if (event.t === "output") {
            const watch = this.watches.get(event.id);
            if (watch !== undefined) {
                broadcast(watch.live, body);
            }
            return;
        }
        if (event.t === "exit") {
            const meta = this.mirror.get(event.id);
            if (meta !== undefined) {
                meta.state = "exited";
                meta.exit_code = event.code;
            }
            send_exit(this.watches.get(event.id)?.live ?? new Set(), event.code);
            return;
        }
        if (event.t === "forget") {
            this.forget(event.id);
            return;
        }
        this.parted = true;
        if (event.reason === "shutdown") {
            this.forget_all();
        }
    }

    private on_closed(link: HostLink): void {
        if (this.link !== link) {
            return;
        }
        this.link = null;
        this.older = null;
        if (this.ping !== null) {
            clearInterval(this.ping);
            this.ping = null;
        }
        // The page shows `Disconnected. Reconnecting…` on this close and comes back.
        for (const watch of this.watches.values()) {
            for (const socket of watch.all) {
                socket.close(CLOSE_TRY_AGAIN, CLOSE_HOST_AWAY);
            }
        }
        this.watches.clear();
        if (!this.closed && !this.parted) {
            void this.recover();
        }
    }

    /** A bounded search for the host after the connection dropped. */
    private async recover(): Promise<void> {
        for (let attempt = 0; attempt < HOST_RECONNECT_TRIES_MAX && !this.closed; attempt += 1) {
            await sleep(HOST_RECONNECT_WAIT_MS);
            const reached = await this.reach(false);
            if (reached.kind === "link") {
                this.log("terminals: connected to the host again");
                return;
            }
            if (reached.kind === "absent") {
                this.log("terminals: the host is gone, and its shells with it");
                return;
            }
        }
        this.log("terminals: the host does not answer; the next request tries again");
    }

    private async join(id: string, socket: WebSocket): Promise<void> {
        const reached = await this.reach(false);
        if (this.watches.get(id)?.all.has(socket) !== true) {
            return;
        }
        if (reached.kind !== "link" || this.older !== null) {
            socket.close(CLOSE_TRY_AGAIN, CLOSE_HOST_AWAY);
            return;
        }
        // The reply's callback runs before any later frame is read, so output that follows
        // the replay on the wire reaches this socket and output before it does not.
        reached.link.call({ t: "attach", id }, NO_BODY, (reply, tail) => {
            const watch = this.watches.get(id);
            if (watch?.all.has(socket) !== true) {
                return;
            }
            if (!reply.ok) {
                if (reply.code === "missing") {
                    socket.close(4404, "no such terminal");
                } else {
                    socket.close(CLOSE_TRY_AGAIN, CLOSE_HOST_AWAY);
                }
                return;
            }
            send_replay(socket, tail, reply.state === "exited" ? reply.exit_code ?? 0 : null);
            watch.live.add(socket);
        });
    }

    private leave(id: string, socket: WebSocket): void {
        const watch = this.watches.get(id);
        if (watch === undefined) {
            return;
        }
        watch.all.delete(socket);
        watch.live.delete(socket);
        if (watch.all.size === 0) {
            this.watches.delete(id);
            this.link?.tell({ t: "detach", id });
        }
    }

    private resize(id: string, cols: number, rows: number): void {
        const meta = this.mirror.get(id);
        if (meta !== undefined) {
            meta.cols = cols;
            meta.rows = rows;
        }
        this.link?.tell({ t: "resize", id, cols, rows });
    }

    private forget(id: string): void {
        this.mirror.delete(id);
        const watch = this.watches.get(id);
        this.watches.delete(id);
        for (const socket of watch?.all ?? []) {
            socket.close(1000, "terminal closed");
        }
    }

    private forget_all(): void {
        for (const id of [...this.mirror.keys()]) {
            this.forget(id);
        }
    }
}

function info(meta: HostTerminal): TerminalInfo {
    const terminal: TerminalInfo = {
        id: meta.id,
        title: meta.title,
        where: meta.where,
        slot: meta.slot,
        cwd: meta.cwd,
        created: meta.created,
        state: meta.state,
        cols: meta.cols,
        rows: meta.rows,
        busy: false,
    };
    if (meta.exit_code !== undefined) {
        terminal.exit_code = meta.exit_code;
    }
    return terminal;
}

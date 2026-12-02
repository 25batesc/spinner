// The terminal host: one small process per home that owns node-pty, every shell and each
// shell's scrollback. The daemon is its only client and reconnects after a restart, so a
// shell outlives the daemon. A machine restart ends the host and every shell with it.
import { createServer, type Server, type Socket } from "node:net";
import { chmodSync, rmSync } from "node:fs";
import {
    EXITED_KEEP_MS,
    HOST_CLIENT_LAG_BYTES_MAX,
    HOST_GREETING_MAX,
    HOST_HELLO_WAIT_MS,
    SESSION_TERMINALS_MAX,
    SLOT_CHARS_MAX,
    TERMINALS_TOTAL_MAX,
} from "./bounds.js";
import { encode_frame, FrameDecoder, type FrameHeader } from "./frames.js";
import { end_group } from "./kill.js";
import { pty_sentence, type PtyLoader, type PtyModule, type SpawnedPty } from "./pty.js";
import {
    claim_record,
    ensure_run_dir,
    process_started,
    record_names,
    release_record,
    socket_path_for,
    write_shells,
    type HostRecord,
} from "./record.js";
import { ByteRing } from "./ring.js";
import {
    HOST_PROTOCOL,
    is_hello,
    type HostEvent,
    type HostReply,
    type HostRequest,
    type HostTerminal,
} from "./wire.js";

export interface PtyHostOptions {
    home_root: string;
    build: string;
    /** `HOST_IDLE_EXIT_MS`, or a short time in a test. */
    idle_ms: number;
    log: (line: string) => void;
    load_pty: PtyLoader;
    /** Called once, after every shell ended and the record is released. */
    on_stopped: () => void;
}

interface Shell {
    meta: HostTerminal;
    ring: ByteRing;
    pty: SpawnedPty | null;
    /** True while the daemon has a browser on this shell; output is sent only then. */
    watched: boolean;
    timer: ReturnType<typeof setTimeout> | null;
}

interface Client {
    socket: Socket;
    /** False for a daemon of another protocol: it may only ask for `shutdown`. */
    usable: boolean;
}

type Answer = Omit<HostReply, "t" | "n">;

export class PtyHost {
    private readonly shells = new Map<string, Shell>();
    private readonly greeting = new Set<Socket>();
    private readonly options: PtyHostOptions;
    private client: Client | null = null;
    private server: Server | null = null;
    private record: HostRecord | null = null;
    private module: PtyModule | null = null;
    private failure: string | null = null;
    private idle: ReturnType<typeof setTimeout> | null = null;
    private stopping = false;

    constructor(options: PtyHostOptions) {
        this.options = options;
    }

    /** Claims the home's record, then listens. False when another live host holds the home. */
    async start(): Promise<boolean> {
        const { home_root, build } = this.options;
        ensure_run_dir(home_root);
        const started = process_started(process.pid);
        if (started === null) {
            throw new Error("ps did not give this process's start time");
        }
        const record: HostRecord = {
            home: home_root,
            pid: process.pid,
            started,
            socket: socket_path_for(home_root),
            protocol: HOST_PROTOCOL,
            build,
        };
        if (!claim_record(record)) {
            return false;
        }
        this.record = record;
        // The path is ours now: a socket file left there by a dead host is in the way.
        rmSync(record.socket, { force: true });
        const server = createServer((socket) => this.on_connection(socket));
        this.server = server;
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(record.socket, resolve);
        });
        chmodSync(record.socket, 0o600);
        this.options.log(`terminal host ${process.pid} serves ${home_root} on ${record.socket}`);
        this.watch_idle();
        return true;
    }

    /** Ends every shell by its group, releases the record and stops listening. */
    async stop(reason: string): Promise<number> {
        if (this.stopping) {
            return 0;
        }
        this.stopping = true;
        if (this.idle !== null) {
            clearTimeout(this.idle);
        }
        const ended = await this.end_shells([...this.shells.values()]);
        this.send_event({ t: "bye", reason: "shutdown" });
        this.options.log(`terminal host ${process.pid} stops: ${reason}`);
        if (this.record !== null) {
            release_record(this.record);
        }
        this.client?.socket.end();
        for (const socket of this.greeting) {
            socket.destroy();
        }
        this.server?.close();
        this.options.on_stopped();
        return ended;
    }

    private on_connection(socket: Socket): void {
        if (this.greeting.size >= HOST_GREETING_MAX || this.stopping) {
            socket.destroy();
            return;
        }
        this.greeting.add(socket);
        const decoder = new FrameDecoder();
        const late = setTimeout(() => socket.destroy(), HOST_HELLO_WAIT_MS);
        // One frame is handled to its end before the next starts, so `end` then `create`
        // from the daemon cannot interleave.
        let chain: Promise<void> = Promise.resolve();
        socket.on("data", (chunk: Buffer) => {
            const decoded = decoder.push(chunk);
            if (!decoded.ok) {
                this.options.log(`closing a connection: ${decoded.error}`);
                socket.destroy();
                return;
            }
            for (const frame of decoded.frames) {
                chain = chain
                    .then(() => this.on_frame(socket, late, frame.header, frame.body))
                    .catch((error: unknown) => {
                        // One bad frame must not stop the frames after it.
                        this.options.log(`a frame failed: ${String(error)}`);
                    });
            }
        });
        socket.on("error", () => undefined);
        socket.on("close", () => {
            clearTimeout(late);
            this.greeting.delete(socket);
            this.on_closed(socket);
        });
    }

    private async on_frame(
        socket: Socket,
        late: ReturnType<typeof setTimeout>,
        header: FrameHeader,
        body: Buffer,
    ): Promise<void> {
        if (this.client?.socket !== socket) {
            if (!is_hello(header)) {
                socket.destroy();
                return;
            }
            clearTimeout(late);
            this.greet(socket, header);
            return;
        }
        // SAFETY: this client's `hello` named the host's protocol, so its headers have the
        // shapes of that version. A client of another protocol reaches only `shutdown`,
        // which reads `t` and `n` and is the same in every version.
        const request = header as HostRequest;
        if (!this.client.usable && request.t !== "shutdown") {
            if ("n" in request) {
                this.reply(request.n, {
                    ok: false,
                    code: "protocol",
                    error: `This host speaks terminal protocol ${HOST_PROTOCOL}.`,
                });
            }
            return;
        }
        try {
            await this.handle(request, body);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.options.log(`request ${request.t} failed: ${reason}`);
            if ("n" in request) {
                this.reply(request.n, { ok: false, code: "request", error: `${reason}.` });
            }
        }
    }

    /**
     * The newest connection that greets owns the host and the earlier one is told `bye`
     * and closed: a restarted daemon must get in even when the old one's socket is still
     * open. Only one daemon runs on a home, so the two never fight.
     */
    private greet(socket: Socket, hello: Extract<HostRequest, { t: "hello" }>): void {
        this.greeting.delete(socket);
        if (this.client !== null) {
            this.send_event({ t: "bye", reason: "replaced" });
            this.client.socket.end();
            this.unwatch_all();
        }
        this.client = { socket, usable: hello.protocol === HOST_PROTOCOL };
        this.reply(hello.n, {
            ok: true,
            protocol: HOST_PROTOCOL,
            build: this.options.build,
            pid: process.pid,
            count: this.shells.size,
        });
        this.watch_idle();
    }

    private on_closed(socket: Socket): void {
        if (this.client?.socket !== socket) {
            return;
        }
        this.client = null;
        this.unwatch_all();
        const record = this.record;
        // No daemon can find a host its home's record does not name, so it would hold
        // its shells for nobody. It ends them and leaves.
        if (record !== null && !record_names(record.home, record.pid, record.started)) {
            void this.stop("the home's record no longer names this host");
            return;
        }
        this.watch_idle();
    }

    private unwatch_all(): void {
        for (const shell of this.shells.values()) {
            shell.watched = false;
        }
    }

    private async handle(request: HostRequest, body: Buffer): Promise<void> {
        switch (request.t) {
            case "hello":
                this.reply(request.n, { ok: false, code: "request", error: "Already greeted." });
                return;
            case "ping":
                this.reply(request.n, { ok: true });
                return;
            case "list":
                this.reply(request.n, {
                    ok: true,
                    terminals: [...this.shells.values()].map((shell) => shell.meta),
                });
                return;
            case "create":
                this.reply(request.n, await this.create(request));
                return;
            case "attach":
                this.attach(request.n, request.id);
                return;
            case "detach":
                this.with_shell(request.id, (shell) => {
                    shell.watched = false;
                });
                return;
            case "input":
                this.with_shell(request.id, (shell) => shell.pty?.write(body.toString("utf8")));
                return;
            case "resize":
                this.with_shell(request.id, (shell) => resize(shell, request.cols, request.rows));
                return;
            case "slot":
                this.reply(request.n, this.move(request.id, request.slot));
                return;
            case "end":
                this.reply(request.n, {
                    ok: true,
                    ended: await this.end_shells(this.chosen(request)),
                });
                return;
            case "shutdown":
                // The answer goes first: `stop` closes the connection it would travel on.
                this.reply(request.n, { ok: true, ended: this.shells.size });
                await this.stop("the daemon asked for shutdown");
                return;
        }
    }

    private with_shell(id: string, run: (shell: Shell) => void): void {
        const shell = this.shells.get(id);
        if (shell !== undefined) {
            run(shell);
        }
    }

    private async create(request: Extract<HostRequest, { t: "create" }>): Promise<Answer> {
        const blocked = await this.ensure_pty();
        if (blocked !== null || this.module === null) {
            return { ok: false, code: "pty", error: blocked ?? "node-pty did not load." };
        }
        // From here to the insert nothing awaits, so the limits cannot be passed by a race.
        const limited = this.limit(request.terminal.dir);
        if (limited !== null) {
            return { ok: false, code: "limit", error: limited };
        }
        const start = request.terminal;
        let pty: SpawnedPty;
        try {
            pty = this.module.spawn(request.shell, request.args, {
                name: "xterm-256color",
                cols: start.cols,
                rows: start.rows,
                cwd: start.cwd,
                env: request.env,
            });
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { ok: false, code: "spawn", error: `The terminal did not start: ${reason}.` };
        }
        const meta: HostTerminal = {
            ...start,
            slot: start.slot.slice(0, SLOT_CHARS_MAX),
            created: new Date().toISOString(),
            state: "running",
            pid: pty.pid,
        };
        const shell: Shell = { meta, ring: new ByteRing(), pty, watched: false, timer: null };
        this.shells.set(meta.id, shell);
        pty.onData((data) => this.on_data(shell, data));
        pty.onExit((event) => this.on_exit(shell, event.exitCode));
        this.note_shells();
        this.options.log(`terminal ${meta.id} started in ${meta.dir}, pid ${meta.pid}`);
        return { ok: true, terminal: meta };
    }

    private limit(dir: string): string | null {
        let in_session = 0;
        for (const shell of this.shells.values()) {
            in_session += shell.meta.dir === dir ? 1 : 0;
        }
        if (in_session >= SESSION_TERMINALS_MAX) {
            return `This session already has ${SESSION_TERMINALS_MAX} terminals. End one first.`;
        }
        if (this.shells.size >= TERMINALS_TOTAL_MAX) {
            return `Spinner already has ${TERMINALS_TOTAL_MAX} terminals. End one first.`;
        }
        return null;
    }

    private attach(n: number, id: string): void {
        const shell = this.shells.get(id);
        if (shell === undefined) {
            this.reply(n, { ok: false, code: "missing", error: `No terminal ${id}.` });
            return;
        }
        shell.watched = true;
        const answer: Answer = { ok: true, state: shell.meta.state };
        if (shell.meta.exit_code !== undefined) {
            answer.exit_code = shell.meta.exit_code;
        }
        this.reply(n, answer, shell.ring.tail());
    }

    private move(id: string, slot: string): Answer {
        const shell = this.shells.get(id);
        if (shell === undefined) {
            return { ok: false, code: "missing", error: `No terminal ${id}.` };
        }
        shell.meta.slot = slot.slice(0, SLOT_CHARS_MAX);
        return { ok: true, terminal: shell.meta };
    }

    private chosen(request: Extract<HostRequest, { t: "end" }>): Shell[] {
        return [...this.shells.values()].filter((shell) =>
            request.id === undefined
                ? shell.meta.dir === request.dir
                : shell.meta.id === request.id,
        );
    }

    /** Forgets the shells at once, then waits until each one's process group is gone. */
    private async end_shells(shells: Shell[]): Promise<number> {
        const running: number[] = [];
        for (const shell of shells) {
            if (shell.timer !== null) {
                clearTimeout(shell.timer);
            }
            this.shells.delete(shell.meta.id);
            if (shell.meta.state === "running") {
                running.push(shell.meta.pid);
            }
            shell.pty = null;
            this.send_event({ t: "forget", id: shell.meta.id });
        }
        await Promise.all(running.map((pid) => end_group(pid)));
        if (shells.length > 0) {
            this.note_shells();
            this.watch_idle();
        }
        return shells.length;
    }

    private on_data(shell: Shell, data: string): void {
        const bytes = Buffer.from(data, "utf8");
        shell.ring.push(bytes);
        if (shell.watched) {
            this.send_event({ t: "output", id: shell.meta.id }, bytes);
        }
    }

    private on_exit(shell: Shell, code: number): void {
        if (this.shells.get(shell.meta.id) !== shell || shell.meta.state === "exited") {
            return;
        }
        shell.meta.state = "exited";
        shell.meta.exit_code = code;
        shell.pty = null;
        this.send_event({ t: "exit", id: shell.meta.id, code });
        shell.timer = setTimeout(() => {
            this.shells.delete(shell.meta.id);
            this.send_event({ t: "forget", id: shell.meta.id });
            this.watch_idle();
        }, EXITED_KEEP_MS);
        this.note_shells();
        this.options.log(`terminal ${shell.meta.id} exited ${code}`);
    }

    /** The pids of the running shells, where a new daemon's stack sweep reads them. */
    private note_shells(): void {
        const pids = [...this.shells.values()]
            .filter((shell) => shell.meta.state === "running")
            .map((shell) => shell.meta.pid);
        try {
            write_shells(this.options.home_root, process.pid, pids);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.options.log(`could not write the shell list: ${reason}`);
        }
    }

    /** Starts or cancels the wait that ends a host nobody uses. */
    private watch_idle(): void {
        const unused = this.shells.size === 0 && this.client === null;
        if (!unused) {
            if (this.idle !== null) {
                clearTimeout(this.idle);
                this.idle = null;
            }
            return;
        }
        if (this.idle !== null || this.stopping) {
            return;
        }
        this.idle = setTimeout(() => {
            this.idle = null;
            if (this.shells.size === 0 && this.client === null) {
                void this.stop("no terminal and no daemon for the idle time");
            }
        }, this.options.idle_ms);
    }

    private reply(n: number, answer: Answer, body?: Buffer): void {
        this.write({ t: "reply", n, ...answer }, body);
    }

    private send_event(event: HostEvent, body?: Buffer): void {
        if (this.client?.usable === true) {
            this.write(event, body);
        }
    }

    private write(header: HostReply | HostEvent, body?: Buffer): void {
        const socket = this.client?.socket;
        if (socket === undefined || socket.destroyed) {
            return;
        }
        if (socket.writableLength > HOST_CLIENT_LAG_BYTES_MAX) {
            // A daemon that does not read must not grow this process. It reconnects.
            this.options.log("the daemon is too far behind; closing its connection");
            socket.destroy();
            return;
        }
        socket.write(encode_frame(header, body));
    }

    private async ensure_pty(): Promise<string | null> {
        if (this.failure !== null) {
            return pty_sentence(this.failure);
        }
        if (this.module !== null) {
            return null;
        }
        try {
            this.module = await this.options.load_pty();
            return null;
        } catch (error) {
            this.failure = error instanceof Error ? error.message : String(error);
            return pty_sentence(this.failure);
        }
    }
}

function resize(shell: Shell, cols: number, rows: number): void {
    shell.meta.cols = cols;
    shell.meta.rows = rows;
    try {
        shell.pty?.resize(cols, rows);
    } catch {
        // The shell already exited between the frame and the resize.
    }
}

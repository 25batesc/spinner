// A thin client for `pi --mode rpc`: one child process, JSONL commands on its stdin,
// responses and events on its stdout. The protocol is pi's `docs/rpc.md` and the records are
// typed in `@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-types.d.ts` (commands and
// responses) and `dist/modes/json-event.d.ts` (events, restated as `PiEvent` in the protocol
// package). Own framing rather than pi's `RpcClient`, because that class spawns `node
// dist/cli.js` relative to the cwd, forwards the child's stderr to ours, and would pull the
// whole pi package into the daemon; the daemon runs the operator's installed `pi` instead.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { AgentPrompt, PiEvent, PiNotifyLevel } from "@spinner/protocol";

/** Upper bound on commands waiting for a response. More means the child stopped answering. */
const PENDING_MAX = 100;

/** Upper bound on one JSONL record. A `message_end` with a long tool result stays well below. */
/** The most characters of one record. A longer one is skipped (`read_lines`). */
export const LINE_BYTES_MAX = 16 * 1024 * 1024;

/** Time the child gets after SIGTERM before SIGKILL. */
const STOP_GRACE_MS = 2_000;

export interface PiSpawnOptions {
    /** The `pi` executable, from `resolve_pi_binary`. */
    pi: string;
    cwd: string;
    /** `--session-dir`: where the transcript lives, `agents/<name>/pi` under the session. */
    session_dir: string;
    /** `--session-id`: opens the transcript with that id or creates it, so resume is spawn. */
    session_id: string;
    /** `provider/model`; pi's default when absent. */
    model?: string;
    /** Further CLI flags, for example `--append-system-prompt <brief>`. */
    extra_args?: string[];
    env?: Record<string, string>;
    /** Inherited variables to remove from the daemon's environment before `env` applies. */
    env_unset?: string[];
    /** Receives the child's stderr lines: pi's diagnostics, never protocol records. */
    on_stderr?: (line: string) => void;
}

/** A response record; `data` is typed per command by pi, `unknown` here. */
export interface PiResponse {
    id?: string;
    type: "response";
    command: string;
    success: boolean;
    data?: unknown;
    error?: string;
}

/**
 * pi answered a command and refused it (rpc `success: false`, or the extension's ack with an
 * error text), as opposed to a pi that did not answer at all. A route answers 400 for it.
 */
export class PiRefusal extends Error {}

/** Any record pi writes: a response, a session event, or an extension UI record. */
type PiRecord = PiResponse | PiEvent | { type: "extension_ui_request" };

/**
 * What an extension inside pi asked for through `ctx.ui` (pi's `docs/rpc-extension-ui.md`):
 * a dialog pi blocks on until `answer_ui`, or a notification. `cancel` is a dialog the
 * daemon cannot show (a `select` without options): it must still be answered, or pi waits
 * for ever. Widgets, status lines, titles and editor text have no place in the chat and
 * parse to null.
 */
export type PiUiRequest =
    | { kind: "dialog"; prompt: AgentPrompt; timeout_ms: number | null }
    | { kind: "notify"; message: string; level: PiNotifyLevel }
    | { kind: "cancel"; id: string };

/** The requests a listener sees; a `cancel` is answered before any listener runs. */
export type PiUiShown = Exclude<PiUiRequest, { kind: "cancel" }>;

/** pi's `extension_ui_response`: one of the three bodies, with the request's id. */
export type PiUiAnswer = { id: string } & (
    | { confirmed: boolean }
    | { value: string }
    | { cancelled: true }
);

export interface PiProcess {
    pid: number;
    /** The `data` of the `get_state` that proved the child started: pi's model and level. */
    state: unknown;
    /** Sends one command; resolves with its response, rejects when pi says `success: false`. */
    send(command: Record<string, unknown>): Promise<PiResponse>;
    on_event(listener: (event: PiEvent) => void): () => void;
    /** Dialogs and notifications from extensions. Without a listener a dialog is cancelled. */
    on_ui(listener: (request: PiUiShown) => void): () => void;
    /** Writes the `extension_ui_response` that unblocks a dialog. Not a command: no reply. */
    answer_ui(answer: PiUiAnswer): void;
    /** Resolves with the exit code (null on a signal) once the child is gone. */
    exited: Promise<number | null>;
    /** Closes stdin for an orderly shutdown, then SIGTERM, then SIGKILL. */
    stop(): Promise<number | null>;
}

/**
 * `SPINNER_PI` when set, else `pi` on `PATH`. pi may live under a node version other than
 * the daemon's (fnm installs it per version), so the daemon does not assume its own `bin`.
 */
export function resolve_pi_binary(env: NodeJS.ProcessEnv = process.env): string {
    const override = env["SPINNER_PI"];
    if (override !== undefined && override !== "") {
        if (!existsSync(override)) {
            throw new Error(`SPINNER_PI=${override} does not exist`);
        }
        return override;
    }
    const path = env["PATH"] ?? "";
    for (const dir of path.split(delimiter)) {
        if (dir.length === 0) {
            continue;
        }
        const candidate = join(dir, "pi");
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    throw new Error(
        "pi is not on PATH; install @earendil-works/pi-coding-agent globally or set SPINNER_PI",
    );
}

/** Pi's `--model` takes a pattern and `--provider` the provider; `provider/model` splits once. */
export function model_args(model: string | undefined): string[] {
    if (model === undefined) {
        return [];
    }
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1) {
        return ["--model", model];
    }
    return ["--provider", model.slice(0, slash), "--model", model.slice(slash + 1)];
}

/**
 * The argument list the daemon hands pi: rpc mode, the transcript, the model and the extra
 * flags. `--approve` trusts the worktree's project-local files for the run: the worktrees
 * are the operator's own repositories, and without it pi stops on its "Trust project
 * folder?" question (dogfooding 2026-11-03, #23).
 */
export function pi_args(options: PiSpawnOptions): string[] {
    assert.ok(options.session_id.length > 0, "a pi session id is required");
    assert.ok(options.session_dir.length > 0, "a pi session dir is required");
    return [
        "--mode",
        "rpc",
        "--approve",
        "--session-dir",
        options.session_dir,
        "--session-id",
        options.session_id,
        ...model_args(options.model),
        ...(options.extra_args ?? []),
    ];
}

/** The daemon's environment without `env_unset`, then the spawn's own `env`. */
export function child_env(options: PiSpawnOptions): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined && !(options.env_unset ?? []).includes(key)) {
            env[key] = value;
        }
    }
    return { ...env, ...options.env };
}

/** Starts the child and resolves once its stdout answered a first `get_state`. */
export async function spawn_pi(options: PiSpawnOptions): Promise<PiProcess> {
    assert.ok(existsSync(options.cwd), `agent cwd ${options.cwd} does not exist`);
    // A missing binary makes `spawn` emit `error` after it returns, with no pid; checking
    // first turns that into a rejection the caller reports as "did not start".
    if (!existsSync(options.pi)) {
        throw new Error(`pi binary ${options.pi} does not exist`);
    }
    const args = pi_args(options);
    // `detached` gives pi its own session, as its pty did: no controlling terminal and a
    // process group of its own. Without it pi and every tool it runs shared the daemon's
    // group and terminal, and one of them touching that terminal (an editor, a pager, a
    // password prompt), or a Ctrl-Z there, stopped the daemon and every agent at once
    // (2026-11-23: the whole group sat in state `T` for two hours). It also makes pi the
    // group leader `stop_leftover` looks for when a pi outlived its daemon.
    const child = spawn(options.pi, args, {
        cwd: options.cwd,
        env: child_env(options),
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
    });
    const process_ = new PiChild(child, options.on_stderr ?? (() => undefined));
    // The first command doubles as the startup check: a pi that fails to start closes
    // stdout without answering, and `send` rejects with its stderr.
    process_.state = (await process_.send({ type: "get_state" })).data;
    return process_;
}

interface Pending {
    resolve: (response: PiResponse) => void;
    reject: (error: Error) => void;
}

class PiChild implements PiProcess {
    readonly pid: number;
    state: unknown = undefined;
    readonly exited: Promise<number | null>;
    private readonly pending = new Map<string, Pending>();
    private readonly listeners = new Set<(event: PiEvent) => void>();
    private readonly ui_listeners = new Set<(request: PiUiShown) => void>();
    private next_id = 1;
    private stderr_tail: string[] = [];
    private exit_code: number | null | undefined;

    constructor(
        private readonly child: ChildProcess,
        on_stderr: (line: string) => void,
    ) {
        assert.ok(child.pid !== undefined, "pi did not spawn");
        assert.ok(child.stdout !== null && child.stdin !== null && child.stderr !== null);
        this.pid = child.pid;
        // pi exiting closes the pipes. The write callback and the exit handler reject the
        // command; without a listener Node raises that EPIPE as an uncaught exception.
        const ignore_closed = (): void => undefined;
        child.stdin.on("error", ignore_closed);
        child.stdout.on("error", ignore_closed);
        child.stderr.on("error", ignore_closed);
        const skipped = (characters: number): void => {
            on_stderr(
                `spinner: skipped a record of pi of ${characters} characters ` +
                    `(the bound is ${LINE_BYTES_MAX})`,
            );
        };
        read_lines(child.stdout, (line) => this.handle_line(line), skipped);
        read_lines(child.stderr, (line) => {
            this.stderr_tail = [...this.stderr_tail.slice(-19), line];
            on_stderr(line);
        }, skipped);
        this.exited = new Promise((resolve) => {
            child.once("exit", (code) => {
                this.exit_code = code;
                const tail = this.stderr_tail.join("\n");
                const error = new Error(`pi exited with ${code ?? "a signal"}: ${tail}`);
                for (const entry of this.pending.values()) {
                    entry.reject(error);
                }
                this.pending.clear();
                resolve(code);
            });
            child.once("error", (error) => {
                this.exit_code = null;
                for (const entry of this.pending.values()) {
                    entry.reject(error);
                }
                this.pending.clear();
                resolve(null);
            });
        });
    }

    send(command: Record<string, unknown>): Promise<PiResponse> {
        if (this.exit_code !== undefined) {
            return Promise.reject(new Error(`pi exited with ${this.exit_code ?? "a signal"}`));
        }
        assert.ok(this.pending.size < PENDING_MAX, "pi stopped answering commands");
        const id = `c-${this.next_id}`;
        this.next_id += 1;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            const stdin = this.child.stdin;
            assert.ok(stdin !== null);
            stdin.write(`${JSON.stringify({ ...command, id })}\n`, (error) => {
                if (error !== null && error !== undefined) {
                    this.pending.delete(id);
                    reject(error);
                }
            });
        });
    }

    on_event(listener: (event: PiEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    on_ui(listener: (request: PiUiShown) => void): () => void {
        this.ui_listeners.add(listener);
        return () => {
            this.ui_listeners.delete(listener);
        };
    }

    answer_ui(answer: PiUiAnswer): void {
        if (this.exit_code !== undefined) {
            return;
        }
        const stdin = this.child.stdin;
        assert.ok(stdin !== null);
        stdin.write(`${JSON.stringify({ type: "extension_ui_response", ...answer })}\n`);
    }

    async stop(): Promise<number | null> {
        if (this.exit_code !== undefined) {
            return this.exit_code;
        }
        this.child.stdin?.end();
        const timer = setTimeout(() => this.child.kill("SIGTERM"), STOP_GRACE_MS);
        const killer = setTimeout(() => this.child.kill("SIGKILL"), STOP_GRACE_MS * 2);
        const code = await this.exited;
        clearTimeout(timer);
        clearTimeout(killer);
        return code;
    }

    private handle_line(line: string): void {
        let record: PiRecord;
        try {
            record = JSON.parse(line) as PiRecord;
        } catch {
            return;
        }
        if (record.type === "response") {
            const entry = record.id === undefined ? undefined : this.pending.get(record.id);
            if (entry === undefined) {
                return;
            }
            this.pending.delete(record.id ?? "");
            if (record.success) {
                entry.resolve(record);
            } else {
                entry.reject(new PiRefusal(record.error ?? `${record.command} failed`));
            }
            return;
        }
        if (record.type === "extension_ui_request") {
            this.handle_ui(parse_ui_request(record));
            return;
        }
        for (const listener of this.listeners) {
            listener(record);
        }
    }

    private handle_ui(request: PiUiRequest | null): void {
        if (request === null) {
            return;
        }
        if (request.kind === "cancel") {
            this.answer_ui({ id: request.id, cancelled: true });
            return;
        }
        if (request.kind === "dialog" && this.ui_listeners.size === 0) {
            // Nobody can show it: decline, so pi does not block on a question no one sees.
            this.answer_ui({ id: request.prompt.id, cancelled: true });
            return;
        }
        for (const listener of this.ui_listeners) {
            listener(request);
        }
    }
}

const NOTIFY_LEVELS: readonly PiNotifyLevel[] = ["info", "warning", "error"];

/** Upper bound on a select's options and on the text of one dialog field. */
const UI_OPTIONS_MAX = 50;
const UI_TEXT_CHARS_MAX = 20_000;

/** The request an `extension_ui_request` record carries; null for one the chat ignores. */
export function parse_ui_request(record: unknown): PiUiRequest | null {
    if (typeof record !== "object" || record === null) {
        return null;
    }
    const fields = record as Record<string, unknown>;
    const id = fields["id"];
    const method = fields["method"];
    if (typeof id !== "string" || id === "" || typeof method !== "string") {
        return null;
    }
    const text = (key: string): string | undefined => {
        const value = fields[key];
        return typeof value === "string" ? value.slice(0, UI_TEXT_CHARS_MAX) : undefined;
    };
    if (method === "notify") {
        const level = NOTIFY_LEVELS.find((entry) => entry === fields["notifyType"]) ?? "info";
        const message = text("message") ?? "";
        return message === "" ? null : { kind: "notify", message, level };
    }
    if (method !== "select" && method !== "confirm" && method !== "input" && method !== "editor") {
        return null;
    }
    const prompt: AgentPrompt = { id, kind: method, title: text("title") ?? method };
    for (const key of ["message", "placeholder", "prefill"] as const) {
        const value = text(key);
        if (value !== undefined) {
            prompt[key] = value;
        }
    }
    if (method === "select") {
        const options = fields["options"];
        const listed = Array.isArray(options)
            ? options.filter((option): option is string => typeof option === "string")
            : [];
        if (listed.length === 0 || listed.length > UI_OPTIONS_MAX) {
            return { kind: "cancel", id };
        }
        prompt.options = listed;
    }
    const timeout = fields["timeout"];
    const timeout_ms = typeof timeout === "number" && timeout > 0 ? timeout : null;
    return { kind: "dialog", prompt, timeout_ms };
}

/**
 * Splits a byte stream on LF only. `readline` would also split on U+2028 and U+2029, which
 * are legal inside JSON strings (pi's `docs/rpc.md`, "Framing").
 *
 * A record longer than `LINE_BYTES_MAX` is skipped whole, and `on_skipped` is told its
 * length once. The length of a record is the run's and not a programmer's error: pi's
 * `agent_end` holds every message of its run, with each picture a tool answered, so some
 * eighty screenshots in one run pass the bound. The daemon reads nothing from that record
 * (a run's end is `agent_settled`), and none of the commands it sends has an answer that
 * grows with the run. An assert here ended the daemon and with it every session's agents.
 */
export function read_lines(
    stream: NodeJS.ReadableStream,
    on_line: (line: string) => void,
    on_skipped: (characters: number) => void,
): void {
    let buffer = "";
    // The characters dropped so far of a record that passed the bound, or null.
    let dropped: number | null = null;
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
        let rest = chunk;
        if (dropped !== null) {
            const end = rest.indexOf("\n");
            if (end === -1) {
                dropped += rest.length;
                return;
            }
            on_skipped(dropped + end);
            dropped = null;
            rest = rest.slice(end + 1);
        }
        buffer += rest;
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
            const line = buffer.slice(0, newline).replace(/\r$/, "");
            buffer = buffer.slice(newline + 1);
            if (line.length > LINE_BYTES_MAX) {
                on_skipped(line.length);
            } else if (line.length > 0) {
                on_line(line);
            }
            newline = buffer.indexOf("\n");
        }
        if (buffer.length > LINE_BYTES_MAX) {
            dropped = buffer.length;
            buffer = "";
        }
    });
    stream.on("end", () => {
        if (dropped !== null) {
            on_skipped(dropped);
            dropped = null;
        } else if (buffer.length > 0) {
            on_line(buffer);
            buffer = "";
        }
    });
}

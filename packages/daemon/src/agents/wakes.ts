// `wake`: the agent ends its turn and Spinner starts the next when a file exists, a command
// exits 0, or a time comes. Stored under the session so a restart re-arms them. A command
// runs with the agent's rights, in its working directory, and is killed with its group.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SPINNER_TEXT_PREFIX } from "@spinner/protocol";
import type { SessionSummary, WakeRequest } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { list_sessions, read_session } from "../store/session-store.js";
import type { AgentManager } from "./manager.js";

export const WAKES_PER_AGENT_MAX = 5;
export const WAKE_INTERVAL_DEFAULT_S = 60;
export const WAKE_INTERVAL_MIN_S = 30;
export const WAKE_TIMEOUT_DEFAULT_MIN = 120;
export const WAKE_TIMEOUT_MAX_MIN = 720;
export const WAKE_COMMAND_KILL_MS = 30_000;
export const WAKE_OUTPUT_LINES = 20;
export const WAKE_OUTPUT_BYTES = 4_096;
export const WAKE_TICK_MS = 5_000;
/** A file read for `contains` stops here. A marker file is a few lines. */
const WAKE_FILE_BYTES_MAX = 64 * 1024;
/** Checks one wake may run. 720 min / 30 s. */
export const WAKE_CHECKS_MAX = 1_440;

export interface WakeFile {
    kind: "file";
    path: string;
    contains?: string;
}
export interface WakeCommand {
    kind: "command";
    run: string;
    interval_s: number;
}
export interface WakeAt {
    kind: "at";
    at: string;
}
export type WakeWhen = WakeFile | WakeCommand | WakeAt;

export interface Wake {
    id: string;
    note: string;
    created: string;
    timeout_at: string;
    when: WakeWhen;
    checks: number;
    /** ISO time of the last command check. Absent before the first. */
    checked?: string;
    /** Set when the condition came true during a turn. Delivered when the turn ends. */
    fired?: string;
}

interface WakeFileBody {
    next: number;
    wakes: Wake[];
}

export interface WakeDeps {
    home: SpinnerHome;
    agents: AgentManager;
    now: () => Date;
    log: (line: string) => void;
    /** True when the session is paused and must not check or wake. */
    blocked: (dir: string) => boolean;
    /** Starts a turn, or queues the text when the agent is in a turn. Returns how. */
    deliver: (dir: string, name: string, text: string) => Promise<"turn" | "queued" | "held">;
    on_change?: (dir: string) => void;
    tick_ms?: number;
    kill_ms?: number;
}

/** The message that starts the turn. It names Spinner, so the chat does not show it as his. */
export function wake_prompt(id: string, note: string, what: string): string {
    const said = note.trim().replace(/\.+$/u, "");
    return `${SPINNER_TEXT_PREFIX}wake ${id}: ${said}. ${what}`;
}

export class WakeChecker {
    private readonly timer: ReturnType<typeof setInterval> | null;
    private readonly running = new Set<string>();
    private readonly children = new Map<string, ChildProcess>();
    private readonly now: () => Date;
    private readonly log: (line: string) => void;
    private readonly kill_ms: number;

    constructor(private readonly deps: WakeDeps) {
        this.now = deps.now;
        this.log = deps.log;
        this.kill_ms = deps.kill_ms ?? WAKE_COMMAND_KILL_MS;
        const tick = deps.tick_ms ?? WAKE_TICK_MS;
        this.timer = tick === 0 ? null : setInterval(() => void this.tick(), tick);
    }

    close(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
        }
        for (const child of this.children.values()) {
            kill_group(child.pid);
        }
        this.children.clear();
    }

    /** Re-arm after adopt. A wake whose time passed while down fires at once. */
    async adopt(): Promise<void> {
        await this.tick();
    }

    async handle(dir: string, name: string, request: WakeRequest): Promise<string> {
        if (request.command === "list") {
            return this.list_text(dir, name);
        }
        if (request.command === "cancel") {
            return this.cancel(dir, name, request.id ?? "");
        }
        return this.add(dir, name, request);
    }

    /** The next wake of each agent of `dir`, for the session card. */
    next_of(dir: string): Record<string, { note: string; at: string }> {
        const summary = this.summary(dir);
        if (summary === null) {
            return {};
        }
        const out: Record<string, { note: string; at: string }> = {};
        for (const name of Object.keys(summary.session.agents ?? {})) {
            const stored = read_wakes(summary.path, name).wakes;
            const wakes = stored.filter((wake) => wake.fired === undefined);
            const next = wakes.sort((a, b) => a.timeout_at.localeCompare(b.timeout_at))[0];
            if (next !== undefined) {
                out[name] = { note: next.note, at: next.timeout_at };
            }
        }
        return out;
    }

    pending(dir: string): boolean {
        const summary = this.summary(dir);
        if (summary === null) {
            return false;
        }
        for (const name of Object.keys(summary.session.agents ?? {})) {
            if (read_wakes(summary.path, name).wakes.length > 0) {
                return true;
            }
        }
        return false;
    }

    /** A turn ended: deliver a wake that fired during it. */
    async on_settled(dir: string, name: string): Promise<void> {
        const summary = this.summary(dir);
        if (summary === null || this.deps.blocked(dir)) {
            return;
        }
        const body = read_wakes(summary.path, name);
        const fired = body.wakes.filter((wake) => wake.fired !== undefined);
        if (fired.length === 0) {
            return;
        }
        body.wakes = body.wakes.filter((wake) => wake.fired === undefined);
        write_wakes(summary.path, name, body);
        for (const wake of fired) {
            await this.deps.deliver(dir, name, wake.fired ?? "");
        }
        this.deps.on_change?.(dir);
    }

    async tick(): Promise<void> {
        for (const summary of list_sessions(this.deps.home).sessions) {
            for (const name of Object.keys(summary.session.agents ?? {})) {
                await this.tick_agent(summary, name);
            }
        }
    }

    private async tick_agent(summary: SessionSummary, name: string): Promise<void> {
        if (this.deps.blocked(summary.dir) || this.agents_stopped(summary.dir, name)) {
            return;
        }
        const body = read_wakes(summary.path, name);
        let changed = false;
        const kept: Wake[] = [];
        for (const wake of body.wakes) {
            if (wake.fired !== undefined) {
                kept.push(wake);
                continue;
            }
            const before = wake.checks;
            const due = await this.due(summary, name, wake);
            if (wake.checks !== before) {
                changed = true;
            }
            if (due === null) {
                kept.push(wake);
                continue;
            }
            changed = true;
            const text = wake_prompt(wake.id, wake.note, due);
            const queued = this.deps.agents.is_busy(summary.dir, name);
            if (queued) {
                kept.push({ ...wake, fired: text });
                continue;
            }
            const how = await this.deps.deliver(summary.dir, name, text);
            if (how === "held") {
                kept.push(wake);
            }
        }
        if (changed) {
            write_wakes(summary.path, name, { ...body, wakes: kept });
            this.deps.on_change?.(summary.dir);
        }
    }

    private async due(summary: SessionSummary, name: string, wake: Wake): Promise<string | null> {
        const now = this.now().getTime();
        const timeout = Date.parse(wake.timeout_at);
        assert.ok(!Number.isNaN(timeout), "a wake timeout is a time");
        if (now >= timeout) {
            const minutes = Math.round((timeout - Date.parse(wake.created)) / 60_000);
            return `Timed out after ${Math.max(1, minutes)} min.`;
        }
        if (wake.checks >= WAKE_CHECKS_MAX) {
            return `Timed out after ${WAKE_TIMEOUT_MAX_MIN} min.`;
        }
        if (wake.when.kind === "at") {
            return now >= Date.parse(wake.when.at) ? "The time came." : null;
        }
        if (wake.when.kind === "file") {
            return file_ready(wake.when) ? file_what(wake.when) : null;
        }
        return this.command_due(summary, name, wake);
    }

    private async command_due(
        summary: SessionSummary,
        name: string,
        wake: Wake,
    ): Promise<string | null> {
        if (wake.when.kind !== "command") {
            return null;
        }
        const key = `${summary.dir}/${name}/${wake.id}`;
        if (this.running.has(key)) {
            return null;
        }
        const last = wake.checked === undefined ? 0 : Date.parse(wake.checked);
        const interval = wake.when.interval_s * 1000;
        if (last !== 0 && this.now().getTime() - last < interval) {
            return null;
        }
        wake.checks += 1;
        wake.checked = this.now().toISOString();
        this.running.add(key);
        try {
            const result = await run_command(
                wake.when.run,
                this.deps.agents.cwd(summary.dir, name) ?? summary.path,
                this.kill_ms,
                (child) => this.children.set(key, child),
            );
            this.children.delete(key);
            if (result.code === 0) {
                return result.output.trim() === ""
                    ? "The command exited 0."
                    : `The command exited 0, last lines:\n${result.output}`;
            }
            return null;
        } finally {
            this.running.delete(key);
        }
    }

    private async add(dir: string, name: string, request: WakeRequest): Promise<string> {
        const summary = this.summary(dir);
        assert.ok(summary !== null, `no session ${dir}`);
        const when = parse_when(summary, request, this.now());
        if (typeof when === "string") {
            throw new Error(when);
        }
        const note = request.note?.trim() ?? "";
        assert.ok(note.length > 0, "note is required");
        const minutes = request.timeout_minutes ?? WAKE_TIMEOUT_DEFAULT_MIN;
        assert.ok(
            minutes >= 1 && minutes <= WAKE_TIMEOUT_MAX_MIN,
            `timeout_minutes must be 1 to ${WAKE_TIMEOUT_MAX_MIN}`,
        );
        const body = read_wakes(summary.path, name);
        assert.ok(
            body.wakes.length < WAKES_PER_AGENT_MAX,
            `${WAKES_PER_AGENT_MAX} wakes already wait`,
        );
        const id = `w${body.next}`;
        body.next += 1;
        const created = this.now();
        body.wakes.push({
            id,
            note,
            created: created.toISOString(),
            timeout_at: new Date(created.getTime() + minutes * 60_000).toISOString(),
            when,
            checks: 0,
        });
        write_wakes(summary.path, name, body);
        this.deps.on_change?.(dir);
        return `Wake ${id} set. End the turn.`;
    }

    private cancel(dir: string, name: string, id: string): string {
        const summary = this.summary(dir);
        if (summary === null) {
            return `no session ${dir}`;
        }
        const body = read_wakes(summary.path, name);
        const next = body.wakes.filter((wake) => wake.id !== id);
        if (next.length === body.wakes.length) {
            return `no wake ${id}`;
        }
        write_wakes(summary.path, name, { ...body, wakes: next });
        this.deps.on_change?.(dir);
        return `Cancelled ${id}.`;
    }

    private list_text(dir: string, name: string): string {
        const summary = this.summary(dir);
        if (summary === null) {
            return `no session ${dir}`;
        }
        const wakes = read_wakes(summary.path, name).wakes;
        if (wakes.length === 0) {
            return "No wakes.";
        }
        return wakes.map((wake) => `${wake.id}: ${wake.note} (${wake.when.kind})`).join("\n");
    }

    private agents_stopped(dir: string, name: string): boolean {
        return this.deps.agents.get(dir, name) === null && !this.deps.agents.is_busy(dir, name);
    }

    private summary(dir: string): SessionSummary | null {
        const read = read_session(this.deps.home, dir);
        return read.ok ? read.summary : null;
    }
}

function parse_when(
    summary: SessionSummary,
    request: WakeRequest,
    now: Date,
): WakeWhen | string {
    if (request.when === "file") {
        const path = request.path ?? "";
        if (!path_allowed(summary, path)) {
            return "path must be inside the session directory or a worktree";
        }
        const wake: WakeFile = { kind: "file", path: resolve(path) };
        if (request.contains !== undefined && request.contains.length > 0) {
            wake.contains = request.contains;
        }
        return wake;
    }
    if (request.when === "command") {
        const run = request.run?.trim() ?? "";
        if (run.length === 0) {
            return "run is required for a command wake";
        }
        const interval = request.interval_s ?? WAKE_INTERVAL_DEFAULT_S;
        if (interval < WAKE_INTERVAL_MIN_S) {
            return `interval_s must be at least ${WAKE_INTERVAL_MIN_S}`;
        }
        return { kind: "command", run, interval_s: interval };
    }
    if (request.when === "at") {
        const at = at_of(request, now);
        if (typeof at === "string" && Number.isNaN(Date.parse(at))) {
            return at;
        }
        return { kind: "at", at: at as string };
    }
    return "when must be file, command, or at";
}

function at_of(request: WakeRequest, now: Date): string {
    if (request.in_minutes !== undefined) {
        if (request.in_minutes < 0) {
            return "in_minutes must be 0 or more";
        }
        return new Date(now.getTime() + request.in_minutes * 60_000).toISOString();
    }
    if (request.at === undefined || Number.isNaN(Date.parse(request.at))) {
        return "at must be an ISO time, or pass in_minutes";
    }
    return new Date(request.at).toISOString();
}

function path_allowed(summary: SessionSummary, path: string): boolean {
    if (path.length === 0) {
        return false;
    }
    const wanted = resolve(isAbsolute(path) ? path : join(summary.path, path));
    const roots = [resolve(summary.path)];
    for (const repo of Object.values(summary.session.repos ?? {})) {
        if (repo.worktree !== undefined) {
            roots.push(resolve(summary.path, repo.worktree));
        }
    }
    return roots.some((root) => inside(root, wanted));
}

function file_ready(when: WakeFile): boolean {
    if (!existsSync(when.path)) {
        return false;
    }
    if (when.contains === undefined) {
        return true;
    }
    const text = readFileSync(when.path, "utf8").slice(0, WAKE_FILE_BYTES_MAX);
    return text.includes(when.contains);
}

function file_what(when: WakeFile): string {
    if (when.contains === undefined) {
        return "The file exists.";
    }
    return "The file exists and contains the text.";
}

function run_command(
    command: string,
    cwd: string,
    kill_ms: number,
    track: (child: ChildProcess) => void,
): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve_run) => {
        const child = spawn("sh", ["-c", command], {
            cwd,
            env: process.env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
        });
        track(child);
        let output = "";
        const take = (chunk: Buffer): void => {
            if (output.length < WAKE_OUTPUT_BYTES) {
                output += chunk.toString("utf8").slice(0, WAKE_OUTPUT_BYTES - output.length);
            }
        };
        child.stdout?.on("data", take);
        child.stderr?.on("data", take);
        const timer = setTimeout(() => kill_group(child.pid), kill_ms);
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve_run({ code, output: last_lines(output) });
        });
        child.on("error", (error) => {
            clearTimeout(timer);
            resolve_run({ code: null, output: error.message });
        });
    });
}

function last_lines(text: string): string {
    const lines = text.split("\n").filter((line) => line.length > 0);
    return lines.slice(-WAKE_OUTPUT_LINES).join("\n");
}

function kill_group(pid: number | undefined): void {
    if (pid === undefined) {
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // Already gone.
        }
    }
}

function wakes_path(session_path: string, name: string): string {
    return join(session_path, "agents", name, "wakes.json");
}

function read_wakes(session_path: string, name: string): WakeFileBody {
    const path = wakes_path(session_path, name);
    if (!existsSync(path)) {
        return { next: 1, wakes: [] };
    }
    try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as WakeFileBody;
        if (!Array.isArray(parsed.wakes) || typeof parsed.next !== "number") {
            return { next: 1, wakes: [] };
        }
        return parsed;
    } catch {
        return { next: 1, wakes: [] };
    }
}

function write_wakes(session_path: string, name: string, body: WakeFileBody): void {
    const path = wakes_path(session_path, name);
    mkdirSync(join(session_path, "agents", name), { recursive: true });
    writeFileSync(path, `${JSON.stringify(body)}\n`);
}

/** True when `path` is inside `root`. Exported for tests of the bound. */
export function inside(root: string, path: string): boolean {
    const rel = relative(root, path);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

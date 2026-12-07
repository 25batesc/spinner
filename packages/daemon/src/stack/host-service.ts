// Services with `runtime: host`: Spinner starts their command on the host, in the worktree,
// with a per-session port, and routes their hostname through the proxy to
// `host.docker.internal`. For a backend whose dependencies have no wheel for the container
// platform. The process outlives the CLI; `down` and `close` stop it by pid.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { lookup } from "node:dns/promises";
import { request as http_request } from "node:http";
import { dirname, join } from "node:path";
import { id_session_host } from "@spinner/protocol";
import type { HostProcess, StackService } from "@spinner/protocol";
import { stringify } from "yaml";
import { SPINNER_PATH_PREFIX } from "../gate.js";
import { terminal_protected_pids } from "../terminals/record.js";
import { compose_project, host_rule } from "./compose.js";
import { run } from "./shell.js";

export interface HostServiceInput {
    name: string;
    service: StackService;
    /**
     * Absolute worktree path of the service's repo, or the session's `artifacts/` directory
     * for a service of a session's own stack spec.
     */
    worktree: string;
    /** Absolute session directory. */
    session_dir: string;
    port: number;
    /** The service's `env` after substitution. */
    env: Record<string, string>;
}

/**
 * Starts the service detached, stdout and stderr appended to `log/<name>.log`, and returns
 * the record for `session.yaml`. The wrapper, when set, is a path relative to the worktree.
 */
export function start_host_service(input: HostServiceInput): HostProcess {
    const { service } = input;
    assert.ok(service.command !== undefined, `services.${input.name}: host needs a command`);
    const cwd = join(input.worktree, service.workdir ?? ".");
    const wrapper =
        service.wrapper === undefined ? "" : `${host_wrapper(service.wrapper, input.worktree)} `;
    const log = join("log", `${input.name}.log`);
    const log_path = join(input.session_dir, log);
    mkdirSync(dirname(log_path), { recursive: true });
    const fd = openSync(log_path, "a");
    // No `exec`: a command may be a compound one, and the process group (see `stop_host_process`)
    // reaches the shell and whatever it runs.
    const child = spawn("sh", ["-c", host_command_line(wrapper, input.env, input.port, service)], {
        cwd,
        env: { ...process.env, ...input.env, PORT: String(input.port) },
        stdio: ["ignore", fd, fd],
        detached: true,
    });
    child.unref();
    // The child holds its own copies of the descriptor; the parent closes its one so that
    // `spinner up` keeps no handle on the log and exits as soon as its work is done.
    closeSync(fd);
    assert.ok(child.pid !== undefined, `could not start ${input.name}`);
    // `detached` made the child a session and process-group leader, so its pid is the pgid.
    // The pid file survives a lost session.yaml and lets a later `down` find the group.
    const started = process_start_time(child.pid) ?? "";
    write_pid_file(input.session_dir, input.name, child.pid, started);
    return { pid: child.pid, started, port: input.port, log };
}

/**
 * `<wrapper> env K=V ... sh -c '<command>'`: Spinner's values are applied by `env` inside
 * the wrapper, after a secrets injector such as Doppler has set its own, so the session's
 * `DATABASE_URL`, `PORT` and the like win. The inner shell lets `command` be a compound
 * command. Values are single-quoted for the shell.
 */
export function host_command_line(
    wrapper: string,
    env: Record<string, string>,
    port: number,
    service: Pick<StackService, "command">,
): string {
    assert.ok(service.command !== undefined);
    const pairs = Object.entries({ ...env, PORT: String(port) }).map(
        ([key, value]) => `${key}=${shell_quote(value)}`,
    );
    return `${wrapper}env ${pairs.join(" ")} sh -c ${shell_quote(service.command.trim())}`;
}

function shell_quote(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
}

function host_wrapper(wrapper: string, worktree: string): string {
    const [first, ...rest] = wrapper.trim().split(/\s+/);
    assert.ok(first !== undefined && first.length > 0, "wrapper must not be empty");
    // `$HOME/bin/x` and an expanded `${REPO_<KEY>}/bin/x` are whole paths, as `/bin/x` is.
    const on_path = first.startsWith("/") || first.startsWith("$") || !first.includes("/");
    return [on_path ? first : join(worktree, first), ...rest].join(" ");
}

/** Bound on one preflight command. */
const PREFLIGHT_TIMEOUT_MS = 5 * 60_000;
/** Lines of output kept from a failed preflight or a dead service. */
export const TAIL_LINES = 20;

export interface PreflightResult {
    ok: boolean;
    /** The last lines of the combined output, for the error message. */
    tail: string;
}

/**
 * Runs `preflight` the way the service will run: in `workdir`, through the wrapper, with
 * Spinner's env applied last. Resolves with the outcome; never throws for a failing command.
 */
export async function run_preflight(input: HostServiceInput): Promise<PreflightResult> {
    const { service } = input;
    assert.ok(service.preflight !== undefined, `services.${input.name}: no preflight`);
    const cwd = join(input.worktree, service.workdir ?? ".");
    const wrapper =
        service.wrapper === undefined ? "" : `${host_wrapper(service.wrapper, input.worktree)} `;
    const line = host_command_line(wrapper, input.env, input.port, { command: service.preflight });
    const result = await run("sh", ["-c", line], {
        cwd,
        env: { ...process.env, ...input.env, PORT: String(input.port) },
        timeout_ms: PREFLIGHT_TIMEOUT_MS,
    });
    return { ok: result.code === 0, tail: tail_lines(`${result.stdout}${result.stderr}`) };
}

/** The last `TAIL_LINES` non-empty lines of a text. */
export function tail_lines(text: string): string {
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    return lines.slice(-TAIL_LINES).join("\n");
}

/** Lines that mean a hostname did not resolve, across Python, Node and libc. */
const RESOLVE_FAILURE = /gaierror|Name or service not known|nodename nor servname|ENOTFOUND/;

/** Upper bound on hostnames looked up from one log. */
const HOSTNAMES_MAX = 50;

export interface ExitDiagnosis {
    /** The last lines of the log. */
    tail: string;
    /** The first hostname in the log that does not resolve, or null. */
    unresolved: string | null;
    /** The variable that holds that hostname in the service's dotenv file, or null. */
    variable: string | null;
}

/**
 * Why a host service died: the log tail, and when the log says a name did not resolve, the
 * first hostname mentioned anywhere in the log that DNS cannot find. The name usually comes
 * from the injector or a dotenv file, not from the spec, so the variable that carries it in
 * `<workdir>/.env` is named when found.
 */
export async function diagnose_host_exit(
    log_text: string,
    dotenv_text: string,
): Promise<ExitDiagnosis> {
    const tail = tail_lines(log_text);
    if (!RESOLVE_FAILURE.test(log_text)) {
        return { tail, unresolved: null, variable: null };
    }
    const unresolved = await first_unresolved(hostnames_in(log_text));
    const variable = unresolved === null ? null : variable_holding(dotenv_text, unresolved);
    return { tail, unresolved, variable };
}

/** Hostnames in URLs (`://user:pw@host:port`) and `host=`/`host:` fields, in order, unique. */
function hostnames_in(text: string): string[] {
    const found: string[] = [];
    const url_host = `\\/\\/(?:[^\\s/@'"]*@)?`;
    const field_host = `\\bhost(?:name)?\\s*[=:]\\s*['"]?`;
    const name = "([a-zA-Z][a-zA-Z0-9.-]*[a-zA-Z0-9])";
    const pattern = new RegExp(`(?:${url_host}|${field_host})${name}`, "g");
    for (const match of text.matchAll(pattern)) {
        const name = match[1];
        if (name !== undefined && name.includes(".") && !found.includes(name)) {
            found.push(name);
        }
        if (found.length >= HOSTNAMES_MAX) {
            break;
        }
    }
    return found;
}

async function first_unresolved(names: string[]): Promise<string | null> {
    for (const name of names) {
        try {
            await lookup(name);
        } catch {
            return name;
        }
    }
    return null;
}

function variable_holding(dotenv_text: string, hostname: string): string | null {
    for (const line of dotenv_text.split("\n")) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
        if (match?.[1] !== undefined && line.includes(hostname)) {
            return match[1];
        }
    }
    return null;
}

/** The first line of a log that names a missing Python or Node module, or null. */
export function import_error_line(log_text: string): string | null {
    const unescaped = log_text.replace(/\\n/g, "\n");
    for (const line of unescaped.split("\n")) {
        if (/ImportError|ModuleNotFoundError|Cannot find module/.test(line)) {
            return line.trim();
        }
    }
    return null;
}

/** A line that says the application gave up, from uvicorn and the like. */
const STARTUP_FAILED = /Application startup failed/;

/**
 * True when the log holds a Python traceback whose last line names an error, or a line that
 * says the application startup failed. A dev server under `uvicorn --reload` keeps its
 * reloader parent alive after the application failed, so a live pid does not mean a working
 * service. JSON log lines carry the traceback in an `exc_info` string with escaped newlines,
 * so those are unescaped before the scan.
 */
export function log_shows_traceback(log_text: string): boolean {
    if (STARTUP_FAILED.test(log_text)) {
        return true;
    }
    const unescaped = log_text.replace(/\\n/g, "\n");
    const lines = unescaped.split("\n").filter((line) => line.trim().length > 0);
    let in_traceback = false;
    for (const line of lines) {
        if (line.includes("Traceback (most recent call last):")) {
            in_traceback = true;
            continue;
        }
        if (in_traceback && /^[A-Za-z_][\w.]*(Error|Exception)\b/.test(line.trimStart())) {
            return true;
        }
    }
    return false;
}

export function process_alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** Polls of 100 ms after SIGTERM before SIGKILL: 5 s. */
const STOP_POLLS_MAX = 50;

/** Stops a process group: SIGTERM, then SIGKILL after the bound. A dead pid is fine. */
export function pid_file(session_dir: string, name: string): string {
    return join(session_dir, "stack", "pids", `${name}.pid`);
}

function write_pid_file(session_dir: string, name: string, pid: number, started: string): void {
    const path = pid_file(session_dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${pid} ${started}\n`);
}

/** The pid files of a session, by service name. */
export function read_pid_files(session_dir: string): Record<string, ProcessIdentity> {
    const dir = join(session_dir, "stack", "pids");
    const found: Record<string, ProcessIdentity> = {};
    if (!existsSync(dir)) {
        return found;
    }
    for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(".pid")) {
            continue;
        }
        const text = readFileSync(join(dir, entry), "utf8").trim();
        const space = text.indexOf(" ");
        const pid = Number.parseInt(space === -1 ? text : text.slice(0, space), 10);
        if (Number.isInteger(pid) && pid > 1) {
            const started = space === -1 ? undefined : text.slice(space + 1).trim();
            found[entry.slice(0, -".pid".length)] = {
                pid,
                session_dir,
                ...(started === undefined || started.length === 0 ? {} : { started }),
            };
        }
    }
    return found;
}

/** What a pid file or `session.yaml` remembers about a service's process. */
export interface ProcessIdentity {
    pid: number;
    /** `ps -o lstart=` at spawn; absent for pid files written before it was recorded. */
    started?: string;
    /** The session directory; a legacy entry is trusted only with its cwd inside it. */
    session_dir?: string;
}

/** The start time of a live process as `ps` prints it, or null when it is gone. */
export function process_start_time(pid: number): string | null {
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
    const text = String(result.stdout).trim();
    return result.status === 0 && text.length > 0 ? text : null;
}

/**
 * True when the pid is alive, leads its own process group (`detached` made it so), sits
 * outside the daemon's own group, and is the process Spinner started: the same start time,
 * or, for an entry without one, a working directory inside the session. Anything else is a
 * reused pid and must not be signalled.
 */
export async function is_spinner_leader(identity: ProcessIdentity): Promise<boolean> {
    const { pid } = identity;
    const result = spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" });
    const pgid = Number.parseInt(String(result.stdout).trim(), 10);
    if (result.status !== 0 || pgid !== pid || pgid === own_process_group()) {
        return false;
    }
    if (identity.started !== undefined) {
        return process_start_time(pid) === identity.started;
    }
    if (identity.session_dir !== undefined) {
        const under = await processes_with_cwd_under(identity.session_dir);
        return under.includes(pid);
    }
    return false;
}

function own_process_group(): number {
    const args = ["-o", "pgid=", "-p", String(process.pid)];
    const result = spawnSync("ps", args, { encoding: "utf8" });
    const pgid = Number.parseInt(String(result.stdout).trim(), 10);
    return Number.isInteger(pgid) ? pgid : 0;
}

/** True while any member of the process group is alive. */
export function group_alive(pgid: number): boolean {
    try {
        process.kill(-pgid, 0);
        return true;
    } catch {
        return false;
    }
}

/**
 * Stops a whole process group: SIGTERM to the group, a bounded wait until no member is
 * left, then SIGKILL to the group. The group is the one the service leads (pgid = pid).
 * Returns `absent` when nothing of it was alive.
 */
export async function stop_host_process(identity: ProcessIdentity): Promise<"stopped" | "absent"> {
    const pgid = identity.pid;
    assert.ok(Number.isInteger(pgid), "pgid must be an integer");
    // A pid is reused by the OS once its process exits. A stale pid file then names someone
    // else's process, and `kill(-pid)` would take down that process's whole group: a browser,
    // a login session. So the pid is signalled only while it is still Spinner's leader.
    if (pgid <= 1 || pgid === process.pid) {
        return "absent";
    }
    if (!(await is_spinner_leader(identity))) {
        return "absent";
    }
    signal_group(pgid, "SIGTERM");
    for (let poll = 0; poll < STOP_POLLS_MAX; poll += 1) {
        if (!group_alive(pgid)) {
            return "stopped";
        }
        await sleep(100);
    }
    signal_group(pgid, "SIGKILL");
    for (let poll = 0; poll < STOP_POLLS_MAX && group_alive(pgid); poll += 1) {
        await sleep(100);
    }
    return "stopped";
}

/**
 * Pids of this user's processes whose working directory is `path` or below it. A host
 * service and everything it forks run in the worktree, so this finds strays that left the
 * process group and whose argv names no session path (`.venv/bin/python worker.py`). One
 * `lsof` call for the whole process table; the table bounds it. Agents sit in the session
 * directory too; `sweep_session_strays` keeps them and their descendants out of the kill.
 */
export async function processes_with_cwd_under(path: string): Promise<number[]> {
    assert.ok(path.length > 1, "path must not be empty");
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const user = String(process.getuid?.() ?? 0);
    const result = await run("lsof", ["-a", "-u", user, "-d", "cwd", "-Fpn"]);
    const pids: number[] = [];
    let current = 0;
    for (const line of String(result.stdout).split("\n")) {
        if (line.startsWith("p")) {
            current = Number.parseInt(line.slice(1), 10);
        } else if (line.startsWith("n") && current > 1 && current !== process.pid) {
            const cwd = `${line.slice(1)}/`;
            // macOS reports `/private/tmp` for `/tmp`; compare both spellings.
            if (cwd.startsWith(prefix) || cwd.startsWith(`/private${prefix}`)) {
                pids.push(current);
            }
        }
    }
    return pids;
}

/** Ends the given processes: SIGTERM, a bounded wait, then SIGKILL for the ones left. */
export async function kill_pids(pids: number[]): Promise<void> {
    for (const pid of pids) {
        try {
            process.kill(pid, "SIGTERM");
        } catch {
            // Gone already.
        }
    }
    for (let poll = 0; poll < STOP_POLLS_MAX && pids.some(process_alive); poll += 1) {
        await sleep(100);
    }
    for (const pid of pids.filter(process_alive)) {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // Gone already.
        }
    }
}

/** Upper bound on one `ps` table. Past it the stray sweep protects everything and kills nothing. */
export const PROCESS_TABLE_MAX = 100_000;
/** Upper bound on session directories read for agent records. */
const SESSION_DIRS_MAX = 10_000;
/** Upper bound on agent pid records read for one sweep. */
const AGENT_RECORDS_MAX = 10_000;
/** Upper bound on strays matched by cwd. Past it the sweep protects everything. */
const STRAYS_MAX = 10_000;

/** One row of `ps -axo pid=,ppid=`. */
export interface ProcessParent {
    pid: number;
    ppid: number;
}

/** The on-disk record of a pi the daemon started, beside its transcripts. */
export interface AgentPidRecord {
    pid: number;
    started: string;
}

export function agent_pid_path(session_dir: string, name: string): string {
    return join(session_dir, "agents", name, "pi", "agent.pid");
}

export function write_agent_pid(
    session_dir: string,
    name: string,
    record: AgentPidRecord,
): void {
    const path = agent_pid_path(session_dir, name);
    mkdirSync(dirname(path), { recursive: true });
    const body = JSON.stringify({ pid: record.pid, started: record.started });
    writeFileSync(path, `${body}\n`);
}

/** The record `write_agent_pid` left for this agent in this session directory, or null. */
export function read_agent_pid(session_dir: string, name: string): AgentPidRecord | null {
    try {
        return parse_agent_pid(readFileSync(agent_pid_path(session_dir, name), "utf8"));
    } catch {
        return null;
    }
}

export function remove_agent_pid(session_dir: string, name: string): void {
    const path = agent_pid_path(session_dir, name);
    if (existsSync(path)) {
        rmSync(path);
    }
}

/**
 * Pure: the rows of one `ps` table, or null when there are more than `PROCESS_TABLE_MAX`.
 * A trailing blank line is not a row.
 */
export function parse_process_parents(text: string): ProcessParent[] | null {
    const lines = text.split("\n");
    if (lines.length > PROCESS_TABLE_MAX + 1) {
        return null;
    }
    const rows: ProcessParent[] = [];
    for (const line of lines) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 2 || fields[0] === "") {
            continue;
        }
        const pid = Number.parseInt(fields[0] ?? "", 10);
        const ppid = Number.parseInt(fields[1] ?? "", 10);
        if (!Number.isInteger(pid) || !Number.isInteger(ppid)) {
            continue;
        }
        rows.push({ pid, ppid });
    }
    return rows.length > PROCESS_TABLE_MAX ? null : rows;
}

/**
 * Pure: pids a stray sweep must not signal. The roots (live agent pids), every descendant,
 * the caller and every ancestor. A pid missing from the table is still kept when it is a
 * root or the caller; the walk stops there. Null when the table is past the bound: the
 * caller then sweeps nothing. No recursion; a visited set stops a cycle in bad data.
 */
export function protected_pids(
    table: readonly ProcessParent[],
    roots: readonly number[],
    caller: number,
): ReadonlySet<number> | null {
    if (table.length > PROCESS_TABLE_MAX) {
        return null;
    }
    const parent = new Map<number, number>();
    const children = new Map<number, number[]>();
    for (const row of table) {
        parent.set(row.pid, row.ppid);
        const kids = children.get(row.ppid);
        if (kids === undefined) {
            children.set(row.ppid, [row.pid]);
        } else if (kids.length < PROCESS_TABLE_MAX) {
            kids.push(row.pid);
        }
    }
    const kept = new Set<number>();
    const visited = new Set<number>();
    let steps = 0;
    let current = caller;
    while (current > 1 && steps < PROCESS_TABLE_MAX && !visited.has(current)) {
        visited.add(current);
        kept.add(current);
        steps += 1;
        const next = parent.get(current);
        if (next === undefined) {
            break;
        }
        current = next;
    }
    const queue: number[] = [];
    for (const root of roots) {
        if (root > 1 && queue.length < PROCESS_TABLE_MAX) {
            queue.push(root);
        }
    }
    let head = 0;
    while (head < queue.length && steps < PROCESS_TABLE_MAX) {
        const pid = queue[head];
        head += 1;
        if (pid === undefined || visited.has(pid)) {
            continue;
        }
        visited.add(pid);
        kept.add(pid);
        steps += 1;
        const kids = children.get(pid) ?? [];
        for (const child of kids) {
            if (!visited.has(child) && queue.length < PROCESS_TABLE_MAX) {
                queue.push(child);
            }
        }
    }
    if (head < queue.length) {
        return null;
    }
    return kept;
}

function parse_agent_pid(text: string): AgentPidRecord | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return null;
    }
    const record = parsed as { pid?: unknown; started?: unknown };
    const pid = record.pid;
    const started = record.started;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1) {
        return null;
    }
    if (typeof started !== "string" || started.length === 0) {
        return null;
    }
    return { pid, started };
}

/** The pid when the record still names that process; a stale file is removed. */
function read_live_agent_pid(path: string): number | null {
    if (!existsSync(path)) {
        return null;
    }
    let text: string;
    try {
        text = readFileSync(path, "utf8");
    } catch {
        return null;
    }
    const record = parse_agent_pid(text);
    const started = record === null ? null : process_start_time(record.pid);
    if (record === null || started !== record.started) {
        rmSync(path, { force: true });
        return null;
    }
    return record.pid;
}

/**
 * Live agent pids of every session under `home_root`, from `agents/<name>/pi/agent.pid`.
 * Null when the listing is past its bound: a sweep then protects everything.
 */
export function live_agent_pids(home_root: string): number[] | null {
    const sessions = join(home_root, "sessions");
    if (!existsSync(sessions)) {
        return [];
    }
    const dirs = readdirSync(sessions);
    if (dirs.length > SESSION_DIRS_MAX) {
        return null;
    }
    const pids: number[] = [];
    let records = 0;
    for (const dir of dirs) {
        const agents = join(sessions, dir, "agents");
        if (!existsSync(agents)) {
            continue;
        }
        let names: string[];
        try {
            names = readdirSync(agents);
        } catch {
            continue;
        }
        for (const name of names) {
            records += 1;
            if (records > AGENT_RECORDS_MAX) {
                return null;
            }
            const pid = read_live_agent_pid(join(agents, name, "pi", "agent.pid"));
            if (pid !== null) {
                pids.push(pid);
            }
        }
    }
    return pids;
}

/** pid to process-group id. Null when `ps` fails or the table is past the bound. */
async function process_groups(): Promise<Map<number, number> | null> {
    const result = await run("ps", ["-axo", "pid=,pgid="]);
    if (result.code !== 0) {
        return null;
    }
    const lines = String(result.stdout).split("\n");
    if (lines.length > PROCESS_TABLE_MAX) {
        return null;
    }
    const groups = new Map<number, number>();
    for (const line of lines) {
        const fields = line.trim().split(/\s+/);
        const pid = Number.parseInt(fields[0] ?? "", 10);
        const pgid = Number.parseInt(fields[1] ?? "", 10);
        if (Number.isInteger(pid) && Number.isInteger(pgid)) {
            groups.set(pid, pgid);
        }
    }
    return groups;
}

async function list_process_parents(): Promise<ProcessParent[] | null> {
    const result = await run("ps", ["-axo", "pid=,ppid="]);
    if (result.code !== 0) {
        return null;
    }
    return parse_process_parents(String(result.stdout));
}

/**
 * Ends host-service leftovers under `session_dir`. Recorded service groups are stopped by
 * the caller before this. An agent of any session under the home, anything that agent is
 * running, and the caller with its ancestors are kept. A `nohup … &` the agent left behind
 * is reparented to launchd once that shell exits: it is then not a descendant and is swept.
 * While the shell that started it still runs, it is protected. The process table is read
 * immediately before the kill. Past the table bound, nothing is swept.
 */
export async function sweep_session_strays(
    home_root: string,
    session_dir: string,
    caller: number,
    log: (line: string) => void,
): Promise<void> {
    const stray = await processes_with_cwd_under(session_dir);
    if (stray.length === 0) {
        return;
    }
    if (stray.length > STRAYS_MAX) {
        log(`more than ${STRAYS_MAX} processes under the session; sweeping nothing`);
        return;
    }
    const agent_roots = live_agent_pids(home_root);
    if (agent_roots === null) {
        log("agent records are past their bound; sweeping nothing");
        return;
    }
    // The terminal host and its shells are protected roots, like an agent. They are read
    // from `<home>/run/`, so a daemon that started after the shells knows them too. A
    // shell's children stay in its process group (node-pty starts a session), so a child
    // that has been reparented but not left the group is kept too. A child that called
    // setsid has left the operator's shell and is a stray.
    const terminals = terminal_protected_pids(home_root);
    const shells = terminals.shells;
    const roots = [...agent_roots, ...shells, ...(terminals.host > 1 ? [terminals.host] : [])];
    const table = await list_process_parents();
    if (table === null) {
        log(`process table has more than ${PROCESS_TABLE_MAX} rows; sweeping nothing`);
        return;
    }
    const kept = protected_pids(table, roots, caller);
    if (kept === null) {
        log(`process table has more than ${PROCESS_TABLE_MAX} rows; sweeping nothing`);
        return;
    }
    const groups = await process_groups();
    const shell_groups = new Set(shells);
    const kill = stray.filter((pid) => {
        if (kept.has(pid)) {
            return false;
        }
        const pgid = groups?.get(pid);
        return pgid === undefined || !shell_groups.has(pgid);
    });
    const held = stray.length - kill.length;
    if (held > 0) {
        log(`kept ${held} processes of the session's agents and terminals`);
    }
    if (kill.length === 0) {
        return;
    }
    await kill_pids(kill);
    log(`stopped ${kill.length} stray processes in the session: ${kill.join(", ")}`);
}

function signal_group(pid: number, signal: NodeJS.Signals): void {
    try {
        process.kill(-pid, signal);
    } catch {
        try {
            process.kill(pid, signal);
        } catch {
            // Already gone between the check and the signal.
        }
    }
}

/** True when `http://127.0.0.1:<port><path>` answers with a status below 500. */
export function host_answers(port: number, path: string): Promise<boolean> {
    return new Promise((resolve) => {
        const request = http_request({ host: "127.0.0.1", port, path }, (response) => {
            response.resume();
            resolve((response.statusCode ?? 500) < 500);
        });
        request.setTimeout(3_000, () => request.destroy());
        request.on("error", () => resolve(false));
        request.end();
    });
}

/**
 * Writes the Traefik dynamic-configuration file for a session's host services, which the
 * proxy picks up through its file provider. Routes go to `host.docker.internal`, which
 * Docker Desktop resolves to the host.
 */
export interface HostRoute {
    name: string;
    host: string;
    port: number;
}

export interface UpstreamRoute {
    name: string;
    host: string;
    /** Path prefix on the hostname, for example `/upstream/legacy`. */
    prefix: string;
    /** The outside URL the prefix maps to. */
    url: string;
}

/** A service with a `login`: `/__spinner/` on its hostname goes to the daemon. */
export interface LoginRoute {
    name: string;
    host: string;
    /** The port the daemon listens on. */
    port: number;
}

/**
 * Above every other router of the hostname. Traefik's own priority is the length of the
 * rule, so a long `upstreams` prefix could outrank the sign-in rule without this.
 */
export const LOGIN_ROUTE_PRIORITY = 100_000;

/** A rule for a path under a service's label, on every address of the session. */
function host_path_rule(host: string, session_hosts: readonly string[], prefix: string): string {
    const hosts = host_rule(host, session_hosts);
    // `&&` binds before `||` in the proxy's rules, so several hosts go in brackets.
    return `${session_hosts.length > 1 ? `(${hosts})` : hosts} && PathPrefix(\`${prefix}\`)`;
}

/**
 * `session_hosts` is the part after the service's label of every address of the session
 * (`session_hosts` of the protocol); the address with the id alone when absent, which is
 * what a session without a short name has.
 */
export function write_proxy_routes(
    proxy_dir: string,
    session_id: string,
    routes: HostRoute[],
    upstreams: UpstreamRoute[] = [],
    home_root = "",
    logins: LoginRoute[] = [],
    session_hosts: readonly string[] = [id_session_host(session_id)],
): string {
    const project = compose_project(session_id);
    const routers: Record<string, unknown> = {};
    const services: Record<string, unknown> = {};
    const middlewares: Record<string, unknown> = {};
    for (const route of routes) {
        const key = `${project}-${route.name}`;
        routers[key] = {
            rule: host_rule(route.host, session_hosts),
            entryPoints: ["web"],
            service: key,
        };
        services[key] = {
            loadBalancer: { servers: [{ url: `http://host.docker.internal:${route.port}` }] },
        };
    }
    for (const upstream of upstreams) {
        assert.ok(upstream.prefix.startsWith("/"), `upstream prefix: ${upstream.prefix}`);
        assert.ok(/^https?:\/\//.test(upstream.url), `upstream must be a URL: ${upstream.url}`);
        const slug = upstream.prefix.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
        const key = `${project}-${upstream.name}-${slug}`;
        // The longer rule wins over the service's plain Host() router by Traefik's default
        // priority, so only requests under the prefix go outside. The Host header is not
        // passed: the outside server must see its own name, not the service's address.
        routers[key] = {
            rule: host_path_rule(upstream.host, session_hosts, upstream.prefix),
            entryPoints: ["web"],
            middlewares: [`${key}-strip`],
            service: key,
        };
        middlewares[`${key}-strip`] = { stripPrefix: { prefixes: [upstream.prefix] } };
        services[key] = {
            loadBalancer: { passHostHeader: false, servers: [{ url: upstream.url }] },
        };
    }
    for (const login of logins) {
        const key = `${project}-${login.name}-login`;
        // The Host header is passed on (Traefik's default): the daemon's gate lets the
        // sign-in page through for the service's own hostnames only.
        routers[key] = {
            rule: host_path_rule(login.host, session_hosts, SPINNER_PATH_PREFIX),
            entryPoints: ["web"],
            priority: LOGIN_ROUTE_PRIORITY,
            service: key,
        };
        services[key] = {
            loadBalancer: { servers: [{ url: `http://host.docker.internal:${login.port}` }] },
        };
    }
    const http: Record<string, unknown> = { routers, services };
    if (Object.keys(middlewares).length > 0) {
        http["middlewares"] = middlewares;
    }
    const path = join(proxy_dir, `${project}.yaml`);
    mkdirSync(dirname(path), { recursive: true });
    // The header names the home, so `down --shared` can find that home's pid files.
    const text = `# home: ${home_root}\n${stringify({ http })}`;
    // The proxy watches this directory. A file that already says this is left alone, so the
    // proxy reloads nothing; a new one arrives by a rename, so it never reads half a file.
    // The temporary name does not end in `.yaml`: the proxy and `route_files_in` skip it.
    if (existsSync(path) && readFileSync(path, "utf8") === text) {
        return path;
    }
    const temp = join(proxy_dir, `.${project}.${randomBytes(4).toString("hex")}.tmp`);
    writeFileSync(temp, text);
    renameSync(temp, path);
    return path;
}

/** The homes named in the route files of a proxy directory, for the pid files they hold. */
export function homes_in_route_files(proxy_dir: string): string[] {
    const homes = new Set<string>();
    for (const file of route_files_in(proxy_dir)) {
        const first = readFileSync(join(proxy_dir, file), "utf8").split("\n")[0] ?? "";
        const match = /^# home: (.+)$/.exec(first);
        if (match?.[1] !== undefined && match[1].length > 0) {
            homes.add(match[1]);
        }
    }
    return [...homes].sort();
}

/** The `spinner-s<n>.yaml` files of a proxy directory. */
export function route_files_in(proxy_dir: string): string[] {
    if (!existsSync(proxy_dir)) {
        return [];
    }
    return readdirSync(proxy_dir)
        .filter((name) => /^spinner-s\d+\.yaml$/.test(name))
        .sort();
}

/** Session numbers of the route files, for ids unique across homes. */
export function session_numbers_in_route_files(proxy_dir: string): number[] {
    const prefix = "spinner-s".length;
    return route_files_in(proxy_dir).map((name) => Number.parseInt(name.slice(prefix), 10));
}

export function proxy_routes_path(proxy_dir: string, session_id: string): string {
    return join(proxy_dir, `${compose_project(session_id)}.yaml`);
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

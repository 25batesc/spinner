// The terminal host's two files in `<home>/run/`. `pty-host.json` says which process is
// this home's host; `pty-shells.json` lists its shells' pids for the stack sweep. A new
// daemon reads both after a restart. The proof that a host belongs to a home is this
// file in THIS home, naming the home, the pid and the process start time: a record that
// came with a copied home names another home and is never used.
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    linkSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readSync,
    closeSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RECORD_BYTES_MAX, SOCKET_PATH_BYTES_MAX } from "./bounds.js";

export interface HostRecord {
    /** The home this host serves. A record whose home is another path is not ours. */
    home: string;
    pid: number;
    /** `ps -o lstart=` of the host, so a reused pid is not taken for it. */
    started: string;
    socket: string;
    protocol: number;
    build: string;
}

export function run_dir(home_root: string): string {
    return join(home_root, "run");
}

export function record_path(home_root: string): string {
    return join(run_dir(home_root), "pty-host.json");
}

export function shells_path(home_root: string): string {
    return join(run_dir(home_root), "pty-shells.json");
}

export function host_log_path(home_root: string): string {
    return join(home_root, "log", "pty-host.log");
}

/** Only the operator may enter: the socket and the records are in here. */
export function ensure_run_dir(home_root: string): void {
    const dir = run_dir(home_root);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
}

/** The start time of a live process as `ps` prints it, or null when it is gone. */
export function process_started(pid: number): string | null {
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
    const text = String(result.stdout).trim();
    return result.status === 0 && text.length > 0 ? text : null;
}

/**
 * `<home>/run/pty-host.sock`, or a short path in a fresh private directory under the
 * system temp directory when that is too long for a Unix socket address.
 */
export function socket_path_for(home_root: string): string {
    const direct = join(run_dir(home_root), "pty-host.sock");
    if (Buffer.byteLength(direct) <= SOCKET_PATH_BYTES_MAX) {
        return direct;
    }
    return join(mkdtempSync(join(tmpdir(), "spinner-pty-")), "host.sock");
}

function read_bounded(path: string): string | null {
    let fd: number;
    try {
        fd = openSync(path, "r");
    } catch {
        return null;
    }
    try {
        const buffer = Buffer.alloc(RECORD_BYTES_MAX);
        const read = readSync(fd, buffer, 0, RECORD_BYTES_MAX, 0);
        return buffer.subarray(0, read).toString("utf8");
    } catch {
        return null;
    } finally {
        closeSync(fd);
    }
}

/** The file's JSON when it has the wanted shape. Null for no file, bad JSON or another shape. */
function read_json<Shape>(path: string, is: (value: unknown) => value is Shape): Shape | null {
    const text = read_bounded(path);
    if (text === null) {
        return null;
    }
    try {
        const value: unknown = JSON.parse(text);
        return is(value) ? value : null;
    } catch {
        return null;
    }
}

function is_record(value: unknown): value is HostRecord {
    return typeof value === "object" && value !== null
        && "home" in value && typeof value.home === "string"
        && "pid" in value && typeof value.pid === "number" && Number.isInteger(value.pid)
        && value.pid > 1
        && "started" in value && typeof value.started === "string"
        && "socket" in value && typeof value.socket === "string"
        && "protocol" in value && typeof value.protocol === "number"
        && "build" in value && typeof value.build === "string";
}

interface ShellList {
    host: number;
    pids: number[];
}

function is_shell_list(value: unknown): value is ShellList {
    return typeof value === "object" && value !== null
        && "host" in value && typeof value.host === "number"
        && "pids" in value && Array.isArray(value.pids)
        && value.pids.every((pid) => Number.isInteger(pid) && pid > 1);
}

/** The record as written, when it is a record of this home. The process is not checked. */
export function read_record(home_root: string): HostRecord | null {
    const record = read_json(record_path(home_root), is_record);
    return record !== null && record.home === home_root ? record : null;
}

/** The record when the process it names still runs: the pid AND its start time match. */
export function live_record(home_root: string): HostRecord | null {
    const record = read_record(home_root);
    if (record === null || process_started(record.pid) !== record.started) {
        return null;
    }
    return record;
}

/**
 * Makes `record` this home's record unless another live host holds it. The file appears
 * whole and only if no file is there (a hard link), so two hosts cannot both claim.
 */
export function claim_record(record: HostRecord): boolean {
    const path = record_path(record.home);
    const holder = live_record(record.home);
    if (holder !== null && holder.pid !== record.pid) {
        return false;
    }
    rmSync(path, { force: true });
    const draft = `${path}.${record.pid}`;
    writeFileSync(draft, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    try {
        linkSync(draft, path);
        return true;
    } catch {
        return false;
    } finally {
        rmSync(draft, { force: true });
    }
}

/** True while this home's record names exactly this process. */
export function record_names(home_root: string, pid: number, started: string): boolean {
    const record = read_record(home_root);
    return record !== null && record.pid === pid && record.started === started;
}

/** Removes the record, the shell list and the socket, but only a record that names this process. */
export function release_record(record: HostRecord): void {
    if (!record_names(record.home, record.pid, record.started)) {
        return;
    }
    rmSync(record_path(record.home), { force: true });
    rmSync(shells_path(record.home), { force: true });
    rmSync(record.socket, { force: true });
    const socket_dir = dirname(record.socket);
    if (socket_dir !== run_dir(record.home)) {
        // The private directory `socket_path_for` made under the temp directory.
        rmSync(socket_dir, { recursive: true, force: true });
    }
}

/** The host rewrites this on every start and exit of a shell. The rename is atomic. */
export function write_shells(home_root: string, host_pid: number, pids: number[]): void {
    const path = shells_path(home_root);
    const draft = `${path}.${host_pid}`;
    writeFileSync(draft, `${JSON.stringify({ host: host_pid, pids })}\n`, { mode: 0o600 });
    renameSync(draft, path);
}

/**
 * The pids a stack stop must not kill: this home's live host and its shells. Each shell
 * leads its own process group (node-pty starts a session), so the sweep keeps the group.
 * The list is trusted only while the record's host is alive and the list names that host.
 */
export function terminal_protected_pids(home_root: string): { host: number; shells: number[] } {
    const record = live_record(home_root);
    if (record === null) {
        return { host: 0, shells: [] };
    }
    const list = read_json(shells_path(home_root), is_shell_list);
    if (list === null || list.host !== record.pid) {
        return { host: record.pid, shells: [] };
    }
    return { host: record.pid, shells: list.pids };
}

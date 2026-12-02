// Shared by the terminal tests: how to run the terminal host from source, how to end a
// test home's host by its record, and a browser-like socket that collects what it reads.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { end_group, pid_alive } from "./kill.js";
import { live_record, terminal_protected_pids } from "./record.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = resolve(here, "..", "..", "test", "fixtures");

/** The host from source: Node strips the types and the hook maps `./x.js` to `./x.ts`. */
export const HOST_COMMAND = [
    process.execPath,
    "--experimental-transform-types",
    "--disable-warning=ExperimentalWarning",
    "--import",
    resolve(fixtures, "ts-imports.mjs"),
    resolve(here, "host-main.ts"),
];

/** The same host on a machine where node-pty cannot be loaded. */
export const HOST_COMMAND_NO_PTY = [
    ...HOST_COMMAND.slice(0, 3),
    "--import",
    resolve(fixtures, "no-node-pty.mjs"),
    ...HOST_COMMAND.slice(3),
];

export const FAKE_OLD_HOST = resolve(fixtures, "fake-old-host.ts");

/**
 * Ends the host that THIS home's record names, and its shells: SIGTERM lets the host end
 * each shell by its group; what is left after the wait is killed. Run in `afterEach`, so
 * a failed test leaves no process behind.
 */
export async function end_host_of(home_root: string): Promise<void> {
    const record = live_record(home_root);
    if (record === null) {
        return;
    }
    const shells = terminal_protected_pids(home_root).shells;
    process.kill(record.pid, "SIGTERM");
    for (let poll = 0; poll < 120 && pid_alive(record.pid); poll += 1) {
        await new Promise((done) => setTimeout(done, 50));
    }
    if (pid_alive(record.pid)) {
        process.kill(record.pid, "SIGKILL");
    }
    await Promise.all(shells.filter((pid) => pid_alive(pid)).map((pid) => end_group(pid)));
}

export interface WatchedSocket {
    socket: WebSocket;
    text: string;
    frames: string[];
    closed: { code: number; reason: string } | null;
}

export function open_socket(
    port: number,
    dir: string,
    id: string,
    headers?: { origin: string },
): Promise<WatchedSocket> {
    return new Promise((done, reject) => {
        const url = `ws://127.0.0.1:${port}/sessions/${dir}/terminals/${id}/socket`;
        const socket = new WebSocket(url, { ...(headers === undefined ? {} : { headers }) });
        const watched: WatchedSocket = { socket, text: "", frames: [], closed: null };
        socket.on("message", (data, is_binary) => {
            const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
            if (is_binary) {
                watched.text += bytes.toString("utf8");
            } else {
                watched.frames.push(bytes.toString("utf8"));
            }
        });
        socket.on("close", (code, reason) => {
            watched.closed = { code, reason: reason.toString("utf8") };
        });
        socket.once("open", () => done(watched));
        socket.once("error", reject);
    });
}

export async function read_until(
    watched: WatchedSocket,
    done: (text: string, frames: string[]) => boolean,
): Promise<string> {
    for (let poll = 0; poll < 200; poll += 1) {
        if (done(watched.text, watched.frames)) {
            return watched.text + watched.frames.join("\n");
        }
        await new Promise((next) => setTimeout(next, 25));
    }
    const seen = JSON.stringify(watched.text).slice(-240);
    throw new Error(`timed out with ${seen} frames ${watched.frames.join("|")}`);
}

export async function until(check: () => boolean, polls = 160): Promise<void> {
    for (let poll = 0; poll < polls; poll += 1) {
        if (check()) {
            return;
        }
        await new Promise((next) => setTimeout(next, 50));
    }
    throw new Error("condition not met in time");
}

/** Asked of `ps`, so a zombie or another user's pid does not count as alive. */
export function ps_alive(pid: number): boolean {
    const result = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
    return result.stdout.includes(String(pid));
}

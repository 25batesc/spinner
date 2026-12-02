// A shell is its own session. Ending it signals the shell's process group and every
// descendant: an interactive shell with job control (dash on Linux) puts `sleep &` in its
// own group, and unlike bash it does not forward SIGHUP to those jobs. The wait is
// bounded; then SIGKILL.
import { spawnSync } from "node:child_process";
import { GROUP_POLL_MS, GROUP_POLLS_MAX } from "./bounds.js";

export function signal_group(pid: number, signal: NodeJS.Signals): void {
    if (pid <= 1) {
        return;
    }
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

/** Parent pid to children, from one `ps`. Empty when `ps` cannot be read. */
function child_map(): Map<number, number[]> {
    const listed = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
    const children = new Map<number, number[]>();
    if (listed.status !== 0) {
        return children;
    }
    for (const line of listed.stdout.split("\n")) {
        const fields = line.trim().split(/\s+/);
        const pid = Number.parseInt(fields[0] ?? "", 10);
        const ppid = Number.parseInt(fields[1] ?? "", 10);
        if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid <= 1) {
            continue;
        }
        const list = children.get(ppid) ?? [];
        list.push(pid);
        children.set(ppid, list);
    }
    return children;
}

/** Pids whose parent chain leads to `root`, from a snapshot taken before any signal. */
function descendants(root: number, children: Map<number, number[]>): number[] {
    const found: number[] = [];
    const stack = [...(children.get(root) ?? [])];
    while (stack.length > 0) {
        const pid = stack.pop();
        if (pid === undefined) {
            continue;
        }
        found.push(pid);
        stack.push(...(children.get(pid) ?? []));
    }
    return found;
}

export function pid_alive(pid: number): boolean {
    if (pid <= 1) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** Ends one shell and the programs it started. */
export async function end_group(pid: number): Promise<void> {
    await end_groups([pid]);
}

/**
 * Ends every shell in one `ps` snapshot. A later `ps` would see children reparented to
 * init and miss them, and one `ps` per shell blows the host's reply bound under load.
 */
export async function end_groups(pids: readonly number[]): Promise<void> {
    const leaders = pids.filter((pid) => pid > 1);
    if (leaders.length === 0) {
        return;
    }
    const children = child_map();
    const extras = new Map<number, number[]>();
    for (const pid of leaders) {
        extras.set(pid, descendants(pid, children));
    }
    const signal = (name: NodeJS.Signals): void => {
        for (const pid of leaders) {
            signal_group(pid, name);
            for (const child of extras.get(pid) ?? []) {
                signal_group(child, name);
            }
        }
    };
    const alive = (): boolean => leaders.some((pid) =>
        pid_alive(pid) || (extras.get(pid) ?? []).some((child) => pid_alive(child)),
    );
    signal("SIGHUP");
    for (let poll = 0; poll < GROUP_POLLS_MAX && alive(); poll += 1) {
        await sleep(GROUP_POLL_MS);
    }
    if (alive()) {
        signal("SIGKILL");
        for (let poll = 0; poll < GROUP_POLLS_MAX && alive(); poll += 1) {
            await sleep(GROUP_POLL_MS);
        }
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// A shell is its own process group. Ending it signals the group, so a program the
// operator started inside it ends too. The wait is bounded; then SIGKILL.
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

export async function end_group(pid: number): Promise<void> {
    signal_group(pid, "SIGHUP");
    for (let poll = 0; poll < GROUP_POLLS_MAX && pid_alive(pid); poll += 1) {
        await sleep(GROUP_POLL_MS);
    }
    if (pid_alive(pid)) {
        signal_group(pid, "SIGKILL");
        for (let poll = 0; poll < GROUP_POLLS_MAX && pid_alive(pid); poll += 1) {
            await sleep(GROUP_POLL_MS);
        }
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

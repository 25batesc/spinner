// Shell pids the stack sweep must not kill. A terminal is the operator's, so `down`
// leaves it. The pid is the process-group leader (node-pty's forkpty starts a session),
// and the sweep also keeps every process in that group.
const pids = new Set<number>();

export function protect_terminal(pid: number): void {
    if (pid > 1) {
        pids.add(pid);
    }
}

export function unprotect_terminal(pid: number): void {
    pids.delete(pid);
}

export function terminal_protected_pids(): number[] {
    return [...pids];
}

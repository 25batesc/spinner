// The host the running daemon bound, so `close` can end shells without the actions
// module owning the sockets. Absent in a process that did not start the daemon.
import type { TerminalHost } from "./host.js";

let current: TerminalHost | null = null;

export function bind_terminals(host: TerminalHost | null): void {
    current = host;
}

export function bound_terminals(): TerminalHost | null {
    return current;
}

/** Ends every shell of the session, through the host. A no-op when no host runs. */
export async function end_terminals_of(dir: string): Promise<void> {
    await current?.end_session(dir);
}

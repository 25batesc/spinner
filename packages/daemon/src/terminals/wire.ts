// What the daemon and the terminal host say to each other. The daemon is the host's
// only client. A request carries a number `n` and gets one `reply` with that number;
// `input`, `resize` and `detach` get none. docs/DAEMON_API.md has the table.
import type { FrameHeader } from "./frames.js";

/**
 * Raised only when a frame changes shape. The envelope, `hello` and `shutdown` are the
 * same in every version, so a daemon can greet and end a host it cannot otherwise use.
 */
export const HOST_PROTOCOL = 1;

/** One shell as the host holds it. The daemon mirrors the list and serves it. */
export interface HostTerminal {
    id: string;
    /** The session directory the shell belongs to. */
    dir: string;
    /** The dock panel that shows it: `terminal`, `terminal-2`, … */
    slot: string;
    where: string;
    title: string;
    cwd: string;
    created: string;
    cols: number;
    rows: number;
    state: "running" | "exited";
    exit_code?: number;
    pid: number;
}

export interface NewTerminal {
    id: string;
    dir: string;
    slot: string;
    where: string;
    title: string;
    cwd: string;
    cols: number;
    rows: number;
}

export type HostRequest =
    | { t: "hello"; n: number; protocol: number; build: string }
    | { t: "list"; n: number }
    | {
        t: "create";
        n: number;
        terminal: NewTerminal;
        shell: string;
        args: string[];
        env: Record<string, string>;
    }
    | { t: "attach"; n: number; id: string }
    | { t: "detach"; id: string }
    | { t: "input"; id: string }
    | { t: "resize"; id: string; cols: number; rows: number }
    | { t: "slot"; n: number; id: string; slot: string }
    | { t: "end"; n: number; id?: string; dir?: string }
    | { t: "shutdown"; n: number }
    | { t: "ping"; n: number };

/** Why the host refused: the daemon turns the code into an HTTP status. */
export type HostRefusal = "limit" | "pty" | "spawn" | "missing" | "protocol" | "request";

export interface HostReply {
    t: "reply";
    n: number;
    ok: boolean;
    code?: HostRefusal;
    error?: string;
    /** `hello`. */
    protocol?: number;
    build?: string;
    pid?: number;
    /** `hello`: how many terminals the host holds, so a daemon of another protocol can say. */
    count?: number;
    /** `list`. */
    terminals?: HostTerminal[];
    /** `create` and `slot`. */
    terminal?: HostTerminal;
    /** `attach`: the body is the scrollback tail. */
    state?: "running" | "exited";
    exit_code?: number;
    /** `end` and `shutdown`. */
    ended?: number;
}

export type HostEvent =
    | { t: "output"; id: string }
    | { t: "exit"; id: string; code: number }
    | { t: "forget"; id: string }
    | { t: "bye"; reason: "replaced" | "shutdown" };

export type HostMessage = HostReply | HostEvent;

type Hello = Extract<HostRequest, { t: "hello" }>;

/** The one frame read before the protocols are known to match, so each field is checked. */
export function is_hello(header: FrameHeader): header is Hello {
    return header.t === "hello"
        && "n" in header && typeof header.n === "number"
        && "protocol" in header && typeof header.protocol === "number";
}

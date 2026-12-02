// The daemon's connection to the terminal host. A request gets its reply by number, in
// the order the host wrote the frames: a reply's callback runs before any event that
// follows it on the wire, which is what keeps a replay and live output from overlapping.
import { connect, type Socket } from "node:net";
import { HOST_PENDING_MAX, HOST_REPLY_WAIT_MS } from "./bounds.js";
import { encode_frame, FrameDecoder } from "./frames.js";
import {
    type HostEvent,
    type HostMessage,
    type HostReply,
    type HostRequest,
} from "./wire.js";

type WithoutNumber<Request> = Request extends { n: number } ? Omit<Request, "n"> : never;
/** A request as the caller writes it; the link adds the number. */
export type Ask = WithoutNumber<HostRequest>;
type Unnumbered = Exclude<HostRequest, { n: number }>;

export type OnReply = (reply: HostReply, body: Buffer) => void;

export interface LinkHandlers {
    on_event(event: HostEvent, body: Buffer): void;
    /** Called once, after every unanswered request was failed. */
    on_closed(link: HostLink): void;
}

interface Pending {
    on_reply: OnReply;
    timer: ReturnType<typeof setTimeout>;
}

const NO_BODY = Buffer.alloc(0);

function failed(n: number, error: string): HostReply {
    return { t: "reply", n, ok: false, code: "request", error };
}

export class HostLink {
    private readonly pending = new Map<number, Pending>();
    private readonly decoder = new FrameDecoder();
    private readonly socket: Socket;
    private readonly handlers: LinkHandlers;
    private next = 1;
    private open = true;

    private constructor(socket: Socket, handlers: LinkHandlers) {
        this.socket = socket;
        this.handlers = handlers;
        socket.on("data", (chunk: Buffer) => this.on_data(chunk));
        socket.on("error", () => undefined);
        socket.on("close", () => this.on_close());
    }

    /** Null when nothing listens on the path (the host is gone, or not listening yet). */
    static connect(path: string, handlers: LinkHandlers): Promise<HostLink | null> {
        return new Promise((resolve) => {
            const socket = connect(path);
            socket.once("connect", () => {
                socket.removeAllListeners("error");
                resolve(new HostLink(socket, handlers));
            });
            socket.once("error", () => resolve(null));
        });
    }

    /** Sends a request. `on_reply` runs exactly once: with the reply, or with a failure. */
    call(ask: Ask, body: Buffer, on_reply: OnReply): void {
        const n = this.next;
        this.next += 1;
        if (!this.open || this.pending.size >= HOST_PENDING_MAX) {
            on_reply(failed(n, "The terminal host is not connected."), NO_BODY);
            return;
        }
        const timer = setTimeout(() => {
            // A host that does not answer is treated as gone; every waiter fails with it.
            this.socket.destroy();
        }, HOST_REPLY_WAIT_MS);
        this.pending.set(n, { on_reply, timer });
        this.socket.write(encode_frame({ ...ask, n }, body));
    }

    request(ask: Ask, body: Buffer = NO_BODY): Promise<{ reply: HostReply; body: Buffer }> {
        return new Promise((resolve) => {
            this.call(ask, body, (reply, reply_body) => resolve({ reply, body: reply_body }));
        });
    }

    /** `input`, `resize` and `detach`: the host does not answer them. */
    tell(header: Unnumbered, body: Buffer = NO_BODY): void {
        if (this.open) {
            this.socket.write(encode_frame(header, body));
        }
    }

    close(): void {
        this.socket.destroy();
    }

    private on_data(chunk: Buffer): void {
        const decoded = this.decoder.push(chunk);
        if (!decoded.ok) {
            this.socket.destroy();
            return;
        }
        for (const frame of decoded.frames) {
            // SAFETY: the host's `hello` reply names its protocol. With the same protocol
            // the headers have this version's shapes; a host of another protocol is sent
            // only `hello` and `shutdown`, whose replies are the same in every version.
            const message = frame.header as HostMessage;
            if (message.t !== "reply") {
                this.handlers.on_event(message, frame.body);
                continue;
            }
            const waiting = this.pending.get(message.n);
            if (waiting !== undefined) {
                this.pending.delete(message.n);
                clearTimeout(waiting.timer);
                waiting.on_reply(message, frame.body);
            }
        }
    }

    private on_close(): void {
        if (!this.open) {
            return;
        }
        this.open = false;
        const waiting = [...this.pending.entries()];
        this.pending.clear();
        for (const [n, entry] of waiting) {
            clearTimeout(entry.timer);
            entry.on_reply(failed(n, "The terminal host went away."), NO_BODY);
        }
        this.handlers.on_closed(this);
    }
}

// The daemon's own small DevTools-protocol client, for the one browser it starts
// (`browser.ts`). It speaks over the browser's debugging pipe, not a TCP port: an open port
// on loopback would let any local process drive a browser that will hold sign-in cookies.
// On the pipe a message is one JSON text ended by a NUL byte, in both directions. Commands
// are answered by `id`; events of a page arrive under the `sessionId` of its attachment
// ("flat" sessions). Only the commands and events the screenshot needs are typed here.
import type { Readable, Writable } from "node:stream";

/** Commands that wait for an answer at one time; a screenshot has a handful per page. */
const PENDING_MAX = 256;
/**
 * One message from the browser is at most this large: the largest picture as base64 with
 * room to spare. A longer one closes the connection, so a browser gone wrong cannot grow
 * the daemon.
 */
export const CDP_MESSAGE_BYTES_MAX = 128 * 1024 * 1024;

/** A value of the page as `Runtime` describes it. */
export interface RemoteObject {
    type: string;
    value?: string | number | boolean | null;
    description?: string;
}

/** A command without parameters, an answer or an event without fields. */
type Empty = Record<string, never>;

interface Clip {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
}

/** The commands this client sends: the parameters and the answer of each. */
export interface CdpCommands {
    "Target.createBrowserContext": {
        params: { disposeOnDetach: boolean };
        result: { browserContextId: string };
    };
    "Target.disposeBrowserContext": { params: { browserContextId: string }; result: Empty };
    "Target.createTarget": {
        params: { url: string; browserContextId: string };
        result: { targetId: string };
    };
    "Target.attachToTarget": {
        params: { targetId: string; flatten: true };
        result: { sessionId: string };
    };
    "Browser.setDownloadBehavior": {
        params: { behavior: "deny"; browserContextId: string };
        result: Empty;
    };
    "Browser.close": { params: Empty; result: Empty };
    "Page.enable": { params: Empty; result: Empty };
    "Runtime.enable": { params: Empty; result: Empty };
    "Log.enable": { params: Empty; result: Empty };
    "Emulation.setDeviceMetricsOverride": {
        params: { width: number; height: number; deviceScaleFactor: number; mobile: boolean };
        result: Empty;
    };
    "Emulation.setEmulatedMedia": {
        params: { features: { name: string; value: string }[] };
        result: Empty;
    };
    "Page.navigate": { params: { url: string }; result: { errorText?: string } };
    "Page.handleJavaScriptDialog": { params: { accept: boolean }; result: Empty };
    "Runtime.evaluate": {
        params: { expression: string; returnByValue: true; awaitPromise: boolean };
        result: { result: RemoteObject; exceptionDetails?: { text: string } };
    };
    "Page.captureScreenshot": {
        params: { format: "png"; captureBeyondViewport: boolean; clip?: Clip };
        result: { data: string };
    };
}

/** The events this client hands on, with the fields the screenshot reads. */
export interface CdpEvents {
    "Page.loadEventFired": Empty;
    "Page.javascriptDialogOpening": Empty;
    "Runtime.consoleAPICalled": { type: string; args: RemoteObject[] };
    "Runtime.exceptionThrown": {
        exceptionDetails: { text: string; exception?: RemoteObject };
    };
    "Log.entryAdded": { entry: { level: string; text: string; url?: string } };
    "Inspector.targetCrashed": Empty;
}

type CdpEventName = keyof CdpEvents;
type AnyResult = CdpCommands[keyof CdpCommands]["result"];
type AnyParams = CdpEvents[CdpEventName];
type AnyHandler = (params: AnyParams) => void;

/** A message as the browser writes it: an answer to `id`, or an event. */
interface Incoming {
    id?: number;
    result?: AnyResult;
    error?: { message: string };
    method?: string;
    params?: AnyParams;
    sessionId?: string;
}

interface Waiting {
    method: string;
    /** The page the command went to; absent for a command to the browser. */
    session: string | undefined;
    resolve: (result: AnyResult) => void;
    reject: (error: Error) => void;
}

/** The connection ended, or the browser refused a command. `message` says which. */
export class CdpError extends Error {}

export class CdpConnection {
    private next_id = 0;
    private ended: string | null = null;
    private readonly waiting = new Map<number, Waiting>();
    /** By `sessionId`, then by event name. */
    private readonly handlers = new Map<string, Map<string, AnyHandler>>();
    private chunks: Buffer[] = [];
    private buffered = 0;

    constructor(
        private readonly output: Writable,
        input: Readable,
    ) {
        input.on("data", (chunk: Buffer) => this.read(chunk));
        input.on("close", () => this.close("the browser closed its debugging pipe"));
        input.on("error", (error) => this.close(`the debugging pipe failed: ${error.message}`));
        // A write after the browser died must not take the daemon down with EPIPE.
        output.on("error", (error) => this.close(`the debugging pipe failed: ${error.message}`));
    }

    get closed(): boolean {
        return this.ended !== null;
    }

    /** Sends one command, to the browser or to the page attached as `session`. */
    send<M extends keyof CdpCommands>(
        method: M,
        params: CdpCommands[M]["params"],
        session?: string,
    ): Promise<CdpCommands[M]["result"]> {
        if (this.ended !== null) {
            return Promise.reject(new CdpError(this.ended));
        }
        if (this.waiting.size >= PENDING_MAX) {
            return Promise.reject(new CdpError("the browser stopped answering commands"));
        }
        this.next_id += 1;
        const id = this.next_id;
        const message = session === undefined
            ? { id, method, params }
            : { id, method, params, sessionId: session };
        return new Promise((resolve, reject) => {
            // SAFETY: the browser answers `method` with the result the protocol names for it.
            const settle = resolve as (result: AnyResult) => void;
            this.waiting.set(id, { method, session, resolve: settle, reject });
            this.output.write(`${JSON.stringify(message)}\0`);
        });
    }

    /** Hands the events `name` of the page `session` to `handler` until `forget(session)`. */
    on<E extends CdpEventName>(
        session: string,
        name: E,
        handler: (params: CdpEvents[E]) => void,
    ): void {
        const of_session = this.handlers.get(session) ?? new Map<string, AnyHandler>();
        // SAFETY: an event `name` carries the params the protocol names for it.
        of_session.set(name, handler as AnyHandler);
        this.handlers.set(session, of_session);
    }

    /**
     * Ends the page `session` for this client: no more events, and every command that still
     * waits on it is refused, since a closed page answers none.
     */
    forget(session: string): void {
        this.handlers.delete(session);
        for (const [id, waiting] of this.waiting) {
            if (waiting.session === session) {
                this.waiting.delete(id);
                waiting.reject(new CdpError(`${waiting.method}: the page was closed`));
            }
        }
    }

    /** Ends the connection: every command that waits is refused with `reason`. */
    close(reason: string): void {
        if (this.ended !== null) {
            return;
        }
        this.ended = reason;
        for (const waiting of this.waiting.values()) {
            waiting.reject(new CdpError(reason));
        }
        this.waiting.clear();
        this.handlers.clear();
        this.chunks = [];
        this.buffered = 0;
    }

    private read(chunk: Buffer): void {
        let rest = chunk;
        let end = rest.indexOf(0);
        while (end !== -1 && this.ended === null) {
            this.chunks.push(rest.subarray(0, end));
            const text = Buffer.concat(this.chunks).toString("utf8");
            this.chunks = [];
            this.buffered = 0;
            this.dispatch(text);
            rest = rest.subarray(end + 1);
            end = rest.indexOf(0);
        }
        if (this.ended !== null || rest.length === 0) {
            return;
        }
        this.chunks.push(rest);
        this.buffered += rest.length;
        if (this.buffered > CDP_MESSAGE_BYTES_MAX) {
            this.close("the browser wrote a message past the size bound");
        }
    }

    private dispatch(text: string): void {
        let message: Incoming;
        try {
            // SAFETY: the browser this daemon started writes DevTools-protocol messages.
            message = JSON.parse(text) as Incoming;
        } catch {
            this.close("the browser wrote a message that is not JSON");
            return;
        }
        if (message.id !== undefined) {
            const waiting = this.waiting.get(message.id);
            this.waiting.delete(message.id);
            if (message.error !== undefined) {
                waiting?.reject(new CdpError(`${waiting.method}: ${message.error.message}`));
            } else {
                waiting?.resolve(message.result ?? {});
            }
            return;
        }
        if (message.method !== undefined && message.sessionId !== undefined) {
            this.handlers.get(message.sessionId)?.get(message.method)?.(message.params ?? {});
        }
    }
}

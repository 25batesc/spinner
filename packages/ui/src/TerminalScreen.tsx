// One xterm for one shell. Loaded only when the Terminal panel is shown, so the
// first paint of the app does not pay for it. A hidden tab keeps this mounted.
import { useEffect, useRef } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { DOCK_LAYOUT_EVENT } from "./dock-drag.ts";
import {
    keyDecision,
    reconnectDelay,
    resizeToSend,
    TYPED_WAIT_MS,
    type CellSize,
    type ScreenStatus,
} from "./terminal.ts";

declare global {
    interface Window {
        __spinnerTerms?: Record<string, Terminal>;
    }
}

export interface TerminalScreenProps {
    url: string;
    shown: boolean;
    onTitle: (title: string) => void;
    onStatus: (status: ScreenStatus, code?: number) => void;
    /** Asked once the shell is attached: what to type into it, given once. */
    typed: () => string | null;
}

const ANSI = [
    "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
    "brightBlack", "brightRed", "brightGreen", "brightYellow",
    "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

export function TerminalScreen(props: TerminalScreenProps) {
    const host = useRef<HTMLDivElement>(null);
    const onTitle = useRef(props.onTitle);
    const onStatus = useRef(props.onStatus);
    const typed = useRef(props.typed);
    onTitle.current = props.onTitle;
    onStatus.current = props.onStatus;
    typed.current = props.typed;
    useEffect(() => {
        const element = host.current;
        if (element === null) {
            return;
        }
        const term = new Terminal({
            fontFamily: token("--font-mono"),
            fontSize: 12,
            cursorBlink: false,
            theme: themeFromTokens(),
            scrollback: 2000,
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(element);
        if (import.meta.env.DEV) {
            window.__spinnerTerms = { ...window.__spinnerTerms, [props.url]: term };
        }
        const link = new ShellLink(term, fit, element, props.url, {
            onTitle: (title) => onTitle.current(title),
            onStatus: (status, code) => onStatus.current(status, code),
            typed: () => typed.current(),
        });
        return () => {
            link.dispose();
            if (import.meta.env.DEV && window.__spinnerTerms !== undefined) {
                delete window.__spinnerTerms[props.url];
            }
        };
    }, [props.url]);
    useEffect(() => {
        host.current?.dispatchEvent(new Event("spinner-term-shown"));
    }, [props.shown]);
    return <div ref={host} className="term-host" data-term-url={props.url} />;
}

class ShellLink {
    private socket: WebSocket | null = null;
    private attempt = 0;
    private timer: number | null = null;
    private disposed = false;
    private exited = false;
    private replayed = false;
    /** The shell has written on this connection. */
    private wrote = false;
    /** Set while an attached screen waits for the shell's first output (`TYPED_WAIT_MS`). */
    private typeTimer: number | null = null;
    private sent: CellSize | null = null;
    private frame = 0;
    private readonly onTitle: (title: string) => void;
    private readonly onStatus: TerminalScreenProps["onStatus"];
    private readonly typed: TerminalScreenProps["typed"];

    constructor(
        private readonly term: Terminal,
        private readonly fit: FitAddon,
        private readonly element: HTMLDivElement,
        url: string,
        hooks: {
            onTitle: (title: string) => void;
            onStatus: TerminalScreenProps["onStatus"];
            typed: TerminalScreenProps["typed"];
        },
    ) {
        this.onTitle = hooks.onTitle;
        this.onStatus = hooks.onStatus;
        this.typed = hooks.typed;
        term.onTitleChange((title) => this.onTitle(title));
        term.onData((data) => this.sendInput(data));
        term.attachCustomKeyEventHandler((event) => this.onKey(event));
        element.addEventListener("spinner-term-shown", this.schedule);
        window.addEventListener(DOCK_LAYOUT_EVENT, this.schedule);
        this.observer = new ResizeObserver(this.schedule);
        this.observer.observe(element);
        this.themeObserver = new MutationObserver(() => {
            term.options.theme = themeFromTokens();
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["style", "data-theme", "data-scheme"],
        });
        this.connect(url);
        this.schedule();
    }

    private readonly observer: ResizeObserver;
    private readonly themeObserver: MutationObserver;

    dispose(): void {
        this.disposed = true;
        if (this.timer !== null) {
            window.clearTimeout(this.timer);
        }
        this.dropTypeTimer();
        this.observer.disconnect();
        this.themeObserver.disconnect();
        this.element.removeEventListener("spinner-term-shown", this.schedule);
        window.removeEventListener(DOCK_LAYOUT_EVENT, this.schedule);
        this.socket?.close();
        this.term.dispose();
    }

    private connect(url: string): void {
        const socket = new WebSocket(url);
        socket.binaryType = "arraybuffer";
        this.socket = socket;
        socket.addEventListener("open", () => {
            if (this.replayed) {
                // The daemon replays the scrollback on every connection. Without a reset
                // a reconnect would print what is already on screen a second time.
                this.term.reset();
            }
            this.replayed = true;
            this.wrote = false;
            this.attempt = 0;
            this.onStatus("live");
            this.sent = null;
            this.schedule();
        });
        socket.addEventListener("message", (event) => this.onMessage(event));
        socket.addEventListener("close", (event) => this.onClose(url, event.reason));
    }

    private onMessage(event: MessageEvent): void {
        if (typeof event.data === "string") {
            this.onControl(event.data);
            return;
        }
        const bytes = event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : new Uint8Array();
        this.term.write(bytes);
        this.wrote = true;
        if (this.typeTimer !== null) {
            this.typeWaiting();
        }
    }

    private onControl(text: string): void {
        let value: unknown;
        try {
            value = JSON.parse(text);
        } catch {
            return;
        }
        if (typeof value !== "object" || value === null) {
            return;
        }
        const record = value as { type?: unknown; code?: unknown };
        if (record.type === "replay_done") {
            if (this.wrote) {
                this.typeWaiting();
            } else {
                this.typeTimer = window.setTimeout(() => this.typeWaiting(), TYPED_WAIT_MS);
            }
        }
        if (record.type === "exit" && typeof record.code === "number") {
            this.exited = true;
            this.term.write(`\r\n[exited ${record.code}]`);
            this.onStatus("exited", record.code);
        }
    }

    private onClose(url: string, reason: string): void {
        this.dropTypeTimer();
        if (this.disposed || this.exited) {
            return;
        }
        if (reason.includes("no such terminal") || reason.includes("terminal closed")) {
            this.onStatus("ended");
            return;
        }
        this.attempt += 1;
        const delay = reconnectDelay(this.attempt);
        if (delay === null) {
            this.onStatus("disconnected");
            return;
        }
        this.onStatus("reconnecting");
        this.timer = window.setTimeout(() => {
            if (!this.disposed) {
                this.connect(url);
            }
        }, delay);
    }

    /**
     * Types what the terminal was started for (`Run` beside a command of the chat), with the
     * keyboard in it for what the command asks. The daemon's `replay_done` says this socket
     * is attached to the shell, and the shell's first output that its prompt is drawn or on
     * its way; a shell that stays silent is typed ahead after `TYPED_WAIT_MS`. The input is
     * asked for at the moment it is sent and on an open socket only: it is given once, and a
     * socket that is gone would lose it. The shell is told its size first, so the command
     * does not draw for 80 columns.
     */
    private typeWaiting(): void {
        this.dropTypeTimer();
        if (this.socket?.readyState !== WebSocket.OPEN) {
            return;
        }
        const input = this.typed();
        if (input === null) {
            return;
        }
        this.applyFit();
        this.sendInput(input);
        this.term.focus();
    }

    private dropTypeTimer(): void {
        if (this.typeTimer !== null) {
            window.clearTimeout(this.typeTimer);
            this.typeTimer = null;
        }
    }

    private sendInput(data: string): void {
        const socket = this.socket;
        if (socket === null || socket.readyState !== WebSocket.OPEN) {
            return;
        }
        socket.send(new TextEncoder().encode(data));
    }

    private onKey(event: KeyboardEvent): boolean {
        const decision = keyDecision({
            key: event.key,
            meta: event.metaKey,
            ctrl: event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
            selection: this.term.hasSelection(),
        });
        if (decision === "copy" && this.term.hasSelection()) {
            void navigator.clipboard.writeText(this.term.getSelection());
        }
        return decision === "terminal";
    }

    private readonly schedule = (): void => {
        if (this.frame !== 0) {
            return;
        }
        this.frame = window.requestAnimationFrame(() => {
            this.frame = 0;
            this.applyFit();
        });
    };

    private applyFit(): void {
        const width = this.element.clientWidth;
        const height = this.element.clientHeight;
        if (width < 1 || height < 1) {
            return;
        }
        this.fit.fit();
        const next = { cols: this.term.cols, rows: this.term.rows };
        const send = resizeToSend(this.sent, next, width, height);
        if (send === null || this.socket?.readyState !== WebSocket.OPEN) {
            return;
        }
        this.sent = send;
        this.socket.send(JSON.stringify({ type: "resize", cols: send.cols, rows: send.rows }));
    }
}

function token(name: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function themeFromTokens(): NonNullable<Terminal["options"]["theme"]> {
    const theme: NonNullable<Terminal["options"]["theme"]> = {
        background: token("--bg-pane"),
        foreground: token("--text"),
        cursor: token("--text"),
        selectionBackground: token("--accent-select"),
    };
    ANSI.forEach((name, index) => {
        theme[name] = token(`--ansi-${index}`);
    });
    return theme;
}

// One shell, several sockets. Output is binary, as the pty gave it. Input is binary.
// Resize is a text frame. A slow reader is dropped so it cannot stall the pty.
import type { WebSocket } from "ws";
import {
    CONTROL_FRAME_BYTES_MAX,
    INPUT_FRAME_BYTES_MAX,
    SOCKET_LAG_BYTES_MAX,
    SOCKETS_PER_TERMINAL_MAX,
} from "./bounds.js";
import { clamp_size } from "./bounds.js";

export interface SocketSink {
    write(data: Buffer): void;
    resize(cols: number, rows: number): void;
    closed(): void;
}

export const CLOSE_FULL = "too many windows on this terminal";
/** The page shows `Disconnected. Reconnecting…` on this close and tries again. */
export const CLOSE_HOST_AWAY = "terminal host disconnected";
const CLOSE_BEHIND = "too far behind";
const CLOSE_LARGE = "input frame is too large";

/** True when one more window may watch the shell. */
export function has_room(peers: ReadonlySet<WebSocket>): boolean {
    return peers.size < SOCKETS_PER_TERMINAL_MAX;
}

/** Input and resize are taken from the first frame on; the replay follows when it arrives. */
export function listen_socket(socket: WebSocket, sink: SocketSink): void {
    socket.on("message", (data, is_binary) => on_message(socket, sink, data, is_binary));
    socket.on("close", () => sink.closed());
    socket.on("error", () => sink.closed());
}

/** The scrollback, the mark that ends it, and the exit when the shell has already ended. */
export function send_replay(socket: WebSocket, tail: Buffer, exit_code: number | null): void {
    if (socket.readyState !== socket.OPEN) {
        return;
    }
    if (tail.length > 0) {
        send_output(socket, tail);
    }
    socket.send(JSON.stringify({ type: "replay_done" }));
    if (exit_code !== null) {
        socket.send(JSON.stringify({ type: "exit", code: exit_code }));
    }
}

export function broadcast(peers: ReadonlySet<WebSocket>, bytes: Buffer): void {
    for (const socket of peers) {
        send_output(socket, bytes);
    }
}

export function send_exit(peers: ReadonlySet<WebSocket>, code: number): void {
    const text = JSON.stringify({ type: "exit", code });
    for (const socket of peers) {
        if (socket.readyState === socket.OPEN) {
            socket.send(text);
        }
    }
}

function send_output(socket: WebSocket, bytes: Buffer): void {
    if (socket.readyState !== socket.OPEN) {
        return;
    }
    if (socket.bufferedAmount > SOCKET_LAG_BYTES_MAX) {
        socket.close(1008, CLOSE_BEHIND);
        return;
    }
    socket.send(bytes, { binary: true });
}

function on_message(
    socket: WebSocket,
    sink: SocketSink,
    data: unknown,
    is_binary: boolean,
): void {
    const bytes = to_buffer(data);
    if (is_binary) {
        if (bytes.length > INPUT_FRAME_BYTES_MAX) {
            socket.close(1009, CLOSE_LARGE);
            return;
        }
        sink.write(bytes);
        return;
    }
    if (bytes.length > CONTROL_FRAME_BYTES_MAX) {
        socket.close(1009, CLOSE_LARGE);
        return;
    }
    const resize = parse_resize(bytes.toString("utf8"));
    if (resize !== null) {
        sink.resize(resize.cols, resize.rows);
    }
}

function parse_resize(text: string): { cols: number; rows: number } | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const record = value as { type?: unknown; cols?: unknown; rows?: unknown };
    if (record.type !== "resize") {
        return null;
    }
    if (!Number.isInteger(record.cols) || !Number.isInteger(record.rows)) {
        return null;
    }
    return clamp_size(record.cols as number, record.rows as number);
}

function to_buffer(data: unknown): Buffer {
    if (Buffer.isBuffer(data)) {
        return data;
    }
    if (Array.isArray(data)) {
        return Buffer.concat(data.filter((part) => Buffer.isBuffer(part)));
    }
    if (data instanceof ArrayBuffer) {
        return Buffer.from(data);
    }
    return Buffer.from(String(data));
}

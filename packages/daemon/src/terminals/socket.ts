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
    write(data: string): void;
    resize(cols: number, rows: number): void;
    replay(): Buffer;
    exited(): { code: number } | null;
}

const CLOSE_BEHIND = "too far behind";
const CLOSE_LARGE = "input frame is too large";
const CLOSE_FULL = "too many windows on this terminal";

export function attach_socket(socket: WebSocket, sink: SocketSink, peers: Set<WebSocket>): void {
    if (peers.size >= SOCKETS_PER_TERMINAL_MAX) {
        socket.close(1008, CLOSE_FULL);
        return;
    }
    peers.add(socket);
    const tail = sink.replay();
    if (tail.length > 0) {
        send_output(socket, tail);
    }
    socket.send(JSON.stringify({ type: "replay_done" }));
    const ended = sink.exited();
    if (ended !== null) {
        socket.send(JSON.stringify({ type: "exit", code: ended.code }));
    }
    socket.on("message", (data, is_binary) => on_message(socket, sink, data, is_binary));
    socket.on("close", () => peers.delete(socket));
    socket.on("error", () => peers.delete(socket));
}

export function broadcast(peers: Set<WebSocket>, bytes: Buffer): void {
    for (const socket of peers) {
        send_output(socket, bytes);
    }
}

export function send_exit(peers: Set<WebSocket>, code: number): void {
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
        sink.write(bytes.toString("utf8"));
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

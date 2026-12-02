// The framing between the daemon and the terminal host: two 32-bit lengths, a JSON
// header, then an optional binary body. This envelope and the `hello` and `shutdown`
// frames never change, so a daemon can always greet and end a host of another protocol.
import { FRAME_BYTES_MAX } from "./bounds.js";

const PREFIX_BYTES = 8;

/** Every header names its type. The other fields depend on the type and the protocol. */
export interface FrameHeader {
    t: string;
}

export interface Frame {
    header: FrameHeader;
    body: Buffer;
}

function is_header(value: unknown): value is FrameHeader {
    return typeof value === "object" && value !== null && "t" in value
        && typeof value.t === "string";
}

const EMPTY = Buffer.alloc(0);

export function encode_frame(header: object, body: Buffer = EMPTY): Buffer {
    const text = Buffer.from(JSON.stringify(header), "utf8");
    if (text.length + body.length > FRAME_BYTES_MAX) {
        throw new Error(`a frame of ${text.length + body.length} bytes is over the limit`);
    }
    const prefix = Buffer.alloc(PREFIX_BYTES);
    prefix.writeUInt32BE(text.length, 0);
    prefix.writeUInt32BE(body.length, 4);
    return Buffer.concat([prefix, text, body]);
}

export type DecodeResult =
    | { ok: true; frames: Frame[] }
    | { ok: false; error: string };

/**
 * Takes the bytes of a stream as they arrive and gives whole frames. It holds at most one
 * frame's bytes: a prefix that announces more than `FRAME_BYTES_MAX` is an error before
 * anything of that frame is kept, and the caller closes the connection.
 */
export class FrameDecoder {
    private pending: Buffer = EMPTY;

    push(chunk: Buffer): DecodeResult {
        this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
        const frames: Frame[] = [];
        while (this.pending.length >= PREFIX_BYTES) {
            const header_bytes = this.pending.readUInt32BE(0);
            const body_bytes = this.pending.readUInt32BE(4);
            const total = header_bytes + body_bytes;
            if (header_bytes === 0 || total > FRAME_BYTES_MAX) {
                this.pending = EMPTY;
                return { ok: false, error: `a frame of ${total} bytes is over the limit` };
            }
            if (this.pending.length < PREFIX_BYTES + total) {
                break;
            }
            const header_end = PREFIX_BYTES + header_bytes;
            const header = parse_header(this.pending.subarray(PREFIX_BYTES, header_end));
            if (header === null) {
                this.pending = EMPTY;
                return { ok: false, error: "a frame header is not a JSON object with a type" };
            }
            // A copy, so one small body does not keep the whole chunk it arrived in alive.
            const body = Buffer.from(this.pending.subarray(header_end, header_end + body_bytes));
            frames.push({ header, body });
            this.pending = this.pending.subarray(header_end + body_bytes);
        }
        return { ok: true, frames };
    }
}

function parse_header(bytes: Buffer): FrameHeader | null {
    try {
        const value: unknown = JSON.parse(bytes.toString("utf8"));
        return is_header(value) ? value : null;
    } catch {
        return null;
    }
}

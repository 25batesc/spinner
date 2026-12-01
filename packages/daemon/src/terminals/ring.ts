// A byte ring for one shell's scrollback. A client that attaches later gets the tail,
// not the whole history, so memory stays at `SCROLLBACK_BYTES` per terminal.
import { SCROLLBACK_BYTES, SCROLLBACK_CHUNKS_MAX } from "./bounds.js";

export class ByteRing {
    private chunks: Buffer[] = [];
    private bytes = 0;

    push(chunk: Buffer): void {
        if (chunk.length === 0) {
            return;
        }
        const kept = chunk.length > SCROLLBACK_BYTES
            ? chunk.subarray(chunk.length - SCROLLBACK_BYTES)
            : chunk;
        this.chunks.push(kept);
        this.bytes += kept.length;
        this.drop_head();
        this.coalesce();
    }

    tail(): Buffer {
        return Buffer.concat(this.chunks);
    }

    private drop_head(): void {
        while (this.bytes > SCROLLBACK_BYTES && this.chunks.length > 0) {
            const first = this.chunks[0];
            if (first === undefined) {
                break;
            }
            const extra = this.bytes - SCROLLBACK_BYTES;
            if (first.length <= extra) {
                this.chunks.shift();
                this.bytes -= first.length;
            } else {
                this.chunks[0] = first.subarray(extra);
                this.bytes -= extra;
            }
        }
    }

    /** Tiny writes would otherwise leave thousands of buffers for one screen. */
    private coalesce(): void {
        if (this.chunks.length <= SCROLLBACK_CHUNKS_MAX) {
            return;
        }
        const merged = Buffer.concat(this.chunks);
        this.chunks = [merged];
        this.bytes = merged.length;
    }
}

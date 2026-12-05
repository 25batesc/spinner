// Goal: a record of pi that is larger than the bound is skipped, the daemon is told once,
// and the records after it are read as usual. An `agent_end` record holds every message of
// its run, with each picture a tool answered, so its size is the run's and not a programmer
// error: it must not end the daemon. Method: a pass-through stream fed in pieces, as a
// child's stdout arrives.
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { LINE_BYTES_MAX, read_lines } from "./pi-rpc.js";

function reader() {
    const stream = new PassThrough();
    const lines: string[] = [];
    const skipped: number[] = [];
    read_lines(stream, (line) => lines.push(line), (characters) => skipped.push(characters));
    return { stream, lines, skipped };
}

async function settle(stream: PassThrough): Promise<void> {
    stream.end();
    await new Promise((resolve) => stream.once("end", resolve));
}

describe("reading pi's records", () => {
    it("splits on LF, across pieces, and drops a CR", async () => {
        const { stream, lines, skipped } = reader();
        stream.write('{"a":1}\n{"b"');
        stream.write(':2}\r\n\n{"c":3}');
        await settle(stream);
        expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
        expect(skipped).toEqual([]);
    });

    it("skips a record over the bound that arrives in pieces, and reads on", async () => {
        const { stream, lines, skipped } = reader();
        const piece = "x".repeat(1024 * 1024);
        stream.write('{"before":1}\n');
        const pieces = LINE_BYTES_MAX / piece.length + 2;
        for (let index = 0; index < pieces; index += 1) {
            stream.write(piece);
        }
        stream.write('tail\n{"after":2}\n');
        await settle(stream);
        expect(lines).toEqual(['{"before":1}', '{"after":2}']);
        expect(skipped).toEqual([pieces * piece.length + "tail".length]);
    });

    it("skips a whole record over the bound that arrives at once", async () => {
        const { stream, lines, skipped } = reader();
        stream.write(`${"y".repeat(LINE_BYTES_MAX + 1)}\n{"after":1}\n`);
        await settle(stream);
        expect(lines).toEqual(['{"after":1}']);
        expect(skipped).toEqual([LINE_BYTES_MAX + 1]);
    });

    it("reads a record of exactly the bound", async () => {
        const { stream, lines, skipped } = reader();
        stream.write(`${"z".repeat(LINE_BYTES_MAX)}\n`);
        await settle(stream);
        expect(lines.map((line) => line.length)).toEqual([LINE_BYTES_MAX]);
        expect(skipped).toEqual([]);
    });
});

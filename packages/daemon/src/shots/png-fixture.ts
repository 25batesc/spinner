// PNG bytes for the screenshot tests, with no image library: `png_of` makes a picture of one
// colour for a fake engine to answer, and `read_png` reads the size and the pixels of a
// picture the real browser took (8-bit RGB or RGBA, not interlaced: what Chrome writes).
import assert from "node:assert/strict";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type Rgb = readonly [number, number, number];

function chunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
}

/** A `width` by `height` PNG filled with one colour. */
export function png_of(width: number, height: number, [red, green, blue]: Rgb): Buffer {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
        row.set([red, green, blue], 1 + x * 3);
    }
    const rows = Buffer.concat(Array.from({ length: height }, () => row));
    return Buffer.concat([
        SIGNATURE,
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

export interface Picture {
    width: number;
    height: number;
    /** The colour at a pixel, counted from the top left. */
    pixel(x: number, y: number): Rgb;
}

function paeth(left: number, up: number, corner: number): number {
    const guess = left + up - corner;
    const by_left = Math.abs(guess - left);
    const by_up = Math.abs(guess - up);
    const by_corner = Math.abs(guess - corner);
    if (by_left <= by_up && by_left <= by_corner) {
        return left;
    }
    return by_up <= by_corner ? up : corner;
}

export function read_png(bytes: Buffer): Picture {
    assert.ok(bytes.subarray(0, 8).equals(SIGNATURE), "not a PNG");
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    const colour_type = bytes[25];
    assert.ok(bytes[24] === 8 && (colour_type === 2 || colour_type === 6), "8-bit RGB(A) only");
    assert.ok(bytes[28] === 0, "an interlaced PNG is not read");
    const channels = colour_type === 6 ? 4 : 3;
    const data: Buffer[] = [];
    let at = 8;
    while (at < bytes.length) {
        const length = bytes.readUInt32BE(at);
        if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") {
            data.push(bytes.subarray(at + 8, at + 8 + length));
        }
        at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(data));
    const stride = width * channels;
    const pixels = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * (stride + 1)] ?? 0;
        for (let x = 0; x < stride; x += 1) {
            const left = x >= channels ? (pixels[y * stride + x - channels] ?? 0) : 0;
            const up = y > 0 ? (pixels[(y - 1) * stride + x] ?? 0) : 0;
            const corner =
                x >= channels && y > 0 ? (pixels[(y - 1) * stride + x - channels] ?? 0) : 0;
            const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter];
            assert.ok(predicted !== undefined, `unknown PNG filter ${filter}`);
            pixels[y * stride + x] = ((raw[y * (stride + 1) + 1 + x] ?? 0) + predicted) & 0xff;
        }
    }
    return {
        width,
        height,
        pixel: (x, y) => {
            const start = (y * width + x) * channels;
            return [pixels[start] ?? 0, pixels[start + 1] ?? 0, pixels[start + 2] ?? 0];
        },
    };
}

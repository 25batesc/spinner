// The tray icon, drawn at runtime so the package ships no binary asset: the app mark as a
// silhouette in black with alpha, which macOS tints as a template image. Five clockwise
// hooks on a ring, the small mark in assets/icon-small.svg, simplified so 16 px still
// reads. The daemon state is text next to it, set by `tray.ts`. The PNG encoder is the
// minimum: one IDAT with zlib, filter 0.
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Colour type 6 is RGBA, 8 bits per sample. */
const COLOUR_TYPE_RGBA = 6;
const BIT_DEPTH = 8;

/** Five hooks, matching assets/icon-small.svg. */
const HOOKS = 5;

/** An RGBA silhouette of `size` pixels on a side. `size` is 16 for 1x and 32 for 2x. */
export function tray_icon_png(size: number): Buffer {
    assert.ok(Number.isInteger(size));
    assert.ok(size >= 8);
    assert.ok(size <= 64);
    const rows = Buffer.alloc(size * (1 + size * 4));
    const centre = (size - 1) / 2;
    for (let y = 0; y < size; y += 1) {
        const row_start = y * (1 + size * 4);
        rows[row_start] = 0;
        for (let x = 0; x < size; x += 1) {
            const alpha = blade_alpha(x - centre, y - centre, size);
            const pixel = row_start + 1 + x * 4;
            rows[pixel] = 0;
            rows[pixel + 1] = 0;
            rows[pixel + 2] = 0;
            rows[pixel + 3] = alpha;
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = BIT_DEPTH;
    header[9] = COLOUR_TYPE_RGBA;
    header[10] = 0;
    header[11] = 0;
    header[12] = 0;
    const png = Buffer.concat([
        PNG_SIGNATURE,
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)),
        chunk("IEND", Buffer.alloc(0)),
    ]);
    assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE));
    return png;
}

/** Opaque on the five-hook ring. The hub is a hole. A corner stays clear. */
function blade_alpha(dx: number, dy: number, size: number): number {
    const radius = Math.hypot(dx, dy);
    const hub = size * 0.14;
    const ring = size * 0.3;
    const tip = size * 0.47;
    if (radius <= hub || radius > tip) {
        return 0;
    }
    if (radius <= ring) {
        return 255;
    }
    let angle = Math.atan2(dx, -dy);
    if (angle < 0) {
        angle += Math.PI * 2;
    }
    const sector = (Math.PI * 2) / HOOKS;
    const t = (radius - ring) / (tip - ring);
    const shift = t * sector * 0.42;
    let local = angle - shift;
    local = ((local % sector) + sector) % sector;
    const along = local / sector;
    const half = 0.2 - 0.05 * t;
    const centre = 0.38;
    const from_hook = Math.min(Math.abs(along - centre), 1 - Math.abs(along - centre));
    return from_hook <= half ? 255 : 0;
}

function chunk(type: string, data: Buffer): Buffer {
    assert.equal(type.length, 4);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const type_and_data = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(type_and_data), 0);
    return Buffer.concat([length, type_and_data, crc]);
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
        c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[n] = c >>> 0;
}

export function crc32(data: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

// The tray icon, drawn at runtime so the package ships no binary asset: the app mark as a
// silhouette in black with alpha, which macOS tints as a template image. It is the cutter
// of assets/icon.svg without the plate and in one tone: five teeth, a round hub and a hex
// bolt hole. The numbers below are that drawing's, on its 16-unit grid, so the tray and
// the icon are one drawing; `tray-icon.test.ts` compares the two. The daemon state is text
// next to it, set by `tray.ts`. The PNG encoder is the minimum: one IDAT with zlib, filter 0.
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Colour type 6 is RGBA, 8 bits per sample. */
const COLOUR_TYPE_RGBA = 6;
const BIT_DEPTH = 8;

/** The drawing's grid: 16 units on a side, measured from its centre. */
const GRID = 16;
const TEETH = 5;
const SECTOR = (Math.PI * 2) / TEETH;
/** Every tooth's land lies on this circle. */
const LAND_RADIUS = 7.8;
/** Every gullet lies on this circle, so the hub is round. */
const HUB_RADIUS = 4.9;
/** The bolt hole's corners lie on this circle. Its flats are level at the top and bottom. */
const BOLT_RADIUS = 2.2;
const BOLT_SECTOR = Math.PI / 3;
/** The first tooth's sector starts this far before the top, so no tooth points up. */
const TURN = (-10 * Math.PI) / 180;
/** A tooth in its own sector, clockwise: up its back, along its land, down its face. */
const BACK_FOOT = at(HUB_RADIUS, 0.04);
const LAND_START = at(LAND_RADIUS, 0.4);
const LAND_END = at(LAND_RADIUS, 0.68);
const FACE_FOOT = at(HUB_RADIUS, 0.54);
/** Sample points on a pixel's side. 64 per pixel give the edge its alpha steps. */
const SAMPLES = 8;

interface Point {
    x: number;
    y: number;
}

/** An RGBA silhouette of `size` pixels on a side. `size` is 16 for 1x and 32 for 2x. */
export function tray_icon_png(size: number): Buffer {
    assert.ok(Number.isInteger(size));
    assert.ok(size >= 8);
    assert.ok(size <= 64);
    const rows = Buffer.alloc(size * (1 + size * 4));
    for (let y = 0; y < size; y += 1) {
        const row_start = y * (1 + size * 4);
        rows[row_start] = 0;
        for (let x = 0; x < size; x += 1) {
            const pixel = row_start + 1 + x * 4;
            rows[pixel] = 0;
            rows[pixel + 1] = 0;
            rows[pixel + 2] = 0;
            rows[pixel + 3] = Math.round(255 * coverage(x, y, size));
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

/** The share of the pixel at column `x`, row `y` that the cutter covers. */
function coverage(x: number, y: number, size: number): number {
    const unit = GRID / size;
    let covered = 0;
    for (let row = 0; row < SAMPLES; row += 1) {
        for (let column = 0; column < SAMPLES; column += 1) {
            const sample_x = (x + (column + 0.5) / SAMPLES) * unit - GRID / 2;
            const sample_y = (y + (row + 0.5) / SAMPLES) * unit - GRID / 2;
            covered += on_cutter(sample_x, sample_y) ? 1 : 0;
        }
    }
    return covered / (SAMPLES * SAMPLES);
}

/** True when the grid point (`x`, `y`), measured from the centre, is steel. */
function on_cutter(x: number, y: number): boolean {
    const radius = Math.hypot(x, y);
    if (radius > LAND_RADIUS) {
        return false;
    }
    const angle = Math.atan2(x, -y);
    if (radius <= HUB_RADIUS) {
        const from_flat = turned_into(angle + BOLT_SECTOR / 2, BOLT_SECTOR) - BOLT_SECTOR / 2;
        return radius * Math.cos(from_flat) > BOLT_RADIUS * Math.cos(BOLT_SECTOR / 2);
    }
    // Every tooth is the first one turned by a fifth, so the point is turned back into the
    // first tooth's sector and tested against its back and its face. Its land is the circle.
    const local = turned_into(angle - TURN, SECTOR);
    const point = { x: radius * Math.sin(local), y: -radius * Math.cos(local) };
    return inside_edge(BACK_FOOT, LAND_START, point) && inside_edge(LAND_END, FACE_FOOT, point);
}

/** The point at `radius`, `fraction` of a sector clockwise from the top. */
function at(radius: number, fraction: number): Point {
    const angle = fraction * SECTOR;
    return { x: radius * Math.sin(angle), y: -radius * Math.cos(angle) };
}

/** `angle` brought into `[0, span)`. */
function turned_into(angle: number, span: number): number {
    return ((angle % span) + span) % span;
}

/** True when `point` is on the inner side of the edge that runs clockwise from `from` to `to`. */
function inside_edge(from: Point, to: Point, point: Point): boolean {
    return (to.x - from.x) * (point.y - from.y) - (to.y - from.y) * (point.x - from.x) >= 0;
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

// Goal: the tray icon is a PNG a decoder accepts, and what it shows is the cutter: five equal
// teeth about the centre, an empty bolt hole, empty corners, the same shape at 1x and 2x,
// and the shape of the body in assets/icon.svg, so the tray and the icon stay one drawing.
// Method: decode the bytes (chunks, inflate, filter 0) to the alpha channel as 0..1 and
// measure it. Differences are the mean over all pixels, as a share of full alpha. The
// measured values on 2026-12-04 stand beside each bound.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32, tray_icon_png } from "./tray-icon.js";

interface Alpha {
    size: number;
    values: number[];
}

interface Chunk {
    type: string;
    data: Buffer;
    /** Where the next chunk starts. */
    next: number;
}

/** The chunk that starts at `start`. Its CRC must be the one the encoder's table gives. */
function read_chunk(png: Buffer, start: number): Chunk {
    const length = png.readUInt32BE(start);
    const type_and_data = png.subarray(start + 4, start + 8 + length);
    expect(png.readUInt32BE(start + 8 + length)).toBe(crc32(type_and_data));
    return {
        type: type_and_data.subarray(0, 4).toString("latin1"),
        data: type_and_data.subarray(4),
        next: start + 12 + length,
    };
}

/** The alpha channel of the PNG. Checks on the way that it is the size asked and black. */
function decode(png: Buffer, size: number): Alpha {
    expect(png.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const header = read_chunk(png, 8);
    const image = read_chunk(png, header.next);
    const end = read_chunk(png, image.next);
    expect([header.type, image.type, end.type]).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(end.next).toBe(png.length);
    expect(header.data.readUInt32BE(0)).toBe(size);
    expect(header.data.readUInt32BE(4)).toBe(size);
    const rows = inflateSync(image.data);
    const stride = 1 + size * 4;
    expect(rows.length).toBe(size * stride);
    const values: number[] = [];
    for (let y = 0; y < size; y += 1) {
        expect(rows.readUInt8(y * stride)).toBe(0);
        for (let x = 0; x < size; x += 1) {
            const pixel = y * stride + 1 + x * 4;
            expect(rows.readUIntBE(pixel, 3)).toBe(0);
            values.push(rows.readUInt8(pixel + 3) / 255);
        }
    }
    return { size, values };
}

/** The alpha at pixel (`x`, `y`). Outside the picture it is empty. */
function alpha_at(alpha: Alpha, x: number, y: number): number {
    const inside = x >= 0 && y >= 0 && x < alpha.size && y < alpha.size;
    return inside ? (alpha.values[y * alpha.size + x] ?? 0) : 0;
}

/** The picture turned clockwise by `degrees` about its centre, sampled between pixels. */
function turned(alpha: Alpha, degrees: number): Alpha {
    const centre = (alpha.size - 1) / 2;
    const angle = (degrees * Math.PI) / 180;
    const values: number[] = [];
    for (let y = 0; y < alpha.size; y += 1) {
        for (let x = 0; x < alpha.size; x += 1) {
            const dx = x - centre;
            const dy = y - centre;
            const from_x = centre + dx * Math.cos(angle) + dy * Math.sin(angle);
            const from_y = centre - dx * Math.sin(angle) + dy * Math.cos(angle);
            const left = Math.floor(from_x);
            const top = Math.floor(from_y);
            const right_share = from_x - left;
            const bottom_share = from_y - top;
            values.push(
                alpha_at(alpha, left, top) * (1 - right_share) * (1 - bottom_share)
                    + alpha_at(alpha, left + 1, top) * right_share * (1 - bottom_share)
                    + alpha_at(alpha, left, top + 1) * (1 - right_share) * bottom_share
                    + alpha_at(alpha, left + 1, top + 1) * right_share * bottom_share,
            );
        }
    }
    return { size: alpha.size, values };
}

/** Each pixel the mean of a 2 x 2 block: a 2x picture at 1x. */
function halved(alpha: Alpha): Alpha {
    const size = alpha.size / 2;
    const values: number[] = [];
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            const sum = alpha_at(alpha, 2 * x, 2 * y)
                + alpha_at(alpha, 2 * x + 1, 2 * y)
                + alpha_at(alpha, 2 * x, 2 * y + 1)
                + alpha_at(alpha, 2 * x + 1, 2 * y + 1);
            values.push(sum / 4);
        }
    }
    return { size, values };
}

function mean(values: number[]): number {
    return values.reduce((total, value) => total + value, 0) / values.length;
}

/** Pixel by pixel, how far two pictures of one size are apart. */
function differences(a: Alpha, b: Alpha): number[] {
    expect(a.size).toBe(b.size);
    const apart: number[] = [];
    for (let y = 0; y < a.size; y += 1) {
        for (let x = 0; x < a.size; x += 1) {
            apart.push(Math.abs(alpha_at(a, x, y) - alpha_at(b, x, y)));
        }
    }
    return apart;
}

interface Edge {
    from_x: number;
    from_y: number;
    to_x: number;
    to_y: number;
}

/** The steel fill of the icon's body: `M x yL x y...Z` once for the outline, once for the hole. */
const ICON_BODY = /fill="#e6e8ec" d="([^"]+)"/;

/** The edges of the body of assets/icon.svg, in the drawing's 16 units. */
function icon_body_edges(): Edge[] {
    const svg = readFileSync(new URL("../assets/icon.svg", import.meta.url), "utf8");
    const edges: Edge[] = [];
    for (const ring of (ICON_BODY.exec(svg)?.[1] ?? "").split("Z")) {
        const points = [...ring.matchAll(/([\d.]+) ([\d.]+)/g)].map((pair) => ({
            x: Number(pair[1]),
            y: Number(pair[2]),
        }));
        points.forEach((to, index) => {
            const from = points.at(index - 1) ?? to;
            edges.push({ from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y });
        });
    }
    return edges;
}

/** The even-odd rule: inside the outline and outside the hole. */
function inside_edges(edges: Edge[], x: number, y: number): boolean {
    const crossings = edges.filter((edge) => {
        const spans = edge.from_y > y !== edge.to_y > y;
        const slope = (edge.to_x - edge.from_x) / (edge.to_y - edge.from_y);
        return spans && x < edge.from_x + slope * (y - edge.from_y);
    });
    return crossings.length % 2 === 1;
}

/** The share of each pixel the edges cover at `size` px, from 8 x 8 points per pixel. */
function drawn(edges: Edge[], size: number): Alpha {
    const samples = 8;
    const unit = 16 / size;
    const values: number[] = [];
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            let covered = 0;
            for (let row = 0; row < samples; row += 1) {
                for (let column = 0; column < samples; column += 1) {
                    const at_x = (x + (column + 0.5) / samples) * unit;
                    const at_y = (y + (row + 0.5) / samples) * unit;
                    covered += inside_edges(edges, at_x, at_y) ? 1 : 0;
                }
            }
            values.push(covered / (samples * samples));
        }
    }
    return { size, values };
}

describe("tray_icon_png", () => {
    it.each([16, 32])("writes a PNG of %i px that decodes to that size", (size) => {
        const png = tray_icon_png(size);
        expect(decode(png, size).values).toHaveLength(size * size);
        expect(png.subarray(-8, -4).toString("latin1")).toBe("IEND");
        expect(png.readUInt32BE(png.length - 4)).toBe(0xae426082);
    });

    it.each([16, 32])("has five equal teeth about the centre at %i px", (size) => {
        const alpha = decode(tray_icon_png(size), size);
        // Measured: 0.045 at 16 px and 0.027 at 32 px, which is the pixel grid. The hooks
        // this replaced had hard edges and measured 0.112 at 16 px.
        expect(mean(differences(alpha, turned(alpha, 72)))).toBeLessThan(0.06);
        expect(mean(differences(alpha, turned(alpha, 144)))).toBeLessThan(0.06);
        // Half a tooth on, a tooth lies on a gullet. Measured: 0.31 and 0.32.
        expect(mean(differences(alpha, turned(alpha, 36)))).toBeGreaterThan(0.25);
    });

    it.each([16, 32])("leaves the bolt hole and the corners empty at %i px", (size) => {
        const alpha = decode(tray_icon_png(size), size);
        const centre = (size - 1) / 2;
        // The hole's flats are 1.9 px from the centre at 16 px; a pixel whose centre is
        // within 1 px lies wholly in the hole. The lands are 7.8 px out of 8 at 16 px.
        const hole_px = size / 16;
        const land_px = (size / 16) * 7.8 + 1;
        for (let y = 0; y < size; y += 1) {
            for (let x = 0; x < size; x += 1) {
                const from_centre = Math.hypot(x - centre, y - centre);
                if (from_centre <= hole_px || from_centre >= land_px) {
                    expect(alpha_at(alpha, x, y)).toBe(0);
                }
            }
        }
        const last = size - 1;
        const corners = [
            alpha_at(alpha, 0, 0),
            alpha_at(alpha, last, 0),
            alpha_at(alpha, 0, last),
            alpha_at(alpha, last, last),
        ];
        expect(corners).toEqual([0, 0, 0, 0]);
        // The hub around the hole is solid: 3.5 of 16 units out lies between hole and gullet.
        expect(alpha_at(alpha, Math.round(centre + (size / 16) * 3.5), Math.round(centre))).toBe(1);
    });

    it.each([16, 32])("covers about two fifths of the square at %i px", (size) => {
        // Measured: 0.406 at both sizes.
        const covered = mean(decode(tray_icon_png(size), size).values);
        expect(covered).toBeGreaterThan(0.38);
        expect(covered).toBeLessThan(0.43);
    });

    it("draws one shape at 16 and at 32 px", () => {
        const small = decode(tray_icon_png(16), 16);
        const large = halved(decode(tray_icon_png(32), 32));
        // Measured: 0.003 in the mean, and 0.063 at the worst pixel.
        const apart = differences(small, large);
        expect(mean(apart)).toBeLessThan(0.01);
        expect(Math.max(...apart)).toBeLessThan(0.1);
    });

    it("is the body of assets/icon.svg", () => {
        const edges = icon_body_edges();
        // Five teeth of 18 points and a hexagon: the path the icon fills with steel.
        expect(edges).toHaveLength(5 * 18 + 6);
        // At 64 px, the largest size the function draws, a tenth of a unit is 0.4 px.
        const apart = differences(decode(tray_icon_png(64), 64), drawn(edges, 64));
        // Measured: 0.0006 in the mean and 0.063 at the worst pixel, because the SVG's points
        // are rounded to 0.01 of a unit. A radius that is 0.1 off, or the turn by 2 degrees,
        // or a tooth's corner by 2 % of its sector, measured 0.004 and 0.4 or more.
        expect(mean(apart)).toBeLessThan(0.002);
        expect(Math.max(...apart)).toBeLessThan(0.2);
    });

    it("rejects sizes outside the tray range", () => {
        expect(() => tray_icon_png(4)).toThrow();
        expect(() => tray_icon_png(16.5)).toThrow();
    });
});

describe("crc32", () => {
    it("matches the reference value for IEND", () => {
        expect(crc32(Buffer.from("IEND", "latin1"))).toBe(0xae426082);
    });
});

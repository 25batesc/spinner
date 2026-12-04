// Goal: the status strip's zoom line says the window's zoom from its two widths, says nothing
// at 100 % unless the zoom just changed, and says nothing for a measure that is not a zoom.
// Method: the pure helpers on plain numbers.
import { describe, expect, it } from "vitest";

import { zoomLine, zoomPercent } from "./zoom.ts";

describe("the window's zoom from its widths", () => {
    it("is the outer width over the inner width, in whole percent", () => {
        expect(zoomPercent(1600, 1600)).toBe(100);
        // The desktop app's steps are powers of 1.2: 1.2^0.5, 1.2, 1.2^-0.5.
        expect(zoomPercent(1600, 1461)).toBe(110);
        expect(zoomPercent(1600, 1333)).toBe(120);
        expect(zoomPercent(1600, 1753)).toBe(91);
    });

    it("takes a ratio within one percent of 1 as no zoom: widths are whole pixels", () => {
        expect(zoomPercent(1601, 1600)).toBe(100);
        expect(zoomPercent(1440, 1452)).toBe(100);
    });

    it("is null for widths that are not known or not a zoom", () => {
        expect(zoomPercent(0, 1600)).toBeNull();
        expect(zoomPercent(1600, 0)).toBeNull();
        expect(zoomPercent(Number.NaN, 1600)).toBeNull();
        // An inspector docked at the side takes most of the inner width.
        expect(zoomPercent(1600, 200)).toBeNull();
        expect(zoomPercent(200, 1600)).toBeNull();
    });
});

describe("the strip's zoom line", () => {
    it("says a zoom that is not 100 %", () => {
        expect(zoomLine(110, false)).toBe("zoom 110 %");
        expect(zoomLine(91, true)).toBe("zoom 91 %");
    });

    it("says 100 % only while the zoom has just changed", () => {
        expect(zoomLine(100, true)).toBe("zoom 100 %");
        expect(zoomLine(100, false)).toBeNull();
    });

    it("says nothing when the zoom is not known", () => {
        expect(zoomLine(null, true)).toBeNull();
    });
});

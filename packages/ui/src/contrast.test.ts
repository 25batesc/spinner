import { describe, expect, it } from "vitest";

import { contrastRatio } from "./contrast.ts";

describe("contrastRatio", () => {
    it("measures the text on the steel primary fill, and a known pair both ways", () => {
        expect(contrastRatio("#181818", "#e6e8ec")).toBeCloseTo(14.47, 1);
        expect(contrastRatio("#cccccc", "#1f1f1f")).toBeCloseTo(10.26, 1);
        expect(contrastRatio("rgb(204, 204, 204)", "#1f1f1f")).toBeCloseTo(10.26, 1);
        expect(contrastRatio("#1f1f1f", "#ffffff")).toBeGreaterThan(7);
        expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    });
});

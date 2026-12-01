import { describe, expect, it } from "vitest";

import { contrastRatio } from "./contrast.ts";

describe("contrastRatio", () => {
    it("measures white on the Editor primary fill above 4.5, and a known pair both ways", () => {
        expect(contrastRatio("#ffffff", "#0e639c")).toBeCloseTo(6.4, 1);
        expect(contrastRatio("#cccccc", "#1f1f1f")).toBeCloseTo(10.26, 1);
        expect(contrastRatio("rgb(204, 204, 204)", "#1f1f1f")).toBeCloseTo(10.26, 1);
        expect(contrastRatio("#1f1f1f", "#ffffff")).toBeGreaterThan(7);
        expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    });
});

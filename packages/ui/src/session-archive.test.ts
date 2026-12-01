import { describe, expect, it } from "vitest";
import { archiveSizeText } from "./SessionArchive.tsx";

describe("archiveSizeText", () => {
    it("names an exact size, and a lower bound when the walk stopped", () => {
        expect(archiveSizeText({ bytes: 4096, files: 12, truncated: false }))
            .toBe("4.0 kB · 12 files");
        expect(archiveSizeText({ bytes: 4096, files: 12, truncated: true })).toBe(
            "at least 4.0 kB · more than 100,000 files",
        );
    });
});

// Goal: a size outside the bounds never reaches the browser. Method: the parser alone.
import { describe, expect, it } from "vitest";
import { SHOT_LABEL_PATTERN, SHOT_SIZE_DEFAULT, parse_shot_size } from "./shots.js";

describe("parse_shot_size", () => {
    it("reads a size within the bounds", () => {
        expect(parse_shot_size(SHOT_SIZE_DEFAULT)).toEqual({ width: 1440, height: 900 });
        expect(parse_shot_size("320x320")).toEqual({ width: 320, height: 320 });
        expect(parse_shot_size("2560x1600")).toEqual({ width: 2560, height: 1600 });
    });

    it("refuses a size outside them and any other text", () => {
        for (const text of ["319x900", "2561x900", "1440x319", "1440x1601", "1440", "axb", ""]) {
            expect(parse_shot_size(text)).toBeNull();
        }
        expect(parse_shot_size("1440x900 ")).toBeNull();
    });

    it("takes a label of lower-case letters, digits and dashes, at most 40", () => {
        expect(SHOT_LABEL_PATTERN.test("settings-open")).toBe(true);
        expect(SHOT_LABEL_PATTERN.test("a".repeat(41))).toBe(false);
        expect(SHOT_LABEL_PATTERN.test("Settings")).toBe(false);
        expect(SHOT_LABEL_PATTERN.test("../x")).toBe(false);
    });
});

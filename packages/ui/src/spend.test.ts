// The amounts and sentences the pause notice and the card share.
import { describe, expect, it } from "vitest";

import { atSpendWarn, pauseSentence, pausedCost, raiseTo } from "./spend.ts";

describe("raiseTo", () => {
    it("adds the larger of 25% and 5 USD, rounded to a dollar", () => {
        expect(raiseTo(10)).toBe(15);
        expect(raiseTo(100)).toBe(125);
        expect(raiseTo(8)).toBe(13);
    });
});

describe("pause copy", () => {
    it("names the cost and the limit", () => {
        expect(pauseSentence(12.4, 10)).toBe("Paused at its spending limit: $12.40 of $10.00.");
        expect(pausedCost(12.4, 10)).toBe("paused · $12.40 / $10.00");
    });

    it("warns from 80% until the limit", () => {
        expect(atSpendWarn(7.9, 10)).toBe(false);
        expect(atSpendWarn(8, 10)).toBe(true);
        expect(atSpendWarn(10, 10)).toBe(false);
        expect(atSpendWarn(8, null)).toBe(false);
    });
});

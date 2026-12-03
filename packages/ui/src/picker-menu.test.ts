// Goal: the picker menu's keys walk every row and the foot's actions and survive rows that
// change under the mark, and the menu stays inside its pane. A walk that skipped the foot,
// or a menu drawn past the pane's right edge, would fail these.
import { describe, expect, it } from "vitest";

import { markedKey, menuShift, menuSide, walkKey, PICKER_EDGE_PX } from "./picker-menu.ts";

const KEYS = ["a", "b", "refresh"];

describe("the keyboard walk", () => {
    it("starts on the first key and keeps a mark that is still drawn", () => {
        expect(markedKey(KEYS, null)).toBe("a");
        expect(markedKey(KEYS, "b")).toBe("b");
        expect(markedKey(KEYS, "gone")).toBe("a");
        expect(markedKey([], "b")).toBeNull();
    });

    it("walks down through the rows into the foot and round to the first", () => {
        expect(walkKey(KEYS, null, 1)).toBe("b");
        expect(walkKey(KEYS, "b", 1)).toBe("refresh");
        expect(walkKey(KEYS, "refresh", 1)).toBe("a");
    });

    it("walks up from the first row to the foot's action", () => {
        expect(walkKey(KEYS, "a", -1)).toBe("refresh");
        expect(walkKey(KEYS, "refresh", -1)).toBe("b");
    });

    it("steps from the first key when the mark's row left the menu", () => {
        expect(walkKey(KEYS, "gone", 1)).toBe("b");
        expect(walkKey([], null, 1)).toBeNull();
    });
});

describe("the menu's place", () => {
    it("opens under the button unless it does not fit and there is more room above", () => {
        expect(menuSide(100, 400, 300)).toBe("below");
        expect(menuSide(500, 200, 300)).toBe("above");
        expect(menuSide(100, 200, 300)).toBe("below");
    });

    it("moves left by what passes the pane's right edge, and never past its left", () => {
        expect(menuShift(100, 360, 0, 1000)).toBe(0);
        expect(menuShift(700, 360, 0, 1000)).toBe(-(700 + 360 - (1000 - PICKER_EDGE_PX)));
        expect(menuShift(200, 360, 180, 420)).toBe(-(200 - 180 - PICKER_EDGE_PX));
    });
});

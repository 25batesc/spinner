import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { STYLE_GUIDE_TOKENS, designTokenNames } from "./style-guide.ts";

describe("the style-guide token list", () => {
    it("matches the design tokens in styles.css, so a new token cannot be forgotten", () => {
        const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
        expect(designTokenNames(css)).toEqual([...STYLE_GUIDE_TOKENS]);
    });
});

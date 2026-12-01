import { describe, expect, it } from "vitest";

import { cleanCommand, commandBrief } from "./command-text.ts";

const PATH_BIN = "/Users/skad/.local/share/fnm/node-versions/v18.20.8/installation/bin:$PATH";
const SASS = "/Users/skad/knit/knit-insights/KnitUI/node_modules/node-sass/vendor";
const REAL = `running PATH=${PATH_BIN} SASS_BINARY_PATH=${SASS}/darwin-arm64-108/binding.node `
    + "npm install --legacy-peer-deps";

describe("cleanCommand", () => {
    it("turns the real install line into the program and its arguments", () => {
        expect(cleanCommand(REAL)).toBe("npm install --legacy-peer-deps");
        expect(commandBrief(REAL)).toBe("npm install");
    });

    it("shortens a long path and cuts a long command", () => {
        expect(cleanCommand("running /usr/local/bin/npm install")).toBe("npm install");
        const long = `npm ${"a".repeat(80)}`;
        expect(cleanCommand(long).length).toBeLessThanOrEqual(60);
    });
});

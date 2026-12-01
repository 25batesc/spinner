import { describe, expect, it } from "vitest";
import { setup_line_word_count, setup_prompt_line, SETUP_DONE_FILE } from "./setup.js";

describe("setup_prompt_line", () => {
    it("stays under 30 words plus the repo names and names the marker", () => {
        const line = setup_prompt_line([
            { repo: "web", command: "npm install" },
            { repo: "api", command: "uv sync" },
        ]);
        expect(line).toContain(SETUP_DONE_FILE);
        expect(line).toContain("web (npm install)");
        expect(line).toContain("api (uv sync)");
        expect(setup_line_word_count(line, ["web", "api"])).toBeLessThanOrEqual(30);
        expect(setup_prompt_line([])).toContain("Setup still runs.");
    });
});

import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { colourCounts, parseAllowlist } from "./colour-count.ts";

describe("literal colours and radii", () => {
    it("does not rise above the allowlist in any css file", () => {
        const dir = new URL(".", import.meta.url);
        const allow = parseAllowlist(readFileSync(new URL("./colour-allowlist.json", dir), "utf8"));
        const files = readdirSync(dir).filter((name) => name.endsWith(".css")).sort();
        const over: string[] = [];
        for (const name of files) {
            const counts = colourCounts(readFileSync(new URL(name, dir), "utf8"));
            const cap = allow[name];
            if (cap === undefined) {
                if (counts.colors > 0 || counts.radii > 0) {
                    over.push(`${name} has no cap`);
                }
                continue;
            }
            if (counts.colors > cap.colors || counts.radii > cap.radii) {
                over.push(`${name} ${counts.colors}/${counts.radii} > ${cap.colors}/${cap.radii}`);
            }
            expect(counts).toEqual(cap);
        }
        expect(over).toEqual([]);
    });
});

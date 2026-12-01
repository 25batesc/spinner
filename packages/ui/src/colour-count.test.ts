import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { colourCounts, parseAllowlist } from "./colour-count.ts";

/** Upper bound on plugin directories the walk reads. */
const PLUGINS_MAX = 16;

/** Every css file of the base UI by its name, and of each plugin's UI as `plugins/<id>/<name>`. */
function cssFiles(): { name: string; path: string }[] {
    const src = fileURLToPath(new URL(".", import.meta.url));
    const files = readdirSync(src)
        .filter((name) => name.endsWith(".css"))
        .sort()
        .map((name) => ({ name, path: join(src, name) }));
    const plugins = join(src, "..", "..", "..", "plugins");
    if (!existsSync(plugins)) {
        return files;
    }
    for (const id of readdirSync(plugins).sort().slice(0, PLUGINS_MAX)) {
        const ui = join(plugins, id, "ui");
        if (!existsSync(ui)) {
            continue;
        }
        for (const name of readdirSync(ui).filter((entry) => entry.endsWith(".css")).sort()) {
            files.push({ name: `plugins/${id}/${name}`, path: join(ui, name) });
        }
    }
    return files;
}

describe("literal colours and radii", () => {
    it("does not rise above the allowlist in any css file, a plugin's included", () => {
        const dir = new URL(".", import.meta.url);
        const allow = parseAllowlist(readFileSync(new URL("./colour-allowlist.json", dir), "utf8"));
        const files = cssFiles();
        expect(files.length).toBeGreaterThan(10);
        const over: string[] = [];
        for (const { name, path } of files) {
            const counts = colourCounts(readFileSync(path, "utf8"));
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

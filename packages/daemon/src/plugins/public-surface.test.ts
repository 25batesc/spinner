// Goal: a plugin is built on the public surface and on nothing else of the base
// (docs/PLUGINS.md, "The public surface"), so that the base can change its internals and a
// contributor's plugin keeps working. This test fails when a file of a plugin, or of the
// example plugin, imports a base module by its path, leaves its own directory, or names an
// entry of a base package that is not on the list below. Method: read every source file
// under `plugins/*/` and `examples/plugins/*/` and look at each import it writes.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** Everything of the base a plugin may import. The document lists the same four. */
const PUBLIC_ENTRIES = [
    "@spinner/protocol",
    "@spinner/ui/plugin-kit",
    "@spinner/ui/plugin-fixture",
    "@spinner/daemon/plugin-testing",
];

/** The directories whose children are plugin packages. */
const PLUGIN_PARENTS = ["plugins", join("examples", "plugins")];
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|css)$/;
/** Upper bound on files one run reads; a plugin has a few dozen. */
const FILES_MAX = 5_000;

/** `from "x"`, `import "x"`, `import("x")`, `require("x")`, and a stylesheet's `@import`. */
const SPECIFIER =
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|@import\s+(?:url\(\s*)?)(["'])([^"'\n]+)\1/g;

function files_under(dir: string, found: string[]): string[] {
    for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === "dist") {
            continue;
        }
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
            files_under(path, found);
        } else if (SOURCE.test(entry)) {
            found.push(path);
        }
        expect(found.length).toBeLessThanOrEqual(FILES_MAX);
    }
    return found;
}

/** Every plugin package of the checkout, the example's among them. */
function plugin_dirs(): string[] {
    const dirs: string[] = [];
    for (const parent of PLUGIN_PARENTS) {
        const path = join(root, parent);
        if (!existsSync(path)) {
            continue;
        }
        for (const name of readdirSync(path)) {
            if (existsSync(join(path, name, "package.json"))) {
                dirs.push(join(path, name));
            }
        }
    }
    return dirs;
}

/** Why a plugin may not import `specifier` from `file`, or null when it may. */
function refusal(plugin_dir: string, file: string, specifier: string): string | null {
    if (specifier.startsWith(".")) {
        const target = resolve(dirname(file), specifier);
        const inside = target === plugin_dir || target.startsWith(plugin_dir + sep);
        return inside ? null : "leaves the plugin's directory";
    }
    if (!specifier.startsWith("@spinner/")) {
        return null;
    }
    if (/^@spinner\/[^/]+\/(src|dist)(\/|$)/.test(specifier)) {
        return "reaches into a base package's files";
    }
    return PUBLIC_ENTRIES.includes(specifier) ? null : "is not on the public surface";
}

/** `path:line: "specifier" reason` for every import of `text` a plugin may not write. */
function refused_imports(plugin_dir: string, file: string, text: string): string[] {
    const found: string[] = [];
    text.split("\n").forEach((line, index) => {
        for (const match of line.matchAll(SPECIFIER)) {
            const specifier = match[2] ?? "";
            const why = refusal(plugin_dir, file, specifier);
            if (why !== null) {
                found.push(`${relative(root, file)}:${index + 1}: "${specifier}" ${why}`);
            }
        }
    });
    return found;
}

describe("a plugin", () => {
    it("imports the public surface of the base and nothing else of it", () => {
        const dirs = plugin_dirs();
        // A walk that found nothing would pass for the wrong reason.
        expect(dirs.map((dir) => relative(root, dir)))
            .toContain(join("examples", "plugins", "hello"));
        const refused: string[] = [];
        let files = 0;
        for (const dir of dirs) {
            for (const file of files_under(dir, [])) {
                files += 1;
                refused.push(...refused_imports(dir, file, readFileSync(file, "utf8")));
            }
        }
        expect(files).toBeGreaterThan(10);
        expect(refused).toEqual([]);
    });

    it("is refused each way out, and allowed its own files and other packages", () => {
        const dir = join(root, "plugins", "sample");
        const file = join(dir, "ui", "index.ts");
        const text = [
            'import type { UiPlugin } from "@spinner/ui/plugin-kit";',
            'import { changeStatus } from "@spinner/ui/src/changes.ts";',
            'import { start_daemon } from "@spinner/daemon";',
            'import { PluginHost } from "@spinner/daemon/dist/plugins/host.js";',
            'import { session } from "../../../packages/ui/fixture/data.ts";',
            'const lazy = await import("../../other/ui/index.ts");',
            'import { SAMPLE_ID } from "../protocol/sample.ts";',
            'import "./sample.css";',
            'import { useState } from "react";',
            'export type { PluginJson } from "@spinner/protocol";',
        ].join("\n");
        expect(refused_imports(dir, file, text)).toEqual([
            'plugins/sample/ui/index.ts:2: "@spinner/ui/src/changes.ts" reaches into a base ' +
                "package's files",
            'plugins/sample/ui/index.ts:3: "@spinner/daemon" is not on the public surface',
            'plugins/sample/ui/index.ts:4: "@spinner/daemon/dist/plugins/host.js" reaches into ' +
                "a base package's files",
            'plugins/sample/ui/index.ts:5: "../../../packages/ui/fixture/data.ts" leaves the ' +
                "plugin's directory",
            'plugins/sample/ui/index.ts:6: "../../other/ui/index.ts" leaves the plugin\'s ' +
                "directory",
        ]);
        const css = join(dir, "ui", "sample.css");
        expect(refused_imports(dir, css, '@import "../../../packages/ui/src/ui.css";'))
            .toHaveLength(1);
    });
});

// Goal: the base app names no plugin (docs/PLUGINS.md). The first integration left the base
// on 2026-12-01; this test fails when a later change puts the name of a plugin under
// `plugins/` into a base package or a base document, so that a build without the plugin
// stays free of it. Method: walk the sources, fixtures, tests, scripts and schemas of every
// package under `packages/` and every document under `docs/` except `docs/PLUGINS.md`, and
// look for each name in each file and each path. A name counts where no letter stands in
// front of it, or where it starts a hump of a camelCase identifier: a short name is the
// tail of ordinary words (`draws`), and those are not the plugin. The one other thing
// allowed is the CSS keyword of the first plugin's spelling.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** The directories under `plugins/` are the plugins' ids. The daemon loads at most 16. */
const PLUGINS_MAX = 16;

function plugin_names(): string[] {
    try {
        const names = readdirSync(join(root, "plugins")).filter((name) =>
            statSync(join(root, "plugins", name)).isDirectory());
        expect(names.length).toBeLessThanOrEqual(PLUGINS_MAX);
        return names;
    } catch {
        // A release without a plugin has no directory, and then no name to guard.
        return [];
    }
}

/** The first plugin's name, put together here so that this file passes its own check. */
const FIRST = ["lin", "ear"].join("");

const PACKAGE_DIRS = ["src", "fixture", "test", "scripts", "schema"];
/** The document that describes the plugins, and so names the first one. */
const DOCS_ALLOWED = [join("docs", "PLUGINS.md")];
const TEXT = /\.(ts|tsx|js|mjs|css|json|md|ya?ml|html|graphql|sh|txt)$/;
/** Upper bound on files one run reads; the base has about a thousand. */
const FILES_MAX = 20_000;

/** CSS's own words: the gradient function, and the timing function after a duration. */
const CSS_WORDS = [
    new RegExp(`${FIRST}-gradient\\(`, "gi"), new RegExp(`(\\d+m?s) ${FIRST}\\b`, "gi"),
];

/**
 * The name as the guard counts it, in the text as written: in any case with no letter in
 * front, or capitalized or in capitals after a lower-case letter (`pluginName`).
 */
function name_pattern(name: string): RegExp {
    const hump = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    const any_case = [...name].map((char) => `[${char}${char.toUpperCase()}]`).join("");
    return new RegExp(`(?<![A-Za-z])${any_case}|(?<=[a-z])(${hump}|${name.toUpperCase()})`);
}

function files_under(dir: string, found: string[]): string[] {
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return found;
    }
    for (const entry of entries) {
        if (entry === "node_modules" || entry === "dist") {
            continue;
        }
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
            files_under(path, found);
        } else {
            found.push(path);
        }
        expect(found.length).toBeLessThanOrEqual(FILES_MAX);
    }
    return found;
}

function base_files(): string[] {
    const files: string[] = [];
    for (const name of readdirSync(join(root, "packages"))) {
        for (const dir of PACKAGE_DIRS) {
            files_under(join(root, "packages", name, dir), files);
        }
    }
    files_under(join(root, "docs"), files);
    return files.filter((file) => !DOCS_ALLOWED.includes(relative(root, file)));
}

/** `path:line` of every place `name` is written, CSS keywords apart. */
function mentions(file: string, name: string): string[] {
    const path = relative(root, file);
    const pattern = name_pattern(name);
    const found: string[] = pattern.test(path) ? [path] : [];
    if (!TEXT.test(file)) {
        return found;
    }
    const css = file.endsWith(".css");
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
        let text = line;
        if (css) {
            for (const word of CSS_WORDS) {
                text = text.replace(word, "$1");
            }
        }
        if (pattern.test(text)) {
            found.push(`${path}:${index + 1}`);
        }
    });
    return found;
}

describe("the base app", () => {
    it("names no plugin in a package, and in no document but docs/PLUGINS.md", () => {
        const files = base_files();
        // A walk that found nothing would pass for the wrong reason.
        expect(files.length).toBeGreaterThan(300);
        expect(files.some((file) => file.endsWith(join("ui", "src", "styles.css")))).toBe(true);
        for (const name of plugin_names()) {
            expect(files.flatMap((file) => mentions(file, name)), name).toEqual([]);
        }
    });

    it("finds each name where it is written, and lets the CSS keyword pass", () => {
        const here = fileURLToPath(import.meta.url);
        for (const name of plugin_names()) {
            expect(mentions(here, name), name).toEqual([]);
            expect(mentions(join(root, "docs", "PLUGINS.md"), name).length, name)
                .toBeGreaterThan(0);
        }
    });

    it("counts a name as a word and as a hump, and not as the tail of another word", () => {
        // A short name, put together here so that this file passes its own check.
        const name = ["a", "ws"].join("");
        const pattern = name_pattern(name);
        const upper = name.toUpperCase();
        const hump = `my${upper.charAt(0)}${name.slice(1)}`;
        for (const text of [`the ${upper} plugin`, `${upper}_PROFILE`, `plugin${upper}`, hump]) {
            expect(pattern.test(text), text).toBe(true);
        }
        for (const text of ["it draws a line", "DRAWS", "the laws of the base"]) {
            expect(pattern.test(text), text).toBe(false);
        }
    });
});

// Goal: the base app names no plugin (docs/PLUGINS.md). The first integration left the base
// on 2026-12-01; this test fails when a later change puts its name back into a base
// package or a base document, so that a build without the plugin stays free of it. Method:
// walk the sources, fixtures, tests, scripts and schemas of every package under `packages/`
// and every document under `docs/` except `docs/PLUGINS.md`, and look for the name in each
// file and each path. The one thing allowed is the CSS keyword of the same spelling.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** The plugin's name, put together here so that this file passes its own check. */
const NAME = ["lin", "ear"].join("");

const PACKAGE_DIRS = ["src", "fixture", "test", "scripts", "schema"];
/** The document that describes the plugins, and so names the first one. */
const DOCS_ALLOWED = [join("docs", "PLUGINS.md")];
const TEXT = /\.(ts|tsx|js|mjs|css|json|md|ya?ml|html|graphql|sh|txt)$/;
/** Upper bound on files one run reads; the base has about a thousand. */
const FILES_MAX = 20_000;

/** CSS's own words: the gradient function, and the timing function after a duration. */
const CSS_WORDS = [new RegExp(`${NAME}-gradient\\(`, "g"), new RegExp(`(\\d+m?s) ${NAME}\\b`, "g")];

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

/** `path:line` of every place the name is written, CSS keywords apart. */
function mentions(file: string): string[] {
    const path = relative(root, file);
    const found: string[] = path.toLowerCase().includes(NAME) ? [path] : [];
    if (!TEXT.test(file)) {
        return found;
    }
    const css = file.endsWith(".css");
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
        let text = line.toLowerCase();
        if (css) {
            for (const word of CSS_WORDS) {
                text = text.replace(word, "$1");
            }
        }
        if (text.includes(NAME)) {
            found.push(`${path}:${index + 1}`);
        }
    });
    return found;
}

describe("the base app", () => {
    it("names the first plugin in no package and in no document but docs/PLUGINS.md", () => {
        const files = base_files();
        // A walk that found nothing would pass for the wrong reason.
        expect(files.length).toBeGreaterThan(300);
        expect(files.some((file) => file.endsWith(join("ui", "src", "styles.css")))).toBe(true);
        expect(files.flatMap(mentions)).toEqual([]);
    });

    it("finds the name where it is written, and lets the CSS keyword pass", () => {
        const here = fileURLToPath(import.meta.url);
        expect(mentions(here)).toEqual([]);
        expect(mentions(join(root, "docs", "PLUGINS.md")).length).toBeGreaterThan(0);
    });
});

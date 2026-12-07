// Goal: the three sheets that `main.tsx` puts last stay last. Method: read every module of
// `src` and find who imports them. Vite emits a sheet where its first importer stands, and
// `main.tsx` imports the app before these three, so a component that imports one of them
// moves it ahead of the other two. Their rules then lose ties they used to win: on
// 2026-12-05 a page imported `session-chrome.css`, and Home's question fell from 30 px to
// 14 px and its box got a second border, because `.pane h2` and `.ui-textarea` came later.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const LAST = ["styles.css", "ui.css", "session-chrome.css"];

function importersOf(sheet: string): string[] {
    return readdirSync(SRC)
        .filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts"))
        .filter((name) => readFileSync(join(SRC, name), "utf8").includes(`import "./${sheet}"`))
        .sort();
}

describe("the order of the style sheets", () => {
    it("has the three last sheets imported by main.tsx alone, in their order", () => {
        for (const sheet of LAST) {
            expect(importersOf(sheet), sheet).toEqual(["main.tsx"]);
        }
        const main = readFileSync(join(SRC, "main.tsx"), "utf8");
        const places = LAST.map((sheet) => main.indexOf(`import "./${sheet}"`));
        expect(places.every((place) => place > main.indexOf('from "./App.tsx"'))).toBe(true);
        expect([...places].sort((a, b) => a - b)).toEqual(places);
    });
});

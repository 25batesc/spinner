// Goal: the loud Home keeps its limits (docs/DESIGN.md, "Loud and quiet"). The big blade is
// one step off the fill in every built-in theme and text still reads on it, the arrival is
// one turn that needs motion to be allowed and on, and all of it is decoration.
import { readFileSync } from "node:fs";

import { BUILTIN_THEMES, THEME_BUILTIN_NAMES } from "@spinner/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "./contrast.ts";
import { HomeBlade, HomeFloor, MakersPlate, Wordmark } from "./HomeFactory.tsx";
import { paletteVariables } from "./theme.ts";

const HOME = readFileSync(new URL("./home.css", import.meta.url), "utf8");

/** A token's colour in a built-in theme, as the page gets it. */
function token(theme: (typeof THEME_BUILTIN_NAMES)[number], name: string): string {
    const value = paletteVariables(BUILTIN_THEMES[theme])[name];
    if (value === undefined) {
        throw new Error(`${theme} has no ${name}`);
    }
    return value;
}

describe("the big blade's tone", () => {
    it("is the lighter step, 1.05 to 1.15 against the fill in every built-in theme", () => {
        expect(HOME).toMatch(/\.home-blade \{[^}]*color: var\(--bg-raised\);/);
        for (const theme of THEME_BUILTIN_NAMES) {
            const ratio = contrastRatio(token(theme, "--bg-raised"), token(theme, "--bg-chrome"));
            expect(ratio, theme).toBeGreaterThanOrEqual(1.05);
            expect(ratio, theme).toBeLessThanOrEqual(1.15);
        }
    });

    it("leaves the question and body text readable where they stand on it", () => {
        for (const theme of THEME_BUILTIN_NAMES) {
            const blade = token(theme, "--bg-raised");
            expect(contrastRatio(token(theme, "--text-strong"), blade), theme)
                .toBeGreaterThanOrEqual(7);
            expect(contrastRatio(token(theme, "--text"), blade), theme)
                .toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe("the arrival", () => {
    it("is one turn of one tooth, declared only where motion is allowed and on", () => {
        const declared = [...HOME.matchAll(/\banimation:[^;]*;/g)].map((match) => match[0]);
        expect(declared)
            .toEqual(["animation: home-arrive 0.38s cubic-bezier(0.3, 0, 0.1, 1) 1;"]);
        const allowed = HOME.slice(HOME.indexOf("@media (prefers-reduced-motion: no-pref"));
        expect(allowed)
            .toMatch(/^[^}]*:root\[data-motion="on"\] \.home-blade > svg \{\s*animation:/);
        const frames = HOME.slice(HOME.indexOf("@keyframes home-arrive"));
        expect(frames).toContain("from { transform: rotate(-72deg); }");
        expect(frames).toContain("to { transform: rotate(0deg); }");
        expect([...frames.matchAll(/([a-z-]+):/g)].map((match) => match[1]))
            .toEqual(["transform", "transform"]);
    });
});

describe("Home's decoration", () => {
    it("is hidden from a screen reader, and the pointer passes through the layers", () => {
        for (const part of [HomeBlade, HomeFloor, MakersPlate]) {
            expect(renderToStaticMarkup(createElement(part)))
                .toMatch(/^<\w+ [^>]*aria-hidden="true"/);
        }
        expect(HOME).toMatch(/\.home-factory \{[^}]*pointer-events: none;/);
        expect(HOME).toMatch(/\.home-floor \{[^}]*pointer-events: none;/);
    });

    it("draws the family on the floor: press, blade, conveyor, gear and stack, at 18 px", () => {
        const kinds = [...renderToStaticMarkup(createElement(HomeFloor))
            .matchAll(/data-kind="([a-z-]+)"[^>]*width="(\d+)"/g)];
        expect(kinds.slice(0, 5).map((match) => match[1]))
            .toEqual(["press", "blade", "conveyor", "gear", "stack-up"]);
        expect(new Set(kinds.map((match) => match[2]))).toEqual(new Set(["18"]));
    });

    it("keeps the app's name as the wordmark's text", () => {
        const html = renderToStaticMarkup(createElement(Wordmark));
        expect(html.replace(/<svg.*<\/svg>/, "")).toBe('<span class="wordmark">Spinner</span>');
        expect(html).toContain('data-kind="blade"');
    });
});

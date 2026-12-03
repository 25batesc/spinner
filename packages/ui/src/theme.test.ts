import { BUILTIN_THEMES, derive_layers, type ThemeEntry } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "./contrast.ts";
import {
    layerVariable, paletteFor, paletteVariables, schemeOf, terminalVariable,
} from "./theme.ts";

describe("the theme helpers", () => {
    it("names a terminal variable with dashes", () => {
        expect(terminalVariable("brightBlack")).toBe("--terminal-bright-black");
        expect(terminalVariable("cursor")).toBe("--terminal-cursor");
    });

    it("reads a palette's scheme from its background", () => {
        expect(schemeOf(BUILTIN_THEMES.dark)).toBe("dark");
        expect(schemeOf(BUILTIN_THEMES.light)).toBe("light");
        expect(schemeOf(BUILTIN_THEMES.workbench)).toBe("dark");
        expect(schemeOf(BUILTIN_THEMES.ink)).toBe("dark");
    });

    it("maps a ten-key theme onto the layer tokens and leaves the aliases unset", () => {
        const ten = {
            bg: "#0f1216",
            surface: "#171b21",
            border: "#2a313b",
            text: "#e6e9ee",
            muted: "#8b95a3",
            accent: "#6c9cff",
            ok: "#3fb66f",
            warn: "#e0a63a",
            fail: "#f06565",
            link: "#8ab4ff",
            terminal: BUILTIN_THEMES.rainbow.terminal,
        };
        const variables = paletteVariables(ten);
        expect(layerVariable("bg_chrome")).toBe("--bg-chrome");
        expect(variables["--bg-pane"]).toBe("#0f1216");
        expect(variables["--text-2"]).toBe("#8b95a3");
        expect(variables["--accent-fill"]).toContain("color-mix");
        expect(variables["--bg"]).toBeUndefined();
        expect(variables["--link"]).toBeUndefined();
        expect(paletteVariables(BUILTIN_THEMES.dark)["--bg-chrome"]).toBe("#181818");
        expect(paletteVariables(BUILTIN_THEMES.dark)["--terminal-background"]).toBe("#141414");
    });

    it("gives every built-in a merged tone that reads on the pane and on a raised row", () => {
        for (const palette of Object.values(BUILTIN_THEMES)) {
            const layers = derive_layers(palette);
            expect(paletteVariables(palette)["--merged"]).toBe(layers.merged);
            expect(contrastRatio(layers.merged, layers.bg_pane)).toBeGreaterThanOrEqual(3);
            expect(contrastRatio(layers.merged, layers.bg_raised)).toBeGreaterThanOrEqual(3);
        }
    });

    it("resolves a theme name: system to null, built-ins, a listed custom, else null", () => {
        const custom: ThemeEntry = {
            name: "solar", source: "user", palette: { ...BUILTIN_THEMES.dark, accent: "#e0a63a" },
        };
        expect(paletteFor("system", [custom])).toBeNull();
        expect(paletteFor("light", [])).toBe(BUILTIN_THEMES.light);
        expect(paletteFor("solar", [custom])?.accent).toBe("#e0a63a");
        expect(paletteFor("missing", [custom])).toBeNull();
    });
});

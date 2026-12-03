import { describe, expect, it } from "vitest";

import { BUILTIN_THEMES, derive_layers, validate_palette } from "./theme.js";

const TEN_KEY = {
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

describe("validate_palette", () => {
    it("accepts a ten-key theme and every built-in", () => {
        expect(validate_palette(TEN_KEY).ok).toBe(true);
        for (const palette of Object.values(BUILTIN_THEMES)) {
            expect(validate_palette(palette).ok).toBe(true);
        }
    });

    it("names a missing required key and a present layer key that is not a colour", () => {
        const missing = validate_palette({ bg: "#fff" });
        expect(missing.ok).toBe(false);
        if (!missing.ok) {
            expect(missing.missing).toContain("surface");
            expect(missing.missing).toContain("terminal");
        }
        const bad_layer = validate_palette({ ...TEN_KEY, bg_chrome: "" });
        expect(bad_layer.ok).toBe(false);
        if (!bad_layer.ok) {
            expect(bad_layer.missing).toEqual(["bg_chrome"]);
        }
    });
});

describe("derive_layers", () => {
    it("keeps a layer key the file set and fills the rest from the ten keys", () => {
        const check = validate_palette({ ...TEN_KEY, bg_well: "#101010" });
        expect(check.ok).toBe(true);
        if (!check.ok) {
            return;
        }
        const layers = derive_layers(check.palette);
        expect(layers.bg_pane).toBe("#0f1216");
        expect(layers.bg_raised).toBe("#171b21");
        expect(layers.line).toBe("#2a313b");
        expect(layers.text_2).toBe("#8b95a3");
        expect(layers.focus).toBe("#6c9cff");
        expect(layers.bg_well).toBe("#101010");
        expect(layers.bg_chrome).toBe("color-mix(in srgb, #0f1216 86%, black)");
        expect(layers.accent_fill).toBe("color-mix(in srgb, #6c9cff 55%, black)");
        expect(layers.accent_select).toBe("color-mix(in srgb, #6c9cff 22%, #0f1216)");
        expect(layers.info).toBe("color-mix(in srgb, #6c9cff 40%, #3fb66f)");
    });

    it("gives a theme file without `merged` its terminal magenta, and keeps a set one", () => {
        const old = validate_palette(JSON.parse(JSON.stringify(TEN_KEY)));
        expect(old.ok).toBe(true);
        if (!old.ok) {
            return;
        }
        expect("merged" in old.palette).toBe(false);
        expect(derive_layers(old.palette).merged).toBe(TEN_KEY.terminal.magenta);
        expect(derive_layers({ ...old.palette, merged: "#8250df" }).merged).toBe("#8250df");
        for (const palette of Object.values(BUILTIN_THEMES)) {
            expect(derive_layers(palette).merged).toBe(palette.terminal.magenta);
        }
    });

    it("steps a light background toward black instead of treating it as dark", () => {
        const check = validate_palette({ ...TEN_KEY, bg: "#f6f7f9" });
        expect(check.ok).toBe(true);
        if (!check.ok) {
            return;
        }
        const layers = derive_layers(check.palette);
        expect(layers.bg_chrome).toBe("color-mix(in srgb, #f6f7f9 92%, black)");
        expect(layers.accent_fill).toBe("color-mix(in srgb, #6c9cff 82%, black)");
    });

    it("gives direction A its own chrome, not a mix of the ten keys", () => {
        expect(derive_layers(BUILTIN_THEMES.dark).bg_chrome).toBe("#181818");
        expect(derive_layers(BUILTIN_THEMES.dark).accent_fill).toBe("#0e639c");
        expect(derive_layers(BUILTIN_THEMES.light).bg_pane).toBe("#ffffff");
        expect(derive_layers(BUILTIN_THEMES.light).accent_fill).toBe("#006cbd");
        expect(derive_layers(BUILTIN_THEMES.workbench).bg_chrome).toBe("#2b2b2b");
        expect(derive_layers(BUILTIN_THEMES.ink).bg_chrome).toBe("#0c0c0e");
        expect(BUILTIN_THEMES.dark.terminal.foreground).toBe("#cccccc");
        expect(BUILTIN_THEMES.dark.terminal.background).toBe("#141414");
        expect(BUILTIN_THEMES.light.terminal.background).toBe("#dedede");
        expect(BUILTIN_THEMES.rainbow.terminal.background).toBe("#12101c");
    });
});

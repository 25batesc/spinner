import { describe, expect, it } from "vitest";

import {
    BUILTIN_THEMES, derive_layers, luminance_of, validate_palette, type ThemeLayers,
    type ThemePalette,
} from "./theme.js";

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

/** WCAG contrast of two hex colours, the lighter over the darker. */
function ratio(one: string, two: string): number {
    const first = luminance_of(one);
    const second = luminance_of(two);
    if (first === null || second === null) {
        throw new Error(`not hex: ${one}, ${two}`);
    }
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** The ladder from the far end, as luminances. */
function ladder(layers: ThemeLayers): number[] {
    const rungs = [
        layers.bg_well, layers.bg_chrome, layers.bg_pane, layers.bg_group, layers.bg_raised,
    ];
    return rungs.map((rung) => {
        const value = luminance_of(rung);
        if (value === null) {
            throw new Error(`not hex: ${rung}`);
        }
        return value;
    });
}

const BUILTINS: [string, ThemePalette][] = Object.entries(BUILTIN_THEMES);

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
        expect(layers.accent_fill).toBe("#3b568c");
        expect(layers.accent_select).toBe("#233049");
        expect(layers.info).toBe("#51aca9");
    });

    it("mixes with `color-mix()` when a colour is not hex, and sinks by a fixed share", () => {
        const layers = derive_layers({ ...TEN_KEY, bg: "rebeccapurple", accent: "tomato" });
        expect(layers.bg_pane).toBe("rebeccapurple");
        expect(layers.bg_chrome).toBe("color-mix(in srgb, rebeccapurple 55%, black)");
        expect(layers.bg_group).toBe("color-mix(in srgb, rebeccapurple 50%, #171b21)");
        expect(layers.accent_fill).toBe("color-mix(in srgb, tomato 55%, black)");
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
        const check = validate_palette({ ...TEN_KEY, bg: "#f6f7f9", surface: "#ffffff" });
        expect(check.ok).toBe(true);
        if (!check.ok) {
            return;
        }
        const layers = derive_layers(check.palette);
        expect(ratio(layers.bg_chrome, "#f6f7f9")).toBeCloseTo(1.15, 1);
        expect(layers.accent_fill).toBe("#5980d1");
        expect(layers.text_strong).toBe("#7f8083");
    });

    it("gives direction A its own chrome, not a mix of the ten keys", () => {
        expect(derive_layers(BUILTIN_THEMES.dark).bg_chrome).toBe("#111111");
        expect(derive_layers(BUILTIN_THEMES.dark).accent_fill).toBe("#0e639c");
        expect(derive_layers(BUILTIN_THEMES.light).bg_pane).toBe("#f3f3f3");
        expect(derive_layers(BUILTIN_THEMES.light).accent_fill).toBe("#006cbd");
        expect(derive_layers(BUILTIN_THEMES.workbench).bg_chrome).toBe("#2e2e2e");
        expect(derive_layers(BUILTIN_THEMES.ink).bg_chrome).toBe("#0a0a0b");
        expect(BUILTIN_THEMES.dark.terminal.foreground).toBe("#cccccc");
        expect(BUILTIN_THEMES.dark.terminal.background).toBe("#141414");
        expect(BUILTIN_THEMES.light.terminal.background).toBe("#dedede");
        expect(BUILTIN_THEMES.rainbow.terminal.background).toBe("#12101c");
    });
});

describe("the ladder of surfaces", () => {
    it.each(BUILTINS)("%s: well, chrome, pane, container, raised, each lighter", (_, palette) => {
        const [well, chrome, pane, group, raised] = ladder(derive_layers(palette));
        expect(well).toBeLessThanOrEqual(chrome ?? 0);
        expect(chrome).toBeLessThan(pane ?? 0);
        expect(pane).toBeLessThan(group ?? 0);
        expect(group).toBeLessThan(raised ?? 0);
    });

    it.each(BUILTINS)("%s: each step is at least 1.05:1", (_, palette) => {
        const layers = derive_layers(palette);
        expect(ratio(layers.bg_chrome, layers.bg_pane)).toBeGreaterThanOrEqual(1.05);
        expect(ratio(layers.bg_well, layers.bg_pane)).toBeGreaterThanOrEqual(1.05);
        expect(ratio(layers.bg_pane, layers.bg_group)).toBeGreaterThanOrEqual(1.05);
        expect(ratio(layers.bg_group, layers.bg_raised)).toBeGreaterThanOrEqual(1.05);
    });

    it.each(BUILTINS)("%s: a hover is not darker than raised in a dark scheme", (name, palette) => {
        const layers = derive_layers(palette);
        const hover = luminance_of(layers.bg_hover) ?? 0;
        const raised = luminance_of(layers.bg_raised) ?? 0;
        expect(hover).not.toBe(raised);
        if (name !== "light") {
            expect(hover).toBeGreaterThan(raised);
        }
    });

    it.each(BUILTINS)("%s: title, body, secondary and hint are four tones", (_, palette) => {
        const layers = derive_layers(palette);
        expect(ratio(layers.text_strong, palette.text)).toBeGreaterThanOrEqual(1.15);
        expect(ratio(palette.text, layers.text_2)).toBeGreaterThanOrEqual(1.4);
        expect(ratio(layers.text_2, layers.text_3)).toBeGreaterThanOrEqual(1.4);
        expect(ratio(layers.text_3, layers.bg_pane)).toBeGreaterThanOrEqual(3);
    });

    it("holds for a file with only the required keys, with its two tones kept", () => {
        const layers = derive_layers(TEN_KEY);
        const [well, chrome, pane, group, raised] = ladder(layers);
        expect(well).toBeLessThanOrEqual(chrome ?? 0);
        expect(chrome).toBeLessThan(pane ?? 0);
        expect(pane).toBeLessThan(group ?? 0);
        expect(group).toBeLessThan(raised ?? 0);
        expect(layers.bg_pane).toBe(TEN_KEY.bg);
        expect(layers.bg_raised).toBe(TEN_KEY.surface);
        expect(layers.bg_group).toBe("#13171c");
        expect(layers.bg_hover).toBe("#2c3035");
        expect(layers.text_strong).toBe("#f1f3f6");
    });

    it("reads a light file's grey `surface` under a white `bg` as the pane", () => {
        const layers = derive_layers({ ...TEN_KEY, bg: "#ffffff", surface: "#f0f0f0" });
        expect(layers.bg_pane).toBe("#f0f0f0");
        expect(layers.bg_raised).toBe("#ffffff");
        const [well, chrome, pane, group, raised] = ladder(layers);
        expect(well).toBeLessThanOrEqual(chrome ?? 0);
        expect(chrome).toBeLessThan(pane ?? 0);
        expect(pane).toBeLessThan(group ?? 0);
        expect(group).toBeLessThan(raised ?? 0);
    });

    it("keeps a surface the file set, whatever the ladder would give", () => {
        const layers = derive_layers({
            ...TEN_KEY, bg_chrome: "#000000", bg_group: "#111111", bg_hover: "#222222",
            text_strong: "#ffffff",
        });
        expect(layers.bg_chrome).toBe("#000000");
        expect(layers.bg_group).toBe("#111111");
        expect(layers.bg_hover).toBe("#222222");
        expect(layers.text_strong).toBe("#ffffff");
    });
});

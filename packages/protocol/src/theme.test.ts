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

/**
 * The rules of the surfaces, as bounds on WCAG contrast against the fill. The steps are
 * small on purpose: the edge of a card makes the structure, not a stair of tones.
 */
const LIFT = { min: 1.05, max: 1.15 };
const CODE = { min: 1.05, max: 1.1 };
const BAND = { min: 1.15, max: 1.3 };
const CARD_EDGE = { min: 1.15, max: 1.3 };
const CONTROL_EDGE = { min: 1.3, max: 1.5 };

function expectWithin(value: number, bounds: { min: number; max: number }): void {
    expect(value).toBeGreaterThanOrEqual(bounds.min);
    expect(value).toBeLessThanOrEqual(bounds.max);
}

function expectOneFillAndItsSteps(layers: ThemeLayers): void {
    const fill = luminance_of(layers.bg_pane) ?? 0;
    expect(layers.bg_chrome).toBe(layers.bg_pane);
    expect(layers.bg_group).toBe(layers.bg_raised);
    expect(luminance_of(layers.bg_raised)).toBeGreaterThan(fill);
    expect(luminance_of(layers.bg_well)).toBeLessThan(fill);
    expectWithin(ratio(layers.bg_raised, layers.bg_pane), LIFT);
    expectWithin(ratio(layers.bg_well, layers.bg_pane), CODE);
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
        expect(layers.bg_chrome).toBe("rebeccapurple");
        expect(layers.bg_well).toBe("color-mix(in srgb, rebeccapurple 75%, black)");
        expect(layers.bg_hover).toBe("color-mix(in srgb, rebeccapurple 90%, #e6e9ee)");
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

    it("gives a file without `warn_dim` a mix of its warn tone, and keeps a set one", () => {
        const old = validate_palette(JSON.parse(JSON.stringify(TEN_KEY)));
        expect(old.ok).toBe(true);
        if (!old.ok) {
            return;
        }
        expect(derive_layers(old.palette).warn_dim).toBe("#97722d");
        expect(derive_layers({ ...old.palette, warn_dim: "#806000" }).warn_dim).toBe("#806000");
        expect(derive_layers({ ...old.palette, warn: "gold" }).warn_dim)
            .toBe("color-mix(in srgb, gold 65%, #0f1216)");
    });

    it("holds the dimmed state mark to its bounds in every built-in", () => {
        // The band of the selected row is nearer the warn tone than the fill is. In `light`
        // and `workbench` no tone is both 3:1 on the band and 1.6:1 from the full tone, so
        // there the mark keeps its distance from the full tone and stands 2.3:1 on the band.
        const ON_BAND: Record<string, number> = { light: 2.3, workbench: 2.3 };
        for (const [name, palette] of BUILTINS) {
            const layers = derive_layers(palette);
            expect(ratio(layers.warn_dim, layers.bg_pane), name).toBeGreaterThanOrEqual(3);
            expect(ratio(layers.warn_dim, palette.warn), name).toBeGreaterThanOrEqual(1.6);
            expect(ratio(layers.warn_dim, layers.bg_hover), name)
                .toBeGreaterThanOrEqual(ON_BAND[name] ?? 3);
        }
    });

    it("steps a light background toward black instead of treating it as dark", () => {
        const check = validate_palette({ ...TEN_KEY, bg: "#f6f7f9", surface: "#ffffff" });
        expect(check.ok).toBe(true);
        if (!check.ok) {
            return;
        }
        const layers = derive_layers(check.palette);
        expect(luminance_of(layers.bg_well)).toBeLessThan(luminance_of("#f6f7f9") ?? 0);
        expect(ratio(layers.bg_well, "#f6f7f9")).toBeCloseTo(1.07, 2);
        expect(layers.accent_fill).toBe("#5980d1");
        expect(layers.text_strong).toBe("#7f8083");
    });

    it("gives direction A the tones the operator chose, and a primary fill with no hue", () => {
        const dark = derive_layers(BUILTIN_THEMES.dark);
        expect([dark.bg_pane, dark.bg_raised, dark.bg_well, dark.bg_hover])
            .toEqual(["#181818", "#1f1f1f", "#101010", "#2a2a2a"]);
        expect([dark.line_soft, dark.line]).toEqual(["#292929", "#303030"]);
        expect([dark.accent_fill, dark.on_accent]).toEqual(["#e6e8ec", "#181818"]);
        const light = derive_layers(BUILTIN_THEMES.light);
        expect(light.bg_pane).toBe("#f3f3f3");
        expect([light.accent_fill, light.on_accent]).toEqual(["#1c1e21", "#ffffff"]);
        expect(BUILTIN_THEMES.dark.terminal.foreground).toBe("#cccccc");
        expect(BUILTIN_THEMES.dark.terminal.background).toBe("#141414");
        expect(BUILTIN_THEMES.light.terminal.background).toBe("#dedede");
        expect(BUILTIN_THEMES.rainbow.terminal.background).toBe("#12101c");
    });
});

/** The built-ins whose accent is a steel; `rainbow` is the theme whose point is colour. */
const STEEL: [string, ThemePalette][] = BUILTINS.filter(([name]) => name !== "rainbow");

/** How far a steel may lean: its channels differ by at most this share of the range. */
const STEEL_CHROMA_MAX = 0.05;

/**
 * Hue in degrees and chroma (the spread of the channels, 0 to 1) of a hex colour. Chroma
 * and not HSL saturation: near white the saturation of a faint tilt is large.
 */
function hue_of(color: string): { hue: number; chroma: number } {
    const channel = (at: number): number => parseInt(color.slice(at, at + 2), 16) / 255;
    const [red, green, blue] = [channel(1), channel(3), channel(5)];
    const high = Math.max(red, green, blue);
    const chroma = high - Math.min(red, green, blue);
    if (chroma === 0) {
        return { hue: 0, chroma };
    }
    const sixth = high === red
        ? ((green - blue) / chroma) % 6
        : high === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4;
    return { hue: (sixth * 60 + 360) % 360, chroma };
}

describe("the accent", () => {
    it.each(STEEL)("%s: the accent, the link, the focus and the fill have no hue", (_, palette) => {
        const layers = derive_layers(palette);
        const tones = [
            palette.accent, palette.link, layers.focus, layers.accent_fill, layers.accent_select,
        ];
        for (const tone of tones) {
            expect(hue_of(tone).chroma).toBeLessThanOrEqual(STEEL_CHROMA_MAX);
        }
    });

    it.each(STEEL)("%s: a link and the text on the primary button read as text", (_, palette) => {
        const layers = derive_layers(palette);
        for (const ground of [layers.bg_pane, layers.bg_raised, layers.bg_hover]) {
            expect(ratio(palette.accent, ground)).toBeGreaterThanOrEqual(4.5);
        }
        expect(ratio(layers.on_accent, layers.accent_fill)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(STEEL)("%s: an edge, the ring and the fill stand 3:1 off the card", (_, palette) => {
        const layers = derive_layers(palette);
        for (const ground of [layers.bg_pane, layers.bg_raised, layers.bg_hover]) {
            expect(ratio(layers.focus, ground)).toBeGreaterThanOrEqual(3);
            expect(ratio(layers.accent_fill, ground)).toBeGreaterThanOrEqual(3);
        }
        // The ring round the primary button is the fill's own tone: the gap between them is
        // the card, which must stand off both.
        expect(ratio(layers.bg_pane, layers.accent_fill)).toBeGreaterThanOrEqual(3);
    });

    it.each(STEEL)("%s: a selection shows on the card, on code and in a terminal", (_, palette) => {
        const layers = derive_layers(palette);
        const grounds = [layers.bg_pane, layers.bg_well, palette.terminal.background];
        for (const ground of grounds) {
            expect(ratio(layers.accent_select, ground)).toBeGreaterThanOrEqual(1.4);
        }
        expect(ratio(palette.text, layers.accent_select)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(palette.terminal.foreground, layers.accent_select))
            .toBeGreaterThanOrEqual(4.5);
    });

    it("holds the steel accents as a table", () => {
        const table = STEEL.map(([name, palette]) => {
            const layers = derive_layers(palette);
            return [name, palette.accent, layers.on_accent, layers.accent_select];
        });
        expect(table).toEqual([
            ["light", "#1c1e21", "#ffffff", "#bbbcbc"],
            ["dark", "#e6e8ec", "#181818", "#454647"],
            ["workbench", "#ebedf1", "#383838", "#5c5c5d"],
            ["ink", "#ebedf3", "#161618", "#454548"],
        ]);
    });

    it("leaves rainbow its colours", () => {
        const layers = derive_layers(BUILTIN_THEMES.rainbow);
        expect(BUILTIN_THEMES.rainbow.accent).toBe("#ff5bb0");
        expect(hue_of(layers.accent_fill).chroma).toBeGreaterThan(0.3);
        expect(layers.on_accent).toBe("#ffffff");
    });

    it("gives a custom file with a blue accent its blue, and white text on its fill", () => {
        const check = validate_palette({ ...TEN_KEY, accent: "#3794ff", link: "#3794ff" });
        expect(check.ok).toBe(true);
        if (!check.ok) {
            return;
        }
        const layers = derive_layers(check.palette);
        expect(check.palette.accent).toBe("#3794ff");
        expect(layers.focus).toBe("#3794ff");
        expect(layers.accent_fill).toBe("#1e518c");
        expect(layers.accent_select).toBe("#182f49");
        expect(layers.on_accent).toBe("#ffffff");
        expect(hue_of(layers.accent_fill).hue).toBeGreaterThan(200);
        expect(hue_of(layers.accent_fill).hue).toBeLessThan(220);
    });

    it("keeps the fill and the text on it a file from before this change set", () => {
        const layers = derive_layers({
            ...TEN_KEY, accent: "#3794ff", accent_fill: "#0e639c", accent_select: "#04395e",
        });
        expect([layers.accent_fill, layers.accent_select, layers.on_accent])
            .toEqual(["#0e639c", "#04395e", "#ffffff"]);
    });
});

describe("the surfaces", () => {
    it.each(BUILTINS)("%s: one fill, one lighter step, and code one step darker", (_, palette) => {
        expectOneFillAndItsSteps(derive_layers(palette));
    });

    it.each(BUILTINS)("%s: the band differs from the fill and from both steps", (_, palette) => {
        const layers = derive_layers(palette);
        expectWithin(ratio(layers.bg_hover, layers.bg_pane), BAND);
        expect(ratio(layers.bg_hover, layers.bg_raised)).toBeGreaterThanOrEqual(1.1);
        expect(ratio(layers.bg_hover, layers.bg_well)).toBeGreaterThanOrEqual(1.1);
    });

    it.each(BUILTINS)("%s: a card's edge is quiet and a control's is clearer", (_, palette) => {
        const layers = derive_layers(palette);
        const card = ratio(layers.line_soft, layers.bg_pane);
        const control = ratio(layers.line, layers.bg_pane);
        expectWithin(card, CARD_EDGE);
        expectWithin(control, CONTROL_EDGE);
        expect(control).toBeGreaterThan(card);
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
        expectOneFillAndItsSteps(layers);
        expect(layers.bg_pane).toBe(TEN_KEY.bg);
        expect(layers.bg_raised).toBe(TEN_KEY.surface);
        expect(layers.bg_hover).toBe("#25272c");
        expect(layers.text_strong).toBe("#f1f3f6");
        expectWithin(ratio(layers.line_soft, layers.bg_pane), CARD_EDGE);
    });

    it("reads a light file's grey `surface` under a white `bg` as the pane", () => {
        const layers = derive_layers({ ...TEN_KEY, bg: "#ffffff", surface: "#f0f0f0" });
        expect(layers.bg_pane).toBe("#f0f0f0");
        expect(layers.bg_raised).toBe("#ffffff");
        expectOneFillAndItsSteps(layers);
    });

    it("keeps a surface the file set, whatever the rules would give", () => {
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

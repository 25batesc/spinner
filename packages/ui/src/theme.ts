// The theme on the page. `styles.css` paints from the design-language tokens, with the
// old names as aliases of those tokens. The stylesheet's defaults are direction A dark,
// or A light under a light OS scheme (`theme: system`). `applyPalette` sets the layer
// tokens on the root for a chosen palette; a theme that only has the ten keys gets the
// rest from `derive_layers`. `clearPalette` removes them. The `--terminal-*` block is the
// palette's ANSI colours; the mission workspace takes the agents' hues from it.
import {
    BUILTIN_THEMES,
    LAYER_COLOR_KEYS,
    THEME_BUILTIN_NAMES,
    THEME_SYSTEM,
    derive_layers,
    type LayerColorKey,
    type TerminalColorKey,
    type ThemeBuiltinName,
    type ThemeEntry,
    type ThemePalette,
} from "@spinner/protocol";

/** The palette's `terminal` block in camel case; the variables use dashes. */
export const TERMINAL_KEYS = [
    "foreground", "background", "cursor", "black", "red", "green", "yellow", "blue",
    "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow",
    "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

export type TerminalKey = (typeof TERMINAL_KEYS)[number];

/** `brightBlack` → `--terminal-bright-black`. */
export function terminalVariable(key: TerminalKey): string {
    return `--terminal-${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`;
}

/** `brightBlack` → `bright_black`, the key in the palette's JSON. */
function snake(key: TerminalKey): TerminalColorKey {
    return key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`) as TerminalColorKey;
}

/**
 * The palette a `settings.theme` names: a built-in, a custom theme from `GET /themes`, or
 * null for `system` and for a name the list does not have (the stylesheet's defaults then).
 */
export function paletteFor(theme: string, themes: ThemeEntry[]): ThemePalette | null {
    if (theme === THEME_SYSTEM) {
        return null;
    }
    const listed = themes.find((entry) => entry.name === theme);
    if (listed !== undefined) {
        return listed.palette;
    }
    return isBuiltin(theme) ? BUILTIN_THEMES[theme] : null;
}

function isBuiltin(name: string): name is ThemeBuiltinName {
    return (THEME_BUILTIN_NAMES as readonly string[]).includes(name);
}

/**
 * A palette's perceived scheme, for native controls (`color-scheme`): dark when the
 * background's luma is under half.
 */
export function schemeOf(palette: ThemePalette): "light" | "dark" {
    const hex = palette.bg.replace("#", "");
    const wide = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
    const [r, g, b] = [0, 2, 4].map((at) => parseInt(wide.slice(at, at + 2), 16) / 255);
    const luma = 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    return luma < 0.5 ? "dark" : "light";
}

/** `--bg-chrome` and the other tokens a palette sets. Aliases stay in the stylesheet. */
export function paletteVariables(palette: ThemePalette): Record<string, string> {
    const layers = derive_layers(palette);
    const variables: Record<string, string> = {
        "--text": palette.text,
        "--accent": palette.accent,
        "--ok": palette.ok,
        "--warn": palette.warn,
        "--fail": palette.fail,
    };
    for (const key of LAYER_COLOR_KEYS) {
        variables[layerVariable(key)] = layers[key];
    }
    for (const key of TERMINAL_KEYS) {
        variables[terminalVariable(key)] = palette.terminal[snake(key)];
    }
    // `--ansi-0` … `--ansi-15` are the terminal block in ANSI order, so xterm reads
    // colours from the theme instead of a palette hardcoded in the page.
    TERMINAL_KEYS.slice(3).forEach((key, index) => {
        variables[`--ansi-${index}`] = palette.terminal[snake(key)];
    });
    return variables;
}

/** `bg_chrome` → `--bg-chrome`. */
export function layerVariable(key: LayerColorKey): string {
    return `--${key.replaceAll("_", "-")}`;
}

export function applyPalette(
    palette: ThemePalette,
    root: HTMLElement = document.documentElement,
    name?: string,
): void {
    for (const [variable, value] of Object.entries(paletteVariables(palette))) {
        // Rainbow's stylesheet owns `--accent` so the hue animation still runs.
        if (variable === "--accent" && name === "rainbow") {
            root.style.removeProperty(variable);
            continue;
        }
        root.style.setProperty(variable, value);
    }
    root.dataset["scheme"] = schemeOf(palette);
    // The stylesheet keys its animations on the theme's name (`rainbow`).
    if (name === undefined) {
        delete root.dataset["theme"];
    } else {
        root.dataset["theme"] = name;
    }
}

/** Back to the stylesheet's defaults: `system`. */
export function clearPalette(root: HTMLElement = document.documentElement): void {
    for (const variable of Object.keys(paletteVariables(BUILTIN_THEMES.dark))) {
        root.style.removeProperty(variable);
    }
    delete root.dataset["scheme"];
    delete root.dataset["theme"];
}

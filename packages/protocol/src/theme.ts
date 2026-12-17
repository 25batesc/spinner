// Themes and operator settings (s011, Contracts "settings and themes"). A theme is one
// `ThemePalette`: the ten UI colours, an optional layer block (the design-language
// tokens), and a `terminal` block with the 16 ANSI colours, foreground, background and
// cursor. The web UI and the desktop app share that definition. A file that has only the
// ten keys still validates; `derive_layers` fills the tokens it lacks. The built-ins are
// the JSON files under `themes/`; the operator adds `~/.spinner/themes/<name>.json`.
// `validate_palette` is the one check both the daemon (`GET /themes`) and a UI preview
// run; a file with missing keys is reported with the keys and not listed. `Settings` is
// `~/.spinner/settings.yaml`, the operator's preferences, distinct from `config.yaml`.
import type { PluginBlock } from "./plugin.js";
import type { ThinkingLevel } from "./session.js";
import dark from "./themes/dark.json" with { type: "json" };
import ink from "./themes/ink.json" with { type: "json" };
import light from "./themes/light.json" with { type: "json" };
import rainbow from "./themes/rainbow.json" with { type: "json" };
import workbench from "./themes/workbench.json" with { type: "json" };

/** The 16 ANSI colours by their usual names, plus foreground, background and cursor. */
export const TERMINAL_COLOR_KEYS = [
    "foreground",
    "background",
    "cursor",
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "bright_black",
    "bright_red",
    "bright_green",
    "bright_yellow",
    "bright_blue",
    "bright_magenta",
    "bright_cyan",
    "bright_white",
] as const;

export type TerminalColorKey = (typeof TERMINAL_COLOR_KEYS)[number];

/** The UI colours; every value is a CSS colour, `#rrggbb` in the built-ins. */
export const PALETTE_COLOR_KEYS = [
    "bg",
    "surface",
    "border",
    "text",
    "muted",
    "accent",
    "ok",
    "warn",
    "fail",
    "link",
] as const;

export type PaletteColorKey = (typeof PALETTE_COLOR_KEYS)[number];

export type TerminalPalette = Record<TerminalColorKey, string>;

/**
 * Design-language layers a theme may set. Absent keys are derived; see `derive_layers`.
 * Names are snake_case here and dashed CSS variables in the UI (`bg_chrome` → `--bg-chrome`).
 */
export const LAYER_COLOR_KEYS = [
    "bg_chrome",
    "bg_pane",
    "bg_group",
    "bg_raised",
    "bg_hover",
    "bg_well",
    "line",
    "line_soft",
    "text_strong",
    "text_2",
    "text_3",
    "accent_fill",
    "on_accent",
    "accent_select",
    "focus",
    "info",
    "merged",
    "warn_dim",
] as const;

export type LayerColorKey = (typeof LAYER_COLOR_KEYS)[number];

export type ThemeLayers = Record<LayerColorKey, string>;

export type ThemePalette = Record<PaletteColorKey, string> & {
    terminal: TerminalPalette;
} & Partial<Record<LayerColorKey, string>>;

/**
 * The names `settings.theme` takes besides a custom theme's file name. `light` and `dark`
 * are direction A (Editor). `workbench` and `ink` are directions B and C, dark only: a
 * theme is a named palette, not a light/dark pair. `system` still means A by the OS.
 */
export const THEME_BUILTIN_NAMES = ["light", "dark", "workbench", "ink", "rainbow"] as const;
export type ThemeBuiltinName = (typeof THEME_BUILTIN_NAMES)[number];

/** `system` follows the OS; the UI picks `light` or `dark` from `prefers-color-scheme`. */
export const THEME_SYSTEM = "system";

export const BUILTIN_THEMES: Record<ThemeBuiltinName, ThemePalette> = {
    light: light as ThemePalette,
    dark: dark as ThemePalette,
    workbench: workbench as ThemePalette,
    ink: ink as ThemePalette,
    /** The silly one: the palette is static; the UI animates its accent and its titles. */
    rainbow: rainbow as ThemePalette,
};

/** A custom theme's name is its file name without `.json`. */
export const THEME_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export type PaletteCheck =
    | { ok: true; palette: ThemePalette }
    | { ok: false; missing: string[]; reason: string };

/**
 * Checks a parsed JSON value against `ThemePalette`. `missing` lists every key that is
 * absent or not a non-empty string, as `terminal.red` for the terminal block. Unknown keys
 * pass; a theme may carry extra colours a later UI uses.
 */
export function validate_palette(input: unknown): PaletteCheck {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return { ok: false, missing: [...PALETTE_COLOR_KEYS, "terminal"], reason: "not an object" };
    }
    const record = input as Record<string, unknown>;
    const missing: string[] = [];
    for (const key of PALETTE_COLOR_KEYS) {
        if (!is_color(record[key])) {
            missing.push(key);
        }
    }
    for (const key of LAYER_COLOR_KEYS) {
        if (key in record && !is_color(record[key])) {
            missing.push(key);
        }
    }
    const terminal = record["terminal"];
    if (typeof terminal !== "object" || terminal === null || Array.isArray(terminal)) {
        missing.push("terminal");
    } else {
        const block = terminal as Record<string, unknown>;
        for (const key of TERMINAL_COLOR_KEYS) {
            if (!is_color(block[key])) {
                missing.push(`terminal.${key}`);
            }
        }
    }
    if (missing.length > 0) {
        return { ok: false, missing, reason: `missing ${missing.join(", ")}` };
    }
    return { ok: true, palette: input as ThemePalette };
}

function is_color(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

/** How far under the fill code and logs stand, as a WCAG contrast ratio. */
const WELL_STEP = 1.07;
/** A sunk tone keeps this share of the fill, so a near-black theme's code is not black. */
const SINK_FLOOR = 45;
/** The share of the fill the band keeps; the rest of it is the text's colour. */
const BAND_KEEP = 90;
/**
 * The share of `warn` the dimmed state mark keeps in a dark and in a light scheme; the rest
 * is the fill. The mark then stands 3:1 or more on the fill and 1.6:1 or more from the full
 * tone in every built-in. A light fill is nearer the warn tone, so it keeps more.
 */
const WARN_DIM_KEEP = { dark: 65, light: 72 };

/**
 * Fills layer tokens a theme did not set. A set key is kept as written.
 *
 * The window and its cards have one fill, and the edge of a card makes the structure
 * (the operator, 2026-12-04, with a picture of another editor: "can we make our app depth
 * and color look more like this - right now our colors feel unbalanced and the depth
 * feels wrong"). Around the fill there is one step each way and one band:
 *
 * - `bg_pane` is the fill, and `bg_chrome`, the window itself, is the same colour.
 * - `bg_raised` is the lighter step: a tab row, a button, a hovered row, what floats.
 *   `bg_group` is the same colour; it is the name the tab rows and the heads use.
 * - `bg_well` is the darker step, for code and logs only: the fill darkened until it
 *   stands 1.07:1 under it, keeping at least 45% of it. Nothing is darker.
 * - `bg_hover` is the band of a selected row and the hover of a button or a menu's row:
 *   the fill with 10% of `text` mixed in, so it differs from both steps in either scheme.
 *
 * `bg` and `surface` are the file's two base tones, read by lightness: the darker is the
 * fill and the lighter is the lighter step, so a light file whose `surface` is a grey
 * under a white `bg` gets a grey fill and white raised things.
 *
 * Direct: `line` = `border`, `text_2` = `muted`, `focus` = `accent`.
 * Dark (`bg` luma under 0.5, or a non-hex `bg`): `line_soft` mixes `border` 55% into
 * `bg`, `text_3` mixes `muted` 65% into `bg`, `accent_fill` mixes `accent` 55% toward
 * black, `accent_select` mixes `accent` 22% into `bg`, `text_strong`, the tone of a
 * title, mixes `text` 55% toward white.
 * Light: `line_soft` mixes `border` 40% into `bg`, `text_3` mixes `muted` 72% into `bg`,
 * `accent_fill` mixes `accent` 82% toward black, `accent_select` mixes `accent` 14% into
 * `bg`, `text_strong` mixes `text` 55% toward black.
 * Either scheme: `info` mixes `accent` 40% into `ok`; `merged`, the tone of a merged
 * pull request, is the terminal block's `magenta`, the violet every theme file has;
 * `on_accent`, the text on `accent_fill`, is white, as it was before a file could name it;
 * `warn_dim`, the tone of a state's mark he has seen and of a warning, mixes `warn` 65% (72%
 * in a light scheme) into the fill.
 * State tints stay in CSS.
 *
 * The built-in `dark`, `light`, `workbench` and `ink` set the accent's keys themselves: their
 * accent has no hue (the operator, 2026-12-04: "i dont want the blue everywhere", and of the
 * study's third treatment, "a light almost white grey steel color"). In a dark one the primary
 * fill is the accent itself, with the fill's own tone as the text on it, so a file that copies
 * one keeps that pair. A file that names a coloured accent gets the mixes above.
 *
 * Two hex colours mix to a hex colour. Any other colour mixes to a `color-mix()` the
 * browser resolves, and a fill that is not hex sinks by a fixed share instead of a ratio.
 */
export function derive_layers(palette: ThemePalette): ThemeLayers {
    const bg = palette.bg;
    const dark = is_dark_background(bg);
    const pick = (key: LayerColorKey, derived: string): string => {
        const given = palette[key];
        return given !== undefined && given.trim().length > 0 ? given : derived;
    };
    const [lower, upper] = by_lightness(bg, palette.surface);
    const bg_pane = pick("bg_pane", lower);
    const bg_raised = pick("bg_raised", upper);
    return {
        bg_chrome: pick("bg_chrome", bg_pane),
        bg_pane,
        bg_group: pick("bg_group", bg_raised),
        bg_raised,
        bg_hover: pick("bg_hover", mix(bg_pane, BAND_KEEP, palette.text)),
        bg_well: pick("bg_well", sink(bg_pane, WELL_STEP, dark)),
        line: pick("line", palette.border),
        line_soft: pick("line_soft", mix(palette.border, dark ? 55 : 40, bg)),
        text_strong: pick("text_strong", mix(palette.text, 55, dark ? "white" : "black")),
        text_2: pick("text_2", palette.muted),
        text_3: pick("text_3", mix(palette.muted, dark ? 65 : 72, bg)),
        accent_fill: pick("accent_fill", mix(palette.accent, dark ? 55 : 82, "black")),
        on_accent: pick("on_accent", "#ffffff"),
        accent_select: pick("accent_select", mix(palette.accent, dark ? 22 : 14, bg)),
        focus: pick("focus", palette.accent),
        info: pick("info", mix(palette.accent, 40, palette.ok)),
        merged: pick("merged", palette.terminal.magenta),
        warn_dim: pick(
            "warn_dim",
            mix(palette.warn, dark ? WARN_DIM_KEEP.dark : WARN_DIM_KEEP.light, bg_pane),
        ),
    };
}

type Channels = [number, number, number];

/** `#rgb` or `#rrggbb`, and the two names the mixes use; null for any other colour. */
function channels_of(color: string): Channels | null {
    const text = color.trim();
    if (text === "black") {
        return [0, 0, 0];
    }
    if (text === "white") {
        return [255, 255, 255];
    }
    const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text);
    if (match === null) {
        return null;
    }
    const digits = match[1] ?? "";
    const wide = digits.length === 3
        ? digits.split("").map((char) => char + char).join("")
        : digits;
    const channel = (at: number): number => parseInt(wide.slice(at, at + 2), 16);
    return [channel(0), channel(2), channel(4)];
}

function hex_of(channels: Channels): string {
    return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG relative luminance of a hex colour; null for a colour only the browser resolves. */
export function luminance_of(color: string): number | null {
    const channels = channels_of(color);
    return channels === null ? null : luminance(channels);
}

function luminance([red, green, blue]: Channels): number {
    return 0.2126 * gamma_decoded(red / 255)
        + 0.7152 * gamma_decoded(green / 255)
        + 0.0722 * gamma_decoded(blue / 255);
}

/** `from` with `percent` of it kept and the rest taken from `to`, channel by channel. */
function blend(from: Channels, percent: number, to: Channels): Channels {
    const share = percent / 100;
    const channel = (at: 0 | 1 | 2): number => from[at] * share + to[at] * (1 - share);
    return [channel(0), channel(1), channel(2)];
}

function mix(color: string, percent: number, into: string): string {
    const from = channels_of(color);
    const to = channels_of(into);
    if (from === null || to === null) {
        return `color-mix(in srgb, ${color} ${percent}%, ${into})`;
    }
    return hex_of(blend(from, percent, to));
}

/** The two colours, darker first. A colour that is not hex leaves the pair as written. */
function by_lightness(first: string, second: string): [string, string] {
    const one = channels_of(first);
    const two = channels_of(second);
    if (one === null || two === null || luminance(one) <= luminance(two)) {
        return [first, second];
    }
    return [second, first];
}

/**
 * `color` darkened until it stands `ratio` under itself, keeping at least `SINK_FLOOR`
 * percent of it. The search is over the share kept, which the ratio falls with.
 */
function sink(color: string, ratio: number, dark: boolean): string {
    const from = channels_of(color);
    if (from === null) {
        return mix(color, dark ? 75 : 97, "black");
    }
    const target = (luminance(from) + 0.05) / ratio - 0.05;
    let low = SINK_FLOOR;
    let high = 100;
    for (let round = 0; round < 16; round += 1) {
        const middle = (low + high) / 2;
        if (luminance(blend(from, middle, [0, 0, 0])) > target) {
            high = middle;
        } else {
            low = middle;
        }
    }
    return mix(color, low, "black");
}

/** Hex only. A named or mixed `bg` is treated as dark, the built-in default. */
function is_dark_background(bg: string): boolean {
    const channels = channels_of(bg);
    return channels === null || luminance(channels) < 0.5;
}

function gamma_decoded(channel: number): number {
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/** One theme `GET /themes` lists. */
export interface ThemeEntry {
    name: string;
    source: "builtin" | "user";
    palette: ThemePalette;
}

/** A `~/.spinner/themes/<name>.json` that did not validate; not listed under `themes`. */
export interface InvalidTheme {
    name: string;
    path: string;
    /** Keys absent or not a colour string; empty when the file did not parse. */
    missing: string[];
    reason: string;
}

/** `GET /themes`. */
export interface ThemesResponse {
    themes: ThemeEntry[];
    invalid: InvalidTheme[];
}

/**
 * `~/.spinner/settings.yaml`: the operator's preferences, which the UI and the desktop read.
 * The daemon's own configuration (`pi_bin`, `port`, Slack) stays in `config.yaml`.
 */
/** `Settings.agents.github`: what a lead may do on GitHub. */
export type GithubAccess = "guarded" | "full";

/** One integration the Settings page can switch. Absent `enabled` means on. */
export interface Settings {
    /** `system`, `light`, `dark`, or the name of a `~/.spinner/themes/<name>.json`. */
    theme: string;
    /**
     * False: the machine marks stand still, as under the system's reduced motion. Absent or
     * true: they move.
     */
    motion?: boolean;
    /** `provider/model` for an agent that names none. Absent: pi decides. */
    default_model?: string;
    /** Thinking level for an agent that names none. Absent: pi decides. */
    default_thinking?: ThinkingLevel;
    /**
     * `provider/model` for the agents a lead starts: the workers it adds that name none, and
     * its pi-subagents children that name none. Absent: a worker takes `default_model`, and
     * a child takes what the operator's pi settings give it.
     */
    subagent_model?: string;
    /** Thinking level for the same agents. Absent: as for `subagent_model`. */
    subagent_thinking?: ThinkingLevel;
    /**
     * Project path or name for a new session that names none. The new-session form
     * preselects it. Absent: no project.
     */
    default_project?: string;
    /** Projects whose previews open the service directly until the operator asks to sign in. */
    manual_preview_projects?: string[];
    agents?: {
        /**
         * What a session's lead may do on GitHub from its shell. `guarded` (the default): the
         * extension refuses `git push`, `gh pr create|merge|review|close|comment` and a
         * writing `gh api`; the operator does those. `full`: the lead does them as the
         * operator. Slack posts, `land` and `close` stay the operator's either way.
         */
        github?: GithubAccess;
    };
    /**
     * One block per plugin, by plugin id (`plugin.ts`). The plugin owns its block and says
     * what it means; the base stores it and reads nothing inside.
     */
    integrations?: Record<string, PluginBlock>;
    /**
     * Defaults for sessions. `spend_limit_usd` is the spending limit a session uses when
     * it names none of its own. Absent or 0 means no limit.
     */
    sessions?: {
        spend_limit_usd?: number;
    };
    /**
     * Named dock layouts. Absent is fine. The daemon keeps at most 20, drops a
     * malformed entry, and checks only that `tree` is bounded JSON. The UI
     * reads a version-2 dock state or upgrades a revision-1 tree.
     */
    layouts?: LayoutSetting[];
    /**
     * The repositories the Skills page browses, as URLs. Absent: the two collections pi's
     * documentation names (`SKILL_SOURCES_DEFAULT`). An empty list is a list with no source.
     */
    skill_sources?: string[];
}

/** One saved dock layout. `tree` is the dock state, or a revision-1 tree. */
export interface LayoutSetting {
    name: string;
    tree: LayoutJson;
}

export type LayoutJson =
    | string
    | number
    | boolean
    | null
    | LayoutJson[]
    | { [key: string]: LayoutJson };

export const SETTINGS_DEFAULT: Settings = { theme: THEME_SYSTEM };

/** `GET /settings` and `PUT /settings` (the body is the whole document). */
export interface SettingsResponse {
    settings: Settings;
    /** `~/.spinner/settings.yaml`, whether or not it exists yet. */
    path: string;
}

/** The tokens the style-guide page swatches. Kept in step with the first block of styles.css. */

export const STYLE_GUIDE_TOKENS = [
    "bg-chrome",
    "bg-pane",
    "bg-group",
    "bg-raised",
    "bg-hover",
    "bg-well",
    "line",
    "line-soft",
    "text-strong",
    "text",
    "text-2",
    "text-3",
    "accent",
    "accent-fill",
    "on-accent",
    "on-fail",
    "accent-select",
    "focus",
    "ok",
    "warn",
    "fail",
    "info",
    "merged",
    "warn-dim",
    "ok-tint",
    "warn-tint",
    "fail-tint",
    "info-tint",
] as const;

export type StyleGuideToken = (typeof STYLE_GUIDE_TOKENS)[number];

/** Title, body, secondary, hint. */
export const TEXT_TOKENS: readonly StyleGuideToken[] = [
    "text-strong", "text", "text-2", "text-3",
];
/**
 * The surfaces text stands on: the fill, the lighter step and the darker step. `bg-chrome`
 * and `bg-group` are the same colours as the fill and the lighter step unless a theme file
 * sets them apart, and `bg-hover` is the band, a state and not a surface.
 */
export const LAYER_TOKENS = ["bg-pane", "bg-raised", "bg-well"] as const;

/** The four tones of the surfaces, each with what it is for. */
export const TONES: readonly { token: StyleGuideToken; use: string }[] = [
    { token: "bg-pane", use: "the fill: the window and every card" },
    { token: "bg-raised", use: "the lighter step: a tab row, a button, a hovered row, a menu" },
    { token: "bg-well", use: "the darker step: code and logs" },
    { token: "bg-hover", use: "the band: the selected row, a hovered button" },
];

/** Names of the custom properties in the design-token block, before the terminal colours. */
export function designTokenNames(css: string): string[] {
    const start = css.indexOf(":root {");
    const terminal = css.indexOf("--terminal-foreground");
    const block = css.slice(start, terminal);
    return [...block.matchAll(/--([a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? "");
}

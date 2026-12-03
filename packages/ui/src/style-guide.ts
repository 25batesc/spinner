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
    "accent-select",
    "focus",
    "ok",
    "warn",
    "fail",
    "info",
    "merged",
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
/** The surfaces text stands on. `bg-hover` is a state of raised, so it is not one. */
export const LAYER_TOKENS = [
    "bg-chrome", "bg-pane", "bg-group", "bg-raised", "bg-well",
] as const;

/** Names of the custom properties in the design-token block, before the terminal colours. */
export function designTokenNames(css: string): string[] {
    const start = css.indexOf(":root {");
    const terminal = css.indexOf("--terminal-foreground");
    const block = css.slice(start, terminal);
    return [...block.matchAll(/--([a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? "");
}

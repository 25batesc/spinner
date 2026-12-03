/** The tokens the style-guide page swatches. Kept in step with the first block of styles.css. */

export const STYLE_GUIDE_TOKENS = [
    "bg-chrome",
    "bg-pane",
    "bg-raised",
    "bg-well",
    "line",
    "line-soft",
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

export const TEXT_TOKENS = ["text", "text-2", "text-3"] as const;
export const LAYER_TOKENS = ["bg-chrome", "bg-pane", "bg-raised", "bg-well"] as const;

/** Names of the custom properties in the design-token block, before the terminal colours. */
export function designTokenNames(css: string): string[] {
    const start = css.indexOf(":root {");
    const terminal = css.indexOf("--terminal-foreground");
    const block = css.slice(start, terminal);
    return [...block.matchAll(/--([a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? "");
}

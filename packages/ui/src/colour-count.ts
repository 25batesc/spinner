/** Counts palette leaks: a literal colour or a radius outside the token scale. */

const NAMED = [
    "white", "black", "red", "blue", "green", "yellow", "orange", "purple",
    "gray", "grey", "transparent", "currentcolor",
];

export interface ColourCounts {
    colors: number;
    radii: number;
}

export interface ColourAllowlist {
    [file: string]: ColourCounts;
}

const DEFINITION = /--[a-z0-9-]+\s*:\s*[^;]+;/g;

/**
 * A custom-property definition is a token, so its own value is not a leak: `--line: #2f2f2f`.
 * A definition that mixes a literal in is one: `color-mix(in srgb, var(--bg-pane) 80%,
 * black)` makes a colour no token names, so each literal inside a `color-mix()` counts.
 */
export function colourCounts(css: string): ColourCounts {
    const body = css.replace(DEFINITION, "");
    let colors = literalColours(body);
    for (const block of body.match(/\{[^{}]*\}/g) ?? []) {
        for (const part of block.split(";")) {
            if (isColourProperty(part)) {
                colors += namedIn(withoutReferences(part));
            }
        }
    }
    for (const definition of css.match(DEFINITION) ?? []) {
        for (const mixed of definition.match(/color-mix\(.*/gs) ?? []) {
            const literal = withoutReferences(mixed);
            colors += literalColours(literal) + namedIn(literal);
        }
    }
    return { colors, radii: radiiOutsideTokens(css) };
}

/** A token's name may hold a colour's (`--terminal-blue`); the reference is not a literal. */
function withoutReferences(text: string): string {
    return text.replace(/var\([^)]*\)/g, "");
}

function literalColours(text: string): number {
    return count(text, /#[0-9a-fA-F]{3,8}\b/g) + count(text, /rgba?\(/g) + count(text, /hsla?\(/g);
}

export function parseAllowlist(text: string): ColourAllowlist {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("colour allowlist is not an object");
    }
    const allow: ColourAllowlist = {};
    for (const [file, value] of Object.entries(parsed)) {
        allow[file] = countsOf(value, file);
    }
    return allow;
}

function countsOf(value: unknown, file: string): ColourCounts {
    if (!isCounts(value)) {
        throw new Error(`${file} allowlist entry needs colors and radii`);
    }
    return value;
}

function isCounts(value: unknown): value is ColourCounts {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    // SAFETY: the predicate checks both fields before the caller uses them.
    const record = value as { colors?: unknown; radii?: unknown };
    return typeof record.colors === "number" && typeof record.radii === "number";
}

function isColourProperty(part: string): boolean {
    return /(color|background|border|fill|stroke|outline|shadow)\s*:/i.test(part);
}

function namedIn(part: string): number {
    let found = 0;
    for (const name of NAMED) {
        const pattern = new RegExp(`\\b${name}\\b`, "gi");
        found += part.match(pattern)?.length ?? 0;
    }
    return found;
}

function radiiOutsideTokens(css: string): number {
    let radii = 0;
    for (const raw of css.match(/border-radius\s*:\s*[^;]+/g) ?? []) {
        for (const bit of raw.split(/\s+/).slice(1)) {
            if (isTokenRadius(bit)) {
                continue;
            }
            if (/\d/.test(bit)) {
                radii += 1;
            }
        }
    }
    return radii;
}

function isTokenRadius(bit: string): boolean {
    return bit.startsWith("var(") || bit === "0" || bit === "0px" || bit === "4px" || bit === "6px";
}

function count(text: string, pattern: RegExp): number {
    return text.match(pattern)?.length ?? 0;
}

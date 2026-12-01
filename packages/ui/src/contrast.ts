/** WCAG contrast of two CSS colours. The style guide computes this from computed tokens. */

export interface Rgb {
    red: number;
    green: number;
    blue: number;
}

export function contrastRatio(foreground: string, background: string): number {
    const fore = relativeLuminance(parseColor(foreground));
    const back = relativeLuminance(parseColor(background));
    const lighter = Math.max(fore, back);
    const darker = Math.min(fore, back);
    return (lighter + 0.05) / (darker + 0.05);
}

export function parseColor(input: string): Rgb {
    const text = input.trim();
    const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text);
    if (hex !== null) {
        const digits = hex[1] ?? "";
        const wide = digits.length === 3
            ? digits.split("").map((char) => char + char).join("")
            : digits;
        return {
            red: parseInt(wide.slice(0, 2), 16),
            green: parseInt(wide.slice(2, 4), 16),
            blue: parseInt(wide.slice(4, 6), 16),
        };
    }
    const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(text);
    if (rgb !== null) {
        return { red: Number(rgb[1]), green: Number(rgb[2]), blue: Number(rgb[3]) };
    }
    throw new Error(`not a colour: ${input}`);
}

function relativeLuminance(color: Rgb): number {
    const red = gammaDecoded(color.red / 255);
    const green = gammaDecoded(color.green / 255);
    const blue = gammaDecoded(color.blue / 255);
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function gammaDecoded(channel: number): number {
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

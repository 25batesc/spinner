// Rules for tables an agent writes in the chat: a cell of running prose keeps a readable
// minimum width when another column holds something that does not wrap (such as a file
// card), while short labels and single tokens stay compact so small tables do not grow.

/** CSS class placed on a chat table cell whose content is running prose. */
export const PROSE_CELL_CLASS = "chat-cell-prose";

/**
 * Shortest running-text cell that earns the prose floor (~24 characters of words). Cells
 * shorter than this already fit on one line without squeezing and must not inflate compact
 * multi-column tables.
 */
export const PROSE_CELL_MIN_CHARS = 24;

/**
 * True when `text` (a table cell's visible text outside file cards) is running prose: at
 * least `PROSE_CELL_MIN_CHARS` characters across more than one word. Single unbroken tokens
 * such as URLs, paths or hashes return false so they do not force narrow columns wide.
 */
export function isProseCell(text: string): boolean {
    const normalized = text.trim().replace(/\s+/g, " ");
    return normalized.length >= PROSE_CELL_MIN_CHARS && normalized.includes(" ");
}

/**
 * Rounds a chat table's natural width up to the next even integer pixel so centring it
 * inside an even-width `.table-slot` puts both edges on whole pixels without adding scroll.
 */
export function snapTableWidth(width: number): number {
    return Math.ceil(Math.ceil(width) / 2) * 2;
}

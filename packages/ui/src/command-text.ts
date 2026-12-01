// What an install command looks like on a card or a job line. The job log keeps the raw
// line (`running PATH=… npm install …`); the operator sees the program and its arguments.

/** About one card's width. A longer command is cut. */
export const COMMAND_SHOWN_MAX = 60;

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/**
 * Strips a leading `running`, leading `VAR=value` assignments and long absolute paths
 * (kept as their last segment). The program and its arguments stay.
 */
export function cleanCommand(text: string): string {
    let rest = text.trim();
    if (rest.startsWith("running ")) {
        rest = rest.slice("running ".length).trim();
    }
    const tokens = rest.split(/\s+/).filter((token) => token.length > 0);
    let index = 0;
    while (index < tokens.length && ASSIGNMENT.test(tokens[index] ?? "")) {
        index += 1;
    }
    const kept = tokens.slice(index).map(shortenPaths).join(" ");
    if (kept.length <= COMMAND_SHOWN_MAX) {
        return kept;
    }
    return `${kept.slice(0, COMMAND_SHOWN_MAX - 1)}…`;
}

/** The program and its first argument, for a card that has no room for the flags. */
export function commandBrief(text: string): string {
    const cleaned = cleanCommand(text);
    return cleaned.split(/\s+/).slice(0, 2).join(" ");
}

function shortenPaths(token: string): string {
    if (!token.includes("/") || token.startsWith("-")) {
        return token;
    }
    const parts = token.split("/").filter((part) => part.length > 0);
    const last = parts[parts.length - 1];
    return last ?? token;
}

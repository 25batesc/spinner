// `Run` beside a command an agent wrote in the chat (the operator, 2026-12-07: "in cases like
// this can we give a nifty 'run command' button next to the command? so i dont need to go
// anywhere to run i t"): which code block is a command, what the shell is sent for it, where
// the shell starts, and which click counts. Pure: `markdown.ts` draws the control,
// `AgentChat.tsx` takes its click, and `terminalDock.tsx` opens the terminal.
import { TERMINAL_SLOTS_MAX } from "@spinner/protocol";

/** A longer block gets no control: that much is a script to read, not a line to run. */
export const RUN_CHARS_MAX = 4000;
/** A second click this soon after one that ran is the end of a double click. */
export const RUN_CLICK_GAP_MS = 1000;

export const RUN_TITLE = "Run in a new terminal";
export const RUN_FULL_TITLE =
    `All ${TERMINAL_SLOTS_MAX} Terminal panels are in use. Close one to run a command.`;

/** The languages of a block that holds what a shell reads. */
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "shell", "zsh"]);
/** The languages of a block that shows a terminal, where `$ ` stands before a command. */
const PROMPTED: ReadonlySet<string> = new Set(["console", "terminal"]);

/**
 * The command of a fenced block, as its lines; null for a block that is none. A block in a
 * shell's language or a terminal's is a command, and so is one line with no language: an
 * agent often gives a single command without one. A terminal's block shows `$ ` before each
 * line he would type, which is not part of it.
 */
export function commandOf(lang: string, code: string): string | null {
    const name = lang.toLowerCase();
    const text = code.replace(/\n+$/, "");
    if (text.trim() === "" || text.length > RUN_CHARS_MAX) {
        return null;
    }
    if (PROMPTED.has(name)) {
        return text.split("\n").map((line) => line.replace(/^\$ /, "")).join("\n");
    }
    return SHELLS.has(name) || (name === "" && !text.includes("\n")) ? text : null;
}

/** What he would type for the command: each line, and Enter after each. */
export function typedCommand(command: string): string {
    return `${command.split("\n").join("\r")}\r`;
}

/**
 * Where the shell starts: the place of the agent that wrote the command (`repo`, the key of
 * its worktree) when that is a place a terminal can start in, else the session directory.
 */
export function runPlace(repo: string | undefined, places: readonly { where: string }[]): string {
    return repo !== undefined && places.some((place) => place.where === repo) ? repo : "session";
}

/** True for a click that runs: the first, or one `RUN_CLICK_GAP_MS` after the last that ran. */
export function runsOnClick(lastRanMs: number | null, nowMs: number): boolean {
    return lastRanMs === null || nowMs - lastRanMs >= RUN_CLICK_GAP_MS;
}

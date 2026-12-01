// Named limits for the operator's shells. Each one is a bound so a loop, a buffer or a
// child cannot grow without a ceiling. The comments say why the number is that size.

/** Eight shells in one session is enough to keep a few repos open. More would crowd the strip. */
export const SESSION_TERMINALS_MAX = 8;

/** Twenty-four across every session: three full sessions, then the operator closes one. */
export const TERMINALS_TOTAL_MAX = 24;

/** Tail kept per shell, so a reconnect replays a screenful without holding the whole history. */
export const SCROLLBACK_BYTES = 256 * 1024;

/** A burst of tiny writes must not grow the chunk list without bound. */
export const SCROLLBACK_CHUNKS_MAX = 256;

/** One keystroke frame. Larger is refused: a paste that big is not a terminal. */
export const INPUT_FRAME_BYTES_MAX = 64 * 1024;

/** A control frame is a resize. Anything longer is not one, and is closed. */
export const CONTROL_FRAME_BYTES_MAX = 1024;

/** A client this far behind is dropped so its socket cannot stall the pty. */
export const SOCKET_LAG_BYTES_MAX = 1024 * 1024;

/** How many sockets may watch one shell. Two windows, plus a spare. */
export const SOCKETS_PER_TERMINAL_MAX = 8;

export const COLS_MIN = 2;
export const COLS_MAX = 500;
export const ROWS_MIN = 1;
export const ROWS_MAX = 200;
export const COLS_DEFAULT = 80;
export const ROWS_DEFAULT = 24;

/** An exited shell stays so the page can still show its last screen. Then it is forgotten. */
export const EXITED_KEEP_MS = 30 * 60 * 1000;

/** SIGHUP, then this wait, then SIGKILL. A shell should be gone well inside it. */
export const GROUP_HANGUP_WAIT_MS = 2_000;

export const GROUP_POLL_MS = 50;

export const GROUP_POLLS_MAX = GROUP_HANGUP_WAIT_MS / GROUP_POLL_MS;

/** The env file is a short list of names. A larger file is not read whole. */
export const ENV_FILE_BYTES_MAX = 64 * 1024;

/** A place label on a tab. Longer names are cut so the strip stays one line. */
export const TITLE_CHARS_MAX = 24;

export function clamp_size(
    cols: number | undefined,
    rows: number | undefined,
): { cols: number; rows: number } {
    const next_cols = Number.isInteger(cols) ? cols : COLS_DEFAULT;
    const next_rows = Number.isInteger(rows) ? rows : ROWS_DEFAULT;
    return {
        cols: Math.min(COLS_MAX, Math.max(COLS_MIN, next_cols ?? COLS_DEFAULT)),
        rows: Math.min(ROWS_MAX, Math.max(ROWS_MIN, next_rows ?? ROWS_DEFAULT)),
    };
}

// Named limits for the operator's shells. Each one is a bound so a loop, a buffer or a
// child cannot grow without a ceiling. The comments say why the number is that size.

/**
 * "As many as we want", with a ceiling on memory. Sixty-four shells in one session is past
 * what a dock can show (sixteen panels of four tabs each); nobody meets it in normal use.
 */
export const SESSION_TERMINALS_MAX = 64;

/**
 * Across every session. Each shell keeps `SCROLLBACK_BYTES`, so the host holds at most
 * 256 x 256 KiB = 64 MiB of scrollback, and 256 ptys stay well under the macOS default
 * of 511 (`kern.tty.ptmx_max`).
 */
export const TERMINALS_TOTAL_MAX = 256;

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

/** A slot is a dock panel id such as `terminal-12`. Longer is not one. */
export const SLOT_CHARS_MAX = 16;

/**
 * One frame between the daemon and the terminal host: header and body together. The
 * largest honest frame is a `create` with the shell's whole environment (macOS caps argv
 * plus environment at 1 MiB) or a replay of `SCROLLBACK_BYTES`. Two MiB holds either.
 */
export const FRAME_BYTES_MAX = 2 * 1024 * 1024;

/**
 * The host exits by itself after this long with no terminal and no client. Ten minutes
 * covers a daemon upgrade and restart with room to spare, and still frees the process on
 * a home where the terminal is not used.
 */
export const HOST_IDLE_EXIT_MS = 10 * 60 * 1000;

/** Output the host may queue for a daemon that does not read. Past it the client is dropped. */
export const HOST_CLIENT_LAG_BYTES_MAX = 16 * 1024 * 1024;

/** A connection to the host says `hello` within this, or the host closes it. */
export const HOST_HELLO_WAIT_MS = 5_000;

/** Connections that have not said `hello` yet. The daemon opens one at a time. */
export const HOST_GREETING_MAX = 4;

/** The host's log is truncated past this size. It holds starts, exits and errors only. */
export const HOST_LOG_BYTES_MAX = 1024 * 1024;

/** How long the daemon waits for the host's answer to one request. Ending a shell takes
 * up to two `GROUP_HANGUP_WAIT_MS`, so the bound is above that. */
export const HOST_REPLY_WAIT_MS = 10_000;

/** Requests the daemon may have unanswered at once. Past it a request is refused. */
export const HOST_PENDING_MAX = 1024;

/** A new host writes its record and listens within this many polls, or the start failed. */
export const HOST_START_POLLS_MAX = 100;

export const HOST_START_POLL_MS = 50;

/** After the connection drops the daemon tries this many times to find the host again. */
export const HOST_RECONNECT_TRIES_MAX = 5;

export const HOST_RECONNECT_WAIT_MS = 300;

/** The daemon asks the host for a sign of life this often; no answer drops the link. */
export const HOST_PING_MS = 20_000;

/**
 * Bytes of a Unix socket path. macOS holds 104 with the final NUL, so a home with a long
 * path gets a short socket path under the system temp directory instead.
 */
export const SOCKET_PATH_BYTES_MAX = 103;

/** The record files are a few hundred bytes plus one line per shell. A larger file is not ours. */
export const RECORD_BYTES_MAX = 256 * 1024;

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

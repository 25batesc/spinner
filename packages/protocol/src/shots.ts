// Pictures an agent takes (the operator's ask of 2026-12-04: "since AI agents cannot see
// what they create, taking screenshots and reviewing them is vitally important"). The
// `screenshot` tool is one call of `POST /sessions/:dir/shots`: the daemon takes the
// picture with a headless browser, saves it under `artifacts/shots/` and answers the file
// and the PNG, which the extension hands to the model inside the tool's answer. This file
// holds the shapes and the bounds the daemon and the extension must agree on; it uses no
// `node:` module.

/** Where the pictures go, relative to the session directory: one folder per UTC day. */
export const SHOTS_DIR = "artifacts/shots";
/** One line per picture, appended. Relative to the session directory. */
export const SHOT_INDEX = `${SHOTS_DIR}/index.jsonl`;

export const SHOT_WIDTH_MIN = 320;
export const SHOT_WIDTH_MAX = 2560;
export const SHOT_HEIGHT_MIN = 320;
export const SHOT_HEIGHT_MAX = 1600;
/** The window when a call names none, in CSS pixels. */
export const SHOT_SIZE_DEFAULT = "1440x900";

export const SHOT_THEMES = ["dark", "light"] as const;
export type ShotTheme = (typeof SHOT_THEMES)[number];
export const SHOT_THEME_DEFAULT: ShotTheme = "dark";

/** Device pixels per CSS pixel. 2 is the operator's practice: a file sharp enough to judge. */
export const SHOT_SCALES = [1, 2] as const;
export type ShotScale = (typeof SHOT_SCALES)[number];
export const SHOT_SCALE_DEFAULT: ShotScale = 2;

export const SHOT_PAIRS = ["before", "after"] as const;
export type ShotPair = (typeof SHOT_PAIRS)[number];

/** A label is part of the file's name. */
export const SHOT_LABEL_PATTERN = /^[a-z0-9-]{1,40}$/;
/** A selector, a path, a file and a URL are at most this long. */
export const SHOT_SELECTOR_CHARS_MAX = 300;
export const SHOT_TARGET_CHARS_MAX = 2000;

/**
 * One picture is at most this large. The count and the total of a session's pictures have
 * no bound (the operator's decision of 2026-12-04); this one keeps a single runaway capture
 * from filling the disk.
 */
export const SHOT_BYTES_MAX = 32 * 1024 * 1024;
/**
 * A picture larger than this is saved but not put inside the tool's answer: pi writes an
 * answer as one JSON line, and the daemon reads its lines up to 16 MiB. The answer then
 * names the file and says to open it with `read`, which shrinks it.
 */
export const SHOT_INLINE_BYTES_MAX = 8 * 1024 * 1024;
/** A page has this long from its start to its picture. */
export const SHOT_PAGE_MS = 20_000;
/** Pictures taken at one time, and calls that wait for a turn; past both, a call is refused. */
export const SHOT_RUNNING_MAX = 4;
export const SHOT_WAITING_MAX = 16;
/** The console errors and failed requests an answer carries. */
export const SHOT_CONSOLE_LINES_MAX = 10;
export const SHOT_CONSOLE_LINE_CHARS_MAX = 200;
/** A page's title in an answer and in the index. */
export const SHOT_TITLE_CHARS_MAX = 200;

/**
 * Body of `POST /sessions/:dir/shots`, and the arguments of the `screenshot` tool. Exactly
 * one of `service`, `file` and `url` names what to look at.
 */
export interface ShotRequest {
    /** A service of the session's stack that has a host; `path` is on that host. */
    service?: string;
    /** With `service`: a path on its host. `/` when absent. */
    path?: string;
    /**
     * An HTML file: relative to the session directory, or absolute inside the session
     * directory or one of the session's worktrees.
     */
    file?: string;
    /** An `http:` or `https:` address. */
    url?: string;
    /** `<width>x<height>` in CSS pixels; `SHOT_SIZE_DEFAULT` when absent. */
    size?: string;
    theme?: ShotTheme;
    scale?: ShotScale;
    /** The picture is this element's box, scrolled into view. */
    selector?: string;
    /** A selector that must match before the picture is taken. */
    wait?: string;
    pair?: ShotPair;
    label?: string;
}

/** What a picture shows, as its index line records it. */
export type ShotTarget =
    | { kind: "service"; service: string; path: string }
    | { kind: "file"; file: string }
    | { kind: "url"; url: string };

/** `POST /sessions/:dir/shots`: the saved picture, and its bytes for the extension. */
export interface ShotResponse {
    /** Relative to the session directory: `artifacts/shots/<day>/<name>.png`. */
    file: string;
    /** The page's address after redirects. */
    url: string;
    title: string;
    /** The window in CSS pixels. */
    width: number;
    height: number;
    scale: ShotScale;
    theme: ShotTheme;
    bytes: number;
    /** Console errors and failed requests since load, bounded in count and length. */
    console_errors: string[];
    /** Sentences the agent should read with the picture: a sign-in that was not done. */
    notes: string[];
    /** The PNG as base64. */
    png: string;
}

/** A worktree as it was when a picture was taken. */
export interface ShotWorktree {
    repo: string;
    /** `git rev-parse HEAD`. */
    commit: string;
    /** True when `git status` lists a change, an untracked file included. */
    dirty: boolean;
}

/**
 * One line of `artifacts/shots/index.jsonl`. A later step reads it to tell if a picture is
 * older than the code it shows, and to pick the pictures of one change.
 */
export interface ShotIndexLine {
    /** Relative to the session directory. */
    file: string;
    agent: string;
    target: ShotTarget;
    /** The page's address after redirects. */
    url: string;
    title: string;
    width: number;
    height: number;
    scale: ShotScale;
    theme: ShotTheme;
    selector: string | null;
    pair: ShotPair | null;
    label: string | null;
    bytes: number;
    /** ISO 8601, UTC. */
    time: string;
    /** The id of the change that was checked out. Absent in a session without worktrees. */
    change?: string;
    /** The repo key of the worktree the agent works in, when it has one. */
    repo?: string;
    /** The session's worktrees at that moment. Absent in a session without worktrees. */
    worktrees?: ShotWorktree[];
}

/** `1440x900` as numbers, or null when the text is not a size within the bounds. */
export function parse_shot_size(text: string): { width: number; height: number } | null {
    const match = /^(\d{3,4})x(\d{3,4})$/.exec(text);
    if (match === null) {
        return null;
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    const fits =
        width >= SHOT_WIDTH_MIN &&
        width <= SHOT_WIDTH_MAX &&
        height >= SHOT_HEIGHT_MIN &&
        height <= SHOT_HEIGHT_MAX;
    return fits ? { width, height } : null;
}

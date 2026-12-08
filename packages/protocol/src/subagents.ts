// The lead's subagents. A lead whose pi has pi-subagents can start child agents inside its
// own pi. The daemon cannot see them as agents, so it reads the status files pi-subagents
// writes under the session and shows each step as a row of the agents table with its state,
// tokens and cost; the cost ledger prices their transcripts the same way.
//
// Until 2026-11-30 Spinner also fetched Google's Elephant-Goldfish Model (EGM) at a pinned
// commit, generated an agent file per EGM persona and gave the skills to every lead. That
// code is gone (the operator's ruling: keep the skills as plain pi skills). The names here
// still say `goldfish`, EGM's word for a fresh-context subagent, and the run directory keeps
// its name, because sessions on disk have it.

/** The pi package that gives the lead the `subagent` tool. Without it no row shows. */
export const SUBAGENTS_PACKAGE = "pi-subagents";

/**
 * The session subdirectory that is the lead's `PI_SUBAGENTS_TEMP_ROOT`. The name is from the
 * EGM time; a session written then has its runs there.
 */
export const SUBAGENT_RUNS_DIR = "egm-runs";

export type GoldfishState = "queued" | "running" | "done" | "failed" | "stopped";

/** One subagent step of the lead. */
export interface GoldfishView {
    run: string;
    step: number;
    agent: string;
    persona: string | null;
    state: GoldfishState;
    model: string | null;
    tokens: number;
    usd: number;
    started: string | null;
    /** ISO 8601 when the step finished; null while running or unknown (older runs). */
    ended?: string | null;
    last_activity: string | null;
    transcript: boolean;
}

/** The watcher polls a session's runs this often while it watches the session. */
export const GOLDFISH_POLL_MS = 2_000;
/** The watcher keeps polling this long after the lead's last `agent.settled`. */
export const GOLDFISH_SETTLE_POLL_MS = 30_000;
/** The watcher reads at most this many run directories per session, the newest. */
export const GOLDFISH_RUNS_MAX = 200;

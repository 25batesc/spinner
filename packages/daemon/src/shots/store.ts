// Where a picture is kept: `artifacts/shots/<YYYYMMDD>/<name>.png` in the session directory,
// and one line of `artifacts/shots/index.jsonl`. A folder per UTC day, so that no folder
// grows without end: the Library lists a bounded number of entries. Nothing here counts or
// prunes the pictures (the operator's decision of 2026-12-04); the folder is his to clean.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SHOTS_DIR, SHOT_INDEX } from "@spinner/protocol";
import type {
    SessionSummary,
    ShotIndexLine,
    ShotPair,
    ShotTheme,
    ShotWorktree,
} from "@spinner/protocol";
import type { GitRunner } from "../pipeline/github-write.js";
import { ShotRefused } from "./engine.js";

/** Names tried for one picture: the plain one, then `-2` to this number. */
const NAME_TRIES_MAX = 200;
/** Worktrees one index line records. */
const WORKTREES_MAX = 16;

/** The parts of a picture's name, each already safe for a file name. */
export interface ShotName {
    time: Date;
    agent: string;
    /** The service, `file`, or the URL's host. */
    source: string;
    /** The call's label, or the view the target names. */
    view: string;
    width: number;
    theme: ShotTheme;
    pair: ShotPair | null;
}

/** `20261204` and `153012-lead-web-settings-1440-dark-after`: names that sort by time. */
export function shot_name(name: ShotName): { day: string; stem: string } {
    const stamp = name.time.toISOString().replace(/[-:]/g, "");
    const pair = name.pair === null ? "" : `-${name.pair}`;
    return {
        day: stamp.slice(0, 8),
        stem:
            `${stamp.slice(9, 15)}-${name.agent}-${name.source}-${name.view}-` +
            `${name.width}-${name.theme}${pair}`,
    };
}

/**
 * Writes the picture and answers its path relative to the session directory. A name that
 * exists gets a counter, so two pictures of one view in one second are both kept.
 */
export function save_shot(session_path: string, name: ShotName, png: Buffer): string {
    const { day, stem } = shot_name(name);
    mkdirSync(join(session_path, SHOTS_DIR, day), { recursive: true });
    for (let attempt = 1; attempt <= NAME_TRIES_MAX; attempt += 1) {
        const file = `${SHOTS_DIR}/${day}/${attempt === 1 ? stem : `${stem}-${attempt}`}.png`;
        try {
            writeFileSync(join(session_path, file), png, { flag: "wx" });
            return file;
        } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
                throw error;
            }
        }
    }
    throw new ShotRefused(
        `${NAME_TRIES_MAX} pictures of this view were taken in one second; take this one ` +
            "again in a moment, or give it a `label`.",
        429,
    );
}

export function append_index(session_path: string, line: ShotIndexLine): void {
    appendFileSync(join(session_path, SHOT_INDEX), `${JSON.stringify(line)}\n`);
}

/**
 * What a later step needs to tell if a picture is older than the code it shows: the change
 * that is checked out, and the commit and dirty flag of each worktree. Empty for a session
 * without worktrees. A worktree git cannot read is left out.
 */
export async function worktree_facts(
    summary: SessionSummary,
    agent: string,
    git: GitRunner,
): Promise<Pick<ShotIndexLine, "change" | "repo" | "worktrees">> {
    const repos = Object.entries(summary.session.repos ?? {})
        .filter(([, repo]) => repo.worktree !== undefined)
        .slice(0, WORKTREES_MAX);
    if (repos.length === 0) {
        return {};
    }
    const read = async ([key, repo]: (typeof repos)[number]): Promise<ShotWorktree | null> => {
        const path = resolve(summary.path, repo.worktree ?? "");
        try {
            const commit = (await git(path, ["rev-parse", "HEAD"])).trim();
            const status = await git(path, ["status", "--porcelain"]);
            return { repo: key, commit, dirty: status.trim().length > 0 };
        } catch {
            return null;
        }
    };
    const worktrees = (await Promise.all(repos.map(read))).filter((entry) => entry !== null);
    const facts: Pick<ShotIndexLine, "change" | "repo" | "worktrees"> = {
        // A file written before changes existed reads as `c1` (`Session.change`).
        change: summary.session.change?.id ?? "c1",
        worktrees,
    };
    const own = summary.session.agents?.[agent]?.repo;
    if (own !== undefined && repos.some(([key]) => key === own)) {
        facts.repo = own;
    }
    return facts;
}

// The home remembers the newest build that has used it (`<home>/build.json`). An older
// daemon, or a side branch, must not start over that home: it would rewrite `settings.yaml`
// and `session.yaml` through a schema that drops fields it does not know. The order is git
// ancestry, not the mtime of `dist/main.js`, because a stale checkout can be built later.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HomeBuildRecord } from "@spinner/protocol";
import type { BuildIdentity } from "./config.js";
import type { SpinnerHome } from "./home.js";

/**
 * sysexits `EX_CONFIG`. spinnerd already uses 0, 1, 2 (bad config), 3 (another daemon)
 * and 70 (a failed assertion). The CLI treats this code as the refusal sentence, not a crash.
 */
export const EXIT_OLDER_BUILD = 78;

/** Bound for the one ancestry git call. A timeout is "git cannot answer", not a refusal. */
export const GIT_ANCESTRY_TIMEOUT_MS = 5_000;

/** What the guard compares. `commit` is the full 40-character sha, or null outside git. */
export interface BuildStamp {
    commit: string | null;
    version: string;
    commit_time: string | null;
}

/**
 * The injected git answer. `ancestor` means the recorded commit is an ancestor of this one
 * (`git merge-base --is-ancestor <recorded> <own>` would exit 0). `older` means this commit
 * is an ancestor of the recorded one. `side` means neither (a side branch, or no common
 * ancestor). `unknown` means git could not answer (no git, exit 128, or the timeout).
 */
export type AncestryAnswer =
    | { status: "ancestor" }
    | { status: "not_ancestor"; relation: "older" | "side" }
    | { status: "unknown" };

export type HomeBuildVerdict =
    | { action: "start"; rewrite: boolean; note: string | null }
    | { action: "refuse"; relation: "older" | "side"; sentence: string };

export interface HomeBuildRead {
    record: HomeBuildRecord | null;
    /** Set when the file exists but cannot be used. A missing file leaves this null. */
    error: string | null;
}

export interface HomeBuildCheck {
    action: "start" | "refuse";
    /** The refusal sentence, when `action` is `refuse`. */
    sentence: string | null;
    /** One log line: unreadable record, override, or an order that could not be checked. */
    log: string | null;
}

const SHA = /^[0-9a-f]{40}$/;
const REFUSAL_PREFIX = "This Spinner build (";

export function stamp_of(build: BuildIdentity): BuildStamp {
    return {
        commit: build.commit_full,
        version: build.version,
        commit_time: build.commit_time,
    };
}

/**
 * Whether this build may use the home. `ancestry` is injected so the git call stays in the
 * caller: one call, with `GIT_ANCESTRY_TIMEOUT_MS`.
 *
 * 1. No record: start, and the caller writes one. An unreadable record is this row too; the
 *    caller says so in the log.
 * 2. Same commit: start. The record stays.
 * 3. Both commits known and the recorded commit is an ancestor: start, and rewrite the record.
 * 4. Both commits known and it is not: refuse. `older` when this commit is an ancestor of the
 *    recorded one; `side` for a side branch or for histories with no common ancestor.
 * 5. Git cannot answer, or a commit is missing: compare `version`. A lower version refuses as
 *    older. A higher version starts and rewrites. Equal versions compare `commit_time` the
 *    same way. If either side of a comparison is missing or not a version or a time, start
 *    and set `note`: the order could not be checked. The record stays, so it is never moved
 *    backwards.
 */
export function home_build_verdict(
    own: BuildStamp,
    recorded: HomeBuildRecord | null,
    ancestry: AncestryAnswer,
    home_path: string,
): HomeBuildVerdict {
    if (recorded === null) {
        return { action: "start", rewrite: true, note: null };
    }
    if (own.commit !== null && own.commit === recorded.commit) {
        return { action: "start", rewrite: false, note: null };
    }
    if (own.commit !== null && recorded.commit !== null && ancestry.status !== "unknown") {
        if (ancestry.status === "ancestor") {
            return { action: "start", rewrite: true, note: null };
        }
        return refuse(own, recorded, ancestry.relation, home_path);
    }
    return by_version(own, recorded, home_path);
}

/**
 * One `git merge-base <recorded> <own>`. The allow check is exactly
 * `git merge-base --is-ancestor <recorded> <own>`: exit 0 iff the printed base is the
 * recorded commit. The same output distinguishes an older build from a side branch, so the
 * wording does not need a second git call. Exit 1 (no common ancestor) refuses as a side
 * branch. Exit 128, a missing git, or the timeout is `unknown`.
 */
export function ancestry_between(
    recorded: string,
    own: string,
    checkout: string,
): AncestryAnswer {
    try {
        const base = execFileSync("git", ["merge-base", recorded, own], {
            cwd: checkout,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: GIT_ANCESTRY_TIMEOUT_MS,
        }).trim();
        if (base === recorded) {
            return { status: "ancestor" };
        }
        if (base === own) {
            return { status: "not_ancestor", relation: "older" };
        }
        return { status: "not_ancestor", relation: "side" };
    } catch (error) {
        if (command_status(error) === 1) {
            return { status: "not_ancestor", relation: "side" };
        }
        return { status: "unknown" };
    }
}

/** Read the record once. The caller decides and writes before anything else can change it. */
export function read_home_build(home: SpinnerHome): HomeBuildRead {
    const path = join(home.root, "build.json");
    if (!existsSync(path)) {
        return { record: null, error: null };
    }
    try {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!is_home_build(parsed)) {
            return { record: null, error: `${path} is not a build record` };
        }
        return { record: parsed, error: null };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { record: null, error: `${path} could not be read (${message})` };
    }
}

/** Temp file then rename, so a reader never sees half a record. */
export function write_home_build(home: SpinnerHome, record: HomeBuildRecord): void {
    const path = join(home.root, "build.json");
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 });
    renameSync(temporary, path);
}

/**
 * The start-sequence check. Reads the record once, asks git once when both commits are
 * known and different, then either writes this build or refuses. `allow_older` starts
 * without moving the record. The caller prints `sentence` or `log` and, on a refusal,
 * exits `EXIT_OLDER_BUILD` before it writes anything else.
 */
export function check_home_build(
    home: SpinnerHome,
    own: BuildStamp,
    checkout: string,
    allow_older: boolean,
    now: string,
): HomeBuildCheck {
    const read = read_home_build(home);
    const verdict = verdict_against(own, read.record, checkout, home.root);
    if (verdict.action === "refuse") {
        if (allow_older) {
            const choice =
                `spinnerd: running over newer data in ${home.root} ` +
                "because SPINNER_ALLOW_OLDER_BUILD=1; the recorded build stays";
            return { action: "start", sentence: null, log: choice };
        }
        return { action: "refuse", sentence: verdict.sentence, log: null };
    }
    if (verdict.rewrite) {
        write_home_build(home, {
            commit: own.commit,
            version: own.version,
            commit_time: own.commit_time,
            written: now,
        });
    }
    return { action: "start", sentence: null, log: start_log(read, verdict.note) };
}

/** The same decision `check_home_build` makes, without writing. `restart` uses this. */
export function verdict_against(
    own: BuildStamp,
    recorded: HomeBuildRecord | null,
    checkout: string,
    home_path: string,
): HomeBuildVerdict {
    return home_build_verdict(own, recorded, ancestry_for(recorded, own, checkout), home_path);
}

/**
 * The refusal sentence, when `text` carries one. The CLI and the desktop app key off this.
 * The log is appended to, so the LAST sentence is the one of this start: an earlier refusal
 * above it names builds that are no longer the two in question.
 */
export function refusal_sentence(text: string): string | null {
    const lines = text.split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const trimmed = (lines[index] ?? "").trim();
        if (trimmed.startsWith(REFUSAL_PREFIX)) {
            return trimmed;
        }
    }
    return null;
}

/** Set in the launch agent's environment by `spinner daemon install`. */
export const UNDER_LAUNCHD_ENV = "SPINNER_UNDER_LAUNCHD";

/**
 * The exit code of a refused start. Under launchd the agent has `KeepAlive` with
 * `SuccessfulExit` false: any other code than 0 is started again every few seconds, and a
 * refusal is the same answer each time. So a refusal there exits 0 and the log holds the
 * sentence once.
 */
export function refusal_exit_code(env: NodeJS.ProcessEnv): number {
    return env[UNDER_LAUNCHD_ENV] === "1" ? 0 : EXIT_OLDER_BUILD;
}

function ancestry_for(
    recorded: HomeBuildRecord | null,
    own: BuildStamp,
    checkout: string,
): AncestryAnswer {
    if (recorded?.commit == null || own.commit === null || recorded.commit === own.commit) {
        return { status: "unknown" };
    }
    return ancestry_between(recorded.commit, own.commit, checkout);
}

function by_version(
    own: BuildStamp,
    recorded: HomeBuildRecord,
    home_path: string,
): HomeBuildVerdict {
    const versions = compare_versions(own.version, recorded.version);
    if (versions === null) {
        return unchecked(home_path);
    }
    if (versions < 0) {
        return refuse(own, recorded, "older", home_path);
    }
    if (versions > 0) {
        return { action: "start", rewrite: true, note: null };
    }
    const times = compare_times(own.commit_time, recorded.commit_time);
    if (times === null) {
        return unchecked(home_path);
    }
    if (times < 0) {
        return refuse(own, recorded, "older", home_path);
    }
    if (times > 0) {
        return { action: "start", rewrite: true, note: null };
    }
    return { action: "start", rewrite: false, note: null };
}

function unchecked(home_path: string): HomeBuildVerdict {
    return {
        action: "start",
        rewrite: false,
        note:
            `could not check whether this build is newer than the one recorded for ${home_path}; ` +
            "starting",
    };
}

function refuse(
    own: BuildStamp,
    recorded: HomeBuildRecord,
    relation: "older" | "side",
    home_path: string,
): HomeBuildVerdict {
    const how = relation === "older" ? "is older than" : "is not a later version of";
    const sentence =
        `This Spinner build (${label(own.commit, own.version)}) ${how} ` +
        `the one that last used ${home_path} (${label(recorded.commit, recorded.version)}); ` +
        "start the newer Spinner, or set SPINNER_ALLOW_OLDER_BUILD=1 to run this one anyway.";
    return { action: "refuse", relation, sentence };
}

function label(commit: string | null, version: string): string {
    const short = commit === null ? "no git" : commit.slice(0, 7);
    return `${short}, ${version}`;
}

function start_log(read: HomeBuildRead, note: string | null): string | null {
    if (read.error !== null) {
        return `spinnerd: ${read.error}; starting and recording this build`;
    }
    return note === null ? null : `spinnerd: ${note}`;
}

function compare_versions(own: string, recorded: string): -1 | 0 | 1 | null {
    const left = parse_version(own);
    const right = parse_version(recorded);
    if (left === null || right === null) {
        return null;
    }
    for (let index = 0; index < 3; index += 1) {
        const a = left[index] ?? 0;
        const b = right[index] ?? 0;
        if (a !== b) {
            return a < b ? -1 : 1;
        }
    }
    return 0;
}

function parse_version(text: string): [number, number, number] | null {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(text);
    if (match === null) {
        return null;
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compare_times(own: string | null, recorded: string | null): -1 | 0 | 1 | null {
    if (own === null || recorded === null) {
        return null;
    }
    const left = Date.parse(own);
    const right = Date.parse(recorded);
    if (Number.isNaN(left) || Number.isNaN(right)) {
        return null;
    }
    if (left === right) {
        return 0;
    }
    return left < right ? -1 : 1;
}

function is_home_build(value: unknown): value is HomeBuildRecord {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const commit = Reflect.get(value, "commit");
    const version = Reflect.get(value, "version");
    const commit_time = Reflect.get(value, "commit_time");
    const written = Reflect.get(value, "written");
    const commit_ok = commit === null || (typeof commit === "string" && SHA.test(commit));
    const time_ok = commit_time === null || typeof commit_time === "string";
    return (
        commit_ok &&
        time_ok &&
        typeof version === "string" &&
        version.length > 0 &&
        typeof written === "string" &&
        written.length > 0
    );
}

function command_status(error: unknown): number | null {
    if (typeof error !== "object" || error === null || !("status" in error)) {
        return null;
    }
    const status = error.status;
    return typeof status === "number" ? status : null;
}

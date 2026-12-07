// What a long tool call does: works, does nothing, or sleeps on purpose. One command of a
// lead ran for 21 hours (2026-12-06): a browser script with no time limit that never
// returned, while three messages of the operator waited on it. His words: "this session
// seems stuck". A time limit on a command was proposed and he refused it ("the timeout
// seems like it will complicate longer running processes"); ending an idle command was
// proposed and he broke it with one case ("what if a command to run a test is run and the
// test takes 2 hours so the agent sleeps to check the results in 2 hours?"). So Spinner
// tells him and stops nothing.
//
// THIS MODULE IS READ-ONLY. It reads one `ps` table and decides. It sends no signal to any
// process, not to a step, not to an agent, and not to its own `ps` (no time limit and no
// output limit that would end it): a wait on purpose and a hang look the same from outside,
// and he decides with Stop. Do not add a kill here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { basename } from "node:path";
import type { StepState } from "@spinner/protocol";

/** The unit of every bound of the watch. A proof with real processes shortens it. */
export const STEP_MINUTE_MS = 60_000;

/** One `ps` table per this many minutes, for all agents together. */
export const STEP_SAMPLE_EVERY_MINUTES = 1;

/** A call younger than this is not sampled: nearly every call ends in seconds. */
export const STEP_SAMPLE_AFTER_MINUTES = 2;

/**
 * CPU time above this share of one core in a window is work: 1.2 s in a minute. An idle
 * dev server and an idle browser stay under it; a compile or a test run is far over.
 */
export const STEP_CPU_ACTIVE_SHARE = 0.02;

/** Two samples further apart than this many intervals decide nothing: the machine slept. */
export const STEP_JUMP_SAMPLES = 3;

/** Rows of one `ps` table. A longer table is not read and every step stays unknown. */
export const PROCESS_ROWS_MAX = 8_192;

/** Bytes of one `ps` table held: 1 KB a row. */
const PROCESS_TABLE_BYTES_MAX = PROCESS_ROWS_MAX * 1024;

/** `ps` says a start to the second, and pi starts the shell just after its event. */
const CALL_START_SLACK_MS = 2_000;

/** A sleep's end computed from two samples differs by the second `ps` rounds to. */
const SLEEP_END_SLACK_MS = 2_000;

/**
 * The environment variable that sets how long one minute of the watch lasts, in ms. For a
 * proof with a real hung process, which would otherwise take 17 minutes. It is read from
 * the daemon's environment and from nowhere else: a setting would be a second bound, and
 * the operator decided on one.
 */
export const STEP_MINUTE_ENV = "SPINNER_TEST_STEP_MINUTE_MS";

/** The watch's minute from the environment, or undefined when it is unset or not a time. */
export function step_minute_of(env: NodeJS.ProcessEnv): number | undefined {
    const value = Number(env[STEP_MINUTE_ENV] ?? "");
    return Number.isInteger(value) && value > 0 ? value : undefined;
}

export interface ProcessRow {
    pid: number;
    ppid: number;
    /** CPU time used so far, user and system. */
    cpu_ms: number;
    /** When it started, in ms since the epoch, to the second. */
    started: number;
    command: string;
}

/** The whole process table, or null when it could not be read. */
export type ProcessSampler = () => Promise<ProcessRow[] | null>;

/** The processes of one running call at one time. */
export interface StepSample {
    at: number;
    processes: ProcessRow[];
}

/** A call that does nothing: idle, or asleep on purpose until `until`. */
export type QuietVerdict = { kind: "idle" } | { kind: "sleeping"; until: number };

export type StepVerdict = { kind: "active" } | QuietVerdict;

/**
 * What the call did between two samples. Active: pi sent an event of the call after the
 * first sample (output), or the processes used more CPU than `STEP_CPU_ACTIVE_SHARE`, or a
 * process appeared (a loop of `sleep 30` and a check starts one each round). Otherwise
 * idle; and sleeping when all that runs besides shells is plain `sleep`, until the last
 * one ends.
 */
export function step_verdict(
    before: StepSample,
    after: StepSample,
    last_event_at: number,
): StepVerdict {
    assert.ok(after.at > before.at, "the second sample must be the later one");
    const known = new Map<number, number>();
    for (const row of before.processes) {
        known.set(row.pid, row.cpu_ms);
    }
    let cpu_ms = 0;
    for (const row of after.processes) {
        const earlier = known.get(row.pid);
        if (earlier === undefined) {
            return { kind: "active" };
        }
        cpu_ms += Math.max(0, row.cpu_ms - earlier);
    }
    const window_ms = after.at - before.at;
    if (last_event_at > before.at || cpu_ms > window_ms * STEP_CPU_ACTIVE_SHARE) {
        return { kind: "active" };
    }
    const until = sleep_end(after.processes);
    return until !== null && until > after.at ? { kind: "sleeping", until } : { kind: "idle" };
}

const SHELLS: readonly string[] = ["sh", "bash", "zsh", "dash", "ksh", "fish"];

/** A unit of `sleep` in seconds. `d` and `infinity` are not a plain sleep. */
const SLEEP_UNITS = { s: 1, m: 60, h: 3600 } as const;

/** The seconds of `sleep 7200`, `sleep 5m`, `sleep 1.5h`; null for any other command. */
export function plain_sleep_seconds(command: string): number | null {
    const words = command.trim().split(/\s+/);
    if (words.length !== 2 || basename(words[0] ?? "") !== "sleep") {
        return null;
    }
    const match = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(words[1] ?? "");
    if (match === null) {
        return null;
    }
    const unit = match[2] === "m" || match[2] === "h" ? match[2] : "s";
    return Number(match[1]) * SLEEP_UNITS[unit];
}

function is_shell(command: string): boolean {
    const program = basename(command.trim().split(/\s+/)[0] ?? "");
    // A login shell is `-zsh`.
    return SHELLS.includes(program.replace(/^-/, ""));
}

/** When the last plain sleep ends, or null when anything but shells and sleeps runs. */
function sleep_end(processes: readonly ProcessRow[]): number | null {
    let end: number | null = null;
    for (const row of processes) {
        const seconds = plain_sleep_seconds(row.command);
        if (seconds === null) {
            if (!is_shell(row.command)) {
                return null;
            }
            continue;
        }
        end = Math.max(end ?? 0, row.started + seconds * 1000);
    }
    return end;
}

/** What the daemon holds of one agent's running call between samples. */
export interface StepWatch {
    call: string;
    sample: StepSample;
    /** Since when no sample saw activity. A sleep on purpose is not idle time. */
    quiet_since: number;
    /** Null while the call works or is not known yet. */
    state: QuietVerdict | null;
    /** The operator was told about this call. One notification a call. */
    notified: boolean;
}

/** `watch` after one more sample of the call `call`. A new call starts a new watch. */
export function watch_step(
    watch: StepWatch | undefined,
    call: string,
    sample: StepSample,
    last_event_at: number,
    every_ms: number,
): StepWatch {
    if (watch === undefined || watch.call !== call) {
        return { call, sample, quiet_since: sample.at, state: null, notified: false };
    }
    const window_ms = sample.at - watch.sample.at;
    // A clock that went back decides as little as one that jumped ahead.
    if (window_ms <= 0 || window_ms > STEP_JUMP_SAMPLES * every_ms) {
        return { ...watch, sample, quiet_since: sample.at, state: null };
    }
    const verdict = step_verdict(watch.sample, sample, last_event_at);
    if (verdict.kind === "idle") {
        return { ...watch, sample, state: verdict };
    }
    if (verdict.kind === "active") {
        return { ...watch, sample, quiet_since: sample.at, state: null };
    }
    const held = watch.state?.kind === "sleeping" ? watch.state.until : null;
    const same = held !== null && Math.abs(held - verdict.until) <= SLEEP_END_SLACK_MS;
    const state = same ? watch.state : verdict;
    return { ...watch, sample, quiet_since: sample.at, state };
}

/** The view's field for a watch, or null while the call works or is not known. */
export function step_state_of(watch: StepWatch): StepState | null {
    if (watch.state === null) {
        return null;
    }
    if (watch.state.kind === "sleeping") {
        return { kind: "sleeping", until: new Date(watch.state.until).toISOString() };
    }
    return { kind: "idle", since: new Date(watch.quiet_since).toISOString() };
}

/** `a step has done nothing for 15 min`: the notification, after the session's title. */
export function step_idle_message(minutes: number): string {
    return `a step has done nothing for ${minutes} min`;
}

/**
 * The processes below `root` that started with the call or after it. One that ran before
 * (a helper pi keeps) is not of this step, and would keep a plain `sleep` from reading as
 * one. A visited set stops a cycle in bad data; no recursion.
 */
export function processes_below(
    table: readonly ProcessRow[],
    root: number,
    call_started: number,
): ProcessRow[] {
    const children = new Map<number, ProcessRow[]>();
    for (const row of table) {
        const siblings = children.get(row.ppid);
        if (siblings === undefined) {
            children.set(row.ppid, [row]);
        } else {
            siblings.push(row);
        }
    }
    const below: ProcessRow[] = [];
    const visited = new Set<number>([root]);
    const queue = [root];
    for (let head = 0; head < queue.length && head < PROCESS_ROWS_MAX; head += 1) {
        for (const row of children.get(queue[head] ?? -1) ?? []) {
            if (visited.has(row.pid)) {
                continue;
            }
            visited.add(row.pid);
            queue.push(row.pid);
            if (row.started >= call_started - CALL_START_SLACK_MS) {
                below.push(row);
            }
        }
    }
    return below;
}

/** The columns of the table, the same on macOS and Linux (procps). */
const PS_ARGS = ["-axo", "pid=,ppid=,time=,etime=,command="] as const;

/**
 * A time as `ps` prints it, in ms, or null. CPU time is `162:26.63` on macOS (minutes) and
 * `1-02:03:04` on Linux; elapsed time is `[[DD-]HH:]MM:SS` on both. Two parts are minutes
 * and seconds, three are hours, minutes and seconds.
 */
export function parse_ps_time(text: string): number | null {
    const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text);
    if (match === null) {
        return null;
    }
    const hours = Number(match[1] ?? 0) * 24 + Number(match[2] ?? 0);
    const seconds = (hours * 60 + Number(match[3] ?? 0)) * 60 + Number(match[4] ?? 0);
    return Math.round(seconds * 1000);
}

/**
 * The rows of one `ps` table taken at `at`, or null when it has more than
 * `PROCESS_ROWS_MAX` rows. A line that is not a row (a zombie has no command) is skipped.
 */
export function parse_process_table(text: string, at: number): ProcessRow[] | null {
    const lines = text.trimEnd().split("\n");
    if (lines.length > PROCESS_ROWS_MAX) {
        return null;
    }
    const rows: ProcessRow[] = [];
    for (const line of lines) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
        const cpu_ms = parse_ps_time(match?.[3] ?? "");
        const elapsed_ms = parse_ps_time(match?.[4] ?? "");
        if (match === null || cpu_ms === null || elapsed_ms === null) {
            continue;
        }
        rows.push({
            pid: Number(match[1]),
            ppid: Number(match[2]),
            cpu_ms,
            started: at - elapsed_ms,
            command: match[5] ?? "",
        });
    }
    return rows;
}

/**
 * Reads the process table with `ps`. Null when `ps` is missing, fails, or prints more than
 * the bound. The child gets no time limit and no signal: output past the bound is dropped
 * and `ps` ends by itself.
 */
export const read_process_table: ProcessSampler = () =>
    new Promise((resolve) => {
        const child = spawn("ps", [...PS_ARGS], { stdio: ["ignore", "pipe", "ignore"] });
        const chunks: string[] = [];
        let bytes = 0;
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            bytes += chunk.length;
            if (bytes <= PROCESS_TABLE_BYTES_MAX) {
                chunks.push(chunk);
            }
        });
        child.once("error", () => resolve(null));
        child.once("close", (code) => {
            const whole = code === 0 && bytes <= PROCESS_TABLE_BYTES_MAX;
            resolve(whole ? parse_process_table(chunks.join(""), Date.now()) : null);
        });
    });

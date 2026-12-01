// Installs that used to block the lead. The fast job creates the worktrees and starts the
// lead; this job runs each install beside that turn. A daemon restart does not resume a
// half-done install: the running step is marked failed, and the operator retries.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
    LEAD_NAME, SETUP_INTERRUPTED, SETUP_STEPS_MAX, SPINNER_TEXT_PREFIX,
} from "@spinner/protocol";
import type { Job, SessionSetup, SessionSummary, SetupStep } from "@spinner/protocol";
import type { AgentManager } from "../agents/manager.js";
import type { SpinnerHome } from "../home.js";
import type { JobLog, JobRunner } from "../jobs/jobs.js";
import { list_sessions, read_session, write_session_field } from "../store/session-store.js";

/** One install may run this long, then its process group is killed. */
export const SETUP_STEP_TIMEOUT_MIN = 30;
export const SETUP_STEP_TIMEOUT_MS = SETUP_STEP_TIMEOUT_MIN * 60_000;

/** Output lines kept from one step. The rest is dropped; the process is not. */
export const SETUP_OUTPUT_LINES_MAX = 200;

/** Bytes kept from one step, so a noisy install cannot fill memory. */
const SETUP_OUTPUT_BYTES = 64 * 1024;

/** The failure notice stays one short line. */
const SETUP_NOTICE_CHARS = 180;

const DONE_NAME = "setup.done";
const FAILED_NAME = "setup.failed";

export interface SetupHostDeps {
    home: SpinnerHome;
    jobs: JobRunner;
    agents: AgentManager;
    now: () => Date;
    log: (line: string) => void;
    publish: (dir: string) => void;
}

/** Runs `setup` jobs and records their steps on the session. */
export class SetupHost {
    private readonly running = new Set<string>();
    private readonly children = new Map<string, ChildProcess>();
    private closing = false;
    private readonly now: () => Date;

    constructor(private readonly deps: SetupHostDeps) {
        this.now = deps.now;
    }

    /** Starts the job when `summary` has waiting steps. A second call does nothing. */
    begin(summary: SessionSummary): void {
        if (this.closing || this.running.has(summary.dir)) {
            return;
        }
        const setup = summary.session.setup;
        if (setup?.state !== "running") {
            return;
        }
        if (!setup.steps.some((step) => step.state === "waiting" || step.state === "running")) {
            return;
        }
        this.start(summary.dir);
    }

    /**
     * Runs failed and skipped steps again. Throws when a setup job already runs, or when
     * nothing failed: the route answers 409.
     */
    retry(dir: string): Job {
        if (this.closing || this.running.has(dir)) {
            throw new Error(`setup is already running for ${dir}`);
        }
        const read = read_session(this.deps.home, dir);
        assert.ok(read.ok, read.ok ? "" : read.error);
        const setup = read.summary.session.setup;
        if (setup === undefined || setup.state === "done" || setup.state === "running") {
            throw new Error("setup has nothing to retry");
        }
        const steps = setup.steps.map((step) => reopen(step));
        if (!steps.some((step) => step.state === "waiting")) {
            throw new Error("setup has nothing to retry");
        }
        const next: SessionSetup = { state: "running", started: this.now().toISOString(), steps };
        this.save(dir, next);
        return this.start(dir);
    }

    /** Kills install processes and marks a still-running setup interrupted. */
    close(): void {
        this.closing = true;
        for (const child of this.children.values()) {
            kill_group(child.pid);
        }
        interrupt_setups(this.deps.home, this.now());
    }

    /** Tells an idle lead about setups a restart interrupted. A busy lead is not woken. */
    async note_interrupted(dirs: readonly string[]): Promise<void> {
        for (const dir of dirs) {
            await this.tell(dir, `${SPINNER_TEXT_PREFIX}setup failed: ${SETUP_INTERRUPTED}.`);
        }
    }

    private start(dir: string): Job {
        assert.ok(!this.running.has(dir), `setup is already running for ${dir}`);
        this.running.add(dir);
        const read = read_session(this.deps.home, dir);
        assert.ok(read.ok, read.ok ? "" : read.error);
        clear_markers(read.summary.path);
        try {
            return this.deps.jobs.start("setup", dir, async (log) => {
                try {
                    const error = await this.run(dir, log);
                    if (error !== null && !this.closing) {
                        throw new Error(error);
                    }
                } finally {
                    this.running.delete(dir);
                    this.children.delete(dir);
                }
            }, { exclusive: false });
        } catch (error) {
            this.running.delete(dir);
            throw error;
        }
    }

    private async run(dir: string, log: JobLog): Promise<string | null> {
        const failures: { repo: string; error: string }[] = [];
        for (let guard = 0; guard < SETUP_STEPS_MAX && !this.closing; guard += 1) {
            const read = read_session(this.deps.home, dir);
            assert.ok(read.ok, read.ok ? "" : read.error);
            const setup = read.summary.session.setup;
            if (setup === undefined || setup.state !== "running") {
                return null;
            }
            const index = setup.steps.findIndex((step) => step.state === "waiting");
            if (index < 0) {
                break;
            }
            const step = setup.steps[index];
            assert.ok(step !== undefined);
            const outcome = await this.one_step(read.summary, setup, index, log);
            if (this.closing) {
                return null;
            }
            if (outcome !== null) {
                failures.push({ repo: step.repo, error: outcome });
            }
        }
        if (this.closing) {
            return null;
        }
        return await this.finish(dir, failures);
    }

    private async one_step(
        summary: SessionSummary,
        setup: SessionSetup,
        index: number,
        log: JobLog,
    ): Promise<string | null> {
        const step = setup.steps[index];
        assert.ok(step !== undefined);
        const started = this.now().toISOString();
        const running = replace_step(setup, index, { ...step, state: "running", started });
        this.save(summary.dir, running);
        const total = setup.steps.length;
        const command = step.command ?? "";
        log(`step ${index + 1} of ${total}: ${step.repo}: running ${command} since ${started}`);
        const outcome = await run_step(summary, step, (line) => log(`  ${line}`), (child) => {
            this.children.set(summary.dir, child);
        });
        this.children.delete(summary.dir);
        if (this.closing) {
            return null;
        }
        const seconds = elapsed_seconds(started, this.now());
        if (outcome === null) {
            this.save(summary.dir, replace_step(running, index, {
                ...step, state: "done", started, seconds,
            }));
            return null;
        }
        const failed = replace_step(running, index, {
            ...step, state: "failed", started, seconds, error: outcome,
        });
        this.save(summary.dir, skip_rest(failed, step.repo, index));
        return outcome;
    }

    private async finish(
        dir: string,
        failures: { repo: string; error: string }[],
    ): Promise<string | null> {
        const read = read_session(this.deps.home, dir);
        assert.ok(read.ok, read.ok ? "" : read.error);
        const setup = read.summary.session.setup;
        if (setup === undefined) {
            return null;
        }
        const finished = this.now().toISOString();
        if (failures.length === 0) {
            this.save(dir, { ...setup, state: "done", finished });
            write_marker(read.summary.path, DONE_NAME, "done");
            return null;
        }
        this.save(dir, { ...setup, state: "failed", finished });
        const notice = failure_notice(failures);
        write_marker(read.summary.path, FAILED_NAME, notice);
        await this.tell(dir, notice);
        return notice;
    }

    private save(dir: string, setup: SessionSetup): void {
        const read = read_session(this.deps.home, dir);
        assert.ok(read.ok, read.ok ? "" : read.error);
        read.summary.session.setup = setup;
        write_session_field(read.summary, "setup");
        this.deps.publish(dir);
    }

    private async tell(dir: string, text: string): Promise<void> {
        if (!this.deps.agents.has(dir, LEAD_NAME)) {
            return;
        }
        if (this.deps.agents.is_busy(dir, LEAD_NAME)) {
            // A turn already running is not woken. The line waits for its next prompt.
            this.deps.agents.queue_for_next_prompt(dir, LEAD_NAME, text);
            return;
        }
        await this.deps.agents.deliver_notice(dir, LEAD_NAME, text);
    }
}

/**
 * A setup left `running` had its process killed with the daemon. Marks that step failed
 * and later waiting steps skipped, so a retry runs them and a half-done install is not
 * started again in silence.
 */
export function interrupt_setups(home: SpinnerHome, now: Date): string[] {
    const marked: string[] = [];
    for (const summary of list_sessions(home).sessions) {
        const setup = summary.session.setup;
        if (setup?.state !== "running") {
            continue;
        }
        const steps = setup.steps.map((step) => {
            if (step.state === "running") {
                return { ...step, state: "failed" as const, error: SETUP_INTERRUPTED };
            }
            if (step.state === "waiting") {
                return { ...step, state: "skipped" as const };
            }
            return step;
        });
        summary.session.setup = {
            state: "failed",
            started: setup.started,
            finished: now.toISOString(),
            steps,
        };
        write_session_field(summary, "setup");
        rmSync(marker(summary.path, DONE_NAME), { force: true });
        write_marker(summary.path, FAILED_NAME, SETUP_INTERRUPTED);
        marked.push(summary.dir);
    }
    return marked;
}

/** Writes `setup: done` when the session has nothing to install. */
export function ensure_setup_done(summary: SessionSummary, now: Date): void {
    if (summary.session.setup !== undefined) {
        return;
    }
    const stamp = now.toISOString();
    summary.session.setup = { state: "done", started: stamp, finished: stamp, steps: [] };
    write_session_field(summary, "setup");
}

function reopen(step: SetupStep): SetupStep {
    if (step.state !== "failed" && step.state !== "skipped") {
        return step;
    }
    return {
        repo: step.repo,
        what: step.what,
        state: "waiting",
        ...(step.command === undefined ? {} : { command: step.command }),
        ...(step.dir === undefined ? {} : { dir: step.dir }),
    };
}

function replace_step(setup: SessionSetup, index: number, step: SetupStep): SessionSetup {
    const steps = setup.steps.map((item, at) => (at === index ? step : item));
    return { ...setup, steps };
}

function skip_rest(setup: SessionSetup, repo: string, from: number): SessionSetup {
    const steps = setup.steps.map((step, index) => {
        if (index > from && step.repo === repo && step.state === "waiting") {
            return { ...step, state: "skipped" as const };
        }
        return step;
    });
    return { ...setup, steps };
}

function failure_notice(failures: readonly { repo: string; error: string }[]): string {
    const bits = failures.map((item) => `${item.repo}: ${item.error}`);
    const text = `${SPINNER_TEXT_PREFIX}setup failed: ${bits.join("; ")}.`;
    if (text.length <= SETUP_NOTICE_CHARS) {
        return text;
    }
    return `${text.slice(0, SETUP_NOTICE_CHARS - 1)}…`;
}

function elapsed_seconds(started: string, now: Date): number {
    const ms = now.getTime() - Date.parse(started);
    return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : 0;
}

function marker(session_path: string, name: string): string {
    return join(session_path, "log", name);
}

function clear_markers(session_path: string): void {
    rmSync(marker(session_path, DONE_NAME), { force: true });
    rmSync(marker(session_path, FAILED_NAME), { force: true });
}

function write_marker(session_path: string, name: string, text: string): void {
    mkdirSync(join(session_path, "log"), { recursive: true });
    writeFileSync(marker(session_path, name), text.endsWith("\n") ? text : `${text}\n`);
}

interface StepOutcome {
    code: number | null;
    output: string;
    timed_out: boolean;
}

function run_step(
    summary: SessionSummary,
    step: SetupStep,
    log: (line: string) => void,
    track: (child: ChildProcess) => void,
): Promise<string | null> {
    const command = step.command;
    if (command === undefined || command.length === 0) {
        return Promise.resolve("no install command; install by hand in the worktree");
    }
    const cwd = step_cwd(summary, step);
    if (!existsSync(cwd)) {
        return Promise.resolve(`the install directory does not exist: ${cwd}`);
    }
    return new Promise((resolve_step) => {
        const child = spawn("sh", ["-c", command], {
            cwd,
            env: process.env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
        });
        track(child);
        let output = "";
        let lines = 0;
        let timed_out = false;
        const take = (chunk: Buffer): void => {
            output = `${output}${chunk.toString("utf8")}`.slice(-SETUP_OUTPUT_BYTES);
            for (const line of chunk.toString("utf8").split("\n")) {
                if (line.length === 0 || lines >= SETUP_OUTPUT_LINES_MAX) {
                    continue;
                }
                lines += 1;
                log(line);
            }
        };
        child.stdout?.on("data", take);
        child.stderr?.on("data", take);
        const timer = setTimeout(() => {
            timed_out = true;
            kill_group(child.pid);
        }, SETUP_STEP_TIMEOUT_MS);
        let settled = false;
        const done = (error: string | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve_step(error);
        };
        child.on("close", (code) => done(step_error({ code, output, timed_out })));
        child.on("error", (error) => done(`could not run the install: ${error.message}`));
    });
}

function step_error(outcome: StepOutcome): string | null {
    if (outcome.timed_out) {
        return `timed out after ${SETUP_STEP_TIMEOUT_MIN} minutes`;
    }
    if (outcome.code === 0) {
        return null;
    }
    const last = outcome.output
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const detail = last[last.length - 1];
    if (detail !== undefined) {
        return detail.length > 160 ? `${detail.slice(0, 159)}…` : detail;
    }
    return `exit code ${outcome.code ?? 1}`;
}

function step_cwd(summary: SessionSummary, step: SetupStep): string {
    const worktree = summary.session.repos[step.repo]?.worktree;
    assert.ok(worktree !== undefined, `setup: ${step.repo} has no worktree`);
    if (step.dir === undefined || step.dir === "." || step.dir === "") {
        return join(summary.path, worktree);
    }
    return join(summary.path, worktree, step.dir);
}

function kill_group(pid: number | undefined): void {
    if (pid === undefined) {
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // Already gone.
        }
    }
}

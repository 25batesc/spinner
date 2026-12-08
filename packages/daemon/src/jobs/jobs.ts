// Every action the daemon runs (`new`, `adopt`, `up`, `down`, `close`) is a job:
// one id, one action, one session, a bounded log, and exactly one `job.finished` event. The
// runner serializes jobs per session, bounds how many run at once, and keeps finished jobs in
// memory for `GET /jobs/:id`. Nothing here touches disk; the work function does.
import assert from "node:assert/strict";
import type { Job, JobAction, JobPlugin, SecretValue } from "@spinner/protocol";
import {
    JOBS_RECENT_MAX, PLUGIN_JOB_SECRETS_MAX, SECRET_VALUE_MIN, redact_values, secret_values,
} from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";

/** Lines a job keeps. A stack `up` with image builds prints a few hundred. */
export const JOB_LOG_LINES_MAX = 2_000;

/** Jobs that may run at the same time, across sessions. Docker and `gh` do not like more. */
export const JOBS_RUNNING_MAX = 8;

/** Finished jobs kept for `GET /jobs/:id`. Older ones are forgotten, oldest first. */
const JOBS_KEPT_MAX = 500;

export type JobLog = (line: string) => void;

/**
 * The work of a job. `set_session` names the session once an `adopt` job created it.
 * `add_secret` marks a value the work fetched at run time: it is replaced in every later
 * line of this job's log and in its error.
 */
export type JobWork = (
    log: JobLog,
    set_session: (dir: string) => void,
    add_secret: (value: string) => void,
) => Promise<void>;

export interface JobRunnerOptions {
    now?: () => Date;
    /** The environment whose secret values never reach a job log (#48); the daemon's own. */
    env?: Readonly<Record<string, string | undefined>>;
}

export interface JobStartOptions {
    /**
     * True (the default) holds the session: one job at a time on it. False for a job that
     * touches nothing of the session's state (a `review` runs a script on a PR URL), so
     * several run beside each other and beside an exclusive job.
     */
    exclusive?: boolean;
    /** Of a `plugin` job: whose it is, its title and its project. */
    plugin?: JobPlugin;
}

export class JobRunner {
    private readonly jobs = new Map<string, Job>();
    private readonly running_by_session = new Map<string, string>();
    private readonly held_sessions = new Map<string, string>();
    private running_count = 0;
    private next_id = 1;
    private readonly now: () => Date;
    /** Read once: a job's commands print what the daemon's environment holds (dogfood #48). */
    private readonly secrets: readonly SecretValue[];
    /** The values a running job marked secret, by job id; gone when the job ends. */
    private readonly job_secrets = new Map<string, SecretValue[]>();

    constructor(
        private readonly bus: EventBus,
        options: JobRunnerOptions = {},
    ) {
        this.now = options.now ?? (() => new Date());
        this.secrets = secret_values(options.env ?? process.env);
    }

    get(id: string): Job | null {
        return this.jobs.get(id) ?? null;
    }

    /** The running jobs plus the last `JOBS_RECENT_MAX` finished ones, oldest first. */
    recent(): Job[] {
        const all = [...this.jobs.values()];
        const running = all.filter((job) => job.state === "running");
        const finished = all.filter((job) => job.state !== "running").slice(-JOBS_RECENT_MAX);
        return [...finished, ...running].sort((a, b) => job_number(a.id) - job_number(b.id));
    }

    /** The id of the job running on `session`, or null. */
    running_on(session: string): string | null {
        return this.running_by_session.get(session) ?? null;
    }

    /**
     * Prevents any job (exclusive or not) from starting for `session` until the returned
     * release function runs. Used by `repo-update.ts` while git runs on a worktree.
     */
    hold_session(session: string, reason: string): () => void {
        assert.ok(!this.held_sessions.has(session), `session ${session} is already held`);
        this.held_sessions.set(session, reason);
        let released = false;
        return () => {
            if (!released) {
                released = true;
                this.held_sessions.delete(session);
            }
        };
    }

    /**
     * Starts a job and returns it at once, state `running`. Throws when the session already
     * has a running job or when too many jobs run: the caller turns that into a 409.
     */
    start(
        action: JobAction,
        session: string | null,
        work: JobWork,
        options: JobStartOptions = {},
    ): Job {
        const exclusive = options.exclusive ?? true;
        if (session !== null && this.held_sessions.has(session)) {
            const why = this.held_sessions.get(session) ?? "an operation";
            throw new Error(`session ${session} is busy (${why}); wait for it to end`);
        }
        if (exclusive && session !== null && this.running_by_session.has(session)) {
            const other = this.running_by_session.get(session);
            throw new Error(`session ${session} already has job ${other ?? "?"} running`);
        }
        if (this.running_count >= JOBS_RUNNING_MAX) {
            throw new Error(`${JOBS_RUNNING_MAX} jobs are running; try again later`);
        }
        const job: Job = {
            id: `j-${this.next_id}`,
            action,
            session,
            state: "running",
            started: this.now().toISOString(),
            finished: null,
            log: [],
            error: null,
            ...(options.plugin === undefined ? {} : { plugin: options.plugin }),
        };
        this.next_id += 1;
        this.jobs.set(job.id, job);
        this.forget_old();
        this.running_count += 1;
        if (exclusive && session !== null) {
            this.running_by_session.set(session, job.id);
        }
        this.bus.publish({ type: "job.started", ts: job.started, session, job: job.id, data: job });
        void this.run(job, work);
        return job;
    }

    private async run(job: Job, work: JobWork): Promise<void> {
        const log: JobLog = (line) => this.append(job, line);
        const set_session = (dir: string): void => {
            assert.ok(job.session === null, `job ${job.id} already belongs to ${job.session}`);
            assert.ok(!this.running_by_session.has(dir), `session ${dir} already has a job`);
            job.session = dir;
            this.running_by_session.set(dir, job.id);
        };
        const add_secret = (value: string): void => {
            const own = this.job_secrets.get(job.id) ?? [];
            // A short value would match ordinary text, as in `secret_values`.
            if (value.length >= SECRET_VALUE_MIN && own.length < PLUGIN_JOB_SECRETS_MAX) {
                this.job_secrets.set(job.id, [...own, { name: "secret", value }]);
            }
        };
        try {
            await work(log, set_session, add_secret);
            job.state = "ok";
        } catch (error) {
            job.state = "failed";
            const message = error instanceof Error ? error.message : String(error);
            job.error = redact_values(message, this.secrets_of(job));
        }
        this.job_secrets.delete(job.id);
        job.finished = this.now().toISOString();
        this.running_count -= 1;
        if (job.session !== null && this.running_by_session.get(job.session) === job.id) {
            this.running_by_session.delete(job.session);
        }
        const ok = job.state === "ok";
        this.bus.publish({
            type: "job.finished",
            ts: job.finished,
            session: job.session,
            job: job.id,
            ok,
            ...(job.error === null ? {} : { error: job.error }),
            data: job,
        });
    }

    /** The daemon's secrets and the job's own. */
    private secrets_of(job: Job): readonly SecretValue[] {
        const own = this.job_secrets.get(job.id);
        return own === undefined ? this.secrets : [...this.secrets, ...own];
    }

    private append(job: Job, line: string): void {
        // A multi-line message (a docker log tail) becomes one event per line, so the UI's
        // drawer and the CLI print the same thing. A secret value goes before either sees it.
        for (const part of redact_values(line, this.secrets_of(job)).split("\n")) {
            if (job.log.length < JOB_LOG_LINES_MAX) {
                job.log.push(part);
            } else if (job.log.length === JOB_LOG_LINES_MAX) {
                job.log.push(`... log truncated at ${JOB_LOG_LINES_MAX} lines`);
            }
            this.bus.publish({
                type: "job.log",
                ts: this.now().toISOString(),
                session: job.session,
                job: job.id,
                line: part,
            });
        }
    }

    private forget_old(): void {
        if (this.jobs.size <= JOBS_KEPT_MAX) {
            return;
        }
        for (const [id, job] of this.jobs) {
            if (job.state !== "running") {
                this.jobs.delete(id);
                return;
            }
        }
    }
}

function job_number(id: string): number {
    return Number.parseInt(id.slice(2), 10);
}

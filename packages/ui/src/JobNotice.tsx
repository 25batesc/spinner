// What the operator sees of a job or an action he started (the operator's ruling of
// 2026-11-30: the activity tab and its feed of events were not useful). A job that runs
// shows one quiet line. A job or an action that fails shows a red strip with the error,
// the log under a fold, and a close. A setup that failed also offers retry. A job that
// ends well shows nothing: the page itself changes.
import { useState } from "react";

import type { Job } from "@spinner/protocol";

import { cleanCommand } from "./command-text.ts";
import { retrySetup } from "./remote.ts";

/** What the strip says; null when there is nothing to say. */
export interface JobNoticeView {
    tone: "running" | "failed";
    /** `up · failed`; `action failed` for an error that never became a job. */
    title: string;
    /** The error of a failure; the last log line of a running job; null for neither. */
    detail: string | null;
    /** The job's log, for the fold. */
    log: readonly string[];
    /** A failed setup can be run again. */
    retry: boolean;
    /** Session directory for `retry`, when the job has one. */
    session: string | null;
}

const STEP_LINE = /^step (\d+) of (\d+): ([^:]+): running (.*?)(?: since (\S+))?$/u;

export function jobNotice(
    job: Job | undefined,
    error: string | null,
    now: Date = new Date(),
): JobNoticeView | null {
    if (job === undefined) {
        if (error === null) {
            return null;
        }
        return { tone: "failed", title: "action failed", detail: error, log: [], retry: false,
            session: null };
    }
    if (job.state === "failed") {
        return failedNotice(job, error);
    }
    if (job.state === "running") {
        return runningNotice(job, now);
    }
    return null;
}

/** What a job is called: a plugin's job by the title the plugin gave it, else its action. */
export function jobName(job: Job): string {
    return job.plugin?.title ?? job.action;
}

function runningNotice(job: Job, now: Date): JobNoticeView {
    if (job.action === "new") {
        return {
            tone: "running", title: "Creating the session…", detail: null, log: [],
            retry: false, session: job.session,
        };
    }
    if (job.action === "setup") {
        return setupRunning(job, now);
    }
    const last = job.log.at(-1);
    return {
        tone: "running",
        title: `${jobName(job)} · running`,
        detail: last === undefined ? null : cleanCommand(last),
        log: [],
        retry: false,
        session: job.session,
    };
}

function setupRunning(job: Job, now: Date): JobNoticeView {
    const parsed = lastStep(job.log);
    if (parsed === null) {
        const last = job.log.at(-1);
        return {
            tone: "running",
            title: "Setting up…",
            detail: last === undefined ? null : cleanCommand(last),
            log: job.log,
            retry: false,
            session: job.session,
        };
    }
    const command = cleanCommand(parsed.command);
    const elapsed = elapsedText(parsed.since, now);
    const time = elapsed === null ? "" : ` · ${elapsed}`;
    return {
        tone: "running",
        title: `Setting up: ${parsed.repo} · ${command}${time}`,
        detail: `step ${parsed.step} of ${parsed.total}`,
        log: job.log,
        retry: false,
        session: job.session,
    };
}

function failedNotice(job: Job, error: string | null): JobNoticeView {
    const detail = job.error ?? error;
    if (job.action !== "setup") {
        return {
            tone: "failed", title: `${jobName(job)} · failed`, detail, log: job.log,
            retry: false, session: job.session,
        };
    }
    const repo = repoOf(job);
    const title = repo === null ? "setup failed" : `setup failed: ${repo}`;
    return {
        tone: "failed", title, detail: setupDetail(detail, repo), log: job.log, retry: true,
        session: job.session,
    };
}

function setupDetail(error: string | null, repo: string | null): string | null {
    const line = lastError(error);
    if (line === null) {
        return null;
    }
    const prefix = repo === null ? "Setup failed: " : `Setup failed: ${repo}: `;
    if (!line.startsWith(prefix)) {
        return line;
    }
    const rest = line.slice(prefix.length);
    return rest.endsWith(".") ? rest.slice(0, -1) : rest;
}

function repoOf(job: Job): string | null {
    const parsed = lastStep(job.log);
    if (parsed !== null) {
        return parsed.repo;
    }
    const error = job.error;
    if (error === null) {
        return null;
    }
    const match = /^Setup failed: ([^:]+):/u.exec(error);
    return match?.[1] ?? null;
}

function lastError(error: string | null): string | null {
    if (error === null) {
        return null;
    }
    const lines = error.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    return lines[lines.length - 1] ?? error;
}

interface ParsedStep {
    step: string;
    total: string;
    repo: string;
    command: string;
    since: string | undefined;
}

function lastStep(log: readonly string[]): ParsedStep | null {
    for (let index = log.length - 1; index >= 0; index -= 1) {
        const line = log[index] ?? "";
        const match = STEP_LINE.exec(line);
        if (match === null) {
            continue;
        }
        return {
            step: match[1] ?? "",
            total: match[2] ?? "",
            repo: match[3] ?? "",
            command: match[4] ?? "",
            since: match[5],
        };
    }
    return null;
}

function elapsedText(iso: string | undefined, now: Date): string | null {
    if (iso === undefined) {
        return null;
    }
    const ms = now.getTime() - Date.parse(iso);
    if (!Number.isFinite(ms) || ms < 60_000) {
        return null;
    }
    return `${Math.floor(ms / 60_000)} min`;
}

/** What the failure rule reads, once per render of the main layout. */
export interface JobWatch {
    jobId: string | null;
    jobState: Job["state"] | null;
    error: string | null;
}

/**
 * True when a failure appeared between two reads: the watched job reached `failed` (a new
 * job that is already failed counts), or an action failed before it became a job. The right
 * pane then comes back from its strip, so the operator sees the notice.
 */
export function failureAppeared(before: JobWatch, after: JobWatch): boolean {
    if (after.jobState === "failed") {
        const sameJob = before.jobId === after.jobId;
        if (!sameJob || before.jobState !== "failed") {
            return true;
        }
    }
    return before.error === null && after.error !== null;
}

export interface JobNoticeProps {
    job: Job | undefined;
    error: string | null;
    onDismiss: () => void;
}

export function JobNotice({ job, error, onDismiss }: JobNoticeProps) {
    const notice = jobNotice(job, error);
    const [retryError, setRetryError] = useState<string | null>(null);
    if (notice === null) {
        return null;
    }
    if (notice.tone === "running") {
        return (
            <div className="ui-notice ui-notice-quiet job-notice" role="status">
                <strong>{notice.title}</strong>
                {notice.detail !== null && (
                    <span className="job-notice-line">{notice.detail}</span>
                )}
                {notice.log.length > 0 && (
                    <details>
                        <summary>log, {notice.log.length} lines</summary>
                        <pre className="job-notice-log">{notice.log.join("\n")}</pre>
                    </details>
                )}
            </div>
        );
    }
    const retry = () => {
        const dir = notice.session;
        if (dir === null) {
            return;
        }
        setRetryError(null);
        void retrySetup(dir).then(
            () => undefined,
            (failure: unknown) => setRetryError(String(failure)),
        );
    };
    return (
        <div className="ui-notice ui-notice-fail job-notice" role="alert">
            <div className="job-notice-head">
                <strong>{notice.title}</strong>
                {notice.retry && notice.session !== null && (
                    <button type="button" className="ui-btn" onClick={retry}>retry</button>
                )}
                <button type="button" className="ui-btn" onClick={onDismiss}>close</button>
            </div>
            {notice.detail !== null && <p className="job-notice-error">{notice.detail}</p>}
            {retryError !== null && <p className="job-notice-error">{retryError}</p>}
            {notice.log.length > 0 && (
                <details>
                    <summary>log, {notice.log.length} lines</summary>
                    <pre className="job-notice-log">{notice.log.join("\n")}</pre>
                </details>
            )}
        </div>
    );
}

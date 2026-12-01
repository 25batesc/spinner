// What the operator sees of a job or an action he started (the operator's ruling of
// 2026-11-30: the activity tab and its feed of events were not useful). A job that runs
// shows one quiet line with its last log line, so a click has an answer. A job or an action
// that fails shows a red strip with the error, the log under a fold, and a close. A job that
// ends well shows nothing: the page itself changes.
import type { Job } from "@spinner/protocol";

/** What the strip says; null when there is nothing to say. */
export interface JobNoticeView {
    tone: "running" | "failed";
    /** `up · failed`; `action failed` for an error that never became a job. */
    title: string;
    /** The error of a failure; the last log line of a running job; null for neither. */
    detail: string | null;
    /** The job's log, for the fold of a failure. */
    log: readonly string[];
}

export function jobNotice(job: Job | undefined, error: string | null): JobNoticeView | null {
    if (job === undefined) {
        if (error === null) {
            return null;
        }
        return { tone: "failed", title: "action failed", detail: error, log: [] };
    }
    if (job.state === "failed") {
        const title = `${job.action} · failed`;
        return { tone: "failed", title, detail: job.error ?? error, log: job.log };
    }
    if (job.state === "running") {
        const title = `${job.action} · running`;
        return { tone: "running", title, detail: job.log.at(-1) ?? null, log: [] };
    }
    return null;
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
    if (notice === null) {
        return null;
    }
    if (notice.tone === "running") {
        return (
            <p className="ui-notice ui-notice-quiet job-notice" role="status">
                <strong>{notice.title}</strong>
                {notice.detail !== null && <span className="job-notice-line">{notice.detail}</span>}
            </p>
        );
    }
    return (
        <div className="ui-notice ui-notice-fail job-notice" role="alert">
            <div className="job-notice-head">
                <strong>{notice.title}</strong>
                <button type="button" className="ui-btn" onClick={onDismiss}>close</button>
            </div>
            {notice.detail !== null && <p className="job-notice-error">{notice.detail}</p>}
            {notice.log.length > 0 && (
                <details>
                    <summary>log, {notice.log.length} lines</summary>
                    <pre className="job-notice-log">{notice.log.join("\n")}</pre>
                </details>
            )}
        </div>
    );
}

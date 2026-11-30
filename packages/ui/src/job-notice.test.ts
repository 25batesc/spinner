// The strip of a job or an action the operator started: what it says in each state, and
// when a failure counts as new. The checks are on the pure functions the component renders.
import type { Job } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { failureAppeared, jobNotice, type JobWatch } from "./JobNotice.tsx";

const job = (state: Job["state"], extra: Partial<Job> = {}): Job => ({
    id: "j-1", action: "up", session: "s1-a", state, started: "t", finished: null,
    log: [], error: null, ...extra,
});

describe("what the strip says", () => {
    it("says nothing without a job or after a job that ended well", () => {
        expect(jobNotice(undefined, null)).toBeNull();
        expect(jobNotice(job("ok"), null)).toBeNull();
        // An old error does not outlive a job that then ended well.
        expect(jobNotice(job("ok"), "stale")).toBeNull();
    });

    it("shows a running job as one quiet line with its last log line", () => {
        const running = job("running", { log: ["cloning the database", "starting web"] });
        expect(jobNotice(running, null)).toEqual({
            tone: "running", title: "up · running", detail: "starting web", log: [],
        });
        expect(jobNotice(job("running"), null)?.detail).toBeNull();
    });

    it("shows a failed job with its error and its whole log", () => {
        const failed = job("failed", { error: "web did not turn healthy", log: ["a", "b"] });
        expect(jobNotice(failed, null)).toEqual({
            tone: "failed", title: "up · failed", detail: "web did not turn healthy",
            log: ["a", "b"],
        });
    });

    it("shows an action that failed before it became a job", () => {
        expect(jobNotice(undefined, "POST /up failed (409)")).toEqual({
            tone: "failed", title: "action failed", detail: "POST /up failed (409)", log: [],
        });
    });
});

describe("when a failure is new", () => {
    const quiet: JobWatch = { jobId: null, jobState: null, error: null };
    const watch = (partial: Partial<JobWatch>): JobWatch => ({ ...quiet, ...partial });

    it("is not for a job that starts, runs and ends ok", () => {
        const running = watch({ jobId: "j-1", jobState: "running" });
        expect(failureAppeared(quiet, running)).toBe(false);
        expect(failureAppeared(running, watch({ jobId: "j-1", jobState: "ok" }))).toBe(false);
    });

    it("is for the watched job that fails, once", () => {
        const running = watch({ jobId: "j-1", jobState: "running" });
        const failed = watch({ jobId: "j-1", jobState: "failed" });
        expect(failureAppeared(running, failed)).toBe(true);
        expect(failureAppeared(failed, failed)).toBe(false);
        expect(failureAppeared(quiet, watch({ jobId: "j-2", jobState: "failed" }))).toBe(true);
    });

    it("is for an action that fails before it becomes a job, once", () => {
        const failed = watch({ error: "POST /up: 409" });
        expect(failureAppeared(quiet, failed)).toBe(true);
        expect(failureAppeared(failed, failed)).toBe(false);
    });
});

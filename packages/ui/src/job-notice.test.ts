// The strip of a job or an action the operator started: what it says in each state, and
// when a failure counts as new. The checks are on the pure functions the component renders.
import type { Job } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { cleanCommand } from "./command-text.ts";
import { failureAppeared, jobNotice, type JobWatch } from "./JobNotice.tsx";

const NOW = new Date("2026-12-01T12:02:00Z");
const quiet = { retry: false, session: "s1-a" };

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

    it("shows a running job as one quiet line with its command cleaned", () => {
        const raw = "running PATH=/usr/bin:$PATH npm install --legacy-peer-deps";
        const running = job("running", { log: ["cloning the database", raw] });
        expect(jobNotice(running, null)).toEqual({
            tone: "running", title: "up · running",
            detail: "npm install --legacy-peer-deps", log: [], ...quiet,
        });
        expect(jobNotice(job("running"), null)?.detail).toBeNull();
        expect(cleanCommand(raw)).toBe("npm install --legacy-peer-deps");
    });

    it("shows a failed job with its error and its whole log", () => {
        const failed = job("failed", { error: "web did not turn healthy", log: ["a", "b"] });
        expect(jobNotice(failed, null)).toEqual({
            tone: "failed", title: "up · failed", detail: "web did not turn healthy",
            log: ["a", "b"], ...quiet,
        });
    });

    it("shows an action that failed before it became a job", () => {
        expect(jobNotice(undefined, "POST /up failed (409)")).toEqual({
            tone: "failed", title: "action failed", detail: "POST /up failed (409)", log: [],
            retry: false, session: null,
        });
    });

    it("names a running new job and a running setup with its step", () => {
        const created = job("running", { action: "new", log: ["worktree worktrees/web"] });
        expect(jobNotice(created, null)?.title).toBe("Creating the session…");
        const line = "step 2 of 5: web: running npm install --legacy-peer-deps "
            + "since 2026-12-01T12:00:00.000Z";
        const setup = job("running", { action: "setup", log: ["linked", line] });
        const notice = jobNotice(setup, null, NOW);
        expect(notice?.title).toBe("Setting up: web · npm install --legacy-peer-deps · 2 min");
        expect(notice?.detail).toBe("step 2 of 5");
        expect(notice?.log).toEqual(["linked", line]);
    });

    it("shows a failed setup with the repo, the last error line and retry", () => {
        const failed = job("failed", {
            action: "setup",
            error: "Setup failed: web: npm ERR! peer dep.",
            log: ["step 1 of 1: web: running npm install since 2026-12-01T12:00:00.000Z"],
        });
        expect(jobNotice(failed, null)).toEqual({
            tone: "failed",
            title: "setup failed: web",
            detail: "npm ERR! peer dep",
            log: failed.log,
            retry: true,
            session: "s1-a",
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

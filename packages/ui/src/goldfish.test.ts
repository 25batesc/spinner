// Pure helpers for the lead's subagents: labels, time words, durations, the head indicator,
// menu row lines, subagent head timing, and chat lines.
import { describe, expect, it } from "vitest";

import type { GoldfishView, SessionView } from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import {
    chipLabel,
    finishedDuration,
    groupedCountWords,
    runningDuration,
    runningIndicator,
    runningSubagentsWords,
    shortModelName,
    startedWhen,
    subagentChatLine,
    subagentGroupLine,
    subagentHeadDetail,
    subagentRowDetail,
} from "./goldfish.ts";

function fish(run: string, step: number, partial: Partial<GoldfishView> = {}): GoldfishView {
    return {
        run, step, agent: "builder", persona: null, state: "done",
        model: "google/gemini-4-neon", tokens: 12_400, usd: 0.31,
        started: "2026-12-07T10:00:00Z", ended: "2026-12-07T10:12:00Z",
        last_activity: "2026-12-07T10:12:00Z", transcript: true, ...partial,
    };
}

function sessionWith(partial: {
    agents?: SessionView["summary"]["session"]["agents"];
    agents_running?: string[];
    subagents?: GoldfishView[];
    activity?: SessionView["activity"];
}): SessionView {
    const base = session({
        id: "s1", slug: "test", title: "Test",
        agents: partial.agents ?? {
            lead: { harness: "rpc", model: "anthropic/claude-opus-5-5", process: "idle" },
        },
    });
    const built = view(
        "s1-test", base, stackView("s1", "none"), [], partial.agents_running ?? ["lead"],
    );
    const result: SessionView = { ...built };
    if (partial.subagents !== undefined) {
        result.subagents = partial.subagents;
    }
    if (partial.activity !== undefined) {
        result.activity = partial.activity;
    }
    return result;
}

describe("chipLabel and shortModelName", () => {
    it("names the persona when set, else the agent, and shortens model ids", () => {
        expect(chipLabel(fish("a", 0, { agent: "egm-zoom-out", persona: "zoom_out" })))
            .toBe("zoom_out");
        expect(chipLabel(fish("a", 0, { persona: null, agent: "scout" }))).toBe("scout");
        expect(shortModelName("anthropic/claude-opus-5-5")).toBe("opus-5-5");
        expect(shortModelName("google/gemini-4-neon")).toBe("gemini-4-neon");
    });
});

describe("startedWhen, runningDuration and finishedDuration", () => {
    it("formats local start time words for today, yesterday, this year and past years", () => {
        const now = new Date(2026, 11, 7, 15, 30, 0); // Dec 7, 2026 3:30 PM local
        const todayAm = new Date(2026, 11, 7, 2, 10, 0).toISOString();
        const todayNoon = new Date(2026, 11, 7, 12, 0, 0).toISOString();
        const todayMidnight = new Date(2026, 11, 7, 0, 5, 0).toISOString();
        const yesterday = new Date(2026, 11, 6, 2, 10, 0).toISOString();
        const earlier = new Date(2026, 9, 20, 14, 5, 0).toISOString();
        const lastYear = new Date(2025, 9, 20, 14, 5, 0).toISOString();
        expect(startedWhen(todayAm, now)).toBe("2:10 AM");
        expect(startedWhen(todayNoon, now)).toBe("12:00 PM");
        expect(startedWhen(todayMidnight, now)).toBe("12:05 AM");
        expect(startedWhen(yesterday, now)).toBe("yesterday 2:10 AM");
        expect(startedWhen(earlier, now)).toBe("Oct 20 2:05 PM");
        expect(startedWhen(lastYear, now)).toBe("Oct 20, 2025");
        expect(startedWhen(null, now)).toBeNull();
        expect(startedWhen("not-a-date", now)).toBeNull();
    });

    it("computes running durations on the minute clock and finished only with ended", () => {
        const base = Date.UTC(2026, 11, 7, 10, 0, 0);
        const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
        expect(runningDuration(iso(0), base + 35_000)).toBe("<1 min");
        expect(runningDuration(iso(0), base + 4 * 60_000 + 20_000)).toBe("4 min");
        expect(runningDuration(iso(0), base + 60 * 60_000)).toBe("1 h");
        expect(runningDuration(iso(0), base + 72 * 60_000)).toBe("1 h 12 min");
        expect(runningDuration(null, base)).toBeNull();

        expect(finishedDuration(iso(0), iso(42_000))).toBe("42 s");
        expect(finishedDuration(iso(0), iso(12 * 60_000))).toBe("12 min");
        expect(finishedDuration(iso(0), iso(64 * 60_000))).toBe("1 h 4 min");
        // Missing ended (old runs) or inverted clocks show no duration, not a wrong one.
        expect(finishedDuration(iso(0), null)).toBeNull();
        expect(finishedDuration(iso(0), undefined)).toBeNull();
        expect(finishedDuration(iso(60_000), iso(0))).toBeNull();
    });
});

describe("runningIndicator and runningSubagentsWords", () => {
    const now = Date.UTC(2026, 11, 7, 10, 4, 0);
    const fourMinAgo = new Date(now - 4 * 60_000).toISOString();
    const tenSecAgo = new Date(now - 10_000).toISOString();

    it("is null when nothing besides the lead runs (no '0 running')", () => {
        const idle = sessionWith({ subagents: [fish("r1", 0, { state: "done" })] });
        expect(runningIndicator(idle, now)).toBeNull();
        expect(runningSubagentsWords(idle.subagents)).toBeNull();
        expect(runningIndicator(sessionWith({}), now)).toBeNull();
    });

    it("names one running subagent with its elapsed time after a minute", () => {
        const one = sessionWith({
            subagents: [fish("r1", 0, { state: "running", started: fourMinAgo, ended: null })],
        });
        expect(runningIndicator(one, now)).toEqual({
            text: "builder running · 4 min", hasSubagents: true,
        });
        expect(runningSubagentsWords(one.subagents)).toBe("builder running");
        const fresh = sessionWith({
            subagents: [fish("r1", 0, { state: "running", started: tenSecAgo, ended: null })],
        });
        expect(runningIndicator(fresh, now)).toEqual({
            text: "builder running", hasSubagents: true,
        });
    });

    it("groups several of one agent, two kinds, and a worker plus a subagent", () => {
        const twoBuilders = sessionWith({
            subagents: [
                fish("r1", 0, { state: "running", agent: "builder", started: fourMinAgo }),
                fish("r1", 1, { state: "running", agent: "builder", started: fourMinAgo }),
            ],
        });
        expect(runningIndicator(twoBuilders, now)).toEqual({
            text: "2 builders running", hasSubagents: true,
        });
        expect(runningSubagentsWords(twoBuilders.subagents)).toBe("2 builders running");

        const twoKinds = sessionWith({
            subagents: [
                fish("r1", 0, { state: "running", agent: "scout", started: fourMinAgo }),
                fish("r1", 1, { state: "running", agent: "builder", started: fourMinAgo }),
                fish("r1", 2, { state: "running", agent: "builder", started: fourMinAgo }),
            ],
        });
        expect(runningIndicator(twoKinds, now)).toEqual({
            text: "2 builders, 1 scout running", hasSubagents: true,
        });

        const workerAndSub = sessionWith({
            agents: {
                lead: { harness: "rpc", model: "m", process: "idle" },
                engine: { harness: "rpc", model: "m", process: "running" },
            },
            agents_running: ["lead", "engine"],
            subagents: [
                fish("r1", 0, { state: "running", agent: "builder", started: fourMinAgo }),
            ],
        });
        expect(runningIndicator(workerAndSub, now)).toEqual({
            text: "1 builder, 1 engine running", hasSubagents: true,
        });

        const workerOnly = sessionWith({
            agents: {
                lead: { harness: "rpc", model: "m", process: "idle" },
                engine: { harness: "rpc", model: "m", process: "running" },
            },
            agents_running: ["lead", "engine"],
            activity: {
                engine: { kind: "tool", since: fourMinAgo, tool: "bash", summary: "test" },
            },
        });
        expect(runningIndicator(workerOnly, now)).toEqual({
            text: "engine running · 4 min", hasSubagents: false,
        });
    });

    it("bounds distinct kinds to RUNNING_KINDS_MAX and keeps names ending in s clean", () => {
        expect(groupedCountWords(["ops", "ops"])).toBe("2 ops");
        expect(groupedCountWords(["a", "b", "c", "d", "e"])).toBe("1 a, 1 b, 1 c, +2 more");
    });
});

describe("subagentChatLine, subagentGroupLine, subagentRowDetail and subagentHeadDetail", () => {
    const nowMs = Date.UTC(2026, 11, 7, 10, 4, 0);
    const fourMinAgo = new Date(nowMs - 4 * 60_000).toISOString();

    it("formats chat lines while running, queued, done, failed, stopped and legacy", () => {
        const running = subagentChatLine(
            fish("r1", 0, { state: "running", started: fourMinAgo, ended: null }),
            nowMs,
        );
        expect(running).toMatchObject({
            name: "builder",
            model: "gemini-4-neon",
            mark: "working",
            text: "builder · gemini-4-neon · 4 min",
        });

        const queued = subagentChatLine(
            fish("r1", 0, { state: "queued", model: null, started: null, ended: null }),
            nowMs,
        );
        expect(queued).toMatchObject({ mark: null, text: "builder · queued" });

        const done = subagentChatLine(
            fish("r1", 0, { state: "done", tokens: 18_200, usd: 0.42 }),
            nowMs,
        );
        expect(done).toMatchObject({
            mark: null,
            text: "builder · done · 12 min · 18.2k tokens · $0.42",
        });

        const failed = subagentChatLine(
            fish("r1", 0, { state: "failed", tokens: 31_200, usd: 0.51 }),
            nowMs,
        );
        expect(failed).toMatchObject({
            mark: "failed",
            text: "builder · failed · 12 min · 31.2k tokens · $0.51",
        });

        const stopped = subagentChatLine(
            fish("r1", 0, { state: "stopped", tokens: 5_000, usd: 0.08 }),
            nowMs,
        );
        expect(stopped.mark).toBeNull();
        expect(stopped.text).toBe("builder · stopped · 12 min · 5k tokens · $0.08");

        // Old run without ended omits duration cleanly.
        const legacy = subagentChatLine(
            fish("r1", 0, { state: "done", ended: null, tokens: 12_400, usd: 0.31 }),
            nowMs,
        );
        expect(legacy.text).toBe("builder · done · 12.4k tokens · $0.31");
    });

    it("summarises a folded group of subagents", () => {
        const liveGroup = subagentGroupLine([
            fish("p", 0, { state: "running" }),
            fish("p", 1, { state: "running" }),
            fish("p", 2, { state: "done" }),
            fish("p", 3, { state: "failed" }),
        ]);
        expect(liveGroup).toMatchObject({
            mark: "working",
            text: "4 builders · 2 running · 1 done · 1 failed",
        });
        const endedGroup = subagentGroupLine([
            fish("p", 0, { state: "done", usd: 0.5 }),
            fish("p", 1, { state: "failed", usd: 0.4 }),
            fish("p", 2, { state: "done", usd: 0.3 }),
            fish("p", 3, { state: "done", usd: 0.2 }),
        ]);
        expect(endedGroup).toMatchObject({
            mark: "failed",
            text: "4 builders · 3 done · 1 failed · $1.40",
        });
    });

    it("formats menu row detail and head detail with started time and duration", () => {
        const now = new Date(2026, 11, 7, 15, 30, 0);
        const start = new Date(2026, 11, 7, 15, 26, 0).toISOString();
        const end = new Date(2026, 11, 7, 15, 29, 0).toISOString();
        const running = fish("r1", 0, { state: "running", started: start, ended: null });
        expect(subagentRowDetail(running, now)).toBe("3:26 PM · running 4 min");
        expect(subagentHeadDetail(running, now))
            .toBe("started 3:26 PM · running 4 min · read-only");

        const done = fish("r2", 0, { state: "done", started: start, ended: end });
        expect(subagentRowDetail(done, now)).toBe("3:26 PM · 3 min");
        expect(subagentHeadDetail(done, now)).toBe("started 3:26 PM · ran 3 min · read-only");

        const failed = fish("r3", 0, { state: "failed", started: start, ended: end });
        expect(subagentRowDetail(failed, now)).toBe("3:26 PM · failed · 3 min");

        const noEnd = fish("r4", 0, { state: "done", started: start, ended: null });
        expect(subagentRowDetail(noEnd, now)).toBe("3:26 PM");
        expect(subagentHeadDetail(noEnd, now)).toBe("started 3:26 PM · read-only");
    });
});

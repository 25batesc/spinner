// The lead's subagents in the fixture daemon. The seeded session carries six steps in mixed
// states over two runs (done, stopped; running, running, failed, queued). One step has a
// transcript, which `GET …/subagents/:run/:step/events` serves; every other step answers
// 404, as the daemon does for a step without a transcript file.
import type { ServerResponse } from "node:http";

import type { GoldfishView, PiAssistantMessage, PiEvent } from "@spinner/protocol";

export const GOLDFISH_ROUTE = /^\/sessions\/([^/]+)\/subagents\/([^/]+)\/(\d+)\/events$/;

const BRAINSTORM_RUN = "a1b2c3d4";
const REVIEW_RUN = "e5f6a7b8";
const MODEL = "anthropic/claude-opus-5-5";

function step(
    run: string, index: number, persona: string, partial: Partial<GoldfishView>,
): GoldfishView {
    return {
        run, step: index, agent: `egm-${persona.replaceAll("_", "-")}`, persona,
        state: "done", model: MODEL, tokens: 0, usd: 0, started: null, last_activity: null,
        transcript: false, ...partial,
    };
}

/** Six steps of two runs, in every state a step can have. */
export function fixtureGoldfish(): GoldfishView[] {
    const early = "2026-10-20T10:05:00Z";
    const earlyEnd = "2026-10-20T10:17:00Z";
    const late = "2026-10-20T10:40:00Z";
    const lateEnd = "2026-10-20T10:49:00Z";
    return [
        step(BRAINSTORM_RUN, 0, "zoom_out", {
            tokens: 18_200, usd: 0.3, started: early, ended: earlyEnd, last_activity: earlyEnd,
        }),
        step(BRAINSTORM_RUN, 1, "comprehension", {
            state: "stopped", tokens: 6_400, usd: 0.12, started: early, ended: earlyEnd,
            last_activity: earlyEnd,
        }),
        step(REVIEW_RUN, 0, "critic", {
            state: "running", tokens: 24_600, usd: 0.45, started: late, ended: null,
            last_activity: late, transcript: true,
        }),
        step(REVIEW_RUN, 1, "design", {
            state: "running", tokens: 9_300, usd: 0.38, started: late, ended: null,
            last_activity: late,
        }),
        step(REVIEW_RUN, 2, "security", {
            state: "failed", tokens: 15_000, usd: 0.37, started: late, ended: lateEnd,
            last_activity: lateEnd,
        }),
        step(REVIEW_RUN, 3, "readiness", { state: "queued", model: null, ended: null }),
    ];
}

/** The session dir of the dedicated subagents showcase session. */
export const SUBAGENTS_SESSION_DIR = "s246-subagents";

const MIN_MS = 60_000;

/** Anchors for the subagents showcase session so its chat turns and runs line up stably. */
export function subagentsDemoAnchors(nowMs: number): {
    liveStart: number;
    todayFailedStart: number;
    todayFailedEnd: number;
    todayDoneStart: number;
    todayDoneEnd: number;
} {
    const now = new Date(nowMs);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const liveStart = nowMs - 4 * MIN_MS;
    const spare = liveStart - todayStart;
    if (spare >= 120 * MIN_MS) {
        return {
            liveStart,
            todayFailedStart: nowMs - 65 * MIN_MS,
            todayFailedEnd: nowMs - 57 * MIN_MS,
            todayDoneStart: nowMs - 110 * MIN_MS,
            todayDoneEnd: nowMs - 103 * MIN_MS,
        };
    }
    // Near local midnight: keep both finished-today runs on today's local calendar day.
    const slot = Math.max(MIN_MS, Math.floor(spare / 5));
    return {
        liveStart,
        todayDoneStart: todayStart + slot,
        todayDoneEnd: todayStart + slot * 2,
        todayFailedStart: todayStart + slot * 3,
        todayFailedEnd: todayStart + slot * 4,
    };
}

/**
 * One running builder (4 min), two finished today (one failed, one done), and eight older
 * runs from yesterday and earlier (including one legacy run without `ended`).
 */
export function subagentsDemoGoldfish(nowMs = Date.now()): GoldfishView[] {
    const iso = (ms: number) => new Date(ms).toISOString();
    const anchors = subagentsDemoAnchors(nowMs);
    const make = (
        run: string,
        agent: string,
        partial: Partial<GoldfishView>,
    ): GoldfishView => ({
        run, step: 0, agent, persona: null, state: "done",
        model: "google/gemini-4-neon", tokens: 18_400, usd: 0.42,
        started: null, ended: null, last_activity: null, transcript: true,
        ...partial,
    });
    const olderSpecs: {
        run: string; agent: string; model: string; daysBack: number; hour: number; min: number;
        durMin: number | null; tokens: number; usd: number; state?: GoldfishView["state"];
    }[] = [
        {
            run: "sub-o8", agent: "builder", model: "google/gemini-4-neon",
            daysBack: 1, hour: 16, min: 40, durMin: 11, tokens: 42_600, usd: 0.88,
        },
        {
            run: "sub-o7", agent: "scout", model: "anthropic/claude-sonnet-5-5",
            daysBack: 1, hour: 15, min: 15, durMin: 5, tokens: 14_200, usd: 0.19,
        },
        {
            run: "sub-o6", agent: "builder", model: "anthropic/claude-opus-5-5",
            daysBack: 1, hour: 11, min: 20, durMin: 14, tokens: 58_900, usd: 1.42,
        },
        {
            run: "sub-o5", agent: "reviewer", model: "anthropic/claude-sonnet-5-5",
            daysBack: 1, hour: 9, min: 5, durMin: 6, tokens: 19_100, usd: 0.27,
        },
        {
            run: "sub-o4", agent: "builder", model: "google/gemini-4-neon",
            daysBack: 2, hour: 17, min: 30, durMin: 9, tokens: 33_800, usd: 0.61,
        },
        {
            run: "sub-o3", agent: "scout", model: "anthropic/claude-sonnet-5-5",
            daysBack: 2, hour: 14, min: 10, durMin: 4, tokens: 11_500, usd: 0.16,
        },
        {
            run: "sub-o2", agent: "builder", model: "google/gemini-4-neon",
            daysBack: 3, hour: 13, min: 45, durMin: 12, tokens: 46_000, usd: 0.94,
            state: "stopped",
        },
        // Legacy run with no endedAt: UI must omit duration rather than guess one.
        {
            run: "sub-o1", agent: "builder", model: "anthropic/claude-opus-5-5",
            daysBack: 3, hour: 10, min: 10, durMin: null, tokens: 27_400, usd: 0.72,
        },
    ];
    const now = new Date(nowMs);
    const older = olderSpecs.map((spec) => {
        const day = new Date(
            now.getFullYear(), now.getMonth(), now.getDate() - spec.daysBack, spec.hour, spec.min,
        ).getTime();
        const ended = spec.durMin === null ? null : iso(day + spec.durMin * MIN_MS);
        return make(spec.run, spec.agent, {
            model: spec.model,
            state: spec.state ?? "done",
            tokens: spec.tokens,
            usd: spec.usd,
            started: iso(day),
            ended,
            last_activity: iso(day + (spec.durMin ?? 3) * MIN_MS),
        });
    });
    return [
        make("sub-live", "builder", {
            state: "running",
            model: "google/gemini-4-neon",
            tokens: 14_800,
            usd: 0.32,
            started: iso(anchors.liveStart),
            ended: null,
            last_activity: iso(Math.min(nowMs, anchors.liveStart + 3 * MIN_MS + 40_000)),
        }),
        make("sub-t2", "builder", {
            state: "failed",
            model: "google/gemini-4-neon",
            tokens: 31_200,
            usd: 0.51,
            started: iso(anchors.todayFailedStart),
            ended: iso(anchors.todayFailedEnd),
            last_activity: iso(anchors.todayFailedEnd),
        }),
        make("sub-t1", "scout", {
            state: "done",
            model: "anthropic/claude-sonnet-5-5",
            tokens: 18_400,
            usd: 0.24,
            started: iso(anchors.todayDoneStart),
            ended: iso(anchors.todayDoneEnd),
            last_activity: iso(anchors.todayDoneEnd),
        }),
        ...older,
    ];
}

/** A long run, so the agent menu can be checked while it scrolls. Not on the seeded session. */
export function crowdGoldfish(count: number): GoldfishView[] {
    const at = "2026-10-21T12:00:00Z";
    return Array.from({ length: count }, (_, index) => step("crowd0001", index, `scout_${index}`, {
        state: index < 3 ? "running" : "queued",
        tokens: 1000 + index, usd: 0.01, started: at, last_activity: at,
    }));
}

const USAGE = {
    input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, totalTokens: 1500,
    cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
};

/** The critic's transcript as `message_end` records, the shape the history route answers. */
function criticEvents(): PiEvent[] {
    const user = {
        role: "user" as const, timestamp: 0,
        content: "Review the design doc at docs/designs/csv-export.md as the critic persona.",
    };
    const answer: PiAssistantMessage = {
        role: "assistant",
        content: [
            { type: "text", text: "Reading the doc and the review standard first." },
            { type: "toolCall", id: "g1", name: "read", arguments: { path: "csv-export.md" } },
        ],
        api: "fixture", provider: "fixture", model: MODEL, usage: USAGE,
        stopReason: "toolUse", timestamp: 0,
    };
    const result = {
        role: "toolResult" as const, toolCallId: "g1", toolName: "read",
        content: [{ type: "text" as const, text: "# CSV export" }], isError: false, timestamp: 0,
    };
    const finding: PiAssistantMessage = {
        ...answer, stopReason: "stop",
        content: [{ type: "text", text: "Finding 1: the export has no row limit." }],
    };
    return [
        { type: "message_end", message: user },
        { type: "message_end", message: answer },
        { type: "message_end", message: result },
        { type: "message_end", message: finding },
    ];
}

/**
 * Answers `GET …/subagents/:run/:step/events`; false when `path` is not that route. A step
 * without a transcript, or one the session does not have, is a 404.
 */
export function handleGoldfish(
    method: string, path: string, goldfish: readonly GoldfishView[] | undefined,
    response: ServerResponse,
): boolean {
    const match = GOLDFISH_ROUTE.exec(path);
    if (method !== "GET" || match === null) {
        return false;
    }
    const [, , run, index] = match;
    const view = goldfish?.find((item) => item.run === run && item.step === Number(index));
    const status = view?.transcript === true ? 200 : 404;
    const body = status === 200 ? { events: criticEvents() } : { error: "no such Goldfish step" };
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
    return true;
}

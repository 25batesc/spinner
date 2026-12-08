// The lead's subagents in the UI: names, times, durations, the head indicator, the menu
// row's lines, and the chat's lines. A subagent is a pi-subagents child that the daemon
// observes through its `status.json`; `SessionView.subagents` holds one `GoldfishView` per
// step. Pure, so the components only draw.
import {
    GOLDFISH_RUNS_MAX,
    LEAD_NAME,
    type GoldfishView,
    type SessionView,
} from "@spinner/protocol";

import { dayKey, daysAgo, formatTokens, formatUsd } from "./costs.ts";

/** At most this many distinct agent kinds are named in the running indicator; the rest fold. */
export const RUNNING_KINDS_MAX = 3;

/** At most this many subagent steps are scanned in any UI pass (4 steps per run at the bound). */
export const SUBAGENTS_SCAN_MAX = GOLDFISH_RUNS_MAX * 4;

const SHORT_MONTHS = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/** The row's name: the persona (`zoom_out`), else the agent (`builder`). */
export function chipLabel(view: GoldfishView): string {
    return view.persona ?? view.agent;
}

/** `anthropic/claude-opus-5-5` → `opus-5-5`: the last path part without `claude-`. */
export function shortModelName(model: string): string {
    const last = model.slice(model.lastIndexOf("/") + 1);
    return last.startsWith("claude-") ? last.slice("claude-".length) : last;
}

/** Epoch milliseconds for an ISO timestamp, or null when absent or invalid. */
export function parseIsoMs(iso: string | null | undefined): number | null {
    if (iso === null || iso === undefined || iso === "") {
        return null;
    }
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
}

/** `4 min`, `2 h`, `2 h 14 min` for a duration of at least one minute. */
function minutesText(minutes: number): string {
    if (minutes < 60) {
        return `${minutes} min`;
    }
    const hours = Math.floor(minutes / 60);
    const rem = minutes % 60;
    return rem === 0 ? `${hours} h` : `${hours} h ${rem} min`;
}

/**
 * Elapsed time for a running subagent on the minute clock (`<1 min`, `4 min`, `1 h 12 min`).
 * Never shows seconds, so the text stays true between minute ticks. Null without a start.
 */
export function runningDuration(
    started: string | null | undefined,
    nowMs: number,
): string | null {
    const began = parseIsoMs(started);
    if (began === null) {
        return null;
    }
    const minutes = Math.floor(Math.max(0, nowMs - began) / 60_000);
    return minutes < 1 ? "<1 min" : minutesText(minutes);
}

/**
 * How long a finished subagent ran (`42 s`, `12 min`, `1 h 4 min`). Null when either end
 * is absent (older runs without `endedAt`) or clocks disagree: never shows a wrong figure.
 */
export function finishedDuration(
    started: string | null | undefined,
    ended: string | null | undefined,
): string | null {
    const began = parseIsoMs(started);
    const done = parseIsoMs(ended);
    if (began === null || done === null || done < began) {
        return null;
    }
    const ms = done - began;
    if (ms < 60_000) {
        return `${Math.max(1, Math.round(ms / 1000))} s`;
    }
    return minutesText(Math.floor(ms / 60_000));
}

/** `2:10 AM`, `12:00 PM` in the operator's local time zone, deterministic across locales. */
function clock12(date: Date): string {
    const hour24 = date.getHours();
    const period = hour24 >= 12 ? "PM" : "AM";
    const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
    const minute = String(date.getMinutes()).padStart(2, "0");
    return `${hour12}:${minute} ${period}`;
}

/**
 * When a subagent started, in the app's time words: `2:10 AM` today, `yesterday 2:10 AM`,
 * `Oct 20 2:10 AM` earlier this year, `Oct 20, 2025` in another year. Null without a time.
 */
export function startedWhen(iso: string | null | undefined, now: Date): string | null {
    const ms = parseIsoMs(iso);
    if (ms === null) {
        return null;
    }
    const date = new Date(ms);
    const key = dayKey(date);
    if (key === dayKey(now)) {
        return clock12(date);
    }
    if (key === dayKey(daysAgo(now, 1))) {
        return `yesterday ${clock12(date)}`;
    }
    const month = SHORT_MONTHS[date.getMonth()] ?? "Jan";
    if (date.getFullYear() === now.getFullYear()) {
        return `${month} ${date.getDate()} ${clock12(date)}`;
    }
    return `${month} ${date.getDate()}, ${date.getFullYear()}`;
}

function pluralName(name: string, count: number): string {
    if (count === 1 || name.endsWith("s")) {
        return name;
    }
    return `${name}s`;
}

/**
 * Groups agent names by count (largest first, then first appearance), bounded to
 * `RUNNING_KINDS_MAX` kinds: `builder`, `2 builders`, `2 builders, 1 scout`.
 */
export function groupedCountWords(names: readonly string[]): string {
    if (names.length === 0) {
        return "";
    }
    if (names.length === 1) {
        return names[0] ?? "";
    }
    const counts = new Map<string, number>();
    const order: string[] = [];
    for (const name of names.slice(0, SUBAGENTS_SCAN_MAX)) {
        const prev = counts.get(name);
        if (prev === undefined) {
            counts.set(name, 1);
            order.push(name);
        } else {
            counts.set(name, prev + 1);
        }
    }
    const sorted = order.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
    const shown = sorted.slice(0, RUNNING_KINDS_MAX).map((name) => {
        const count = counts.get(name) ?? 1;
        return `${count} ${pluralName(name, count)}`;
    });
    const extra = sorted
        .slice(RUNNING_KINDS_MAX)
        .reduce((sum, name) => sum + (counts.get(name) ?? 0), 0);
    return extra > 0 ? `${shown.join(", ")}, +${extra} more` : shown.join(", ");
}

/** True when at least one subagent of the session is currently running. */
export function hasRunningSubagents(subagents: readonly GoldfishView[] | undefined): boolean {
    if (subagents === undefined) {
        return false;
    }
    for (const step of subagents.slice(0, SUBAGENTS_SCAN_MAX)) {
        if (step.state === "running") {
            return true;
        }
    }
    return false;
}

/**
 * Short running-subagents words for the sessions list row (`builder running`,
 * `2 builders running`, `2 builders, 1 scout running`), or null when none run.
 */
export function runningSubagentsWords(
    subagents: readonly GoldfishView[] | undefined,
): string | null {
    if (subagents === undefined) {
        return null;
    }
    const names: string[] = [];
    for (const step of subagents.slice(0, SUBAGENTS_SCAN_MAX)) {
        if (step.state === "running") {
            names.push(chipLabel(step));
        }
    }
    return names.length === 0 ? null : `${groupedCountWords(names)} running`;
}

export interface RunningIndicator {
    /** Compact text for the head indicator, e.g. `builder running · 4 min`. */
    text: string;
    /** True when at least one running child is a subagent (clicking targets Subagents). */
    hasSubagents: boolean;
}

/**
 * The Agents panel head indicator while at least one subagent or worker of the session runs;
 * null when none runs (never "0 running"). A single running agent with a start time of at
 * least one minute appends its elapsed time on the minute clock (`builder running · 4 min`).
 */
export function runningIndicator(view: SessionView, nowMs: number): RunningIndicator | null {
    const names: string[] = [];
    let soleStarted: string | null = null;
    let subagentCount = 0;
    for (const step of (view.subagents ?? []).slice(0, SUBAGENTS_SCAN_MAX)) {
        if (step.state === "running") {
            names.push(chipLabel(step));
            soleStarted = step.started;
            subagentCount += 1;
        }
    }
    const hosted = new Set(view.agents_running);
    for (const [name, spec] of Object.entries(view.summary.session.agents ?? {})) {
        if (name !== LEAD_NAME && hosted.has(name) && spec.process === "running") {
            names.push(name);
            soleStarted = view.activity?.[name]?.since ?? null;
        }
    }
    if (names.length === 0) {
        return null;
    }
    const base = `${groupedCountWords(names)} running`;
    if (names.length === 1 && soleStarted !== null) {
        const began = parseIsoMs(soleStarted);
        if (began !== null && nowMs - began >= 60_000) {
            const elapsed = runningDuration(soleStarted, nowMs);
            if (elapsed !== null) {
                return { text: `${base} · ${elapsed}`, hasSubagents: subagentCount > 0 };
            }
        }
    }
    return { text: base, hasSubagents: subagentCount > 0 };
}

/**
 * The second line of a subagent row in the agents menu: when it started and how long it ran
 * (or `running 4 min`, or `failed · 8 min`). Old runs without `ended` omit the duration.
 */
export function subagentRowDetail(fish: GoldfishView, now: Date): string {
    const parts: string[] = [];
    const when = startedWhen(fish.started, now);
    if (when !== null) {
        parts.push(when);
    }
    if (fish.state === "running") {
        const elapsed = runningDuration(fish.started, now.getTime());
        parts.push(elapsed === null ? "running" : `running ${elapsed}`);
    } else if (fish.state === "queued") {
        parts.push("queued");
    } else {
        if (fish.state === "failed" || fish.state === "stopped") {
            parts.push(fish.state);
        }
        const ran = finishedDuration(fish.started, fish.ended);
        if (ran !== null) {
            parts.push(ran);
        }
    }
    return parts.length === 0 ? fish.state : parts.join(" · ");
}

/**
 * The timing line in a subagent's own view head: started time, running/ran duration, and
 * `read-only`. Nothing here repeats name, model, tokens, cost or state from row 1.
 */
export function subagentHeadDetail(fish: GoldfishView, now: Date): string {
    const parts: string[] = [];
    const when = startedWhen(fish.started, now);
    if (when !== null) {
        parts.push(`started ${when}`);
    }
    if (fish.state === "running") {
        const elapsed = runningDuration(fish.started, now.getTime());
        parts.push(elapsed === null ? "running" : `running ${elapsed}`);
    } else if (fish.state !== "queued") {
        const ran = finishedDuration(fish.started, fish.ended);
        if (ran !== null) {
            parts.push(`ran ${ran}`);
        }
    }
    parts.push("read-only");
    return parts.join(" · ");
}

export interface SubagentChatLine {
    name: string;
    /** Short model name (tooltip always holds the full model if known). */
    model: string | null;
    /** Turning blade while running, red blade only for failed, none for done/stopped/queued. */
    mark: "working" | "failed" | null;
    /** Plain facts after the name, joined with ` · `. */
    facts: string[];
    /** Full text of the line for tooltips, screen readers and tests. */
    text: string;
}

/**
 * One subagent's line in the lead's chat. While running: cutter, name, short model, and
 * minute-clock running time. Once ended: the same line becomes result (`done` / `failed` /
 * `stopped`, mark only for `failed`), duration (omitted if `ended` absent), short tokens,
 * and cost.
 */
export function subagentChatLine(fish: GoldfishView, nowMs: number): SubagentChatLine {
    const name = chipLabel(fish);
    const model = fish.model === null ? null : shortModelName(fish.model);
    const facts: string[] = [];
    let mark: SubagentChatLine["mark"] = null;
    if (fish.state === "running") {
        mark = "working";
        if (model !== null) {
            facts.push(model);
        }
        facts.push(runningDuration(fish.started, nowMs) ?? "running");
    } else if (fish.state === "queued") {
        if (model !== null) {
            facts.push(model);
        }
        facts.push("queued");
    } else {
        if (fish.state === "failed") {
            mark = "failed";
        }
        facts.push(fish.state);
        const ran = finishedDuration(fish.started, fish.ended);
        if (ran !== null) {
            facts.push(ran);
        }
        if (fish.tokens > 0) {
            facts.push(`${formatTokens(fish.tokens)} tokens`);
        }
        if (fish.usd > 0) {
            facts.push(formatUsd(fish.usd));
        }
    }
    return { name, model, mark, facts, text: [name, ...facts].join(" · ") };
}

export interface SubagentGroupLine {
    title: string;
    mark: "working" | "failed" | null;
    facts: string[];
    text: string;
}

/**
 * The summary line of a folded launch of more than three subagents, e.g.
 * `4 builders · 2 running · 2 done` or `4 builders · 3 done · 1 failed · $1.84`.
 */
export function subagentGroupLine(items: readonly GoldfishView[]): SubagentGroupLine {
    const bounded = items.slice(0, SUBAGENTS_SCAN_MAX);
    const title = groupedCountWords(bounded.map(chipLabel));
    let running = 0;
    let queued = 0;
    let done = 0;
    let failed = 0;
    let stopped = 0;
    let totalUsd = 0;
    for (const item of bounded) {
        totalUsd += item.usd;
        if (item.state === "running") {
            running += 1;
        } else if (item.state === "queued") {
            queued += 1;
        } else if (item.state === "done") {
            done += 1;
        } else if (item.state === "failed") {
            failed += 1;
        } else {
            stopped += 1;
        }
    }
    const mark: SubagentGroupLine["mark"] = running > 0
        ? "working"
        : failed > 0 ? "failed" : null;
    const facts: string[] = [];
    if (running > 0) {
        facts.push(`${running} running`);
    }
    if (queued > 0) {
        facts.push(`${queued} queued`);
    }
    if (done > 0) {
        facts.push(`${done} done`);
    }
    if (failed > 0) {
        facts.push(`${failed} failed`);
    }
    if (stopped > 0) {
        facts.push(`${stopped} stopped`);
    }
    if (running === 0 && queued === 0 && totalUsd > 0) {
        facts.push(formatUsd(totalUsd));
    }
    return { title, mark, facts, text: [title, ...facts].join(" · ") };
}

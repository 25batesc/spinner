// The Agents view's rows (docs/designs/talk-change-ship.md, R9): one row per agent with its
// role, state, current action, model, context and cost; finished session agents folded per
// group, and finished subagents shown newest-first up to 6 with an `n earlier` fold for the
// rest. The lead is first. After it the agents at work come before the queued ones and those
// before the idle ones; within subagents, running ones stand above finished, newest first.
// `AgentRows.tsx` draws it.
import {
    GOLDFISH_RUNS_MAX,
    role_of_agent, type AgentActivity, type AgentSpec, type GoldfishState, type GoldfishView,
    type RosterRow,
    type SessionView,
} from "@spinner/protocol";

import {
    agentLabel, agentState, contextLabel, contextTitle, contextTone, type ContextTone,
} from "./agent-view.ts";
import { agentSentence, runningCall, runningTool, stepBegan, toolSummary } from "./chat.ts";
import {
    chipLabel,
    hasRunningSubagents,
    parseIsoMs,
    shortModelName,
    subagentHeadDetail,
    subagentRowDetail,
    SUBAGENTS_SCAN_MAX,
} from "./goldfish.ts";
import type { Entry, Transcript } from "./transcript.ts";

export type RowState = "working" | "idle" | "stopped" | "done" | "failed" | "queued";
export type RowRole = "lead" | "worker" | "goldfish";
/**
 * A row's buttons; each one posts to an existing agent route. There is no `interrupt` or
 * `stop` here (the operator's word of 2026-12-01): the square in the chat's message box ends
 * the turn, and that is the one place for it.
 */
export type RowAction = "compact" | "resume";
export type RowGroupId = "session" | "goldfish";

/** What a click on the row opens below the list: an agent's tabs or a subagent's chat. */
export type RowTarget =
    | { kind: "agent"; name: string }
    | { kind: "fish"; run: string; step: number };

export interface AgentRow {
    /** `agent:<name>` or `fish:<run>/<step>`: stable across updates. */
    key: string;
    target: RowTarget;
    name: string;
    role: RowRole;
    /** The role as the row prints it. */
    roleLabel: string;
    state: RowState;
    /** True while pi compacts this agent's context: the row shows the press. */
    compacting: boolean;
    /** The running tool call, else the Roster's `doing`, else `—`. */
    doing: string;
    /** Where `doing` comes from, or why it is `—`. */
    doingTitle: string;
    model: string;
    modelTitle: string;
    context: { label: string; tone: ContextTone; title: string } | null;
    /** Total tokens for a subagent; null for session agents (they show context % instead). */
    tokens: number | null;
    /** Timing summary for a subagent's own head; null for session agents. */
    headDetail: string | null;
    usd: number | null;
    actions: RowAction[];
    /**
     * The newest thing the agent said or did that `doing` does not already show, from the
     * transcript already in hand. Null when that transcript was never loaded: the pane does
     * not fetch one per agent just to fill the dropdown.
     */
    said: string | null;
    /** The Roster `updated` cell, or a subagent's `last_activity`; null when neither is set. */
    changed: string | null;
}

export interface RowGroup {
    id: RowGroupId;
    label: string;
    /** The rows still at work, queued or idle. */
    rows: AgentRow[];
    /**
     * Finished rows (done, failed, stopped). For `session` they stand behind `n finished`;
     * for `goldfish` the newest `SUBAGENT_FINISHED_SHOWN` show directly and the rest stand
     * behind `n earlier`.
     */
    finished: AgentRow[];
    /** True when the subagent list reached the daemon watcher's `GOLDFISH_RUNS_MAX` bound. */
    runsCapped?: boolean;
}

/** Finished subagents shown directly in the menu before the `n earlier` fold. */
export const SUBAGENT_FINISHED_SHOWN = 6;

const NONE = "—";
const FINISHED: readonly RowState[] = ["stopped", "done", "failed"];
/** A dropdown's second line stays one line, the same cut as a tool summary. */
const SAID_MAX = 140;

const STATE_WORDS: Record<RowState, string> = {
    working: "working", idle: "idle", queued: "queued", stopped: "stopped", done: "done",
    failed: "failed",
};

/** A row's state in words, for the head, the peek and a tooltip. */
export function stateWord(state: RowState): string {
    return STATE_WORDS[state];
}

export type HeadState = RowState | "waiting";

/**
 * The state shown in the Agents panel's head for `row`. A hosted lead whose own turn is idle
 * while at least one subagent runs reads `waiting`, not a bare `idle`, so the head stays true
 * beside the running-subagents indicator.
 */
export function headState(
    row: Pick<AgentRow, "role" | "state">,
    view: SessionView,
): { state: HeadState; label: string; title?: string } {
    if (row.role === "lead" && row.state === "idle" && hasRunningSubagents(view.subagents)) {
        return { state: "waiting", label: "waiting", title: "Waiting for running subagents" };
    }
    if (row.role === "goldfish" && row.state === "working") {
        return { state: "working", label: "running" };
    }
    return { state: row.state, label: stateWord(row.state) };
}
const ROLE_RANK: Record<RowRole, number> = {
    lead: 0, worker: 1, goldfish: 2,
};
/** Who shows first among the rows that are not finished: at work, then waiting, then idle. */
const STATE_RANK: Record<RowState, number> = {
    working: 0, queued: 1, idle: 2, stopped: 3, done: 3, failed: 3,
};

/** The lead first, then by activity. `sort` is stable: equal rows keep the record's order. */
function byActivity(a: AgentRow, b: AgentRow): number {
    return ROLE_RANK[a.role] - ROLE_RANK[b.role] || STATE_RANK[a.state] - STATE_RANK[b.state];
}

function clipLine(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > SAID_MAX ? `${line.slice(0, SAID_MAX)}…` : line;
}

/**
 * The newest assistant brief or tool-call summary in entries already loaded, skipping a line
 * that repeats `doing`. Null when the transcript has nothing further to say.
 */
export function latestSaid(entries: readonly Entry[], doing: string): string | null {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry?.kind !== "assistant" && entry?.kind !== "tool") {
            continue;
        }
        const text = entry.kind === "assistant"
            ? clipLine(entry.text)
            : clipLine(`${entry.name} ${toolSummary(entry)}`);
        if (text !== "" && text !== doing) {
            return text;
        }
    }
    return null;
}

/** One line of the agent menu: a profile, a fold, or `+ add agent`. */
export type SwitchItem =
    | { kind: "row"; id: string; row: AgentRow }
    | { kind: "fold"; id: string; group: RowGroupId; count: number; open: boolean; label: string }
    | { kind: "add"; id: "add" };

/**
 * The rows of `group` currently behind its fold: all finished session agents, or finished
 * subagents past `SUBAGENT_FINISHED_SHOWN`.
 */
export function foldedRowsOf(group: RowGroup): AgentRow[] {
    if (group.id === "goldfish") {
        return group.finished.slice(SUBAGENT_FINISHED_SHOWN);
    }
    return group.finished;
}

/**
 * The dropdown's lines: session agents with their `n finished` fold and `+ add agent`; then
 * subagents with active rows first, up to `SUBAGENT_FINISHED_SHOWN` finished rows directly,
 * and `n earlier` for the rest.
 */
export function switchItems(
    groups: readonly RowGroup[],
    open: ReadonlySet<string>,
): SwitchItem[] {
    const items: SwitchItem[] = [];
    for (const group of groups) {
        for (const row of group.rows) {
            items.push({ kind: "row", id: row.key, row });
        }
        if (group.id === "goldfish") {
            const visible = group.finished.slice(0, SUBAGENT_FINISHED_SHOWN);
            const earlier = group.finished.slice(SUBAGENT_FINISHED_SHOWN);
            for (const row of visible) {
                items.push({ kind: "row", id: row.key, row });
            }
            if (earlier.length > 0) {
                const shown = open.has(group.id);
                items.push({
                    kind: "fold",
                    id: `fold:${group.id}`,
                    group: group.id,
                    count: earlier.length,
                    open: shown,
                    label: `${earlier.length} earlier`,
                });
                if (shown) {
                    for (const row of earlier) {
                        items.push({ kind: "row", id: row.key, row });
                    }
                }
            }
        } else {
            if (group.finished.length > 0) {
                const shown = open.has(group.id);
                items.push({
                    kind: "fold",
                    id: `fold:${group.id}`,
                    group: group.id,
                    count: group.finished.length,
                    open: shown,
                    label: `${group.finished.length} finished`,
                });
                if (shown) {
                    for (const row of group.finished) {
                        items.push({ kind: "row", id: row.key, row });
                    }
                }
            }
            items.push({ kind: "add", id: "add" });
        }
    }
    return items;
}

/** The line an arrow key lands on. A down from the last line stays; an empty list is -1. */
export function nextSwitchIndex(
    count: number,
    current: number,
    key: "ArrowDown" | "ArrowUp",
): number {
    if (count <= 0) {
        return -1;
    }
    if (current < 0 || current >= count) {
        return key === "ArrowDown" ? 0 : count - 1;
    }
    if (key === "ArrowDown") {
        return Math.min(count - 1, current + 1);
    }
    return Math.max(0, current - 1);
}

/** What an agent's face shows: its initial or initials. The lead is the accent fill. */
export interface Avatar {
    /** One or two characters: `S` for Spinner, `b2` for `bot2`, `ZO` for `zoom_out`. */
    initials: string;
}

/**
 * The avatar of an agent by its name: the first letter and a trailing number (`bot2` is
 * `b2`), or the first letters of two words (`zoom_out` is `ZO`). Colour is not per agent.
 */
export function avatarOf(name: string, role: RowRole): Avatar {
    const shown = role === "lead" ? agentLabel(name) : name;
    const words = shown.split(/[^A-Za-z0-9]+/).filter((word) => word.length > 0);
    const first = words[0] ?? "?";
    const digits = /\d+$/.exec(first)?.[0] ?? "";
    let initials = first.charAt(0) + digits.slice(0, 1);
    if (words.length > 1 && digits === "") {
        initials = (first.charAt(0) + (words[1] ?? "").charAt(0)).toUpperCase();
    }
    if (role === "lead") {
        return { initials: initials.toUpperCase() };
    }
    return { initials };
}

/** A session agent's role by its name, as the extension gives it. */
function sessionRole(name: string): RowRole {
    return role_of_agent(name);
}

/** `anthropic/claude-opus-5-5` → `opus-5-5`: the last path part without `claude-`. */
export function shortModel(model: string): string {
    return shortModelName(model);
}

/**
 * A session agent's state. Hosted: working or idle, as the chip had it. Not hosted: how its
 * last process ended (`AgentSpec.ended`), stopped by the operator, done on code 0, failed on
 * another code or a signal; an agent without the record (an older daemon) reads stopped.
 */
export function hostedState(spec: AgentSpec, hosted: boolean): RowState {
    const state = agentState(spec, hosted);
    if (state !== "off") {
        return state;
    }
    const ended = spec.ended;
    if (ended === undefined || ended.by === "operator") {
        return "stopped";
    }
    return ended.code === 0 ? "done" : "failed";
}

function fishState(state: GoldfishState): RowState {
    return state === "running" ? "working" : state;
}

/**
 * The activity of a tool call with the call's own start. The daemon says it
 * (`step_since`), so a row whose chat was never opened has it too; a daemon from before
 * the field leaves the time the chat's transcript has for the call, once that is loaded.
 */
function sinceCall(activity: AgentActivity, transcript: Transcript | undefined): AgentActivity {
    const began = stepBegan(activity, runningCall(transcript?.entries ?? [])?.ts ?? null);
    if (activity.kind !== "tool" || began === null) {
        return activity;
    }
    return { ...activity, step_since: new Date(began).toISOString() };
}

/** The running tool call of a working agent, else its Roster line, else `—` and why. */
function doingOf(
    state: RowState,
    transcript: Transcript | undefined,
    roster: RosterRow | undefined,
    activity: AgentActivity | undefined,
    now: number,
): { doing: string; doingTitle: string } {
    if (activity !== undefined) {
        const known = sinceCall(activity, transcript);
        const doing = agentSentence(known, roster?.doing ?? "", now);
        if (doing !== "") {
            return { doing, doingTitle: "What this agent is doing" };
        }
    }
    const tool = state === "working" ? runningTool(transcript?.entries ?? []) : "";
    if (tool !== "") {
        return { doing: tool, doingTitle: "The running tool call" };
    }
    const stated = roster?.doing.trim() ?? "";
    if (stated.length > 0) {
        return { doing: stated, doingTitle: "The agent's Roster line" };
    }
    return {
        doing: NONE,
        doingTitle: "No running tool call seen since the page loaded, and no Roster line",
    };
}

function hostedRow(
    view: SessionView,
    name: string,
    spec: AgentSpec,
    role: RowRole,
    state: RowState,
    transcripts: Readonly<Record<string, Transcript>>,
    roster: readonly RosterRow[],
    nowMs: number,
): AgentRow {
    const hosted = view.agents_running.includes(name);
    const cost = view.cost?.agents[name];
    const model = cost?.model ?? spec.model;
    const context = cost?.context ?? null;
    const rosterRow = roster.find((row) => row.agent === name);
    const activity = doingOf(
        state,
        transcripts[name],
        rosterRow,
        view.activity?.[name],
        nowMs,
    );
    const updated = rosterRow?.updated.trim() ?? "";
    const actions: RowAction[] = [];
    // `compact` shows from the figure's first band (40 %), as it did beside the chip.
    if (hosted && contextTone(context) !== null) {
        actions.push("compact");
    }
    if (!hosted) {
        actions.push("resume");
    }
    return {
        key: `agent:${name}`,
        target: { kind: "agent", name },
        name,
        role,
        roleLabel: role,
        state,
        compacting: hosted && transcripts[name]?.compacting === true,
        ...activity,
        model: shortModel(model),
        modelTitle: `${spec.harness} · ${model}`,
        context: context === null
            ? null
            : {
                  label: contextLabel(context),
                  tone: contextTone(context) ?? "plain",
                  title: contextTitle(context),
              },
        tokens: null,
        headDetail: null,
        usd: cost?.usd ?? null,
        actions,
        said: latestSaid(transcripts[name]?.entries ?? [], activity.doing),
        changed: updated === "" ? null : updated,
    };
}

/** Sort timestamp for a subagent: its start, else its end or last activity, else 0. */
function fishTimeMs(fish: GoldfishView): number {
    return parseIsoMs(fish.started)
        ?? parseIsoMs(fish.ended)
        ?? parseIsoMs(fish.last_activity)
        ?? 0;
}

/**
 * The lead's subagents, running (then queued) above finished, newest first within each part.
 * Bounded to `SUBAGENTS_SCAN_MAX` steps so a large session stays fast.
 */
function fishNewestFirst(goldfish: readonly GoldfishView[]): GoldfishView[] {
    const bounded = goldfish.slice(0, SUBAGENTS_SCAN_MAX);
    return [...bounded].sort((a, b) => {
        const rank = STATE_RANK[fishState(a.state)] - STATE_RANK[fishState(b.state)];
        if (rank !== 0) {
            return rank;
        }
        return fishTimeMs(b) - fishTimeMs(a)
            || b.run.localeCompare(a.run)
            || b.step - a.step;
    });
}

function fishRow(fish: GoldfishView, now: Date): AgentRow {
    const detail = subagentRowDetail(fish, now);
    return {
        key: `fish:${fish.run}/${fish.step}`,
        target: { kind: "fish", run: fish.run, step: fish.step },
        name: chipLabel(fish),
        role: "goldfish",
        roleLabel: "subagent",
        state: fishState(fish.state),
        compacting: false,
        doing: detail,
        doingTitle: detail,
        model: fish.model === null ? NONE : shortModel(fish.model),
        modelTitle: fish.model ?? "model unknown",
        context: null,
        tokens: fish.tokens,
        headDetail: subagentHeadDetail(fish, now),
        usd: fish.usd,
        actions: [],
        said: null,
        changed: fish.last_activity,
    };
}

function group(
    id: RowGroupId,
    label: string,
    rows: AgentRow[],
    runsCapped = false,
): RowGroup {
    const item: RowGroup = {
        id,
        label,
        rows: rows.filter((row) => !FINISHED.includes(row.state)),
        finished: rows.filter((row) => FINISHED.includes(row.state)),
    };
    if (runsCapped) {
        item.runsCapped = true;
    }
    return item;
}

/**
 * The groups of the Agents view, empty ones left out: the session agents (the lead, then
 * the workers, the ones at work first) and the lead's subagents (running above finished,
 * newest first).
 */
export function agentRows(
    view: SessionView,
    transcripts: Readonly<Record<string, Transcript>>,
    roster: readonly RosterRow[],
    now: Date = new Date(),
): RowGroup[] {
    const nowMs = now.getTime();
    const agents = view.summary.session.agents;
    const hosted = (name: string) => view.agents_running.includes(name);
    const row = (name: string, spec: AgentSpec, role: RowRole, state: RowState) =>
        hostedRow(view, name, spec, role, state, transcripts, roster, nowMs);
    const entries = Object.entries(agents);
    const session = entries
        .map(([name, spec]) => row(name, spec, sessionRole(name), hostedState(spec, hosted(name))))
        .sort(byActivity);
    const subagents = view.subagents ?? [];
    const distinctRuns = new Set(subagents.slice(0, SUBAGENTS_SCAN_MAX).map((step) => step.run));
    const fish = fishNewestFirst(subagents).map((item) => fishRow(item, now));
    return [
        group("session", "Session agents", session),
        group("goldfish", "Subagents", fish, distinctRuns.size >= GOLDFISH_RUNS_MAX),
    ].filter((item) => item.rows.length + item.finished.length > 0);
}

/** The row whose key is `key`, among every group's rows and finished rows; null without. */
export function rowOf(groups: readonly RowGroup[], key: string | null): AgentRow | null {
    for (const group of groups) {
        const found = [...group.rows, ...group.finished].find((row) => row.key === key);
        if (found !== undefined) {
            return found;
        }
    }
    return null;
}

/** How many agents the session has, finished ones included. */
export function rowCount(groups: readonly RowGroup[]): number {
    return groups.reduce((sum, group) => sum + group.rows.length + group.finished.length, 0);
}

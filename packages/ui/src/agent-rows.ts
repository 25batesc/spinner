// The Agents view's rows (docs/designs/talk-change-ship.md, R9): one row per agent with its
// role, state, current action, model, context and cost; finished agents folded per group.
// The lead is first. After it the agents at work come before the queued ones and those
// before the idle ones (the operator's ask of 2026-11-30: the active ones on top); within a
// state the record's order holds. A finished row moves into its group's fold.
// `AgentRows.tsx` draws it.
import {
    role_of_agent, type AgentSpec, type GoldfishState, type GoldfishView, type RosterRow,
    type SessionView,
} from "@spinner/protocol";

import {
    agentLabel, agentState, contextLabel, contextTitle, contextTone, type ContextTone,
} from "./agent-view.ts";
import { toolSummary } from "./chat.ts";
import { formatUsd } from "./costs.ts";
import { chipLabel } from "./goldfish.ts";
import { agoText } from "./state.ts";
import type { Entry, Transcript } from "./transcript.ts";

export type RowState = "working" | "idle" | "stopped" | "done" | "failed" | "queued";
export type RowRole = "lead" | "worker" | "goldfish";
/** A row's buttons; each one posts to an existing agent route. */
export type RowAction = "interrupt" | "compact" | "stop" | "resume";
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
    /** The running tool call, else the Roster's `doing`, else `—`. */
    doing: string;
    /** Where `doing` comes from, or why it is `—`. */
    doingTitle: string;
    model: string;
    modelTitle: string;
    context: { label: string; tone: ContextTone; title: string } | null;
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
    /** The done, failed and stopped rows, behind the `n finished` fold line. */
    finished: AgentRow[];
}

const NONE = "—";
const FINISHED: readonly RowState[] = ["stopped", "done", "failed"];
/** A dropdown's second line stays one line, the same cut as a tool summary. */
const SAID_MAX = 140;
/** The head's strip of the other agents. Past this, the strip ends in `+n`. */
export const STRIP_MAX = 5;

const STATE_WORDS: Record<RowState, string> = {
    working: "working", idle: "idle", queued: "queued", stopped: "stopped", done: "done",
    failed: "failed",
};

/** A row's state in words, for the head, the peek and a tooltip. */
export function stateWord(state: RowState): string {
    return STATE_WORDS[state];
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

/**
 * The strip's order. State before role, so a working subagent is not hidden behind a finished
 * worker: the operator wants to see who is busy without opening the list (2026-11-30).
 */
function byBusy(a: AgentRow, b: AgentRow): number {
    return STATE_RANK[a.state] - STATE_RANK[b.state] || ROLE_RANK[a.role] - ROLE_RANK[b.role];
}

export interface OtherStrip {
    shown: AgentRow[];
    /** Agents not drawn on the strip. Zero hides `+n`. */
    more: number;
}

/** The other agents, busy first, at most `STRIP_MAX`, and how many the `+n` stands for. */
export function otherStrip(groups: readonly RowGroup[], focusKey: string | null): OtherStrip {
    const others = groups
        .flatMap((group) => [...group.rows, ...group.finished])
        .filter((row) => row.key !== focusKey)
        .sort(byBusy);
    return { shown: others.slice(0, STRIP_MAX), more: Math.max(0, others.length - STRIP_MAX) };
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

export interface Peek {
    name: string;
    state: string;
    /** The full `doing` text; null when the row has none. The card clamps it to three lines. */
    doing: string | null;
    model: string;
    context: string | null;
    cost: string | null;
    /** How long ago it changed, or the Roster cell as written when that is not a timestamp. */
    changed: string | null;
}

/** The peek card's text. `changed` is omitted when the row has no stamp. */
export function peekOf(row: AgentRow, now: Date): Peek {
    const changed = row.changed === null || row.changed.trim() === "" ? null : row.changed.trim();
    return {
        name: agentLabel(row.name),
        state: stateWord(row.state),
        doing: row.doing === NONE ? null : row.doing,
        model: row.model,
        context: row.context?.label ?? null,
        cost: row.usd === null ? null : formatUsd(row.usd),
        changed: changed === null ? null : (agoText(changed, now) ?? changed),
    };
}

/** One line of the agent menu: a profile, the finished fold, or `+ add agent`. */
export type SwitchItem =
    | { kind: "row"; id: string; row: AgentRow }
    | { kind: "fold"; id: string; group: RowGroupId; count: number; open: boolean }
    | { kind: "add"; id: "add" };

/**
 * The dropdown's lines, in the order the roster used to draw: each group's rows, its
 * `n finished` fold, those rows when the fold is open, and `+ add agent` after the session.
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
        if (group.finished.length > 0) {
            const shown = open.has(group.id);
            items.push({
                kind: "fold", id: `fold:${group.id}`, group: group.id,
                count: group.finished.length, open: shown,
            });
            if (shown) {
                for (const row of group.finished) {
                    items.push({ kind: "row", id: row.key, row });
                }
            }
        }
        if (group.id === "session") {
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

/** What an agent's round mark shows: its initials and a hue of its own. */
export interface Avatar {
    /** One or two characters: `R` for Spinner, `b2` for `bot2`, `ZO` for `zoom_out`. */
    initials: string;
    /** 0 to 359, the same for the same name on every render. */
    hue: number;
}

/** The lead's hue is the app's accent, so Spinner reads as the app's own voice. */
export const LEAD_HUE = 222;

/**
 * The avatar of an agent by its name: the first letter and a trailing number (`bot2` is
 * `b2`), or the first letters of two words (`zoom_out` is `ZO`). The hue is a hash of the
 * name, so two agents rarely share a colour and an agent never changes its own.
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
        return { initials: initials.toUpperCase(), hue: LEAD_HUE };
    }
    let hash = 0;
    for (const char of name) {
        hash = (hash * 31 + char.charCodeAt(0)) % 360;
    }
    return { initials, hue: hash };
}

type ToolEntry = Extract<Entry, { kind: "tool" }>;

/** A session agent's role by its name, as the extension gives it. */
function sessionRole(name: string): RowRole {
    return role_of_agent(name);
}

/** `anthropic/claude-opus-5-5` → `opus-5-5`: the last path part without `claude-`. */
export function shortModel(model: string): string {
    const last = model.slice(model.lastIndexOf("/") + 1);
    return last.startsWith("claude-") ? last.slice("claude-".length) : last;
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

/** The running tool call of a working agent, else its Roster line, else `—` and why. */
function doingOf(
    state: RowState,
    transcript: Transcript | undefined,
    roster: RosterRow | undefined,
): { doing: string; doingTitle: string } {
    const tool = state === "working"
        ? transcript?.entries.findLast(
              (entry): entry is ToolEntry => entry.kind === "tool" && entry.state === "running",
          )
        : undefined;
    if (tool !== undefined) {
        const doing = `${tool.name} ${toolSummary(tool)}`.trim();
        return { doing, doingTitle: "The running tool call" };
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
): AgentRow {
    const hosted = view.agents_running.includes(name);
    const cost = view.cost?.agents[name];
    const model = cost?.model ?? spec.model;
    const context = cost?.context ?? null;
    const rosterRow = roster.find((row) => row.agent === name);
    const activity = doingOf(state, transcripts[name], rosterRow);
    const updated = rosterRow?.updated.trim() ?? "";
    const actions: RowAction[] = [];
    if (hosted && state === "working") {
        actions.push("interrupt");
    }
    // `compact` shows from the figure's first band (40 %), as it did beside the chip.
    if (hosted && contextTone(context) !== null) {
        actions.push("compact");
    }
    if (hosted) {
        actions.push("stop");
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
        usd: cost?.usd ?? null,
        actions,
        said: latestSaid(transcripts[name]?.entries ?? [], activity.doing),
        changed: updated === "" ? null : updated,
    };
}

/** The earliest step start of a run, in ms; a run not started yet sorts last. */
function runStart(steps: readonly GoldfishView[]): number {
    const starts = steps
        .map((step) => (step.started === null ? Number.NaN : Date.parse(step.started)))
        .filter((ms) => !Number.isNaN(ms));
    return starts.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...starts);
}

/**
 * The lead's subagents, oldest run first, each run's steps by index. The daemon lists the
 * newest run first; a new run here goes to the end, so the rows above it stay where they
 * were.
 */
function fishOrder(goldfish: readonly GoldfishView[]): GoldfishView[] {
    const runs = new Map<string, GoldfishView[]>();
    for (const fish of goldfish) {
        runs.set(fish.run, [...(runs.get(fish.run) ?? []), fish]);
    }
    return [...runs.entries()]
        .sort(([runA, a], [runB, b]) => runStart(a) - runStart(b) || runA.localeCompare(runB))
        .flatMap(([, steps]) => [...steps].sort((a, b) => a.step - b.step));
}

function fishRow(fish: GoldfishView): AgentRow {
    return {
        key: `fish:${fish.run}/${fish.step}`,
        target: { kind: "fish", run: fish.run, step: fish.step },
        name: chipLabel(fish),
        role: "goldfish",
        roleLabel: "subagent",
        state: fishState(fish.state),
        doing: NONE,
        doingTitle: "A subagent reports its last activity time only, not its action",
        model: fish.model === null ? NONE : shortModel(fish.model),
        modelTitle: fish.model ?? "model unknown",
        context: null,
        usd: fish.usd,
        actions: [],
        said: null,
        changed: fish.last_activity,
    };
}

function group(id: RowGroupId, label: string, rows: AgentRow[]): RowGroup {
    return {
        id,
        label,
        rows: rows.filter((row) => !FINISHED.includes(row.state)),
        finished: rows.filter((row) => FINISHED.includes(row.state)),
    };
}

/**
 * The groups of the Agents view, empty ones left out: the session agents (the lead, then
 * the workers, the ones at work first) and the lead's subagents (the same order).
 */
export function agentRows(
    view: SessionView,
    transcripts: Readonly<Record<string, Transcript>>,
    roster: readonly RosterRow[],
): RowGroup[] {
    const agents = view.summary.session.agents;
    const hosted = (name: string) => view.agents_running.includes(name);
    const row = (name: string, spec: AgentSpec, role: RowRole, state: RowState) =>
        hostedRow(view, name, spec, role, state, transcripts, roster);
    const entries = Object.entries(agents);
    const session = entries
        .map(([name, spec]) => row(name, spec, sessionRole(name), hostedState(spec, hosted(name))))
        .sort(byActivity);
    const fish = fishOrder(view.subagents ?? []).map(fishRow).sort(byActivity);
    return [
        group("session", "Session agents", session),
        group("goldfish", "Subagents", fish),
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

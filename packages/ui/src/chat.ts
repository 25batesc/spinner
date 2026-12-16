// The chat's pure half (docs/designs/talk-change-ship.md, 5.2 to 5.5): what a tool row says,
// which entries are drawn, what Enter does in the message box, and the text of a message
// with its attached images. `AgentChat.tsx` draws them.
import {
    MODEL_RETRY_PROMPT,
    MODEL_RETRY_SPAN_MS,
    PENDING_PROMPT_SEPARATOR,
    SPINNER_TEXT_STARTS,
    STEP_IDLE_NOTICE_MS,
    type AgentActivity,
    type AgentEnded,
    type GoldfishView,
    type ModelError,
    type WaitingOnOperator,
} from "@spinner/protocol";

import { parseIsoMs, SUBAGENTS_SCAN_MAX } from "./goldfish.ts";
import type { Entry, SentState } from "./transcript.ts";

/** The entries drawn when the tab opens, and how many `show earlier` adds. */
export const CHAT_SHOWN_START = 150;
export const CHAT_SHOWN_STEP = 300;
/** A tool row's summary is cut at this many characters; the opened row shows it whole. */
export const TOOL_SUMMARY_MAX = 140;
/** An opened tool row shows this much of a result; `show all` lifts it. */
export const TOOL_RESULT_SHOWN = 4000;
/** The message box grows to this many lines, then scrolls. */
export const BOX_LINES_MAX = 12;

type ToolEntry = Extract<Entry, { kind: "tool" }>;

function oneLine(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > TOOL_SUMMARY_MAX ? `${line.slice(0, TOOL_SUMMARY_MAX)}…` : line;
}

/** The argument a tool acts on, by the names pi's tools and Spinner's use. */
const SUBJECT_KEYS = ["command", "path", "file_path", "pattern", "url", "text", "title", "name"];

/**
 * What a tool call acts on, in one line: the command of `bash`, the path of `read`, `edit`
 * and `write`, else the first of the usual arguments, else the arguments as JSON.
 */
export function toolSummary(entry: ToolEntry): string {
    const args = entry.args;
    if (typeof args !== "object" || args === null) {
        return typeof args === "string" ? oneLine(args) : "";
    }
    const record = args as Record<string, unknown>;
    for (const key of SUBJECT_KEYS) {
        const value = record[key];
        if (typeof value === "string" && value.length > 0) {
            // A command-style tool (`stack`, `pr`, `change`) reads better with its target.
            const target = key === "command" && entry.name !== "bash" ? subjectAfter(record) : "";
            return oneLine(`${value}${target}`);
        }
    }
    const json = JSON.stringify(record);
    return json === "{}" ? "" : oneLine(json);
}

/** ` · <value>` of the first other string argument of a command-style tool. */
function subjectAfter(record: Record<string, unknown>): string {
    for (const [key, value] of Object.entries(record)) {
        if (key !== "command" && typeof value === "string" && value.length > 0) {
            return ` · ${value}`;
        }
    }
    return "";
}

/** A tool's arguments and result as text, for the opened row. */
export function toolText(value: unknown): string {
    if (value === undefined || value === null) {
        return "";
    }
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

/** The newest `shown` entries, and how many older ones are held back. */
export function windowed<T>(
    entries: readonly T[],
    shown: number,
): { entries: T[]; earlier: number } {
    const earlier = Math.max(0, entries.length - shown);
    return { entries: entries.slice(earlier), earlier };
}

/** The keys of a keydown in the message box that this file reads. */
export interface BoxKey {
    key: string;
    shiftKey: boolean;
    /** True while an input method composes a character; Enter then picks a candidate. */
    isComposing: boolean;
}

/**
 * True when a drag carries files (a screenshot, a document) and not only text or a link:
 * the chat then takes the drop anywhere on it. `types` is the drag's `dataTransfer.types`.
 */
export function dragsFiles(types: readonly string[]): boolean {
    return types.includes("Files");
}

/** Enter sends; Shift+Enter makes a new line; Enter inside an input method does neither. */
export function sendsOnKey(event: BoxKey): boolean {
    return event.key === "Enter" && !event.shiftKey && !event.isComposing;
}

/** The lines the message box shows for `text`: its own lines, between 1 and the bound. */
export function boxRows(text: string): number {
    return Math.min(BOX_LINES_MAX, Math.max(1, text.split("\n").length));
}

/**
 * The message as the agent gets it: the text, then one line per attached file with its
 * absolute path. The agent reads a file with its `read` tool; an image goes to it as an
 * image too, and the line still names where it is (5.5).
 */
export function messageWithFiles(text: string, paths: readonly string[]): string {
    const body = text.trim();
    if (paths.length === 0) {
        return body;
    }
    const lines = paths.map((path) => `Attached file: ${path}`);
    return body === "" ? lines.join("\n") : [body, "", ...lines].join("\n");
}

/** `2 images`, `1 image`: the mark of a past message that carried images. */
export function imagesLabel(count: number): string {
    return count === 1 ? "1 image" : `${count} images`;
}

// The Devin-style reading of a transcript (the operator's request of 2026-11-13): a turn is
// the operator's message, then the agent's work folded to one line, then its answer.

type AssistantEntry = Extract<Entry, { kind: "assistant" }>;

/**
 * One thing the agent did inside a turn's work: a thought, a remark, or a tool call. `key`
 * names the entry it came from, so a row he opened stays open when an older remark joins
 * the fold before it.
 */
export type WorkItem =
    | { kind: "thinking"; key: string; text: string }
    | { kind: "remark"; key: string; text: string }
    | { kind: "tool"; key: string; entry: ToolEntry };

/**
 * How the agent's text stands in its turn. `answer`: the turn's last text, with no tool call
 * after it. `reply`: its first text after a message of the operator's that entered the running
 * turn, with tool calls after it. `remark`: its newest text between tool calls while the turn
 * runs, and the last text of a turn that ended with no answer: its last words. All three are
 * drawn outside the fold; an older remark is inside it.
 */
export type AnswerRole = "answer" | "reply" | "remark";

/** Where a running turn stands, for its working line. */
export interface LiveTurn {
    /** When the turn began, in ms; null without timestamps. */
    began: number | null;
    /** The turn's tool calls so far, those before a message that entered it included. */
    steps: number;
    /** The running tool call in `toolWords`; "" while the model thinks or writes. */
    doing: string;
    /** When the agent asked for that call, in ms; null without one or without its time. */
    stepBegan: number | null;
}

/** What the chat draws, top to bottom. `key` is the index of the block's first entry. */
export type ChatBlock =
    | { kind: "user"; key: number; entry: Extract<Entry, { kind: "user" }> }
    | { kind: "answer"; key: number; entry: AssistantEntry; role: AnswerRole }
    | { kind: "note"; key: number; text: string }
    | {
          kind: "work";
          key: number;
          items: WorkItem[];
          /** Tool calls in the group, how many failed, and how many were interrupted. */
          steps: number;
          failed: number;
          interrupted: number;
          /** From the turn's start to its answer, in seconds; null without timestamps. */
          seconds: number | null;
          /** Earliest entry timestamp in ms, for stable subagent line placement; null without. */
          ts: number | null;
          /** The turn, on its last group while it runs; else null. */
          live: LiveTurn | null;
      }
    | RefusedBlock
    | HandledBlock;

/**
 * The end of a turn that ended because the model call failed: one line outside the fold.
 * The failed messages hold no text, so without it the turn showed its work and nothing
 * else (the operator, 2026-12-07: "it just worked and then went idle").
 */
export interface RefusedBlock {
    kind: "refused";
    key: number;
    /** The model calls that failed in a row at the turn's end, later tries of it included. */
    tries: number;
    /** From the first of them to the last, in ms; null without their times. */
    ms: number | null;
    /** Timestamp of the first failed call in ms, or null without timestamps. */
    ts: number | null;
    /** pi's whole text for the last failure. */
    error: string;
}

/**
 * A turn the operator did not ask for: a message from Spinner or from another agent started
 * it. The chat folds it to that message's one line and the agent's brief, so the operator's
 * own conversation is not buried under it (s039: a quarter of the lead's answer text).
 */
export interface HandledBlock {
    kind: "handled";
    key: number;
    /** Who sent the message that started the turn: `SPINNER_SENDER`, or an agent's name. */
    from: string;
    /** The message's one line, and its whole text. */
    line: string;
    text: string;
    /** Timestamp of the opener message in ms, or null without timestamps. */
    ts: number | null;
    /** The turn's blocks: its work folded, then its answer. */
    blocks: ChatBlock[];
    /** The start of the agent's last words in the turn, its brief for the operator; "" without. */
    brief: string;
    /** True when `brief` is not the whole of those words. */
    clipped: boolean;
    /**
     * The whole of those words when they start with `Needs you:`, else "". The chat shows
     * them in full outside the fold: they ask the operator to act (`NEEDS_YOU`).
     */
    needs: string;
    /** Tool calls in the turn. */
    steps: number;
    /** True while the turn runs and has no answer yet. */
    live: boolean;
}

/** Up to this many subagents launched in one slot show as consecutive lines; more fold. */
export const SUBAGENT_GROUP_OVER = 3;

/** One item in the lead's chat timeline: a chat block, one subagent line, or a folded launch. */
export type ChatTimelineItem =
    | ChatBlock
    | { kind: "subagent"; key: string; fish: GoldfishView }
    | { kind: "subagent-group"; key: string; items: GoldfishView[] };

/** The characters of a handled turn's answer that show without opening the turn. */
export const BRIEF_CHARS_MAX = 320;

/**
 * How the lead starts the brief of a folded turn when the operator must decide or do
 * something (`brief-template.ts`), with or without bold. Such a brief is not cut: on
 * 2026-12-16 the operator could not find the commands a lead left him, because they were
 * past the 320 characters of the fold (19 such briefs were cut in session s073 alone).
 */
const NEEDS_YOU = /^(?:\*\*|__)?Needs you:/u;

/**
 * A tool call with no result is running only while its agent is in a turn. Once the agent
 * is idle, stopped, or gone, the row is interrupted: the turn will not finish that call.
 */
export function interruptOpenTools(entries: readonly Entry[]): Entry[] {
    return entries.map((entry) =>
        entry.kind === "tool" && entry.state === "running"
            ? { ...entry, state: "interrupted" }
            : entry,
    );
}

/**
 * The blocks of a transcript. Within a turn, the agent's last text with no tool call after
 * it is the answer; every thought, earlier remark and tool call before it is the turn's
 * work, one folded block. Two texts stand outside the fold besides the answer (the operator,
 * 2026-12-06: "the non responsiveness during a turn"): while the turn runs, its newest
 * remark under the working line; and the first text after a message of his that entered the
 * turn, as the reply to it, with the work after it folded under it. A message from Spinner
 * or another agent that entered the turn gets no reply. A turn that ended with no answer (on
 * a tool call, on a `wake`, on a model error, by his Stop) shows its last text the same way,
 * and one that ended on a failed model call says so in a line after it.
 */
export function chatBlocks(entries: readonly Entry[], running: boolean): ChatBlock[] {
    const source = running ? entries : interruptOpenTools(entries);
    const said = lastWords(source, running);
    const blocks: ChatBlock[] = [];
    let start = 0;
    // The message from Spinner or an agent that started the turn being collected, if one did.
    let opener: Opener | null = null;
    // Where that turn began: a message that entered a running turn does not begin one.
    let turn_from = 0;
    for (let index = 0; index <= source.length; index += 1) {
        const entry = source[index];
        if (index < source.length && entry?.kind !== "user") {
            continue;
        }
        const live = running && index === source.length ? liveTurn(source, turn_from) : null;
        const turn = index > start || live !== null
            ? turnBlocks(source, start, index, live, said)
            : [];
        if (opener === null) {
            blocks.push(...turn);
        } else {
            blocks.push(handledBlock(opener, turn, live !== null));
        }
        if (live === null && turnEndsAt(source, index)) {
            blocks.push(...refusedBlock(source, turn_from, index));
        }
        opener = entry?.kind === "user" ? turnOpener(source, index) : null;
        if (entry?.kind === "user" && opener === null) {
            blocks.push({ kind: "user", key: index, entry });
        }
        if (entry?.kind === "user" && !continuesTurn(source, index)) {
            turn_from = index;
        }
        start = index + 1;
    }
    return blocks;
}

/**
 * True for the message at `index` when it entered a running turn. pi delivers such a message
 * after the turn's tool calls, so it follows a tool entry, or another message that did. A
 * call that was interrupted ended its turn (his Stop, a pi that exited): a message after it
 * begins the next one.
 */
function entersTurn(entries: readonly Entry[], index: number): boolean {
    let before = index - 1;
    while (entries[before]?.kind === "user") {
        before -= 1;
    }
    const call = entries[before];
    return call?.kind === "tool" && call.state !== "interrupted";
}

/** True for the message with which Spinner starts a turn again after a model error. */
function isRetryNote(entry: Entry | undefined): boolean {
    return entry?.kind === "user" && entry.text.trim() === MODEL_RETRY_PROMPT;
}

/**
 * True for the message at `index` when the turn before it goes on with it: it entered the
 * running turn, or it is a new try of a turn that ended on a model error. What the agent
 * then says is the answer to the message that began the turn.
 */
function continuesTurn(entries: readonly Entry[], index: number): boolean {
    return entersTurn(entries, index) || isRetryNote(entries[index]);
}

/** True when a turn ends before `index`: the transcript ends there, or a new turn begins. */
function turnEndsAt(entries: readonly Entry[], index: number): boolean {
    return index === entries.length || !continuesTurn(entries, index);
}

/**
 * The last words of each turn that ended: the index of its last text, whatever ended the
 * turn. A turn that runs has none yet; its newest remark is drawn by the rule of a live turn.
 */
function lastWords(entries: readonly Entry[], running: boolean): ReadonlySet<number> {
    const said = new Set<number>();
    let last = -1;
    for (let index = 0; index <= entries.length; index += 1) {
        const boundary = index === entries.length || entries[index]?.kind === "user";
        if (boundary && turnEndsAt(entries, index)) {
            const ended = index < entries.length || !running;
            if (ended && last !== -1) {
                said.add(last);
            }
            last = -1;
        } else if (hasText(entries, index)) {
            last = index;
        }
    }
    return said;
}

/**
 * The line of a turn that ended on a failed model call, for the entries `[from, to)` of
 * the turn; none for a turn that ended another way. It counts the failed calls back from
 * the turn's end, over the messages that started a new try, so the figures are the
 * transcript's own.
 */
function refusedBlock(entries: readonly Entry[], from: number, to: number): RefusedBlock[] {
    let tries = 0;
    let first = -1;
    let last = -1;
    for (let index = to - 1; index >= from; index -= 1) {
        const entry = entries[index];
        if (entry?.kind === "assistant" && entry.refused === true) {
            tries += 1;
            first = index;
            last = last === -1 ? index : last;
        } else if (entry?.kind !== "note" && !isRetryNote(entry)) {
            break;
        }
    }
    const began = entries[first];
    const ended = entries[last];
    if (began?.kind !== "assistant" || ended?.kind !== "assistant") {
        return [];
    }
    const ms = tries > 1 && began.ts !== undefined && ended.ts !== undefined
        ? Math.max(0, ended.ts - began.ts)
        : null;
    return [{
        kind: "refused", key: first, tries, ms, ts: began.ts ?? null, error: ended.error ?? "",
    }];
}

/** True when a message of the operator's that entered the running turn ends at `from`. */
function steeredAt(entries: readonly Entry[], from: number): boolean {
    for (let index = from - 1; entries[index]?.kind === "user"; index -= 1) {
        const entry = entries[index];
        if (entry?.kind === "user" && splitPendingNotices(entry.text).operator !== null) {
            return entersTurn(entries, index);
        }
    }
    return false;
}

/** The turn that began at `from` and still runs: one clock and one count for all of it. */
function liveTurn(entries: readonly Entry[], from: number): LiveTurn {
    const opened = entries[from];
    let began = opened?.kind === "user" ? (opened.ts ?? null) : null;
    let steps = 0;
    for (let index = from; index < entries.length; index += 1) {
        const entry = entries[index];
        if (entry?.kind === "tool") {
            steps += 1;
        } else if (entry?.kind === "assistant") {
            began ??= entry.ts ?? null;
        }
    }
    const call = runningCall(entries.slice(from));
    const doing = call === null ? "" : toolWords(call.name, toolSummary(call));
    return { began, steps, doing, stepBegan: call?.ts ?? null };
}

interface Opener {
    key: number;
    from: string;
    line: string;
    text: string;
    ts: number | null;
}

/**
 * The user entry at `index` as the start of a turn the operator did not ask for, or null.
 * It is one when the whole message is Spinner's or another agent's, and no turn ran when it
 * came (`entersTurn`): a message that entered a turn leaves the turn whose it was, and shows
 * as its one line inside it.
 */
function turnOpener(entries: readonly Entry[], index: number): Opener | null {
    const entry = entries[index];
    if (entry?.kind !== "user" || continuesTurn(entries, index)) {
        return null;
    }
    const notice = noticeOf(entry.text);
    if (notice === null || splitPendingNotices(entry.text).operator !== null) {
        return null;
    }
    return {
        key: index,
        from: notice.from,
        line: notice.line,
        text: entry.text.trim(),
        ts: entry.ts ?? null,
    };
}

function handledBlock(opener: Opener, blocks: ChatBlock[], running: boolean): HandledBlock {
    // The brief is the turn's answer, or the last words of a turn that ended without one:
    // a remark of a turn that runs is neither yet.
    const answer = blocks.findLast((block) =>
        block.kind === "answer" && (block.role === "answer" || !running));
    // Blank lines go: the brief shows as three lines at most, and each one must say something.
    const whole = answer?.kind === "answer" ? answer.entry.text.trim() : "";
    const said = whole.replace(/\n\s*\n/g, "\n");
    const steps = blocks.reduce((sum, block) => sum + (block.kind === "work" ? block.steps : 0), 0);
    const ts = opener.ts ?? blocks.map(blockTime).find((value) => value !== null) ?? null;
    return {
        kind: "handled",
        ...opener,
        ts,
        blocks,
        brief: said.slice(0, BRIEF_CHARS_MAX),
        clipped: said.length > BRIEF_CHARS_MAX,
        needs: NEEDS_YOU.test(whole) ? whole : "",
        steps,
        live: running && said === "",
    };
}

/** True for the agent's entry at `index` when it holds text. */
function hasText(entries: readonly Entry[], index: number): boolean {
    const entry = entries[index];
    return entry?.kind === "assistant" && entry.text.trim() !== "";
}

/**
 * The blocks of the entries `[from, to)`, which hold no message to the agent. `live` is the
 * turn when these are its newest entries and it runs. `said` holds the last words of the
 * turns that ended (`lastWords`).
 */
function turnBlocks(
    entries: readonly Entry[],
    from: number,
    to: number,
    live: LiveTurn | null,
    said: ReadonlySet<number>,
): ChatBlock[] {
    let first = -1;
    let last = -1;
    let tool_after = false;
    for (let index = from; index < to; index += 1) {
        if (hasText(entries, index)) {
            first = first === -1 ? index : first;
            last = index;
            tool_after = false;
        } else if (entries[index]?.kind === "tool") {
            tool_after = true;
        }
    }
    const answer = tool_after ? -1 : last;
    const reply = steeredAt(entries, from) && first !== answer ? first : -1;
    const stands = live !== null || said.has(last);
    const remark = stands && answer === -1 && last !== reply ? last : -1;
    const shown = answer === -1 ? remark : answer;
    const work_end = answer === -1 ? to : answer + 1;
    const blocks: ChatBlock[] = [];
    if (reply !== -1) {
        blocks.push(...workBlocks(entries, from, reply + 1, reply, null));
        blocks.push(...textBlock(entries, reply, "reply"));
    }
    const rest = reply === -1 ? from : reply + 1;
    blocks.push(...workBlocks(entries, rest, work_end, shown, live));
    if (shown !== -1) {
        blocks.push(...textBlock(entries, shown, answer === -1 ? "remark" : "answer"));
    }
    for (let index = work_end; index < to; index += 1) {
        const entry = entries[index];
        if (entry?.kind === "note") {
            blocks.push({ kind: "note", key: index, text: entry.text });
        }
    }
    return blocks;
}

/** The agent's text at `index` as a block outside the fold. */
function textBlock(entries: readonly Entry[], index: number, role: AnswerRole): ChatBlock[] {
    const entry = entries[index];
    return entry?.kind === "assistant" ? [{ kind: "answer", key: index, entry, role }] : [];
}

/**
 * The notes and the folded work of the entries `[from, to)`. The text of the entry at
 * `shown` is drawn outside the fold and is no remark in it; -1 without one. A turn that runs
 * and shows no text has its working line also when the fold is empty.
 */
function workBlocks(
    entries: readonly Entry[],
    from: number,
    to: number,
    shown: number,
    live: LiveTurn | null,
): ChatBlock[] {
    const blocks: ChatBlock[] = [];
    const items: WorkItem[] = [];
    let first_ts: number | null = null;
    let last_ts: number | null = null;
    for (let index = from; index < to; index += 1) {
        const entry = entries[index];
        if (entry === undefined) {
            continue;
        }
        if (entry.kind === "note") {
            blocks.push({ kind: "note", key: index, text: entry.text });
        } else if (entry.kind === "tool") {
            first_ts ??= entry.ts ?? null;
            items.push({ kind: "tool", key: `${index}`, entry });
        } else if (entry.kind === "assistant") {
            first_ts ??= entry.ts ?? null;
            last_ts = entry.ts ?? last_ts;
            if (entry.thinking.trim() !== "") {
                items.push({ kind: "thinking", key: `${index}t`, text: entry.thinking.trim() });
            }
            if (index !== shown && entry.text.trim() !== "") {
                items.push({ kind: "remark", key: `${index}r`, text: entry.text.trim() });
            }
        }
    }
    if (items.length === 0 && (live === null || shown !== -1)) {
        return blocks;
    }
    const before = entries[from - 1];
    const sent = before?.kind === "user" || before?.kind === "assistant" ? before.ts : undefined;
    const began = sent ?? first_ts;
    const tools = items.filter((item) => item.kind === "tool");
    const seconds =
        began === null || last_ts === null ? null : Math.max(0, (last_ts - began) / 1000);
    const failed = tools.filter(
        (item) => item.kind === "tool" && item.entry.state === "error",
    ).length;
    const interrupted = tools.filter(
        (item) => item.kind === "tool" && item.entry.state === "interrupted",
    ).length;
    blocks.push({
        kind: "work",
        key: from,
        items,
        steps: tools.length,
        failed,
        interrupted,
        seconds,
        ts: first_ts ?? live?.began ?? null,
        live,
    });
    return blocks;
}

/** Timestamp in ms of one chat block, for placing subagents chronologically against turns. */
export function blockTime(block: ChatBlock): number | null {
    switch (block.kind) {
        case "user":
        case "answer":
            return block.entry.ts ?? null;
        case "work":
        case "handled":
        case "refused":
            return block.ts;
        case "note":
            return null;
    }
}

function subagentSortKey(fish: GoldfishView): number {
    const ms = parseIsoMs(fish.started);
    if (ms !== null) {
        return ms;
    }
    return fish.state === "running" || fish.state === "queued"
        ? Number.POSITIVE_INFINITY
        : Number.NEGATIVE_INFINITY;
}

/**
 * Interleaves the lead's subagents among the chat's blocks by `started` against each block's
 * persisted timestamp, so every line lands at the same place across reloads and daemon
 * restarts. A subagent started before the first loaded block lands at the top; one started
 * during a turn's work stands after `work` and before `answer`; one started between turns
 * stands after `answer` and before the next `user` message. More than `groupOver` subagents
 * in one slot fold into one expandable launch line.
 */
export function mergeSubagentBlocks(
    blocks: readonly ChatBlock[],
    subagents: readonly GoldfishView[],
    groupOver = SUBAGENT_GROUP_OVER,
): ChatTimelineItem[] {
    if (subagents.length === 0) {
        return [...blocks];
    }
    const ordered = [...subagents.slice(0, SUBAGENTS_SCAN_MAX)].sort(
        (a, b) => subagentSortKey(a) - subagentSortKey(b)
            || a.run.localeCompare(b.run)
            || a.step - b.step,
    );
    const times = blocks.map(blockTime);
    const slots: GoldfishView[][] = Array.from({ length: blocks.length + 1 }, () => []);
    for (const fish of ordered) {
        const ms = parseIsoMs(fish.started);
        let at = blocks.length;
        if (ms === null) {
            at = fish.state === "running" || fish.state === "queued" ? blocks.length : 0;
        } else {
            const next = times.findIndex((time) => time !== null && time > ms);
            at = next === -1 ? blocks.length : next;
        }
        slots[at]?.push(fish);
    }
    const items: ChatTimelineItem[] = [];
    const emit = (slot: readonly GoldfishView[]): void => {
        if (slot.length === 0) {
            return;
        }
        if (slot.length <= groupOver) {
            for (const fish of slot) {
                items.push({ kind: "subagent", key: `${fish.run}/${fish.step}`, fish });
            }
            return;
        }
        items.push({
            kind: "subagent-group",
            key: slot.map((fish) => `${fish.run}/${fish.step}`).join(","),
            items: [...slot],
        });
    };
    for (let index = 0; index < blocks.length; index += 1) {
        emit(slots[index] ?? []);
        const block = blocks[index];
        if (block !== undefined) {
            items.push(block);
        }
    }
    emit(slots[blocks.length] ?? []);
    return items;
}

/** The mark that opens and closes a fenced code block, when a line is one. */
const FENCE = /^\s*(```|~~~)/;
/** The second line of a table: dashes between pipes. */
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/**
 * A markdown text as its blocks: what blank lines part. A fenced code block is one block
 * with its blank lines, and it starts a block even when no blank line stands before it.
 */
function markdownBlocks(text: string): string[] {
    const blocks: string[] = [];
    let lines: string[] = [];
    let fence: string | null = null;
    const flush = (): void => {
        if (lines.length > 0) {
            blocks.push(lines.join("\n"));
        }
        lines = [];
    };
    for (const line of text.split("\n")) {
        const mark = FENCE.exec(line)?.[1] ?? null;
        if (fence !== null) {
            lines.push(line);
            if (mark === fence) {
                fence = null;
                flush();
            }
        } else if (mark !== null) {
            flush();
            lines.push(line);
            fence = mark;
        } else if (line.trim() === "") {
            flush();
        } else {
            lines.push(line);
        }
    }
    flush();
    return blocks;
}

/** A block the box can hold: a paragraph, a list or a heading; not code and not a table. */
function isProse(block: string): boolean {
    const [first = "", second = ""] = block.split("\n");
    return !FENCE.test(first) && !(second.includes("-") && TABLE_RULE.test(second));
}

/**
 * An answer that asks the operator, as the block that asks and the text around it. The
 * daemon's waiting `excerpt` is the start of the asking paragraph, so the block is the last
 * one of prose that holds it; an excerpt found nowhere (cut, or `asks you a question` for a
 * dialog) falls back to the last block of prose. A code block or a table is never the
 * question: it stays where it is in `body`. An answer of one block has an empty `body`, so
 * the chat draws it once. Null when the answer has no prose.
 */
export function askingParts(
    text: string,
    excerpt: string,
): { body: string; question: string } | null {
    const blocks = markdownBlocks(text);
    const needle = excerpt.trim();
    const named = needle === ""
        ? -1
        : blocks.findLastIndex((block) => isProse(block) && block.includes(needle));
    const at = named === -1 ? blocks.findLastIndex(isProse) : named;
    const question = blocks[at];
    if (question === undefined) {
        return null;
    }
    const body = blocks.filter((_, index) => index !== at).join("\n\n");
    return { body, question: question.trim() };
}

/** The answer the chat marks as the question that waits on the operator. */
export interface OperatorAsk {
    /** The `key` of the answer's block. */
    key: number;
    body: string;
    question: string;
}

/**
 * The answer that waits on the operator, or null. It is the chat's last block, finished,
 * of the agent the session view names, while that agent does not work: a message he sends
 * is then the last block, and a turn that starts makes the agent work, so both remove the
 * mark before the daemon clears the wait.
 */
export function operatorAsk(
    blocks: readonly ChatBlock[],
    waiting: WaitingOnOperator | null | undefined,
    agent: string,
    working: boolean,
): OperatorAsk | null {
    const last = blocks.at(-1);
    if (working || waiting === null || waiting === undefined || waiting.agent !== agent) {
        return null;
    }
    if (last?.kind !== "answer" || !last.entry.done) {
        return null;
    }
    const parts = askingParts(last.entry.text, waiting.excerpt);
    return parts === null ? null : { key: last.key, ...parts };
}

/** `8s`, `2m 29s`, `1h 4m`. */
export function durationText(seconds: number): string {
    const whole = Math.round(seconds);
    if (whole < 60) {
        return `${whole}s`;
    }
    if (whole < 3600) {
        return `${Math.floor(whole / 60)}m ${whole % 60}s`;
    }
    return `${Math.floor(whole / 3600)}h ${Math.floor((whole % 3600) / 60)}m`;
}

type WorkBlock = Extract<ChatBlock, { kind: "work" }>;

/** The folded line of a turn's work: `Thought for 8s`, `Worked for 2m 29s · 14 steps`. */
export function workLabel(block: WorkBlock): string {
    const verb = block.steps === 0 ? "Thought" : "Worked";
    const time = block.seconds === null ? "" : ` for ${durationText(block.seconds)}`;
    const failed = block.failed === 0 ? "" : ` · ${block.failed} failed`;
    const interrupted = block.interrupted === 0 ? "" : ` · ${block.interrupted} interrupted`;
    return `${verb}${time}${stepsText(block.steps)}${failed}${interrupted}`;
}

/** ` · 14 steps`, ` · 1 step`; "" for none. */
function stepsText(steps: number): string {
    return steps === 0 ? "" : ` · ${steps} step${steps === 1 ? "" : "s"}`;
}

/** What a line says a turn does while no tool call runs: the model thinks or writes. */
export const THINKING = "thinking";

/**
 * The line of a turn that runs: `Working 12 min · 31 steps · bash pnpm --filter api test`
 * (the operator, 2026-12-06: "this i think is a great value add"). The clock and the count
 * are the turn's, so a message of his that enters the turn restarts neither.
 */
export function workingLine(turn: LiveTurn, now: number): string {
    const clock = turn.began === null ? "" : ` ${ageText(Math.max(0, now - turn.began))}`;
    const doing = turn.doing === "" ? THINKING : turn.doing;
    return `Working${clock}${stepsText(turn.steps)} · ${doing}`;
}

/**
 * The turn as the working line says it once the daemon's activity is known: the running
 * call's own start, and `sleeping until 14:20 (sleep 7200)` in place of the call's words.
 */
export function turnWithActivity(turn: LiveTurn, activity: AgentActivity | undefined): LiveTurn {
    if (turn.doing === "") {
        return turn;
    }
    const doing = sleepingSentence(activity) ?? turn.doing;
    return { ...turn, doing, stepBegan: stepBegan(activity, turn.stepBegan) };
}

/** A tool call that has run this long is said with its own time, after the working line. */
export const STEP_SHOWN_MS = 2 * 60_000;
/** One that has run this long holds his messages back for long: the line says what he can do. */
export const STEP_LONG_MS = 10 * 60_000;

/**
 * `this step 21 h 14 min` after the working line, once the running tool call is long; ""
 * before. One command ran for 21 hours while the line named the command and no time
 * (the operator, 2026-12-06: "this session seems stuck").
 */
export function stepNote(turn: LiveTurn, now: number): string {
    const ran = turn.stepBegan === null ? 0 : now - turn.stepBegan;
    return ran >= STEP_SHOWN_MS ? `this step ${ageText(ran)}` : "";
}

/**
 * The line under the chat when the agent's process is not hosted. A non-zero exit the
 * daemon did not ask for is said; a stop the operator or the daemon asked for is resting.
 */
export function restingLine(who: string, ended: AgentEnded | undefined): string {
    const asked = ended?.by === "operator" || ended?.by === "daemon";
    if (ended === undefined || asked || ended.code === 0) {
        return `${who} is resting. Send a message to wake ${who} up.`;
    }
    const code = ended.code === null ? "a signal" : String(ended.code);
    return `${who} stopped unexpectedly (exit ${code}). Send a message to start it again.`;
}

/** A command the box can complete after `/`: a skill or a prompt template of the agent. */
export interface SlashCommand {
    /** What follows the slash: `skill:pr-review`, `plan`. */
    name: string;
    kind: string;
    description: string;
}

/** The commands at most shown in the menu. */
export const SLASH_SHOWN_MAX = 8;

/**
 * The part of the box's text the slash menu completes: the word after a `/` that starts the
 * text, while the caret is still in it. Null when the text is not a command being typed.
 */
export function slashQuery(text: string): string | null {
    const match = /^\/(\S*)$/.exec(text);
    return match === null ? null : (match[1] ?? "");
}

/**
 * The commands that match what was typed after the slash: a name that starts with it first,
 * then a name or a description that holds it. A skill matches without its `skill:` prefix.
 */
export function slashMatches(commands: readonly SlashCommand[], query: string): SlashCommand[] {
    const wanted = query.toLowerCase();
    const bare = (command: SlashCommand) => command.name.replace(/^skill:/, "").toLowerCase();
    const starts = commands.filter(
        (command) => bare(command).startsWith(wanted) || command.name.startsWith(wanted),
    );
    const holds = commands.filter(
        (command) =>
            !starts.includes(command) &&
            (command.name.toLowerCase().includes(wanted) ||
                command.description.toLowerCase().includes(wanted)),
    );
    return [...starts, ...holds].slice(0, SLASH_SHOWN_MAX);
}

/** `claude-opus-5-5` of `anthropic/claude-opus-5-5`: the model as the box shows it. */
export function modelLabel(model: string | undefined): string {
    if (model === undefined || model === "" || model === "default") {
        return "model";
    }
    return model.slice(model.lastIndexOf("/") + 1);
}

/** The thinking levels pi knows, lowest first. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The box's text with dictated words added: one space between, none at the start. */
export function withDictation(text: string, spoken: string): string {
    const words = spoken.trim();
    if (words === "") {
        return text;
    }
    return text === "" || /\s$/.test(text) ? `${text}${words}` : `${text} ${words}`;
}

/**
 * The starts of the messages Spinner itself sends to an agent as a user message: the ones
 * the daemon writes now (`SPINNER_TEXT_STARTS`), and a comment on a preview or a file. pi
 * records them as the user's; the chat shows them as Spinner's notes, not as the operator's
 * words. The plan and design notices are from before 2026-11-23: Spinner sends none now, and
 * an older transcript still holds them.
 */
const SPINNER_STARTS = [
    ...SPINNER_TEXT_STARTS,
    "Note from Spinner",
    "Implement the plan \"",
    "The design is approved:",
    "The design doc changed",
    "A preview comment",
    "Preview comment",
    "Doc comment",
];

/**
 * Messages of Spinner from before 2026-12-01 that did not name it: a wake, a restarted model
 * call, a resumed spend pause, another agent's changed notes. The chat showed them as the
 * operator's words. The daemon now starts each with `Spinner:`; older transcripts hold these.
 */
const SPINNER_OLD_FORMS = [
    /^Wake w\d+: /u,
    /^The model call stalled and was restarted;/u,
    /^The session was paused at its spending limit and has been resumed;/u,
    /^agents\/\S+\/NOTES\.md changed\./u,
];

/**
 * The first line of an inbox message as the daemon delivers it to an agent:
 * `Message from bot (inbox/154824-bot-lead.md): the subject`.
 */
const INBOX_MESSAGE = /^Message from (\S+) \(inbox\/[^)]*\): ?(.*)$/;

/** The name an inbox message carries when the operator wrote it. */
const OPERATOR_SENDER = "operator";

/** The sender `noticeOf` names for a message Spinner itself wrote. */
export const SPINNER_SENDER = "Spinner";

/**
 * Who wrote a user message that is not the operator's, and its one line for the chat:
 * Spinner (a mission change, the autopilot), or another agent through the inbox. Null for
 * the operator's own words, an inbox message from the operator included. pi records all of
 * them as the user's; shown as the operator's bubbles, a worker's reports to the lead filled
 * the operator's chat with text that was not theirs and not for them (s039).
 *
 * The daemon may join the notices that waited for the agent's next prompt and the message
 * that then came, with `PENDING_PROMPT_SEPARATOR`. When that message is itself Spinner's or
 * an agent's (the autopilot waking an idle lead), it is the one named here: it started the
 * turn, and the notices before it only rode along.
 */
export function noticeOf(text: string): { from: string; line: string } | null {
    const first = partNotice(text);
    if (first === null) {
        return null;
    }
    const at = text.indexOf(PENDING_PROMPT_SEPARATOR);
    const last = at < 0 ? null : partNotice(text.slice(at + PENDING_PROMPT_SEPARATOR.length));
    return last ?? first;
}

/** `noticeOf` for one part of a message: the notices before the separator, or what follows. */
function partNotice(text: string): { from: string; line: string } | null {
    const start = text.trimStart();
    const first = start.split("\n")[0] ?? "";
    const inbox = INBOX_MESSAGE.exec(first);
    if (inbox !== null) {
        const from = inbox[1] ?? "";
        return from === OPERATOR_SENDER ? null : { from, line: inbox[2] ?? "" };
    }
    const spinners = SPINNER_STARTS.some((prefix) => start.startsWith(prefix))
        || SPINNER_OLD_FORMS.some((form) => form.test(start));
    if (spinners) {
        // The chat names the sender itself: `Spinner autopilot: …` reads `autopilot: …`.
        return { from: SPINNER_SENDER, line: first.replace(/^Spinner:?\s+/, "") };
    }
    return null;
}

/** True for a user message that Spinner or another agent wrote, not the operator. */
export function isSpinnerNotice(text: string): boolean {
    return noticeOf(text) !== null;
}

/**
 * A user message as its parts: the notices queued for the agent's next prompt (Spinner's, or
 * another agent's inbox message), and the operator's own words after
 * `PENDING_PROMPT_SEPARATOR`. The daemon joins them into one
 * prompt when a notice could not be steered in while the agent ran; shown whole, the message
 * read as one notice and the operator's words were lost (s039). A message that starts with
 * a notice and has no separator is one notice; so is one whose part after the separator is
 * Spinner's or an agent's too. One that starts with the operator's words is theirs, whole.
 */
export function splitPendingNotices(
    text: string,
): { notice: string | null; operator: string | null } {
    if (!isSpinnerNotice(text)) {
        return { notice: null, operator: text };
    }
    const at = text.indexOf(PENDING_PROMPT_SEPARATOR);
    if (at < 0) {
        return { notice: text, operator: null };
    }
    const rest = text.slice(at + PENDING_PROMPT_SEPARATOR.length);
    // What follows the queued notices is not always the operator's: the autopilot, or an
    // agent's message, can be the prompt they were joined to. Then none of it is his.
    if (rest.trim() === "" || partNotice(rest) !== null) {
        return { notice: text, operator: null };
    }
    return { notice: text.slice(0, at), operator: rest };
}

/** A message the operator sent that the transcript has not shown yet. */
export interface SentMessage {
    text: string;
    /** When the box sent it, in ms. */
    ts: number;
    images?: number;
    /** True when the agent was in a turn as the box sent it. */
    steer?: boolean;
    /** The daemon's answer to the request (`AgentCommandResponse`); absent until it came. */
    disposition?: string;
}

/**
 * Where a sent message stands while the transcript lacks it, from what the daemon answered;
 * null when there is nothing to say. `sent`: the request of a message into a running turn
 * has not answered. `delivered`: pi answered `queued`, so it keeps the message until the
 * running tool calls end. `held`: the daemon keeps it while pi compacts the context. A
 * message that started a turn (`started`) says nothing: the working line under it does.
 */
export function sentState(message: SentMessage): SentState | null {
    if (message.disposition === undefined) {
        return message.steer === true ? "sent" : null;
    }
    if (message.disposition === "queued") {
        return "delivered";
    }
    return message.disposition === "held" ? "held" : null;
}

/** A sent message as the entry the box draws until the transcript holds it. */
export function echoEntry(message: SentMessage): Extract<Entry, { kind: "user" }> {
    const entry: Extract<Entry, { kind: "user" }> = {
        kind: "user", text: message.text, ts: message.ts,
    };
    if (message.images !== undefined) {
        entry.images = message.images;
    }
    const state = sentState(message);
    if (state !== null) {
        entry.sent = state;
    }
    return entry;
}

/** What he can do about a message that waits on a tool call that does not end. */
export const STOP_ADVICE = "Stop ends the turn and keeps your messages.";

/**
 * The line under his message while the transcript lacks it. `doing` is the running tool call
 * in `toolWords` and `ranMs` how long it has run by the transcript; null when it has no
 * time. A call that has run for long (`STEP_LONG_MS`) will not end soon, so the line says
 * what ends the wait: pi takes the waiting messages in when the stopped call returns.
 */
export function sentLine(state: SentState, doing: string, ranMs: number | null): string {
    if (state === "sent") {
        return "sent";
    }
    if (state === "held") {
        return "held while the context is compacted · sent when that ends";
    }
    if (doing === "") {
        return `delivered · read after this step: ${THINKING}`;
    }
    const ran = ranMs === null ? "" : ` · running ${ageText(ranMs)}`;
    const line = `delivered · read after this step: ${cutLine(doing)}${ran}`;
    return ranMs !== null && ranMs >= STEP_LONG_MS ? `${line}. ${STOP_ADVICE}` : line;
}

/**
 * The sent messages the transcript does not hold yet. The box shows a message the moment
 * it is sent: pi records a prompt only after its start hooks ran, and a steer only when the
 * running tool call ends, seconds later (s039: 1 to 13 s). A sent message is confirmed by a
 * user entry at or after its time whose operator text starts with it (the daemon may put
 * queued notices before it, and pi may add an image hint after it).
 */
export function unconfirmedSent(
    sent: readonly SentMessage[],
    entries: readonly Entry[],
): SentMessage[] {
    const users = entries.filter((entry) => entry.kind === "user");
    return sent.filter((message) => {
        const wanted = message.text.trim();
        return !users.some((entry) => {
            const recorded = (entry.ts ?? 0) >= message.ts - SENT_CLOCK_SLACK_MS;
            const text = (splitPendingNotices(entry.text).operator ?? "").trim();
            return recorded && text.startsWith(wanted);
        });
    });
}

/** pi stamps the message on its own clock; this much earlier than the box still counts. */
const SENT_CLOCK_SLACK_MS = 5_000;

/** A sent message the transcript still lacks after this long is dropped from the box. */
export const SENT_SHOWN_MS_MAX = 10 * 60_000;

/** After this long without an event from its pi, the chat says a working agent is quiet. */
export const QUIET_HINT_MS = 3 * 60_000;

/** A model wait this long is `waiting on the model` and takes the warn tone. */
export const CARD_ACTIVITY_MS = QUIET_HINT_MS;

/** Past this, a tool line takes the warn tone. */
export const CARD_WARN_MS = 15 * 60_000;

/** Elapsed time is shown only after a minute in the same step. */
export const ACTIVITY_AGE_SHOW_MS = 60_000;

/** The card's activity line is one line. The tooltip keeps the rest. */
export const ACTIVITY_LINE_MAX = 72;

/**
 * How long a turn has shown no sign of life: the time since the agent's last event, which
 * the daemon stamps (a long answer streams events the whole time). 0 without that time, or
 * when the clocks disagree.
 */
export function quietMs(now: number, active: string | null): number {
    const time = active === null ? Number.NaN : Date.parse(active);
    return Number.isNaN(time) ? 0 : Math.max(0, now - time);
}

/** `12 min`, `2 h 14 min`: a quiet time in the status line. */
export function quietText(ms: number): string {
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 60) {
        return `${minutes} min`;
    }
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * A tool call in the words every line uses for it: the fold's row, the working line, the
 * agent's row and the session row. `bash pnpm test`, `read src/app.ts`; the name alone
 * when it acts on nothing, or when the daemon's summary is the name.
 */
export function toolWords(name: string, subject: string): string {
    return subject === name ? name : `${name} ${subject}`.trim();
}

type RunningCall = Extract<Entry, { kind: "tool" }>;

/**
 * The tool call that runs now, or null: of the calls the agent's newest message asked for,
 * the first that has not ended. The daemon's activity names the same one, so the chat and
 * the rows say one call when a message asked for several.
 */
export function runningCall(entries: readonly Entry[]): RunningCall | null {
    const asked = entries.findLastIndex((entry) => entry.kind === "assistant");
    const call = entries
        .slice(asked + 1)
        .find((entry) => entry.kind === "tool" && entry.state === "running");
    return call?.kind === "tool" ? call : null;
}

/** The tool call that still runs, in `toolWords`: `bash node play.mjs`; "" without. */
export function runningTool(entries: readonly Entry[]): string {
    const call = runningCall(entries);
    return call === null ? "" : toolWords(call.name, toolSummary(call));
}

/**
 * The status line of a turn that has been quiet for long. `quiet` is the time since the
 * agent's last event as the daemon knows it, which any event moves; `ran` is how long the
 * running tool call has run (`stepBegan`). The line says the longer one: the agent wrote
 * nothing while its call ran.
 */
export function quietLine(who: string, quiet: number, ran: number | null, what: string): string {
    const since = ageText(Math.max(quiet, ran ?? 0));
    return `${who} has written nothing for ${since} (${what}). Stop to end the turn.`;
}

/** How long `since` has stood, or 0 when the clocks disagree. */
export function activityAge(now: number, since: string): number {
    const time = Date.parse(since);
    return Number.isNaN(time) ? 0 : Math.max(0, now - time);
}

/**
 * When the running tool call started, in ms: the daemon's `step_since`, which no later
 * event moves, else the time the transcript has for it (a daemon from before the field).
 * The working line's `this step`, the quiet hint, the line under a waiting message and the
 * rows all say this one figure. The activity's `since` is not it: every event of the
 * agent's pi moves that one, also the operator's own message when it is queued for the
 * turn, which is how a command of 21 hours read `11 min` (2026-12-06).
 */
export function stepBegan(
    activity: AgentActivity | undefined,
    transcript: number | null,
): number | null {
    const stated = activity?.kind === "tool" ? Date.parse(activity.step_since ?? "") : Number.NaN;
    return Number.isNaN(stated) ? transcript : stated;
}

/**
 * How long the running tool call has done nothing, once that is long enough to tell the
 * operator (`STEP_IDLE_NOTICE_MS`); null before, and for a call that works, sleeps on
 * purpose, or that the daemon could not look at.
 */
export function idleStepMs(activity: AgentActivity | undefined, now: number): number | null {
    const step = activity?.kind === "tool" ? activity.step : undefined;
    if (step?.kind !== "idle") {
        return null;
    }
    const idle = activityAge(now, step.since);
    return idle >= STEP_IDLE_NOTICE_MS ? idle : null;
}

function callWords(activity: AgentActivity): string {
    const words = toolWords(activity.tool ?? "", activity.summary ?? "");
    return words === "" ? "a tool" : words;
}

/**
 * The chat's status line for a step that does nothing, in place of the quiet hint. Spinner
 * says it and stops nothing: a wait on purpose and a hang look the same from outside, so
 * he decides (2026-12-06, to tell-only and no automatic stop: "1.yes 2. yes. 3. yes.").
 */
export function idleStepLine(activity: AgentActivity, idleMs: number): string {
    const what = cutLine(callWords(activity));
    const idle = ageText(idleMs);
    return `This step has produced nothing and used no CPU for ${idle} (${what}). ${STOP_ADVICE}`;
}

/** `14:20`: a time of day on the operator's clock. */
function clockText(at: number): string {
    const time = new Date(at);
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

/**
 * `sleeping until 14:20 (sleep 7200)` for a call whose only work is a plain `sleep`, else
 * null. It is a wait on purpose, so no line says it as a warning.
 */
export function sleepingSentence(activity: AgentActivity | undefined): string | null {
    const step = activity?.kind === "tool" ? activity.step : undefined;
    const until = step?.kind === "sleeping" ? Date.parse(step.until) : Number.NaN;
    if (activity === undefined || Number.isNaN(until)) {
        return null;
    }
    return `sleeping until ${clockText(until)} (${activity.summary ?? activity.tool ?? "sleep"})`;
}

/** The reason's characters at most, for an error that is none of the known ones. */
export const REFUSAL_REASON_MAX = 120;

/**
 * Why a model call failed, in plain words, from pi's text for it: one of three reasons that
 * pass by themselves, else the start of the text. pi's text begins with the provider's
 * status code; the code stays in a line's title and is not said.
 */
export function refusalReason(error: string): string {
    if (/^\s*429\b|rate.?limit|too many requests/i.test(error)) {
        return "rate limited by the provider";
    }
    if (/^\s*5\d\d\b|overloaded/i.test(error)) {
        return "the provider is overloaded";
    }
    if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|timed out|connection error/i
        .test(error)) {
        return "no connection to the provider";
    }
    const line = error.replace(/\s+/g, " ").trim();
    if (line === "") {
        return "the provider gave no reason";
    }
    return line.length > REFUSAL_REASON_MAX ? `${line.slice(0, REFUSAL_REASON_MAX)}…` : line;
}

/**
 * The line at the end of a turn that ended on a failed model call: `The model refused 9
 * times in 4 min: rate limited by the provider. Nothing was answered.` The count and the
 * span are the transcript's; one failure has neither.
 */
export function refusedLine(block: RefusedBlock): string {
    const count = block.tries > 1 ? ` ${block.tries} times` : "";
    const span = block.ms === null ? "" : ` in ${ageText(block.ms)}`;
    const reason = refusalReason(block.error);
    // An error's own text may end its sentence already, or be cut.
    const stop = /[.…]$/.test(reason) ? "" : ".";
    return `The model refused${count}${span}: ${reason}${stop} Nothing was answered.`;
}

/** True when the transcript ends on a failed model call: the turn stopped on that error. */
export function endsRefused(entries: readonly Entry[]): boolean {
    const last = entries.findLast((entry) => entry.kind !== "note");
    return last?.kind === "assistant" && last.refused === true;
}

type RetryWait = Extract<ModelError, { state: "retrying" }>;

/** pi's wait before it tries a failed model call again; null when it does not wait. */
function retryWait(activity: AgentActivity | undefined): RetryWait | null {
    const error = activity?.model_error;
    return error?.state === "retrying" ? error : null;
}

/**
 * `rate limited by the provider · try 5 of 8`: a row's words for that wait. A row renews
 * its time once a minute, so it names the try and not the seconds left.
 */
function retryTrySentence(wait: RetryWait): string {
    return `${refusalReason(wait.error)} · try ${wait.attempt} of ${wait.attempts}`;
}

/**
 * `rate limited by the provider · try 5 of 8 in 32 s`: the same wait on the working line,
 * which reads the clock each second; null when pi does not wait. It stands where the line
 * says what the turn does, and goes when the try starts.
 */
export function retryWaitSentence(
    activity: AgentActivity | undefined,
    now: number,
): string | null {
    const wait = retryWait(activity);
    if (wait === null) {
        return null;
    }
    const at = Date.parse(wait.at);
    const left = Number.isNaN(at) ? 0 : Math.max(0, at - now);
    return `${retryTrySentence(wait)} in ${ageText(left)}`;
}

/** `2 h`: for how long Spinner starts a turn again after a model error. */
const RETRY_SPAN = `${MODEL_RETRY_SPAN_MS / 3_600_000} h`;

/** What a session that Spinner stopped trying for needs him for; the notification's words. */
export const REFUSED_FOR_SPAN = `the model has refused for ${RETRY_SPAN}`;

/** True for an agent that Spinner tried for the whole span and then stopped trying. */
export function gaveUp(activity: AgentActivity | undefined): boolean {
    const error = activity?.model_error;
    return error?.state === "ended" && error.why === "gave_up";
}

/**
 * A row's words for an agent whose turn ended on a model error: `the model refused: rate
 * limited by the provider · next try 14:25`, or that Spinner stopped trying. An error that
 * does not pass by itself was never tried again, so the row says the reason alone.
 */
function refusedSentence(error: ModelError | undefined): string {
    if (error === undefined) {
        return "the model refused";
    }
    if (error.state === "ended" && error.why === "gave_up") {
        return `${REFUSED_FOR_SPAN} · stopped trying`;
    }
    const said = `the model refused: ${refusalReason(error.error)}`;
    if (error.state === "scheduled") {
        return `${said} · next try ${clockText(Date.parse(error.at))}`;
    }
    return error.state === "ended" && error.why !== "not_retried"
        ? `${said} · stopped trying`
        : said;
}

/**
 * The status line under the chat of a turn that stopped on a model error: when Spinner
 * tries next, or that it does not and why. `error` is the daemon's fact; without one (an
 * older daemon, a turn he stopped) the transcript alone says that the turn stopped so.
 */
export function refusedStatus(error: ModelError | undefined): string {
    const stopped = "The turn stopped on a model error.";
    if (error?.state === "scheduled") {
        return `${stopped} Spinner tries again at ${clockText(Date.parse(error.at))}.`;
    }
    const why = error?.state === "ended" ? error.why : undefined;
    if (why === "gave_up") {
        return `${stopped} Spinner tried for ${RETRY_SPAN} and has stopped trying.`;
    }
    if (why === "paused") {
        return `${stopped} Spinner has stopped trying: the session is paused at its `
            + "spending limit.";
    }
    if (why === "stopped") {
        return `${stopped} Spinner has stopped trying.`;
    }
    if (why === "not_retried") {
        return `${stopped} This error does not pass by itself, so Spinner does not try again.`;
    }
    return `${stopped} Spinner does not try again.`;
}

export interface ActivityLine {
    text: string;
    /** The sentence before the one-line cut. The card uses it as the tooltip. */
    full: string;
    warn: boolean;
    /** A waiting-on-you form: the Needs you filter counts it. */
    needsYou: boolean;
}

/**
 * What one agent is doing, for the card, the agent head and the dropdown. Elapsed time
 * is added only after a minute in the same step. Never the word idle.
 */
export function agentSentence(
    activity: AgentActivity | undefined,
    rosterDoing: string,
    now: number,
): string {
    if (activity?.kind === "stalled") {
        return "stalled: the model stopped answering";
    }
    if (activity?.kind === "refused") {
        return refusedSentence(activity.model_error);
    }
    const waiting = retryWait(activity);
    if (waiting !== null) {
        return retryTrySentence(waiting);
    }
    const idle = idleStepMs(activity, now);
    if (activity !== undefined && idle !== null) {
        return `step idle ${ageText(idle)}: ${callWords(activity)}`;
    }
    const asleep = sleepingSentence(activity);
    if (asleep !== null) {
        return asleep;
    }
    const wake = activity?.wake_note !== undefined && activity.wake_at !== undefined;
    const in_turn = activity?.kind === "tool" || activity?.kind === "model";
    if (wake && activity?.wake_note !== undefined && activity.wake_at !== undefined && !in_turn) {
        return wakeSentence(activity.wake_note, activity.wake_at, now);
    }
    let step = activity === undefined ? "" : stepSentence(activity, rosterDoing);
    if (step === "") {
        return rosterDoing.trim();
    }
    const quiet = activity !== undefined && activityAge(now, activity.since) >= CARD_ACTIVITY_MS;
    if (quiet && step === THINKING) {
        step = "waiting on the model";
    }
    if (activity === undefined) {
        return step;
    }
    // A tool call's time is its own; `since` is only the agent's last event.
    const began = stepBegan(activity, null);
    const age = began === null ? activityAge(now, activity.since) : Math.max(0, now - began);
    if (age < ACTIVITY_AGE_SHOW_MS) {
        return step;
    }
    return `${step} · ${ageText(age)}`;
}

function stepSentence(activity: AgentActivity, rosterDoing: string): string {
    if (activity.kind === "tool") {
        return callWords(activity);
    }
    const stated = rosterDoing.trim();
    if (stated.length > 0 && stated !== "—") {
        return stated;
    }
    if (activity.kind === "model") {
        return THINKING;
    }
    return "";
}

/**
 * A length of time in the words every line uses: `40 s`, `12 min`, `2 h 14 min`,
 * `21 h 14 min`. The working line, a long step, the line under a waiting message, the quiet
 * hint and the rows say it with this.
 */
export function ageText(ms: number): string {
    if (ms < 60_000) {
        return `${Math.max(1, Math.round(ms / 1000))} s`;
    }
    return quietText(ms);
}

export function wakeSentence(note: string, at: string, now: number): string {
    const parsed = Date.parse(at);
    const minutes = Number.isNaN(parsed) ? 0 : Math.max(0, Math.ceil((parsed - now) / 60_000));
    return `wakes when: ${note} · in ${minutes} min at most`;
}

function cutLine(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > ACTIVITY_LINE_MAX ? `${line.slice(0, ACTIVITY_LINE_MAX - 1)}…` : line;
}

export function lineOf(full: string, warn: boolean, needsYou: boolean): ActivityLine {
    return { text: cutLine(full), full, warn, needsYou };
}

/** The lines of a text as a folded row counts them: 0 for an empty text. */
export function lineCount(text: string): number {
    const whole = text.trim();
    return whole === "" ? 0 : whole.split("\n").length;
}

/**
 * What a folded row says is inside it, at its end: `40 lines` for a tool call's output, a
 * thought or a notice. "" for one line or none: the row shows that much itself.
 */
export function linesNote(text: string): string {
    const lines = lineCount(text);
    return lines < 2 ? "" : `${lines} lines`;
}

/** A notice's one line is cut in its row from about this many characters on. */
export const NOTICE_LINE_CHARS = 60;

/**
 * True when a notice opens: its text holds more than its one line shows. A row that would
 * open to what it already says is plain, with no sign and no pointer.
 */
export function noticeOpens(text: string, line: string): boolean {
    return lineCount(text) > 1 || line.length > NOTICE_LINE_CHARS;
}

/** What a click inside an open level landed on; the part of a DOM element the rule reads. */
export interface FoldClickTarget {
    closest(selector: string): unknown;
}

/** Things inside an open level that take a click for themselves. */
const FOLD_CLICK_OWNERS = "a, button, input, textarea, select, summary, label, [role='button']";

/**
 * True when a click on the body of an open level (a turn's work, a notice, a thought, a tool
 * call) asks to fold it again. The operator, 2026-12-01: "when I click open the working text
 * box, we should be able to click the entire expanded working log to collapse it again: same
 * with any Spinner or bot notifications." A click on a link or a control is that control's
 * click, a click that ends a text selection is a copy in progress, and the second and third
 * click of a double and a triple click (`clicks`, the event's `detail`) select: none folds.
 */
export function foldClickCloses(
    target: FoldClickTarget | null,
    selected: string,
    clicks: number,
): boolean {
    if (clicks > 1 || selected.trim() !== "") {
        return false;
    }
    if (target === null) {
        return true;
    }
    return target.closest(FOLD_CLICK_OWNERS) === null;
}

/**
 * How long a click on a level's body waits before it folds the level, in ms. The first click
 * of a double click is a click like any other, so a fold at once took the word he was about
 * to select away from under the pointer. A page cannot read the system's double-click time,
 * which is about half a second by default; 250 ms is the lead's figure of 2026-12-06, a wait
 * a single click can bear. A second press later than that finds the level folded. The head,
 * the rail and Escape do not wait.
 */
export const FOLD_CLICK_WAIT_MS = 250;

/** The fold that a click on a level's body asked for, while it waits. */
export interface BodyFold {
    /** A click that folds (`foldClickCloses`): the wait starts. */
    click: () => void;
    /** A press of the button, or the level folded or gone another way: the fold is dropped. */
    drop: () => void;
}

/**
 * The body's fold of one level: `fold` runs `FOLD_CLICK_WAIT_MS` after a click, unless a
 * press came first (the second click of a double click, the start of a drag) or text is
 * selected by then (`selected` reads the selection).
 */
export function bodyFold(fold: () => void, selected: () => string): BodyFold {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drop = (): void => clearTimeout(timer);
    return {
        click: () => {
            drop();
            timer = setTimeout(() => {
                if (selected().trim() === "") {
                    fold();
                }
            }, FOLD_CLICK_WAIT_MS);
        },
        drop,
    };
}

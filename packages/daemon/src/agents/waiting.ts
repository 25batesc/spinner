// A lead that ended its turn asking the operator, with nothing else to start the next turn.
// No model call: a tool named `ask_question` or a dialog, or the last paragraph of the
// reply. The session view carries it until the operator sends any message.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WaitingOnOperator } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { read_session } from "../store/session-store.js";

/** Phrases that mean the last paragraph is asking the operator. Lower case. */
export const OPERATOR_ASK_PHRASES = [
    "send me",
    "let me know",
    "tell me",
    "waiting for you",
    "your call",
    "which do you",
    "should i",
    "do you want",
] as const;

/** How long the ask has stood, with him not looking, before one notice. */
export const WAITING_NOTIFY_MS = 2 * 60_000;

export const WAITING_EXCERPT_MAX = 120;

export interface AskFacts {
    /** The lead used `ask_question` or a dialog this turn. */
    asked: boolean;
    /** The last assistant text of the turn. */
    text: string;
}

/** The asking paragraph, or null when the turn does not ask. */
export function asking_excerpt(facts: AskFacts): string | null {
    const paragraph = last_paragraph(facts.text);
    if (paragraph.length === 0 && !facts.asked) {
        return null;
    }
    if (!facts.asked && !paragraph_asks(paragraph)) {
        return null;
    }
    const excerpt = paragraph.length > 0 ? paragraph : "asks you a question";
    return excerpt.length <= WAITING_EXCERPT_MAX
        ? excerpt
        : excerpt.slice(0, WAITING_EXCERPT_MAX);
}

export function paragraph_asks(paragraph: string): boolean {
    const trimmed = paragraph.trim();
    if (trimmed.endsWith("?")) {
        return true;
    }
    const lower = trimmed.toLowerCase();
    return OPERATOR_ASK_PHRASES.some((phrase) => lower.includes(phrase));
}

function last_paragraph(text: string): string {
    const parts = text.split(/\n\s*\n/).map((part) => part.trim());
    const kept = parts.filter((part) => part.length > 0);
    return kept[kept.length - 1] ?? "";
}

export function waiting_path(session_path: string): string {
    return join(session_path, "waiting.json");
}

export function read_waiting(session_path: string): WaitingOnOperator | null {
    const path = waiting_path(session_path);
    if (!existsSync(path)) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return null;
    }
    const row = parsed as {
        since?: unknown;
        agent?: unknown;
        excerpt?: unknown;
    };
    if (typeof row.since !== "string" || typeof row.agent !== "string") {
        return null;
    }
    if (typeof row.excerpt !== "string") {
        return null;
    }
    return { since: row.since, agent: row.agent, excerpt: row.excerpt };
}

export function waiting_notified(session_path: string): boolean {
    const path = waiting_path(session_path);
    if (!existsSync(path)) {
        return false;
    }
    try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as { notified?: unknown };
        return parsed.notified === true;
    } catch {
        return false;
    }
}

export function write_waiting(
    session_path: string,
    waiting: WaitingOnOperator,
    notified: boolean,
): void {
    assert.ok(waiting.excerpt.length > 0, "an ask needs an excerpt");
    const body = { ...waiting, notified };
    writeFileSync(waiting_path(session_path), `${JSON.stringify(body)}\n`);
}

export function clear_waiting(session_path: string): void {
    const path = waiting_path(session_path);
    if (existsSync(path)) {
        rmSync(path);
    }
}

export interface OperatorWaitDeps {
    home: SpinnerHome;
    now: () => Date;
    log: (line: string) => void;
    notify: (title: string, message: string, session: string) => void;
    title: (dir: string) => string;
    /** True when some agent is in a turn or a wake is pending. */
    busy: (dir: string) => boolean;
    on_change?: (dir: string) => void;
    notify_ms?: number;
}

/** Holds the ask and raises one notice after the bound, if it still stands. */
export class OperatorWait {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly now: () => Date;
    private readonly notify_ms: number;

    constructor(private readonly deps: OperatorWaitDeps) {
        this.now = deps.now;
        this.notify_ms = deps.notify_ms ?? WAITING_NOTIFY_MS;
    }

    close(): void {
        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }
        this.timers.clear();
    }

    get(dir: string): WaitingOnOperator | null {
        const summary = this.path_of(dir);
        return summary === null ? null : read_waiting(summary);
    }

    /** A lead turn ended. Sets the ask when nothing else will start a turn. */
    consider(dir: string, agent: string, facts: AskFacts, aborted: boolean): void {
        if (aborted || this.deps.busy(dir)) {
            return;
        }
        const excerpt = asking_excerpt(facts);
        if (excerpt === null) {
            return;
        }
        const path = this.path_of(dir);
        if (path === null) {
            return;
        }
        const waiting = { since: this.now().toISOString(), agent, excerpt };
        write_waiting(path, waiting, false);
        this.arm(dir, path);
        this.deps.on_change?.(dir);
    }

    clear(dir: string): void {
        const path = this.path_of(dir);
        if (path !== null) {
            clear_waiting(path);
        }
        const timer = this.timers.get(dir);
        if (timer !== undefined) {
            clearTimeout(timer);
            this.timers.delete(dir);
        }
        this.deps.on_change?.(dir);
    }

    private arm(dir: string, path: string): void {
        const existing = this.timers.get(dir);
        if (existing !== undefined) {
            clearTimeout(existing);
        }
        const timer = setTimeout(() => {
            this.timers.delete(dir);
            this.raise(dir, path);
        }, this.notify_ms);
        this.timers.set(dir, timer);
    }

    private raise(dir: string, path: string): void {
        const waiting = read_waiting(path);
        if (waiting === null || waiting_notified(path) || this.deps.busy(dir)) {
            return;
        }
        write_waiting(path, waiting, true);
        this.deps.notify(this.deps.title(dir), waiting.excerpt, dir);
    }

    private path_of(dir: string): string | null {
        const read = read_session(this.deps.home, dir);
        return read.ok ? read.summary.path : null;
    }
}

// A session's spending limit (2026-11-30). The operator asked for a max spend per session
// and, at the limit, a pause rather than a warning or a kill. The cost is the ledger's
// number. When it reaches the limit while someone is spending, or when a turn would start
// in a session already over the limit, the session is paused: in-flight turns are
// interrupted, and nothing new is sent to a model until he raises or removes the limit.
import assert from "node:assert/strict";
import type {
    Session,
    SessionSummary,
    Settings,
    SpendHeld,
    SpendPause,
} from "@spinner/protocol";
import { SPEND_HELD_MAX, SPEND_WARN_RATIO, SPINNER_TEXT_PREFIX } from "@spinner/protocol";
import { request_subagent_stops, subagents_running } from "../agents/subagents.js";
import type { AgentManager } from "../agents/manager.js";
import type { SpinnerHome } from "../home.js";
import type { Notifier } from "../pipeline/notify.js";
import { list_sessions, read_session, write_session_field } from "../store/session-store.js";
import type { CostLedger } from "./ledger.js";

/** One USD in millionths, so a comparison does not depend on binary fractions. */
const USD_MICRO = 1_000_000;

/**
 * Said once, at the next prompt, to an agent whose turn the pause interrupted. It is prompt
 * text, so it stays short.
 */
export const SPEND_RESUME_NOTICE =
    `${SPINNER_TEXT_PREFIX}the session was paused at its spending limit and has been ` +
    "resumed; continue where you stopped.";

/** What an operator prompt gets while the session is paused. One sentence, and how to lift it. */
export const SPEND_PAUSE_REFUSAL =
    "This session is paused at its spending limit. Raise or remove the limit " +
    "(POST /sessions/:dir/spend-limit) to lift the pause.";

export interface SpendGateDeps {
    home: SpinnerHome;
    ledger: CostLedger;
    agents: AgentManager;
    notify: Notifier;
    log: (line: string) => void;
    now?: () => Date;
    /** Republish the session after `session.yaml` changed. */
    publish: (dir: string) => void;
    settings: () => Settings;
}

/**
 * The limit rule. Cost checks and turn checks both come here, so the answer is one place.
 * A turn gate on the agent manager calls `hold_prompt` before anything is sent to pi.
 */
export class SpendGate {
    private readonly now: () => Date;
    /** True while `set_limit` folds, so that fold does not pause under the old limit. */
    private applying = false;

    constructor(private readonly deps: SpendGateDeps) {
        this.now = deps.now ?? (() => new Date());
    }

    /** The limit in force, or null when this session has none. */
    limit_of(session: Session): number | null {
        return limit_of(session, this.deps.settings());
    }

    /**
     * A cost the ledger just learned. Pauses only when someone is spending: an idle session
     * that is already over a newly set default is left alone, so saving a default does not
     * banner every old session.
     */
    on_cost(dir: string): void {
        if (this.applying) {
            return;
        }
        const read = read_session(this.deps.home, dir);
        if (!read.ok || read.summary.session.paused !== undefined) {
            return;
        }
        const limit = this.limit_of(read.summary.session);
        if (limit === null) {
            return;
        }
        const cost = this.deps.ledger.session_cost(dir).usd;
        if (reached(cost, limit)) {
            if (this.spending(dir, read.summary.path)) {
                this.pause(read.summary, cost, limit);
            }
            return;
        }
        this.warn(read.summary, cost, limit);
    }

    /**
     * True when a wake must not start a turn. An idle session over the limit becomes paused
     * here, which is the first moment something would spend.
     */
    blocks_wake(dir: string): boolean {
        return this.refusal(dir) !== null;
    }

    /** The operator-facing sentence when a turn must not start, else null. May pause. */
    refusal(dir: string): string | null {
        const read = read_session(this.deps.home, dir);
        if (!read.ok) {
            return null;
        }
        if (read.summary.session.paused?.reason === "spend") {
            return SPEND_PAUSE_REFUSAL;
        }
        const limit = this.limit_of(read.summary.session);
        if (limit === null) {
            return null;
        }
        // The transcripts may have moved since the last timer. Fold first, then decide.
        this.deps.ledger.refold();
        const again = read_session(this.deps.home, dir);
        if (!again.ok) {
            return null;
        }
        if (again.summary.session.paused?.reason === "spend") {
            return SPEND_PAUSE_REFUSAL;
        }
        const cost = this.deps.ledger.session_cost(dir).usd;
        const fresh = this.limit_of(again.summary.session);
        if (fresh === null || !reached(cost, fresh)) {
            return null;
        }
        this.pause(again.summary, cost, fresh);
        return SPEND_PAUSE_REFUSAL;
    }

    /**
     * The manager's turn gate. A sentence means the text was held and must not be sent.
     * Null means the turn may start.
     */
    hold_prompt(dir: string, name: string, text: string): string | null {
        const sentence = this.refusal(dir);
        if (sentence === null) {
            return null;
        }
        this.hold(dir, name, text);
        return sentence;
    }

    /** Keeps `text` until resume. A session that is not paused queues it for the next prompt. */
    hold(dir: string, name: string, text: string): void {
        assert.ok(text.length > 0, "a held message must not be empty");
        const read = read_session(this.deps.home, dir);
        if (!read.ok || read.summary.session.paused === undefined) {
            this.deps.agents.queue_for_next_prompt(dir, name, text);
            return;
        }
        const paused = read.summary.session.paused;
        const held = paused.held ?? [];
        if (held.length >= SPEND_HELD_MAX) {
            held.shift();
            this.deps.log(`spend ${dir}: dropped the oldest held message; ${SPEND_HELD_MAX} wait`);
        }
        held.push({ agent: name, text });
        read.summary.session.paused = { ...paused, held };
        write_session_field(read.summary, "paused");
    }

    /**
     * Sets the session's own limit. A string is the refusal (400). Null removes the limit
     * and lifts a pause. A number at or below the cost is refused, so the next pause point
     * is always above what has already been spent.
     */
    set_limit(dir: string, limit_usd: number | null): SessionSummary | string {
        const read = read_session(this.deps.home, dir);
        if (!read.ok) {
            return `no session ${dir}`;
        }
        this.applying = true;
        try {
            this.deps.ledger.refold();
        } finally {
            this.applying = false;
        }
        const cost = this.deps.ledger.session_cost(dir).usd;
        if (limit_usd !== null && !above(limit_usd, cost)) {
            return `The limit must be above this session's current cost of ${format_usd(cost)}.`;
        }
        const summary = read.summary;
        summary.session.spend_limit_usd = limit_usd === null ? "none" : limit_usd;
        const paused = summary.session.paused;
        if (paused !== undefined) {
            delete summary.session.paused;
        }
        write_session_field(summary, "spend_limit_usd");
        if (paused !== undefined) {
            write_session_field(summary, "paused");
            this.release(dir, paused);
        }
        this.deps.publish(dir);
        return summary;
    }

    /**
     * Rechecks every live session against the limit now in force. Saving settings does
     * not change a transcript, so the ledger does not call `on_cost` by itself.
     */
    review(): void {
        for (const summary of list_sessions(this.deps.home).sessions) {
            this.on_cost(summary.dir);
        }
    }

    /** True while an agent is in a turn or a subagent run is still spending. */
    should_refresh(): boolean {
        if (this.deps.agents.any_busy()) {
            return true;
        }
        return list_sessions(this.deps.home).sessions.some((summary) =>
            subagents_running(summary.path),
        );
    }

    private spending(dir: string, path: string): boolean {
        return this.deps.agents.busy_in(dir).length > 0 || subagents_running(path);
    }

    private warn(summary: SessionSummary, cost: number, limit: number): void {
        if (!at_warn(cost, limit)) {
            return;
        }
        if (same_usd(summary.session.spend_warned_limit_usd, limit)) {
            return;
        }
        summary.session.spend_warned_limit_usd = limit;
        write_session_field(summary, "spend_warned_limit_usd");
        const body = `80 % of its spending limit: ${format_usd(cost)} of ${format_usd(limit)}`;
        void this.deps.notify(summary.session.title, body, summary.dir);
        this.deps.publish(summary.dir);
    }

    private pause(summary: SessionSummary, cost: number, limit: number): void {
        if (summary.session.paused !== undefined) {
            return;
        }
        const names = this.deps.agents.busy_in(summary.dir);
        const paused: SpendPause = {
            reason: "spend",
            at: this.now().toISOString(),
            cost_usd: cost,
            limit_usd: limit,
            ...(names.length === 0 ? {} : { interrupted: names }),
        };
        summary.session.paused = paused;
        write_session_field(summary, "paused");
        // The file is the record before the interrupts, so a crash still comes back paused.
        const stopped = request_subagent_stops(summary.path, this.now());
        this.deps.log(
            `spend ${summary.dir}: paused at ${format_usd(cost)} of ${format_usd(limit)}` +
                `; interrupted ${names.join(", ") || "nobody"}` +
                `; stop requests for ${stopped.length} subagent run(s)`,
        );
        void this.interrupt(summary.dir, names);
        const body = `Paused at its spending limit: ${format_usd(cost)} of ${format_usd(limit)}`;
        void this.deps.notify(summary.session.title, body, summary.dir);
        this.deps.publish(summary.dir);
    }

    private async interrupt(dir: string, names: readonly string[]): Promise<void> {
        for (const name of names) {
            const handle = this.deps.agents.get(dir, name);
            if (handle === null) {
                continue;
            }
            try {
                await handle.abort();
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                this.deps.log(`spend ${dir}: interrupt of ${name} failed: ${reason}`);
            }
        }
    }

    /** Queues the resume notice and the held messages. Does not prompt anyone. */
    private release(dir: string, paused: SpendPause): void {
        for (const name of paused.interrupted ?? []) {
            this.deps.agents.queue_for_next_prompt(dir, name, SPEND_RESUME_NOTICE);
        }
        for (const item of paused.held ?? []) {
            this.deps.agents.queue_for_next_prompt(dir, item.agent, item.text);
        }
    }
}

/** The limit in force: the session's own value wins, including `none`. */
export function limit_of(session: Session, settings: Settings): number | null {
    const own = session.spend_limit_usd;
    if (own === "none") {
        return null;
    }
    if (typeof own === "number") {
        return own > 0 ? own : null;
    }
    const fallback = settings.sessions?.spend_limit_usd;
    if (fallback === undefined || fallback <= 0) {
        return null;
    }
    return fallback;
}

export function parse_spend_limit(input: unknown): { limit_usd: number | null } | string {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return "body must be an object";
    }
    const value = (input as Record<string, unknown>)["limit_usd"];
    if (value === null) {
        return { limit_usd: null };
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        return "`limit_usd` must be a positive number, or null to remove the limit";
    }
    return { limit_usd: value };
}

export function reached(cost: number, limit: number): boolean {
    return micro(cost) >= micro(limit);
}

export function above(limit: number, cost: number): boolean {
    return micro(limit) > micro(cost);
}

function at_warn(cost: number, limit: number): boolean {
    return micro(cost) >= micro(limit * SPEND_WARN_RATIO);
}

function same_usd(left: number | undefined, right: number): boolean {
    return left !== undefined && micro(left) === micro(right);
}

function micro(usd: number): number {
    assert.ok(Number.isFinite(usd), "a USD amount must be finite");
    return Math.round(usd * USD_MICRO);
}

export function format_usd(usd: number): string {
    return `$${usd.toFixed(2)}`;
}

/** The step the UI offers: the larger of 25% of the limit and 5 USD, to a whole dollar. */
export function raise_to(limit: number): number {
    assert.ok(limit > 0, "a raise needs a positive limit");
    const step = Math.max(limit * 0.25, 5);
    return Math.round(limit + step);
}

export function held_texts(paused: SpendPause | undefined): SpendHeld[] {
    return paused?.held ?? [];
}

// Delivers what agents write to each other (docs/SESSION_PROTOCOL.md, "Messages" and
// "Change propagation"). An `inbox/` file for a running agent becomes a steer; for an idle
// agent it starts a turn, so a worker's hand-off reaches the lead when it is written and not
// when the operator next types (s039: up to 13 hours later); for a stopped agent it waits
// for its next prompt in the manager; for `operator` it becomes a Log line and an
// `inbox.message` event. A change to `MISSION.md` that touches Goal, Done when, Plan,
// Contracts or (in an old file) Open questions becomes one debounced notice per other
// agent, at most one per 30 s, that carries the new lines. A change that touches only the
// Roster and the Log is not told: those lines do not change what another agent should do.
// A Plan, Contract, Goal, Done when or Open questions change steers a busy agent. Every
// delivery publishes `message.delivered`.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SPINNER_TEXT_PREFIX } from "@spinner/protocol";
import type { DeliveryKind, MissionSection, SessionSummary } from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";
import type { SpinnerHome } from "../home.js";
import { mission_view } from "../pipeline/mission-sections.js";
import { read_session } from "../store/session-store.js";
import type { MissionWriter } from "../store/mission-writer.js";
import { diff_mission, is_urgent, render_notice } from "../watch/mission-diff.js";
import {
    ensure_cursor,
    is_delivered,
    mark_delivered,
    undelivered_files,
} from "./delivery-disk.js";
import { parse_inbox_file } from "./inbox.js";
import type { AgentManager } from "./manager.js";

/** The protocol's bound: one change steer per agent per 30 s. */
export const STEER_INTERVAL_MS = 30_000;

/** A write through the mission route within this window is the author of the file change. */
const ATTRIBUTION_WINDOW_MS = 2_000;

/**
 * Upper bound on the turns inbox messages start in one idle agent per window. Two agents
 * that answer each other would otherwise wake each other without end, each turn a model
 * call. Past the bound a message waits for the agent's next prompt, as before.
 */
export const INBOX_WAKES_MAX = 6;
export const INBOX_WAKE_WINDOW_MS = 10 * 60_000;

/** Upper bound on change lines waiting in one agent's debounce. */
const NOTICES_MAX = 200;

/**
 * Sections that do not change what another agent should do. A notice is sent only when
 * some other section changed with them; a Roster row or a Log line alone is silent.
 */
const QUIET_SECTIONS: readonly MissionSection[] = ["roster", "log"];

/** Upper bound on retry timers, one per agent that is past the wake bound. */
const DELIVERY_TIMERS_MAX = 200;

export interface DelivererOptions {
    now?: () => Date;
    log?: (line: string) => void;
    /** Tests shorten the 10-minute wake window. */
    wake_window_ms?: number;
}

interface Debounce {
    last_sent_at: number;
    lines: string[];
    /** True when one of the waiting lines may interrupt a busy agent. */
    urgent: boolean;
    timer: ReturnType<typeof setTimeout> | null;
}

export class Deliverer {
    private readonly snapshots = new Map<string, string>();
    private readonly debounces = new Map<string, Debounce>();
    /** `<dir>/<file>` already delivered this process: the route and the watcher both see it. */
    private readonly delivered = new Set<string>();
    /** A delivery in progress, so the watcher does not send the same file twice. */
    private readonly inflight = new Set<string>();
    /** Per `<dir>/<agent>`: when inbox messages started a turn, within the window. */
    private readonly wakes = new Map<string, number[]>();
    /** When the wake bound will next allow a held message, per `<dir>/<agent>`. */
    private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly now: () => Date;
    private readonly log: (line: string) => void;
    private readonly wake_window_ms: number;

    constructor(
        private readonly home: SpinnerHome,
        private readonly agents: AgentManager,
        private readonly writer: MissionWriter,
        private readonly bus: EventBus,
        options: DelivererOptions = {},
    ) {
        this.now = options.now ?? (() => new Date());
        this.log = options.log ?? (() => undefined);
        this.wake_window_ms = options.wake_window_ms ?? INBOX_WAKE_WINDOW_MS;
        assert.ok(this.wake_window_ms > 0, "the wake window must be positive");
    }

    /** Remembers the current MISSION.md of every session, so the first change has a baseline. */
    prime(dirs: readonly string[]): void {
        for (const dir of dirs) {
            const file = join(this.home.sessions, dir, "MISSION.md");
            if (existsSync(file)) {
                this.snapshots.set(dir, readFileSync(file, "utf8"));
            }
        }
    }

    /**
     * On adopt: write a cursor for sessions that have none (old notes stay delivered), then
     * deliver every newer unmarked inbox file. Call after agents are hosted.
     */
    async adopt(dirs: readonly string[]): Promise<void> {
        for (const dir of dirs) {
            const summary = this.summary(dir);
            if (summary === null) {
                continue;
            }
            if (ensure_cursor(summary.path, this.now())) {
                this.log(
                    `inbox ${dir}: no delivery record; notes older than ` +
                        `${this.now().toISOString()} are treated as delivered`,
                );
            }
            await this.catch_up(dir);
        }
    }

    /** Delivers unmarked inbox files of `dir`, oldest first. A missing cursor is written first. */
    async catch_up(dir: string): Promise<void> {
        const summary = this.summary(dir);
        if (summary === null) {
            return;
        }
        if (ensure_cursor(summary.path, this.now())) {
            this.log(
                `inbox ${dir}: no delivery record; notes older than ` +
                    `${this.now().toISOString()} are treated as delivered`,
            );
        }
        for (const file of undelivered_files(summary.path)) {
            // The watcher already saw a held file. Forget that so the retry can send it.
            this.delivered.delete(`${dir}/${file}`);
            await this.deliver_inbox(dir, file);
        }
    }

    /** Delivers `inbox/<file>` of session `dir` once. Files that are not messages are skipped. */
    async deliver_inbox(dir: string, file: string): Promise<void> {
        if (file.startsWith(".")) {
            return;
        }
        const key = `${dir}/${file}`;
        if (this.delivered.has(key) || this.inflight.has(key)) {
            return;
        }
        this.delivered.add(key);
        this.inflight.add(key);
        try {
            await this.deliver_new(dir, file, key);
        } finally {
            this.inflight.delete(key);
        }
    }

    private async deliver_new(dir: string, file: string, key: string): Promise<void> {
        const summary = this.summary(dir);
        if (summary === null) {
            return;
        }
        if (is_delivered(summary.path, file)) {
            this.delivered.add(key);
            return;
        }
        const message = parse_inbox_file(summary.path, file, this.agent_names(summary));
        if (message === null) {
            this.log(`inbox ${dir}/${file}: not a message file, ignored`);
            return;
        }
        const text = rendered_inbox(message);
        if (message.to === "operator") {
            await this.writer.write(dir, {
                section: "log",
                mode: "append",
                text: `→ operator: ${message.subject}`,
                author: message.from,
            });
            const ts = this.now().toISOString();
            const fields = message_fields(message);
            this.bus.publish({ type: "inbox.message", ts, session: dir, ...fields });
            this.published(dir, file, "operator", "log");
            this.remember(summary.path, dir, file);
            return;
        }
        const recipients =
            message.to === "all"
                ? this.agent_names(summary).filter((name) => name !== message.from)
                : [message.to];
        let held = false;
        for (const agent of recipients) {
            const how = await this.send_message(dir, agent, text);
            this.published(dir, file, agent, how);
            if (how === "turn" || how === "steer") {
                this.agents.remove_pending(dir, agent, text);
            } else {
                // Not hosted, or past the wake bound. The file stays unmarked.
                held = true;
                if (how === "prompt" && this.agents.get(dir, agent) !== null) {
                    this.schedule_retry(dir, agent);
                }
            }
        }
        if (!held) {
            this.remember(summary.path, dir, file);
        }
    }

    /**
     * A prompt took these queued texts, so the inbox files they came from are delivered.
     * A later retry must not start a second turn with the same note.
     */
    note_consumed(dir: string, texts: readonly string[]): void {
        const summary = this.summary(dir);
        if (summary === null || texts.length === 0) {
            return;
        }
        for (const file of undelivered_files(summary.path)) {
            const message = parse_inbox_file(summary.path, file, this.agent_names(summary));
            if (message === null) {
                continue;
            }
            const text = rendered_inbox(message);
            if (texts.includes(text)) {
                this.remember(summary.path, dir, file);
            }
        }
    }

    /**
     * An inbox message to one agent. A hosted agent gets it now: into its running turn, or
     * as a turn of its own when it is idle. A stopped agent, an idle one past the wake
     * bound, or a failed delivery keeps it for the next prompt.
     */
    private async send_message(dir: string, agent: string, text: string): Promise<DeliveryKind> {
        const handle = this.agents.get(dir, agent);
        if (handle === null) {
            if (!this.agents.pending_for(dir, agent).includes(text)) {
                this.agents.queue_for_next_prompt(dir, agent, text);
            }
            return "prompt";
        }
        const busy = this.agents.is_busy(dir, agent);
        if (!busy && !this.may_wake(dir, agent)) {
            const minutes = this.wake_window_ms / 60_000;
            this.log(
                `inbox ${dir}: ${agent} was woken ${INBOX_WAKES_MAX} times in ${minutes} min; ` +
                    "this message waits for its next prompt",
            );
            this.agents.queue_for_next_prompt(dir, agent, text);
            return "prompt";
        }
        try {
            await handle.notify(text);
            return busy ? "steer" : "turn";
        } catch (error) {
            this.log(`message to ${agent} failed, queued for its next prompt: ${String(error)}`);
            this.agents.queue_for_next_prompt(dir, agent, text);
            return "prompt";
        }
    }

    private remember(session_path: string, dir: string, file: string): void {
        this.delivered.add(`${dir}/${file}`);
        if (ensure_cursor(session_path, this.now())) {
            this.log(
                `inbox ${dir}: no delivery record; notes older than ` +
                    `${this.now().toISOString()} are treated as delivered`,
            );
        }
        mark_delivered(session_path, file);
    }

    /** Retries held messages when the wake window allows, not only at the next prompt. */
    private schedule_retry(dir: string, agent: string): void {
        const key = `${dir}/${agent}`;
        if (this.retries.has(key)) {
            return;
        }
        assert.ok(this.retries.size < DELIVERY_TIMERS_MAX, "too many delivery retries");
        const wait = Math.max(1, this.next_allowed_ms(dir, agent));
        const timer = setTimeout(() => {
            this.retries.delete(key);
            void this.catch_up(dir);
        }, wait);
        this.retries.set(key, timer);
    }

    /** Milliseconds until the oldest counted wake leaves the window. 0 when a wake is allowed. */
    private next_allowed_ms(dir: string, agent: string): number {
        const now = this.now().getTime();
        const recent = (this.wakes.get(`${dir}/${agent}`) ?? []).filter(
            (time) => now - time < this.wake_window_ms,
        );
        if (recent.length < INBOX_WAKES_MAX) {
            return 0;
        }
        const oldest = recent[0] ?? now;
        return oldest + this.wake_window_ms - now + 1;
    }

    /** True, and counted, when an inbox message may start a turn in the idle `agent` now. */
    private may_wake(dir: string, agent: string): boolean {
        const key = `${dir}/${agent}`;
        const now = this.now().getTime();
        const recent = (this.wakes.get(key) ?? []).filter(
            (time) => now - time < this.wake_window_ms,
        );
        assert.ok(recent.length <= INBOX_WAKES_MAX, "the wake bound was passed");
        if (recent.length === INBOX_WAKES_MAX) {
            this.wakes.set(key, recent);
            return false;
        }
        this.wakes.set(key, [...recent, now]);
        return true;
    }

    /**
     * `MISSION.md` of `dir` changed on disk: one notice to every agent but the author. The
     * first sight of a file (a new session, or a session that predates the daemon's start)
     * is a baseline, not a change.
     */
    on_mission_change(dir: string): void {
        const summary = this.summary(dir);
        if (summary === null) {
            return;
        }
        const file = join(summary.path, "MISSION.md");
        if (!existsSync(file)) {
            return;
        }
        const after = readFileSync(file, "utf8");
        const before = this.snapshots.get(dir);
        this.snapshots.set(dir, after);
        if (before === undefined) {
            return;
        }
        const changes = diff_mission(before, after);
        if (changes.length === 0) {
            return;
        }
        const last = this.writer.last_write(dir);
        const known =
            last !== null && this.now().getTime() - last.at <= ATTRIBUTION_WINDOW_MS ? last : null;
        const author = known?.author ?? "unknown";
        if (known === null) {
            // A hand edit: the event tells the UI what changed, as the route does for a tool write.
            this.bus.publish({
                type: "mission.changed",
                ts: this.now().toISOString(),
                session: dir,
                author,
                sections: changes.map((change) => change.section),
                view: mission_view(after),
            });
        }
        if (changes.every((change) => QUIET_SECTIONS.includes(change.section))) {
            return;
        }
        const text = render_notice(author, changes, known !== null);
        const urgent = is_urgent(changes);
        for (const agent of this.agent_names(summary)) {
            if (agent !== author) {
                this.notice(dir, agent, text, urgent);
            }
        }
    }

    /** `agents/<agent>/NOTES.md` changed: the other agents hear that the row's long form moved. */
    on_notes_change(dir: string, agent: string): void {
        const summary = this.summary(dir);
        if (summary === null) {
            return;
        }
        // `render_notes` rewrites NOTES.md only when a Roster row is written, and stamps
        // `last_notes_write` in the same turn. A Log write does not touch the file. The
        // stamp hides that rewrite; what remains is a hand edit, which is not in the mission
        // notice.
        const by_daemon = this.writer.last_notes_write(dir, agent);
        if (by_daemon !== null && this.now().getTime() - by_daemon <= ATTRIBUTION_WINDOW_MS) {
            return;
        }
        for (const other of this.agent_names(summary)) {
            if (other !== agent) {
                this.notice(dir, other, notes_notice(agent), false);
            }
        }
    }

    /** Sends what waits in every debounce and stops the timers, for daemon shutdown. */
    close(): void {
        for (const timer of this.retries.values()) {
            clearTimeout(timer);
        }
        this.retries.clear();
        for (const [key, state] of this.debounces) {
            if (state.timer !== null) {
                clearTimeout(state.timer);
                state.timer = null;
            }
            state.lines = [];
            this.debounces.delete(key);
        }
    }

    /** Queues a change notice for the agent and sends when the 30 s window allows. */
    private notice(dir: string, agent: string, text: string, urgent: boolean): void {
        const key = `${dir}/${agent}`;
        const state = this.debounces.get(key) ?? {
            last_sent_at: 0,
            lines: [],
            urgent: false,
            timer: null,
        };
        this.debounces.set(key, state);
        assert.ok(state.lines.length < NOTICES_MAX, `${NOTICES_MAX} notices wait for ${agent}`);
        if (!state.lines.includes(text)) {
            state.lines.push(text);
        }
        state.urgent = state.urgent || urgent;
        if (state.timer !== null) {
            return;
        }
        const wait = state.last_sent_at + STEER_INTERVAL_MS - this.now().getTime();
        if (wait <= 0) {
            void this.flush(dir, agent, state);
            return;
        }
        state.timer = setTimeout(() => {
            state.timer = null;
            void this.flush(dir, agent, state);
        }, wait);
    }

    private async flush(dir: string, agent: string, state: Debounce): Promise<void> {
        if (state.lines.length === 0) {
            return;
        }
        const text = state.lines.join("\n\n");
        const urgent = state.urgent;
        state.lines = [];
        state.urgent = false;
        state.last_sent_at = this.now().getTime();
        const how = await this.send(dir, agent, text, urgent);
        this.published(dir, null, agent, how);
    }

    /**
     * A steer to a busy agent when the text is urgent; otherwise the text waits for the
     * agent's next prompt.
     */
    private async send(
        dir: string,
        agent: string,
        text: string,
        urgent: boolean,
    ): Promise<DeliveryKind> {
        const handle = this.agents.get(dir, agent);
        if (urgent && handle !== null && this.agents.is_busy(dir, agent)) {
            try {
                await handle.steer(text);
                return "steer";
            } catch (error) {
                this.log(`steer to ${agent} failed, queued for its next prompt: ${String(error)}`);
            }
        }
        this.agents.queue_for_next_prompt(dir, agent, text);
        return "prompt";
    }

    private published(dir: string, file: string | null, agent: string, how: DeliveryKind): void {
        this.bus.publish({
            type: "message.delivered",
            ts: this.now().toISOString(),
            session: dir,
            file,
            agent,
            how,
        });
    }

    private summary(dir: string): SessionSummary | null {
        const read = read_session(this.home, dir);
        return read.ok ? read.summary : null;
    }

    /** The agents `session.yaml` lists plus the ones running, sorted. */
    private agent_names(summary: SessionSummary): string[] {
        const names = new Set(Object.keys(summary.session.agents ?? {}));
        for (const name of this.agents.running(summary.dir)) {
            names.add(name);
        }
        return [...names].sort();
    }
}

function message_fields(message: { file: string; from: string; to: string; subject: string }) {
    return { file: message.file, from: message.from, to: message.to, subject: message.subject };
}

function rendered_inbox(message: {
    file: string;
    from: string;
    subject: string;
    body: string;
}): string {
    return [
        `Message from ${message.from} (inbox/${message.file}): ${message.subject}`,
        "",
        message.body,
    ].join("\n");
}

/** What the other agents are told when an agent's notes change. It names Spinner. */
export function notes_notice(agent: string): string {
    return `${SPINNER_TEXT_PREFIX}agents/${agent}/NOTES.md changed.`;
}

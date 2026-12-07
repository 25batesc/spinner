// The approvals a plugin asks of the operator (docs/PLUGINS.md, "An approval"). The base
// owns them, so every plugin's approval looks the same and takes its answer the same way.
// One JSON document, `<home>/approvals.json`, written through a temporary file and a
// rename, holds the waiting approvals and the last answered ones: a waiting approval is
// there after a daemon restart. An approval takes one answer, once: `approved` or `refused`
// from a route, or `expired` from the timer. The answer is handed to the plugin that asked;
// until that call ended, the record says `delivered: false`, and the next start hands it
// over again. The plugin that asked can take a waiting approval back (`withdrawn`): that is
// the plugin's own act, so nothing is handed over, and no answer is taken after it.
//
// What this is not: a proof that a person answered. The routes are behind the daemon's
// gate like every route, and a process of the same user passes the gate (SECURITY.md).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
    APPROVALS_WAITING_MAX,
    APPROVAL_REASON_CHARS_MAX,
    APPROVAL_WITHDRAWN_SHOWN_S,
    approval_request_problem,
    type ApprovalView,
    type PluginApprovalRequest,
} from "@spinner/protocol";
import type { EventBus } from "../event-bus.js";
import type { SpinnerHome } from "../home.js";

const FILE = "approvals.json";
const FILE_MODE = 0o600;
/** The version of the document. A higher one was written by a later Spinner. */
const VERSION = 1;
/** Answered approvals kept for the record; older ones leave first. */
const ANSWERED_KEPT_MAX = 100;
/** How often the timer looks for an approval that expired, in milliseconds. */
const SWEEP_MS = 1_000;

/** An approval as the file holds it. */
interface Stored extends ApprovalView {
    /** False from the answer until the plugin's hook ended. Absent while waiting. */
    delivered?: boolean;
}

interface Document {
    version: number;
    /** The number of the next id. */
    next: number;
    approvals: Stored[];
}

/** Why an answer was not taken, with the HTTP status that says so. */
export class ApprovalRefusal extends Error {
    constructor(readonly status: 400 | 404 | 409, message: string) {
        super(message);
    }
}

export interface ApprovalStoreDeps {
    home: SpinnerHome;
    bus: EventBus;
    log: (line: string) => void;
    now?: () => Date;
    /**
     * Hands an answered approval to the plugin that asked. False: the plugin is off or
     * absent, and the store asks again later. A throw is logged and counts as handed over,
     * so a plugin that fails on an answer is not called with it for ever.
     */
    deliver: (approval: ApprovalView) => Promise<boolean>;
    /** Called for the session of an approval that changed, so its view carries the change. */
    refresh: (session: string) => void;
}

/** The approval without the store's own mark of the hand-over. */
function view_of(stored: Stored): ApprovalView {
    const view: Stored = { ...stored };
    delete view.delivered;
    return view;
}

export class ApprovalStore {
    private readonly path: string;
    private readonly now: () => Date;
    private document: Document;
    /** Why the file cannot be written; null when it can. */
    private refusal: string | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    /** True while a round of handing answers over runs: one round at a time. */
    private delivering = false;

    constructor(private readonly deps: ApprovalStoreDeps) {
        this.path = join(deps.home.root, FILE);
        this.now = deps.now ?? (() => new Date());
        this.document = this.read();
    }

    /** The file's document. One that does not parse is moved aside and read as empty. */
    private read(): Document {
        const empty: Document = { version: VERSION, next: 1, approvals: [] };
        if (!existsSync(this.path)) {
            return empty;
        }
        try {
            // SAFETY: this class is the file's only writer; the shape is checked below.
            const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<Document>;
            if (typeof parsed.version === "number" && parsed.version > VERSION) {
                this.refusal = `The approvals were written by a later Spinner (version ` +
                    `${parsed.version}; this one knows ${VERSION}). Update Spinner.`;
                return empty;
            }
            if (typeof parsed.next === "number" && Array.isArray(parsed.approvals)) {
                return { version: VERSION, next: parsed.next, approvals: parsed.approvals };
            }
            throw new Error("it is not an approvals document");
        } catch (error) {
            const aside = `${this.path}.bad-${Date.now()}`;
            renameSync(this.path, aside);
            const why = error instanceof Error ? error.message : String(error);
            this.deps.log(`approvals: the file did not load (${why}); it is kept as ${aside}`);
            return empty;
        }
    }

    private write(): void {
        if (this.refusal !== null) {
            throw new Error(this.refusal);
        }
        // A crash between write and rename leaves a temp file, not half a document.
        const temp = `${this.path}.${randomBytes(4).toString("hex")}`;
        writeFileSync(temp, `${JSON.stringify(this.document, null, 4)}\n`, { mode: FILE_MODE });
        chmodSync(temp, FILE_MODE);
        renameSync(temp, this.path);
    }

    /** Starts the timer that expires approvals and hands over what a crash left. */
    start(): void {
        assert.ok(this.timer === null, "the approvals timer runs already");
        this.timer = setInterval(() => this.sweep(), SWEEP_MS);
        this.timer.unref();
        this.sweep();
    }

    stop(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** The waiting approvals, then the answered ones kept, each oldest first. */
    list(): ApprovalView[] {
        const all = this.document.approvals.map(view_of);
        return [
            ...all.filter((approval) => approval.state === "waiting"),
            ...all.filter((approval) => approval.state !== "waiting"),
        ];
    }

    /**
     * The approvals an agent of `session` asked for that the session's chat shows: the
     * ones that wait, and one a plugin withdrew in the last `APPROVAL_WITHDRAWN_SHOWN_S`
     * seconds, so that its place can say why it left.
     */
    shown_of(session: string): ApprovalView[] {
        const recent = this.now().getTime() - APPROVAL_WITHDRAWN_SHOWN_S * 1_000;
        return this.document.approvals
            .filter((approval) => approval.session === session &&
                (approval.state === "waiting" || (approval.state === "withdrawn" &&
                    Date.parse(approval.answered ?? "") >= recent)))
            .map(view_of);
    }

    get(id: string): ApprovalView | null {
        const found = this.document.approvals.find((approval) => approval.id === id);
        return found === undefined ? null : view_of(found);
    }

    /** Stores a plugin's request. Throws the sentence of a request past a bound. */
    ask(plugin: { id: string; label: string }, request: PluginApprovalRequest): ApprovalView {
        const problem = approval_request_problem(request);
        if (problem !== null) {
            throw new Error(`the approval was not asked: ${problem}`);
        }
        const waiting = this.document.approvals.filter((approval) =>
            approval.state === "waiting" && approval.plugin === plugin.id &&
            approval.project === request.project);
        if (waiting.length >= APPROVALS_WAITING_MAX) {
            throw new Error(`${APPROVALS_WAITING_MAX} approvals of ${plugin.label} wait for ` +
                `${request.project} already; answer one first`);
        }
        const asked = this.now();
        const { expires_in_s, session, phrase, ...shown } = request;
        const approval: Stored = {
            id: `a-${this.document.next}`,
            plugin: plugin.id,
            plugin_label: plugin.label,
            ...shown,
            ...(session === undefined ? {} : { session }),
            ...(phrase === undefined ? {} : { phrase }),
            asked: asked.toISOString(),
            expires: new Date(asked.getTime() + expires_in_s * 1_000).toISOString(),
            state: "waiting",
        };
        this.document.next += 1;
        this.document.approvals.push(approval);
        this.forget_old();
        this.write();
        this.changed(approval);
        return view_of(approval);
    }

    /**
     * The operator's answer. Throws an `ApprovalRefusal` for an unknown approval, for one
     * that has its answer, for one whose time passed, and for a phrase that is not the one
     * asked.
     */
    answer(id: string, answer: "approved" | "refused", phrase: string | undefined): ApprovalView {
        const approval = this.document.approvals.find((entry) => entry.id === id);
        if (approval === undefined) {
            throw new ApprovalRefusal(404, `no approval ${id}`);
        }
        this.expire_due();
        if (approval.state === "withdrawn") {
            throw new ApprovalRefusal(409, `Approval ${id} was withdrawn by ` +
                `${approval.plugin_label} at ${approval.answered ?? ""} ` +
                `(${approval.reason ?? ""}), so it takes no answer and nothing ran.`);
        }
        if (approval.state !== "waiting") {
            const when = approval.answered === undefined ? "" : ` at ${approval.answered}`;
            throw new ApprovalRefusal(409, `Approval ${id} was ${approval.state}${when}. An ` +
                "approval takes one answer.");
        }
        if (answer === "approved" && approval.phrase !== undefined && phrase !== approval.phrase) {
            throw new ApprovalRefusal(400, `Type ${approval.phrase} to approve this.`);
        }
        this.settle(approval, answer, "operator");
        void this.deliver_pending();
        return view_of(approval);
    }

    /**
     * The plugin `plugin` takes back its own approval that waits. Throws the sentence for
     * an unknown approval, a reason past its bound, and an approval that has its answer.
     */
    withdraw(plugin: string, id: string, reason: string): ApprovalView {
        const approval = this.document.approvals.find((entry) =>
            entry.id === id && entry.plugin === plugin);
        if (approval === undefined) {
            throw new Error(`no approval ${id}`);
        }
        if (reason === "" || reason.length > APPROVAL_REASON_CHARS_MAX || reason.includes("\n")) {
            throw new Error(`the reason to withdraw ${id} is not one line of 1 to ` +
                `${APPROVAL_REASON_CHARS_MAX} characters`);
        }
        this.expire_due();
        if (approval.state !== "waiting") {
            throw new Error(`Approval ${id} was ${approval.state} at ` +
                `${approval.answered ?? ""}; it cannot be withdrawn.`);
        }
        approval.state = "withdrawn";
        approval.answered = this.now().toISOString();
        approval.answered_by = "plugin";
        approval.reason = reason;
        // The plugin did this itself: there is no answer to hand over.
        approval.delivered = true;
        this.write();
        this.deps.log(`approvals: ${approval.id} (${approval.plugin}, ${approval.project}) ` +
            `withdrawn by the plugin: ${reason}`);
        this.changed(approval);
        return view_of(approval);
    }

    /**
     * A project was renamed: its approvals that wait are of `to` from now, because the
     * bound of `ask` and the project's page read `project` as a key. An answered approval
     * is the record of what was asked and keeps the name it was asked with. A write that
     * fails changes nothing and throws.
     */
    move_project(from: string, to: string): void {
        const waiting = this.document.approvals.filter((approval) =>
            approval.state === "waiting" && approval.project === from);
        if (waiting.length === 0) {
            return;
        }
        for (const approval of waiting) {
            approval.project = to;
        }
        try {
            this.write();
        } catch (error) {
            for (const approval of waiting) {
                approval.project = from;
            }
            throw error;
        }
        for (const approval of waiting) {
            this.changed(approval);
        }
    }

    private settle(
        approval: Stored,
        state: "approved" | "refused" | "expired",
        by: "operator" | "timer",
    ): void {
        approval.state = state;
        approval.answered = this.now().toISOString();
        approval.answered_by = by;
        approval.delivered = false;
        this.write();
        this.deps.log(`approvals: ${approval.id} (${approval.plugin}, ${approval.project}) ` +
            `${state} by the ${by}`);
        this.changed(approval);
    }

    private changed(approval: Stored): void {
        const session = approval.session ?? null;
        this.deps.bus.publish({
            type: "approval.changed", ts: this.now().toISOString(), session,
            data: view_of(approval),
        });
        if (session !== null) {
            this.deps.refresh(session);
        }
    }

    /** Marks every waiting approval whose time passed as expired. */
    private expire_due(): void {
        const now = this.now().getTime();
        for (const approval of this.document.approvals) {
            if (approval.state === "waiting" && Date.parse(approval.expires) <= now) {
                this.settle(approval, "expired", "timer");
            }
        }
    }

    private sweep(): void {
        try {
            this.expire_due();
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            this.deps.log(`approvals: ${why}`);
        }
        void this.deliver_pending();
    }

    /** Hands every answer that was not handed over to its plugin, oldest first. */
    private async deliver_pending(): Promise<void> {
        if (this.delivering) {
            return;
        }
        this.delivering = true;
        try {
            const pending = this.document.approvals.filter((approval) =>
                approval.state !== "waiting" && approval.delivered === false);
            for (const approval of pending) {
                let taken = true;
                try {
                    taken = await this.deps.deliver(view_of(approval));
                } catch (error) {
                    const why = error instanceof Error ? error.message : String(error);
                    this.deps.log(`approvals: ${approval.id}: the ${approval.plugin} plugin ` +
                        `failed on the answer: ${why}`);
                }
                if (taken) {
                    approval.delivered = true;
                    this.write();
                }
            }
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            this.deps.log(`approvals: ${why}`);
        } finally {
            this.delivering = false;
        }
    }

    /** Drops the oldest answered approvals past `ANSWERED_KEPT_MAX`. */
    private forget_old(): void {
        const answered = this.document.approvals.filter((approval) =>
            approval.state !== "waiting" && approval.delivered !== false);
        const drop = new Set(answered.slice(0, Math.max(0, answered.length - ANSWERED_KEPT_MAX))
            .map((approval) => approval.id));
        if (drop.size > 0) {
            this.document.approvals =
                this.document.approvals.filter((approval) => !drop.has(approval.id));
        }
    }
}

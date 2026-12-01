// The changes of a session, as the UI shows them (docs/designs/talk-change-ship.md, 2.9): the
// rows of the PR view, their facts and actions, the PR chip of the context bar, and the `+n`
// of the session card. The daemon sends `SessionView.changes`; a daemon from before step 2
// sends none, and the session then shows no PR view. Pure functions; the components draw them.
import type {
    ChangeGroup,
    ChangeHold,
    ChangePr,
    ChangeView,
    LinearLinked,
    LinearTicket,
    SessionLinear,
    SessionView,
} from "@spinner/protocol";

import { foundTie, namedLinked, type TicketFace } from "./session-tickets.ts";
import { agoText } from "./state.ts";

/** A change whose work is over: every pull request merged or closed. */
export function isFinished(change: ChangeView): boolean {
    return change.state === "merged" || change.state === "closed";
}

export interface ChangeCards {
    /** The changes in progress, the current one first, then the newest first. */
    open: ChangeView[];
    /** The merged and closed ones, newest first. */
    finished: ChangeView[];
}

/**
 * The cards of the rail. An `empty` change is shown only when it is the current one: a
 * record with no commit and no pull request says nothing.
 */
export function changeCards(view: SessionView): ChangeCards {
    const changes = [...(view.changes ?? [])].reverse();
    const open = changes.filter(
        (change) => !isFinished(change) && (change.current || change.state !== "empty"),
    );
    open.sort((a, b) => Number(b.current) - Number(a.current));
    return { open, finished: changes.filter(isFinished) };
}

/** The changes in progress that are not the current one: the `+n` of the session card. */
export function otherOpenChanges(view: SessionView): number {
    return changeCards(view).open.filter((change) => !change.current).length;
}

/**
 * What a change that is not checked out needs from the operator, with its title, or null.
 * The current change's line is `SessionView.board`'s; this one stands in when it has none.
 */
export function otherChangeNeeds(view: SessionView): string | null {
    for (const change of view.changes ?? []) {
        if (!change.current && !isFinished(change) && change.needs_human !== null) {
            return `${change.needs_human} · ${change.title}`;
        }
    }
    return null;
}

/** `+84 −31`; empty when the daemon sent no size. */
export function diffText(pr: ChangePr): string {
    return pr.diff === undefined ? "" : `+${pr.diff.additions} −${pr.diff.deletions}`;
}

/** The tones of the PR view and the chip, as the `.pill-*` classes colour them. */
export type Tone = "ok" | "warn" | "fail" | "done" | "plain";

/** One labelled fact of a pull request's block. */
export interface PrFact {
    label: string;
    text: string;
    tone: Tone;
    /** The tooltip: the full head SHA. */
    title?: string;
}

function isOpenPr(pr: ChangePr): boolean {
    return pr.state === "open" || pr.state === "draft";
}

function ciFact(pr: ChangePr): PrFact | null {
    if (pr.checks === undefined || !isOpenPr(pr)) {
        return null;
    }
    if (pr.checks === "green") {
        return { label: "CI", text: "green", tone: "ok" };
    }
    if (pr.checks === "pending") {
        return { label: "CI", text: "pending", tone: "warn" };
    }
    const failing = (pr.checks_failing ?? []).join(", ");
    const text = failing === "" ? "red" : `red: ${failing}`;
    return { label: "CI", text, tone: "fail" };
}

/** `needs peer + owner · sam approved`, green once every required role approved. */
function approvalFact(pr: ChangePr): PrFact | null {
    if (pr.approvals === undefined || !isOpenPr(pr)) {
        return null;
    }
    const { required, peer, owner } = pr.approvals;
    const who = [...peer, ...(owner ? ["owner"] : [])];
    const done = required.every((role) => (role === "owner" ? owner : peer.length > 0));
    const needs = required.length === 0 ? "none required" : `needs ${required.join(" + ")}`;
    const by = who.length === 0 ? "no approval yet" : `${who.join(", ")} approved`;
    const text = `${needs} · ${by}`;
    return { label: "approval", text, tone: done ? "ok" : "warn" };
}

const REVIEW_TEXT = { changes_requested: "changes requested", approved: "approved" };
const REVIEW_TONE: Record<keyof typeof REVIEW_TEXT, Tone> = {
    changes_requested: "fail", approved: "ok",
};

/**
 * `1 bot · 2 people open · 3 resolved · 1 flagged`. A pull request nobody commented on has
 * no such fact: the operator's word of 2026-11-30 is that `threads none` told him nothing.
 */
function threadsFact(pr: ChangePr): PrFact | null {
    if (pr.threads === undefined) {
        return null;
    }
    const { bots_open, humans_open, resolved, flagged = 0 } = pr.threads;
    if (bots_open + humans_open + resolved + flagged === 0) {
        return null;
    }
    const parts = [
        bots_open > 0 ? `${bots_open} bot` : "",
        humans_open > 0 ? `${humans_open} ${humans_open === 1 ? "person" : "people"}` : "",
    ].filter((part) => part !== "");
    const open = parts.length === 0 ? "none open" : `${parts.join(" · ")} open`;
    const rest = [
        resolved > 0 ? `${resolved} resolved` : "",
        flagged > 0 ? `${flagged} flagged` : "",
    ].filter((part) => part !== "");
    const text = [open, ...rest].join(" · ");
    const tone = flagged > 0 ? "fail" : parts.length > 0 && isOpenPr(pr) ? "warn" : "plain";
    return { label: "review comments", text, tone };
}

function queueFact(pr: ChangePr): PrFact | null {
    if (pr.queue === undefined || pr.queue === "none" || !isOpenPr(pr)) {
        return null;
    }
    if (pr.queue === "popped") {
        const text = pr.queue_reason == null ? "popped" : `popped: ${pr.queue_reason}`;
        return { label: "merge queue", text, tone: "fail" };
    }
    return { label: "merge queue", text: pr.queue, tone: "warn" };
}

const PR_STATE_TONE: Record<ChangePr["state"], Tone> = {
    open: "plain", draft: "plain", merged: "done", closed: "plain",
};

/**
 * The facts of a pull request's block in the PR view, in reading order: its state, CI, the
 * approval, the review decision, the threads, the merge queue, the size, the head and the
 * last activity. A fact the daemon did not send (a round's bare record) is left out, and so
 * are the gates of a pull request that is no longer open.
 */
export function prFacts(pr: ChangePr, now: Date): PrFact[] {
    const facts: (PrFact | null)[] = [
        { label: "state", text: pr.state, tone: PR_STATE_TONE[pr.state] },
        ciFact(pr),
        approvalFact(pr),
        pr.approval_check === undefined || pr.approval_check === "pending" || !isOpenPr(pr)
            ? null
            : {
                  label: "approval check",
                  text: pr.approval_check,
                  tone: pr.approval_check === "pass" ? "ok" : "fail",
              },
        pr.review === undefined || pr.review === "none" || !isOpenPr(pr)
            ? null
            : { label: "reviewers", text: REVIEW_TEXT[pr.review], tone: REVIEW_TONE[pr.review] },
        threadsFact(pr),
        queueFact(pr),
        pr.diff === undefined
            ? null
            : {
                  label: "size",
                  text: `${diffText(pr)} in ${pr.diff.files} file${pr.diff.files === 1 ? "" : "s"}`,
                  tone: "plain",
              },
        pr.head === undefined
            ? null
            : { label: "head", text: pr.head.slice(0, 7), tone: "plain", title: pr.head },
        updatedFact(pr, now),
    ];
    return facts.filter((fact) => fact !== null);
}

function updatedFact(pr: ChangePr, now: Date): PrFact | null {
    const ago = agoText(pr.last_activity, now);
    return ago === null ? null : { label: "updated", text: ago, tone: "plain" };
}

/** The actions of a change's block, in the order they show. */
export type PrActionName = "test" | "create" | "post" | "approve" | "merge";

/** An action that applies to the change; `reason` says why it is disabled right now. */
export interface PrAction {
    name: PrActionName;
    reason: string | null;
}

export const SWITCH_FIRST = "Switch to this change first.";
export const BUSY = "A job is running on this session.";

/**
 * The actions of a change's block in the PR view: those that can apply to it, each with the
 * reason it cannot run right now, or null. `create PR`, `review` and `fix` act on the current
 * change only, because their routes take no `?change=`. `merge` (land) is not an exclusive
 * job, so a running job does not hold it.
 */
export function prActions(change: ChangeView, hasStack: boolean, busy: boolean): PrAction[] {
    const open = change.prs.filter(isOpenPr);
    const job = busy ? BUSY : null;
    const current = change.current ? job : SWITCH_FIRST;
    const actions: PrAction[] = [];
    if (hasStack && !isFinished(change) && change.state !== "empty") {
        actions.push({ name: "test", reason: job });
    }
    if (change.state === "building") {
        actions.push({ name: "create", reason: current });
    }
    if (open.length === 0) {
        return actions;
    }
    actions.push(
        { name: "post", reason: job },
        { name: "approve", reason: job ?? approveReason(change) },
        {
            name: "merge",
            reason: change.state === "in merge queue" ? "It is in the merge queue." : null,
        },
    );
    return actions;
}

/**
 * Why this pull request cannot be approved, or null. The same refusals as the daemon's
 * `approve_blocker`. `you` is the operator's GitHub login, when the caller knows it.
 * An approval already on this head says `You approved this head`.
 */
export function prApproveReason(
    pr: ChangePr,
    approved: boolean,
    you: string | null,
): string | null {
    if (pr.state !== "open") {
        return `PR is ${pr.state}`;
    }
    if (you !== null && pr.author === you) {
        return "you are the author; GitHub does not accept an author's approval";
    }
    if (approved || pr.approvals?.owner === true) {
        return "You approved this head";
    }
    const threads = (pr.threads?.bots_open ?? 0) + (pr.threads?.humans_open ?? 0);
    if (threads > 0) {
        return `${threads} open thread${threads === 1 ? "" : "s"}`;
    }
    if (pr.checks === "red") {
        return "checks are red";
    }
    return null;
}

/**
 * Why `approve` cannot run on the change, or null when one open pull request can. A running
 * job is the caller's concern: this is only the GitHub refusals.
 */
export function approveReason(change: ChangeView, you: string | null = null): string | null {
    const open = change.prs.filter(isOpenPr);
    if (open.length === 0) {
        return null;
    }
    const reasons = open.map((pr) => prApproveReason(pr, change.approved === true, you));
    if (reasons.some((reason) => reason === null)) {
        return null;
    }
    return [...new Set(reasons)].join("; ");
}

/** An open pull request's tone: red on a failed gate, amber while one waits. */
function openTone(pr: ChangePr): Tone {
    if (pr.checks === "red" || pr.review === "changes_requested" || pr.queue === "popped") {
        return "fail";
    }
    const threads = (pr.threads?.bots_open ?? 0) + (pr.threads?.humans_open ?? 0);
    if (pr.checks === "pending" || threads > 0) {
        return "warn";
    }
    return pr.state === "draft" ? "plain" : "ok";
}

/** A pull request's tone: its gates while open, `done` merged, `plain` closed. */
export function prTone(pr: ChangePr): Tone {
    if (pr.state === "merged") {
        return "done";
    }
    return pr.state === "closed" ? "plain" : openTone(pr);
}

const TONE_RANK: Record<Tone, number> = { fail: 4, warn: 3, ok: 2, plain: 1, done: 0 };

/** One row of the chip's popover: a pull request and the change it belongs to. */
export interface ChipRow {
    change: ChangeView;
    pr: ChangePr;
}

/** The chip in the context bar: `#412` for one pull request, the count for several. */
export interface PrChip {
    label: string;
    tone: Tone;
    title: string;
    /** In the order of the PR view: the open changes, the current one first, then finished. */
    rows: ChipRow[];
}

/** The PR chip of the session, or null when it has no pull request. */
export function prChip(view: SessionView): PrChip | null {
    const cards = changeCards(view);
    const rows = [...cards.open, ...cards.finished].flatMap((change) =>
        change.prs.map((pr) => ({ change, pr })),
    );
    const [first] = rows;
    if (first === undefined) {
        return null;
    }
    const open = rows.filter((row) => isOpenPr(row.pr));
    const tone = (open.length === 0 ? rows : open)
        .map((row) => prTone(row.pr))
        .reduce((worst, next) => (TONE_RANK[next] > TONE_RANK[worst] ? next : worst));
    if (rows.length === 1) {
        const name = `${first.pr.repo}#${first.pr.number}`;
        return { label: `#${first.pr.number}`, tone, title: `${name} · ${first.pr.state}`, rows };
    }
    const title = `${rows.length} pull requests, ${open.length} open`;
    return { label: String(rows.length), tone, title, rows };
}

/** `✓`, `…`, `✗`: a popover row's CI mark; empty for a pull request no longer open. */
export function ciMark(pr: ChangePr): string {
    if (pr.checks === undefined || !isOpenPr(pr)) {
        return "";
    }
    return pr.checks === "green" ? "✓" : pr.checks === "pending" ? "…" : "✗";
}

/** True when the session has a stack to run: a project with a spec was attached. */
export function hasStack(view: SessionView): boolean {
    return view.stack.project !== null;
}

/** True when the right pane opens on the rail: nothing to preview, and a change to show. */
export function opensOnChanges(view: SessionView): boolean {
    if (view.stack.state === "up" || view.stack.state === "starting") {
        return false;
    }
    return (view.changes ?? []).some((change) => change.prs.length > 0);
}

function link(pr: ChangePr, path: string): string | undefined {
    return pr.url === null ? undefined : `${pr.url}/${path}`;
}

/**
 * Where a change stands, in the operator's words (his ask of 2026-11-23): `needs you`,
 * `CI failing`, `pending CI`, `draft`, `needs peer review`, `ready to merge`. The daemon's
 * `state` said `PR open` for a draft, for a pull request that waits on him and for one that
 * waits on a reviewer alike. `rank` orders them by who must act: the lower, the sooner.
 */
export interface ChangeStatus {
    text: string;
    tone: Tone;
    /** The detail behind the word: what he must do, which checks fail, why it holds. */
    title?: string;
    rank: number;
}

/** The status of a group on hold: nobody works on it, whatever its pull requests say. */
export function holdStatus(hold: ChangeHold): ChangeStatus {
    return { text: "on hold", tone: "plain", title: `${hold.reason} (${hold.by})`, rank: 9 };
}

export function changeStatus(change: ChangeView): ChangeStatus {
    const open = change.prs.filter(isOpenPr);
    if (isFinished(change)) {
        return { text: change.state, tone: "done", rank: 10 };
    }
    if (change.needs_human !== null) {
        return { text: "needs you", tone: "warn", title: change.needs_human, rank: 0 };
    }
    if (open.some((pr) => pr.checks === "red")) {
        const failing = open.flatMap((pr) => pr.checks_failing ?? []).join(", ");
        const title = failing === "" ? {} : { title: failing };
        return { text: "CI failing", tone: "fail", ...title, rank: 1 };
    }
    if (change.state === "answering review") {
        return { text: "answering review", tone: "warn", rank: 2 };
    }
    if (open.some((pr) => pr.checks === "pending")) {
        return { text: "pending CI", tone: "plain", rank: 3 };
    }
    if (open.some((pr) => pr.state === "draft")) {
        return { text: "draft", tone: "plain", title: "Not marked ready for review yet", rank: 4 };
    }
    if (change.state === "in merge queue") {
        return { text: "in merge queue", tone: "ok", rank: 7 };
    }
    if (change.state === "ready to merge") {
        return { text: "ready to merge", tone: "ok", rank: 8 };
    }
    // Nobody has decided, and a required approval is still missing.
    if (open.some((pr) => pr.review === "none" && approvalFact(pr)?.tone === "warn")) {
        return { text: "needs peer review", tone: "warn", rank: 5 };
    }
    return { text: change.state, tone: "plain", rank: 6 };
}

/**
 * The one status of a group: `on hold` when it holds, else the status of the member that
 * needs action soonest, so a group is ready only when every member is. Null without members.
 */
export function groupStatus(
    group: ChangeGroup | null,
    members: readonly ChangeView[],
): ChangeStatus | null {
    if (group?.hold !== undefined) {
        return holdStatus(group.hold);
    }
    const statuses = members.map(changeStatus);
    if (statuses.length === 0) {
        return null;
    }
    return statuses.reduce((first, next) => (next.rank < first.rank ? next : first));
}

/** One quiet fact of a row's second line, in the order the row draws them. */
export type PrLineKind =
    | "ci"
    | "repo"
    | "approval"
    | "comments"
    | "size"
    | "ticket"
    | "current"
    | "posted";

export interface PrLineItem {
    kind: PrLineKind;
    text: string;
    tone: Tone;
    href?: string;
    title?: string;
}

/** A fact of the opened detail. */
export interface DetailFact extends PrFact {
    href?: string;
}

/** One pull request of the PR view, or a change that has none yet. */
export interface PrTableRow {
    key: string;
    change: ChangeView;
    pr: ChangePr | null;
    status: ChangeStatus;
    /** `web #412`, or `no PR`. */
    name: string;
    /** The pull request's title, else the change's. */
    title: string;
    /** `17 min ago`, or null when the daemon sent no time. */
    age: string | null;
    /** Line 2, in reading order. CI is first when the pull request has checks. */
    line: PrLineItem[];
    /** Why it needs him; null unless the status is `needs you`. */
    needsYou: string | null;
    /** `merged` or `closed` once the change is finished; the quiet line's mark. */
    ended: "merged" | "closed" | null;
    detail: DetailFact[];
    /** The pull request's Linear ticket, or null before one. */
    ticket: LinearTicket | null;
    /** A linked ticket named by this row's title or branch, besides its own. */
    named: LinearLinked | null;
}

function withHref(href: string | undefined): { href: string } | Record<string, never> {
    return href === undefined ? {} : { href };
}

/** `✓ CI green`, `✗ CI failing: lint, test`, `… CI running`; absent without checks. */
function ciLine(pr: ChangePr): PrLineItem | null {
    if (pr.checks === undefined || !isOpenPr(pr)) {
        return null;
    }
    const href = link(pr, "checks");
    if (pr.checks === "green") {
        return { kind: "ci", text: "✓ CI green", tone: "ok", ...withHref(href) };
    }
    if (pr.checks === "pending") {
        return { kind: "ci", text: "… CI running", tone: "warn", ...withHref(href) };
    }
    const failing = (pr.checks_failing ?? []).join(", ");
    const text = failing === "" ? "✗ CI failing" : `✗ CI failing: ${failing}`;
    const title = failing === "" ? {} : { title: failing };
    return { kind: "ci", text, tone: "fail", ...withHref(href), ...title };
}

/**
 * The approval in words, never the bare word "review": `needs a reviewer`, `approved by
 * sam`, `changes requested`. Absent when there is nothing to say.
 */
function approvalLine(pr: ChangePr): PrLineItem | null {
    if (!isOpenPr(pr) || (pr.review === undefined && pr.approvals === undefined)) {
        return null;
    }
    if (pr.review === "changes_requested") {
        return { kind: "approval", text: "changes requested", tone: "fail" };
    }
    const peer = pr.approvals?.peer ?? [];
    const owner = pr.approvals?.owner === true;
    const who = [...peer, ...(owner ? ["owner"] : [])];
    if (pr.review === "approved" || who.length > 0) {
        const text = who.length === 0 ? "approved" : `approved by ${who.join(", ")}`;
        return { kind: "approval", text, tone: "ok" };
    }
    const required = pr.approvals?.required ?? [];
    const missing = required.some((role) => (role === "owner" ? !owner : peer.length === 0));
    if (!missing) {
        return null;
    }
    return { kind: "approval", text: "needs a reviewer", tone: "plain" };
}

/** `2 open comments`, linking to the files; absent when none are open. */
function commentsLine(pr: ChangePr): PrLineItem | null {
    if (!isOpenPr(pr) || pr.threads === undefined) {
        return null;
    }
    const open = pr.threads.bots_open + pr.threads.humans_open;
    if (open === 0) {
        return null;
    }
    const text = open === 1 ? "1 open comment" : `${open} open comments`;
    return { kind: "comments", text, tone: "plain", ...withHref(link(pr, "files")) };
}

function lineOf(pr: ChangePr, ticket: LinearTicket | null, change: ChangeView): PrLineItem[] {
    const items: (PrLineItem | null)[] = [
        ciLine(pr),
        {
            kind: "repo",
            text: `${pr.repo} #${pr.number}`,
            tone: "plain",
            ...withHref(pr.url ?? undefined),
        },
        approvalLine(pr),
        commentsLine(pr),
        pr.diff === undefined
            ? null
            : { kind: "size", text: diffText(pr), tone: "plain" },
    ];
    const line = items.filter((item) => item !== null);
    if (ticket !== null) {
        line.push({
            kind: "ticket", text: ticket.identifier, tone: "plain", href: ticket.url,
            title: ticket.state,
        });
    }
    if (change.current) {
        line.push({ kind: "current", text: "current", tone: "plain" });
    }
    if (change.posted != null) {
        line.push({ kind: "posted", text: "Slack", tone: "plain", href: change.posted });
    }
    return line;
}

/**
 * The third line. The status rule's title is the `needs_human` text; an empty one still
 * says that the rule saw the change marked as waiting on him.
 */
export function needsYouText(change: ChangeView): string | null {
    const status = changeStatus(change);
    if (status.text !== "needs you") {
        return null;
    }
    const seen = status.title?.trim() ?? "";
    return seen === "" ? "Needs you: waiting on you" : `Needs you: ${seen}`;
}

/**
 * The one action that answers a `needs you` line, when the PR view can run it. The daemon's
 * text starts with the verb (`land`, `verify locally`, `post`); anything else has no button.
 */
export function answeringAction(
    change: ChangeView,
    hasStack: boolean,
    busy: boolean,
): PrAction | null {
    const raw = change.needs_human?.trim() ?? "";
    const verbs: { verb: RegExp; name: PrActionName }[] = [
        { verb: /^(?:land|merge)\b/i, name: "merge" },
        { verb: /^approve\b/i, name: "approve" },
        { verb: /^post\b/i, name: "post" },
        { verb: /^(?:verify|test)\b/i, name: "test" },
    ];
    const name = verbs.find((entry) => entry.verb.test(raw))?.name;
    if (name === undefined) {
        return null;
    }
    return prActions(change, hasStack, busy).find((action) => action.name === name) ?? null;
}

function activityMs(change: ChangeView, pr: ChangePr | null): number {
    const stamp = pr?.last_activity ?? change.ended ?? change.started ?? undefined;
    if (stamp === undefined) {
        return 0;
    }
    const ms = Date.parse(stamp);
    return Number.isFinite(ms) ? ms : 0;
}

/** Needs-you first, then the latest activity. Equal activity keeps the earlier row. */
function compareOpen(a: PrTableRow, b: PrTableRow): number {
    const rank = a.status.rank - b.status.rank;
    if (rank !== 0) {
        return rank;
    }
    return activityMs(b.change, b.pr) - activityMs(a.change, a.pr);
}

function compareActivity(a: PrTableRow, b: PrTableRow): number {
    return activityMs(b.change, b.pr) - activityMs(a.change, a.pr);
}

/** How many finished rows show before `show all`. */
export const FINISHED_PREVIEW = 10;

/** The finished rows, newest first: the first ten, and the rest for `show all`. */
export function finishedCut(rows: readonly PrTableRow[]): {
    preview: PrTableRow[];
    rest: number;
    all: PrTableRow[];
} {
    const all = [...rows].sort(compareActivity);
    return {
        preview: all.slice(0, FINISHED_PREVIEW),
        rest: Math.max(0, all.length - FINISHED_PREVIEW),
        all,
    };
}

/** Counts of the open changes by status, in rank order, the zeroes left out. */
export interface StatusCount {
    text: string;
    tone: Tone;
    count: number;
}

export function prSummary(rows: readonly PrTableRow[]): StatusCount[] {
    const byChange = new Map<string, ChangeStatus>();
    for (const row of rows) {
        if (!byChange.has(row.change.id)) {
            byChange.set(row.change.id, row.status);
        }
    }
    const counts = new Map<string, StatusCount & { rank: number }>();
    for (const status of byChange.values()) {
        const found = counts.get(status.text);
        if (found === undefined) {
            counts.set(status.text, {
                text: status.text, tone: status.tone, count: 1, rank: status.rank,
            });
        } else {
            found.count += 1;
        }
    }
    return [...counts.values()]
        .sort((a, b) => a.rank - b.rank)
        .map(({ text, tone, count }) => ({ text, tone, count }));
}

function endedOf(change: ChangeView, pr: ChangePr | null): "merged" | "closed" | null {
    if (!isFinished(change)) {
        return null;
    }
    if (pr?.state === "closed" || change.state === "closed") {
        return "closed";
    }
    return "merged";
}

function prRow(
    change: ChangeView,
    pr: ChangePr | null,
    now: Date,
    linear: SessionLinear | undefined,
): PrTableRow {
    const status = changeStatus(change);
    const detail: DetailFact[] = [];
    if (pr !== null) {
        for (const fact of prFacts(pr, now)) {
            const sha = fact.label === "head" ? pr.head : undefined;
            const href = sha === undefined ? undefined : link(pr, `commits/${sha}`);
            detail.push(href === undefined ? fact : { ...fact, href });
        }
        if (pr.author !== undefined) {
            detail.push({ label: "author", text: pr.author, tone: "plain" });
        }
    }
    detail.push(
        { label: "change", text: change.state, tone: status.tone },
        { label: "branch", text: change.branch, tone: "plain" },
    );
    if (change.on !== null) {
        detail.push({ label: "on", text: change.on, tone: "plain" });
    }
    const ticket = linear?.prs[pr?.url ?? ""] ?? null;
    const named = namedLinked(
        linear, pr?.title ?? change.title, change.branch, ticket?.identifier ?? null,
    );
    const stamp = pr?.last_activity ?? change.ended ?? change.started ?? undefined;
    const line = pr === null
        ? [
            { kind: "repo" as const, text: "no PR", tone: "plain" as const },
            ...(change.current
                ? [{ kind: "current" as const, text: "current", tone: "plain" as const }]
                : []),
            ...(change.posted != null
                ? [{
                    kind: "posted" as const, text: "Slack", tone: "plain" as const,
                    href: change.posted,
                }]
                : []),
        ]
        : lineOf(pr, ticket, change);
    return {
        key: pr === null ? change.id : `${change.id}:${pr.repo}#${pr.number}`,
        change,
        pr,
        status,
        name: pr === null ? "no PR" : `${pr.repo} #${pr.number}`,
        title: pr?.title ?? change.title,
        age: agoText(stamp, now),
        line,
        needsYou: needsYouText(change),
        ended: endedOf(change, pr),
        detail,
        ticket,
        named,
    };
}

/** The rows of one group under its headline; `group` null is the changes in no group. */
export interface PrTableGroup {
    key: string;
    group: ChangeGroup | null;
    status: ChangeStatus | null;
    rows: PrTableRow[];
    /** The group's parent ticket in Linear: it has one once it has two pull requests. */
    ticket: LinearTicket | null;
}

/**
 * The open rows under their groups' headlines. Headlines stay in the order of the first
 * change of each; inside a group, and among the ungrouped, needs-you comes first, then the
 * latest activity. Without any group there is one bucket and no headline. A group whose
 * changes are all finished has no open row and no headline.
 */
export function prTableGroups(view: SessionView, now: Date): PrTableGroup[] {
    const open = changeCards(view).open;
    const groups = view.groups ?? [];
    const linear = view.summary.session.linear;
    // A change that names a group the session no longer has is in no group.
    const group_of = (change: ChangeView): ChangeGroup | null =>
        groups.find((entry) => entry.id === change.group) ?? null;
    const buckets = new Map<string, PrTableGroup>();
    for (const change of open) {
        const group = group_of(change);
        const key = group?.id ?? "";
        let bucket = buckets.get(key);
        if (bucket === undefined) {
            const members = open.filter((other) => (group_of(other)?.id ?? "") === key);
            const ticket = linear?.parents[key] ?? null;
            bucket = { key, group, status: groupStatus(group, members), rows: [], ticket };
            buckets.set(key, bucket);
        }
        const rows = change.prs.length === 0
            ? [prRow(change, null, now, linear)]
            : change.prs.map((pr) => prRow(change, pr, now, linear));
        bucket.rows.push(...rows);
    }
    for (const bucket of buckets.values()) {
        bucket.rows.sort(compareOpen);
    }
    const ordered = [...buckets.values()];
    // The changes in no group read as the rest: after every headline.
    return [
        ...ordered.filter((bucket) => bucket.group !== null),
        ...ordered.filter((bucket) => bucket.group === null),
    ];
}

/**
 * One row per pull request, one for a change without any. Open rows follow the status rank,
 * then the latest activity. Finished rows are newest first; the view folds them.
 */
export function prTableRows(
    view: SessionView,
    now: Date,
): { open: PrTableRow[]; finished: PrTableRow[] } {
    const linear = view.summary.session.linear;
    const rows = (changes: ChangeView[]) => changes.flatMap((change) =>
        change.prs.length === 0
            ? [prRow(change, null, now, linear)]
            : change.prs.map((pr) => prRow(change, pr, now, linear)),
    );
    const cards = changeCards(view);
    return {
        open: rows(cards.open).sort(compareOpen),
        finished: rows(cards.finished).sort(compareActivity),
    };
}

/** One Linear ticket with the pull request it follows, for the Tickets view. */
export interface TicketRow {
    ticket: TicketFace;
    /** `backend #7`, and the pull request's place in plain words; null for a parent or a link. */
    pr: { name: string; url: string; status: ChangeStatus } | null;
    /** `linked` or `found in the title`, for a ticket that is not a pull request's. */
    tie?: string;
}

/** The tickets of one unit of work: a parent when it has one, and its pull requests'. */
export interface TicketUnit {
    key: string;
    dir: string;
    /** The session's title. */
    session: string;
    parent: LinearTicket | null;
    rows: TicketRow[];
    /** True when no pull request of the unit is open any more. */
    done: boolean;
}

/**
 * Every Linear ticket of the ordinary sessions, by unit of work: a group of changes, or a
 * change in no group. The units with an open pull request come first, newest session first;
 * the finished ones follow.
 */
export function ticketUnits(sessions: readonly [string, SessionView][]): {
    open: TicketUnit[];
    done: TicketUnit[];
} {
    const units: TicketUnit[] = [];
    for (const [dir, view] of sessions) {
        const linear = view.summary.session.linear;
        if (linear === undefined) {
            continue;
        }
        const groups = view.groups ?? [];
        const found = new Map<string, TicketUnit>();
        for (const change of view.changes ?? []) {
            const unit = groups.find((group) => group.id === change.group)?.id ?? change.id;
            for (const pr of change.prs) {
                const ticket = linear.prs[pr.url ?? ""];
                if (ticket === undefined || pr.url === null) {
                    continue;
                }
                const entry = found.get(unit) ?? {
                    key: `${dir}#${unit}`, dir, session: view.summary.session.title,
                    parent: linear.parents[unit] ?? null, rows: [], done: true,
                };
                const open = pr.state === "open" || pr.state === "draft";
                const status: ChangeStatus = open
                    ? changeStatus(change)
                    : { text: pr.state, tone: "done", rank: 10 };
                entry.rows.push({
                    ticket,
                    pr: { name: `${pr.repo} #${pr.number}`, url: pr.url, status },
                });
                entry.done = entry.done && !open;
                found.set(unit, entry);
            }
        }
        const linked = linear.linked ?? [];
        if (linked.length > 0) {
            const done = linked.every((ticket) =>
                ticket.state_type === "completed" || ticket.state_type === "canceled",
            );
            found.set(`${dir}#linked`, {
                key: `${dir}#linked`,
                dir,
                session: view.summary.session.title,
                parent: null,
                done,
                rows: linked.map((ticket) => ({
                    ticket,
                    pr: null,
                    tie: foundTie(ticket),
                })),
            });
        }
        units.push(...[...found.values()].reverse());
    }
    return {
        open: units.filter((unit) => !unit.done),
        done: units.filter((unit) => unit.done),
    };
}

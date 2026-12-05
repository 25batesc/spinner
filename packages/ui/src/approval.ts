// What the base draws of an approval a plugin asked (docs/PLUGINS.md, "An approval"): the
// pure part. Every plugin's approval is drawn by the same card, in the manner of the import
// screen: what will change, the exact commands, one primary button that names the act, and
// Refuse. The card is the operator's: no plugin draws one of its own.
import { APPROVAL_WITHDRAWN_SHOWN_S } from "@spinner/protocol";
import type { ApprovalItem, ApprovalView } from "@spinner/protocol";

/** One line of the card's list: the kind as a plain word, and whether it takes something away. */
export interface ApprovalLine {
    kind: ApprovalItem["kind"];
    /** True for a line that replaces or removes: it gets the one mark of the list. */
    warn: boolean;
    text: string;
}

export interface ApprovalCardView {
    lines: ApprovalLine[];
    /** `I read it. Apply`: the primary button names the act. */
    button: string;
    /** The phrase he must type; null when none is asked. */
    phrase: string | null;
    /** False while a phrase is asked and what he typed is not it. */
    ready: boolean;
    /** `expires in 23 min`, or how the approval ended. */
    life: string;
    /** True while it waits: the buttons show. */
    waiting: boolean;
}

/** The time left in the largest unit that says it: days, hours, minutes, then seconds. */
export function timeLeft(expires: string, now: Date): string {
    const seconds = Math.max(0, Math.round((Date.parse(expires) - now.getTime()) / 1000));
    if (seconds >= 2 * 86_400) {
        return `${Math.floor(seconds / 86_400)} days`;
    }
    if (seconds >= 2 * 3600) {
        return `${Math.floor(seconds / 3600)} h`;
    }
    return seconds >= 120 ? `${Math.floor(seconds / 60)} min` : `${seconds} s`;
}

function lifeOf(approval: ApprovalView, now: Date): string {
    if (approval.state === "waiting") {
        return `expires in ${timeLeft(approval.expires, now)}`;
    }
    if (approval.state === "withdrawn") {
        return withdrawnLine(approval);
    }
    const by = approval.answered_by === "timer" ? "" : " by you";
    const at = approval.answered === undefined ? "" : ` at ${approval.answered.slice(11, 16)} UTC`;
    return `${approval.state}${by}${at}`;
}

export function approvalView(approval: ApprovalView, typed: string, now: Date): ApprovalCardView {
    const phrase = approval.phrase ?? null;
    return {
        lines: approval.items.map((item) => (
            { kind: item.kind, warn: item.kind === "replace" || item.kind === "remove",
                text: item.text }
        )),
        button: `I read it. ${approval.act}`,
        phrase,
        ready: phrase === null || typed === phrase,
        life: lifeOf(approval, now),
        waiting: approval.state === "waiting",
    };
}

/** The approvals that wait for `project`, oldest first. */
export function waitingFor(
    approvals: Readonly<Record<string, ApprovalView>>,
    project: string,
): ApprovalView[] {
    return Object.values(approvals)
        .filter((approval) => approval.state === "waiting" && approval.project === project)
        .sort((a, b) => a.asked.localeCompare(b.asked));
}

/** The one line where a withdrawn approval's card was: the plugin's reason, as a sentence. */
export function withdrawnLine(approval: ApprovalView): string {
    const reason = approval.reason ?? "";
    return reason === "" ? "Withdrawn" : `${reason.charAt(0).toUpperCase()}${reason.slice(1)}`;
}

/**
 * The withdrawn approvals of `list` whose line still shows: withdrawn less than
 * `APPROVAL_WITHDRAWN_SHOWN_S` ago, and no approval of the same plugin and project was
 * asked since, which would have taken the place.
 */
export function withdrawnShown(list: readonly ApprovalView[], now: Date): ApprovalView[] {
    const recent = now.getTime() - APPROVAL_WITHDRAWN_SHOWN_S * 1000;
    return list.filter((approval) => {
        const { answered } = approval;
        return approval.state === "withdrawn" && answered !== undefined &&
            Date.parse(answered) >= recent && !list.some((later) =>
                later.plugin === approval.plugin && later.project === approval.project &&
                later.id !== approval.id && later.asked >= answered);
    }).sort((a, b) => a.asked.localeCompare(b.asked));
}

/** The id of the card of an approval in the page, for a link that brings him to it. */
export function approvalAnchor(id: string): string {
    return `approval-${id}`;
}

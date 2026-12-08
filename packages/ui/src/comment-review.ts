// Pure helpers for review drafts in the UI: the remembered composer mode (`send now` vs
// `add to review`), grouping and describing a pending review send, and the status sentence
// shown after the daemon answers. No React, no network.
import {
    COMMENT_SEND_BATCH_MAX,
    sort_draft_comments,
    type Comment,
    type CommentSendDelivery,
} from "@spinner/protocol";

export type CommentSubmitMode = "now" | "review";

/** `localStorage` key holding whether the operator last used `send now` or `add to review`. */
export const COMMENT_MODE_KEY = "spinner.comment.mode.v1";

type StorageRead = Pick<Storage, "getItem">;
type StorageWrite = Pick<Storage, "setItem">;

function defaultStorage(): Storage | undefined {
    return typeof window === "undefined" ? undefined : window.localStorage;
}

/** Reads the last-used comment submit mode; defaults to `now` (`send now`). */
export function readCommentMode(
    storage: StorageRead | undefined = defaultStorage(),
): CommentSubmitMode {
    if (storage === undefined) {
        return "now";
    }
    try {
        return storage.getItem(COMMENT_MODE_KEY) === "review" ? "review" : "now";
    } catch {
        return "now";
    }
}

/** Remembers the last-used comment submit mode so a review of many comments stays on `review`. */
export function writeCommentMode(
    mode: CommentSubmitMode,
    storage: StorageWrite | undefined = defaultStorage(),
): void {
    if (storage === undefined) {
        return;
    }
    try {
        storage.setItem(COMMENT_MODE_KEY, mode);
    } catch {
        // Storage may be unavailable or full; the current box still submits.
    }
}

/** Filters `comments` to stored unsent drafts. */
export function draftComments(comments: readonly Comment[]): Comment[] {
    return comments.filter((comment) => comment.state === "draft");
}

/** Button label: `send 3 comments` on a file, or `send all 5` in the Comments place. */
export function sendDraftsLabel(count: number, scope: "file" | "all"): string {
    if (scope === "all") {
        return `send all ${count}`;
    }
    return `send ${count} ${count === 1 ? "comment" : "comments"}`;
}

export interface AgentBatchSummary {
    agent: string;
    count: number;
    messages: number;
}

export interface ReviewSendPlan {
    total: number;
    agents: AgentBatchSummary[];
    /** True when at least one agent exceeds `COMMENT_SEND_BATCH_MAX` and gets multiple messages. */
    split: boolean;
}

/** Summarizes how many comments and messages each agent will receive for `drafts`. */
export function reviewSendPlan(drafts: readonly Comment[]): ReviewSendPlan {
    const ordered = sort_draft_comments(drafts);
    const counts = new Map<string, number>();
    for (const draft of ordered) {
        counts.set(draft.agent, (counts.get(draft.agent) ?? 0) + 1);
    }
    const agents: AgentBatchSummary[] = [];
    for (const [agent, count] of counts) {
        agents.push({
            agent,
            count,
            messages: Math.ceil(count / COMMENT_SEND_BATCH_MAX),
        });
    }
    return {
        total: ordered.length,
        agents,
        split: agents.some((item) => item.messages > 1),
    };
}

/** Plain summary shown in the send dialog before the operator confirms. */
export function reviewSendSummary(plan: ReviewSendPlan): string {
    if (plan.total === 0) {
        return "No unsent comments to send.";
    }
    const noun = plan.total === 1 ? "comment" : "comments";
    const only = plan.agents[0];
    if (plan.agents.length === 1 && only !== undefined) {
        if (only.count === 1) {
            return `1 comment will go to ${only.agent}.`;
        }
        if (only.messages === 1) {
            return `${only.count} comments will go to ${only.agent} in one message, ` +
                "in document order.";
        }
        return `${only.count} comments will go to ${only.agent} in ${only.messages} messages ` +
            `(at most ${COMMENT_SEND_BATCH_MAX} per message), in document order.`;
    }
    const parts = plan.agents.map((item) => {
        if (!plan.split) {
            return `${item.count} to ${item.agent}`;
        }
        const msgNoun = item.messages === 1 ? "message" : "messages";
        return `${item.count} to ${item.agent} (${item.messages} ${msgNoun})`;
    });
    const suffix = plan.split
        ? ` At most ${COMMENT_SEND_BATCH_MAX} comments go in one message.`
        : " One message per agent.";
    return `${plan.total} ${noun} will go in document order: ${parts.join(", ")}.${suffix}`;
}

/** Status line shown after `POST /sessions/:dir/comments/send` answers. */
export function reviewSentNote(deliveries: readonly CommentSendDelivery[]): string {
    if (deliveries.length === 0) {
        return "No comments were sent.";
    }
    const byAgent = new Map<string, { count: number; states: Set<string> }>();
    for (const item of deliveries) {
        const entry = byAgent.get(item.agent) ?? { count: 0, states: new Set<string>() };
        entry.count += item.ids.length;
        entry.states.add(item.delivered);
        byAgent.set(item.agent, entry);
    }
    const parts: string[] = [];
    for (const [agent, info] of byAgent) {
        const noun = info.count === 1 ? "comment" : "comments";
        if (info.states.has("stopped")) {
            parts.push(
                `Saved ${info.count} ${noun}; ${agent} is not running and gets ` +
                    `${info.count === 1 ? "it" : "them"} with its next prompt`,
            );
        } else if (
            (info.states.has("queued") || info.states.has("held"))
            && !info.states.has("started")
        ) {
            parts.push(
                `Sent ${info.count} ${noun} to ${agent}; queued for its next turn`,
            );
        } else if (info.states.has("queued")) {
            parts.push(`Sent ${info.count} ${noun} to ${agent} (follow-up queued)`);
        } else {
            parts.push(`Sent ${info.count} ${noun} to ${agent}`);
        }
    }
    return `${parts.join("; ")}.`;
}

// Goal: the composer's remembered submit mode, the review send summary (including >30
// multi-message chunking and multi-agent grouping), and the post-send status sentence
// behave deterministically. Method: pure calls on hand-built comments and in-memory storage.
import { describe, expect, it } from "vitest";

import type { Comment } from "@spinner/protocol";

import {
    COMMENT_MODE_KEY,
    draftComments,
    readCommentMode,
    reviewSendPlan,
    reviewSendSummary,
    reviewSentNote,
    sendDraftsLabel,
    writeCommentMode,
} from "./comment-review.ts";

function draft(id: string, agent = "lead", line = 1): Comment {
    return {
        id,
        agent,
        state: "draft",
        waiting_on: "none",
        anchor: { kind: "doc", path: "a.md", quote: "x", heading: null, line },
        messages: [{ author: "operator", text: "Fix.", created: "2026-12-08T10:00:00Z" }],
        created: "2026-12-08T10:00:00Z",
        updated: "2026-12-08T10:00:00Z",
    };
}

describe("comment submit mode storage", () => {
    it("defaults to send now and remembers the last used mode", () => {
        const map = new Map<string, string>();
        const store = {
            getItem: (key: string) => map.get(key) ?? null,
            setItem: (key: string, value: string) => {
                map.set(key, value);
            },
        };
        expect(readCommentMode(store)).toBe("now");
        writeCommentMode("review", store);
        expect(map.get(COMMENT_MODE_KEY)).toBe("review");
        expect(readCommentMode(store)).toBe("review");
        writeCommentMode("now", store);
        expect(readCommentMode(store)).toBe("now");
    });
});

describe("review send plan and summaries", () => {
    it("formats file and session send button labels", () => {
        expect(sendDraftsLabel(1, "file")).toBe("send 1 comment");
        expect(sendDraftsLabel(3, "file")).toBe("send 3 comments");
        expect(sendDraftsLabel(5, "all")).toBe("send all 5");
    });

    it("summarizes single agent, multi-agent, and >30 chunked sends", () => {
        const one = reviewSendPlan([draft("c1")]);
        expect(reviewSendSummary(one)).toBe("1 comment will go to lead.");

        const three = reviewSendPlan([draft("c1"), draft("c2"), draft("c3")]);
        expect(reviewSendSummary(three)).toBe(
            "3 comments will go to lead in one message, in document order.",
        );

        const multi = reviewSendPlan([
            draft("c1", "lead"), draft("c2", "worker"), draft("c3", "lead"),
        ]);
        expect(reviewSendSummary(multi)).toBe(
            "3 comments will go in document order: 2 to lead, 1 to worker. One message per agent.",
        );

        const many = Array.from(
            { length: 35 }, (_, idx) => draft(`c${idx + 1}`, "lead", idx + 1),
        );
        const split = reviewSendPlan(many);
        expect(split.split).toBe(true);
        expect(reviewSendSummary(split)).toBe(
            "35 comments will go to lead in 2 messages (at most 30 per message), " +
                "in document order.",
        );
    });

    it("describes started, queued, and stopped delivery outcomes", () => {
        expect(reviewSentNote([{ agent: "lead", ids: ["c1", "c2"], delivered: "started" }]))
            .toBe("Sent 2 comments to lead.");
        expect(reviewSentNote([{ agent: "lead", ids: ["c1"], delivered: "queued" }]))
            .toBe("Sent 1 comment to lead; queued for its next turn.");
        expect(reviewSentNote([{ agent: "worker", ids: ["c1", "c2"], delivered: "stopped" }]))
            .toBe(
                "Saved 2 comments; worker is not running and gets them with its next prompt.",
            );
    });

    it("filters only draft comments", () => {
        const list = [
            draft("c1"),
            { ...draft("c2"), state: "open" as const, waiting_on: "agent" as const },
        ];
        expect(draftComments(list).map((c) => c.id)).toEqual(["c1"]);
    });
});

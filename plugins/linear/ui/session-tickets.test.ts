// The tickets section's rows: a hand link, a found ticket, then each pull request's own,
// and the words that say how each one belongs to the session.
import { describe, expect, it } from "vitest";
import type { SessionView } from "@spinner/protocol";
import { session, stackView, view } from "@spinner/ui/fixture/data.ts";

import type { SessionLinear } from "../protocol/linear.ts";
import { foundTie, sessionTicketRows, stateTone } from "./session-tickets.ts";

/** The session's view as the daemon half sends it: the tickets are the plugin's slice. */
function withLinear(linear: SessionLinear): SessionView {
    const base = session({ id: "s17", slug: "refund", title: "Refund flow" });
    const built = view("s17-refund", base, stackView("s17", "down"));
    return { ...built, plugins: { linear } };
}

describe("sessionTicketRows", () => {
    it("lists a hand link, then a found ticket, then the pull request's own", () => {
        const built = withLinear({
            prs: {
                "https://github.com/acme/backend/pull/6198": {
                    id: "i9", identifier: "GKA-9", title: "Refund button",
                    url: "https://linear.app/knit/issue/GKA-9", state: "In Review",
                    parent: null, synced: "",
                },
            },
            parents: {},
            linked: [
                {
                    id: "i12", identifier: "GKA-12", title: "Found in the title",
                    url: "https://linear.app/knit/issue/GKA-12", state: "Done",
                    state_type: "completed", assignee: null, linked_by: "found",
                    found_in: "title", at: "2026-12-01T00:00:00Z",
                },
                {
                    id: "i2688", identifier: "GKA-2688", title: "Weighting schemes",
                    url: "https://linear.app/knit/issue/GKA-2688", state: "In Progress",
                    state_type: "started", assignee: "Sam", linked_by: "operator",
                    at: "2026-12-01T00:00:00Z",
                },
            ],
        });
        const first = built.changes?.[0];
        if (first !== undefined) {
            first.prs = [{
                repo: "backend", number: 6198, url: "https://github.com/acme/backend/pull/6198",
                state: "open", author: "a", head: "abc", checks: "green",
                approval_check: "pending", approvals: { required: [], peer: [], owner: false },
                threads: { bots_open: 0, humans_open: 0, resolved: 0 }, review: "none",
                bot_reviewed_head: null, queue: "none", last_activity: "2026-12-01T00:00:00Z",
            }];
        }
        const rows = sessionTicketRows(built);
        expect(rows.map((row) => [row.face.identifier, row.tie, row.unlink])).toEqual([
            ["GKA-2688", "linked", true],
            ["GKA-12", "found in the title", true],
            ["GKA-9", "PR backend #6198", false],
        ]);
        expect(rows[2]?.locked).toBe("Follows PR #6198");
        expect(stateTone("started")).toBe("plain");
        expect(stateTone("completed")).toBe("ok");
        expect(stateTone("canceled")).toBe("muted");
        expect(foundTie({
            id: "i", identifier: "GKA-1", url: "u", title: "t", state: "s", state_type: "started",
            assignee: null, linked_by: "found", found_in: "branch feat/gka-1", at: "t",
        })).toBe("found in feat/gka-1");
        expect(sessionTicketRows(view(
            "s1", session({ id: "s1", slug: "x", title: "None" }), stackView("s1", "none"),
        ))).toEqual([]);
    });
});

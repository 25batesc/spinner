// Goal: the pure part of the approval card says what the card draws: the lines with their
// kinds, the primary button that names the act, the phrase rule, and how long it lives.
// A withdrawn approval is one line where its card was, until a later one takes the place
// or its time passed. Method: `approvalView`, `waitingFor` and `withdrawnShown` on
// approvals written here.
import { describe, expect, it } from "vitest";

import type { ApprovalView } from "@spinner/protocol";

import {
    approvalView, timeLeft, waitingFor, withdrawnLine, withdrawnShown,
} from "./approval.ts";
import { parseEvent } from "./events-client.ts";
import { initialState, reduce } from "./state.ts";
import { needsHuman } from "./state.ts";
import { jobName } from "./JobNotice.tsx";
import { fixtureView } from "../fixture/plugin-fixture.ts";

const NOW = new Date("2026-12-04T12:00:00Z");

function approval(change: Partial<ApprovalView> = {}): ApprovalView {
    return {
        id: "a-1", plugin: "hello", plugin_label: "Hello", project: "acme", key: "acme",
        title: "Say hello to acme out loud", summary: "Nothing else changes.",
        items: [
            { kind: "add", text: "Greeting" },
            { kind: "replace", text: "Banner" },
            { kind: "remove", text: "Old note" },
        ],
        commands: ['echo "Hello, acme"'], act: "Say it",
        asked: "2026-12-04T11:55:00Z", expires: "2026-12-04T12:25:00Z", state: "waiting",
        ...change,
    };
}

describe("approvalView", () => {
    it("names the act on the button and marks the lines that take something away", () => {
        const view = approvalView(approval(), "", NOW);
        expect(view.button).toBe("I read it. Say it");
        expect(view.lines.map((line) => [line.kind, line.warn])).toEqual([
            ["add", false], ["replace", true], ["remove", true],
        ]);
        expect(view).toMatchObject({ phrase: null, ready: true, waiting: true });
        expect(view.life).toBe("expires in 25 min");
    });

    it("is not ready until the phrase is typed exactly", () => {
        const asked = approval({ phrase: "prod" });
        expect(approvalView(asked, "", NOW).ready).toBe(false);
        expect(approvalView(asked, "Prod", NOW).ready).toBe(false);
        expect(approvalView(asked, "prod", NOW).ready).toBe(true);
    });

    it("says how an answered approval ended, and by whom", () => {
        const approved = approval({
            state: "approved", answered: "2026-12-04T12:01:30Z", answered_by: "operator",
        });
        expect(approvalView(approved, "", NOW))
            .toMatchObject({ waiting: false, life: "approved by you at 12:01 UTC" });
        const expired = approval({
            state: "expired", answered: "2026-12-04T12:25:00Z", answered_by: "timer",
        });
        expect(approvalView(expired, "", NOW).life).toBe("expired at 12:25 UTC");
    });

    it("counts the time left in the unit that says it", () => {
        expect(timeLeft("2026-12-04T12:00:45Z", NOW)).toBe("45 s");
        expect(timeLeft("2026-12-04T15:00:00Z", NOW)).toBe("3 h");
        expect(timeLeft("2026-12-07T12:00:00Z", NOW)).toBe("3 days");
        expect(timeLeft("2026-12-04T11:00:00Z", NOW)).toBe("0 s");
    });
});

describe("where an approval shows", () => {
    it("lists the approvals that wait for a project, oldest first", () => {
        const all = {
            "a-2": approval({ id: "a-2", asked: "2026-12-04T11:58:00Z" }),
            "a-1": approval(),
            "a-3": approval({ id: "a-3", project: "atlas" }),
            "a-4": approval({ id: "a-4", state: "refused" }),
        };
        expect(waitingFor(all, "acme").map((entry) => entry.id)).toEqual(["a-1", "a-2"]);
    });

    it("takes the event of an approval the operator asked for, which names no session", () => {
        const event = parseEvent(JSON.stringify({
            type: "approval.changed", ts: "2026-12-04T12:00:00Z", session: null, data: approval(),
        }));
        expect(event?.type).toBe("approval.changed");
        if (event === null) {
            return;
        }
        const state = reduce(initialState, { kind: "event", event });
        expect(waitingFor(state.approvals, "acme").map((entry) => entry.id)).toEqual(["a-1"]);
        // A snapshot that arrives after the event does not put the older state back.
        const later = reduce(state, {
            kind: "approvals", approvals: [approval({ state: "refused" }), approval({ id: "a-9" })],
        });
        expect(waitingFor(later.approvals, "acme").map((entry) => entry.id))
            .toEqual(["a-1", "a-9"]);
    });

    it("marks the row of the session whose agent asked", () => {
        const view = fixtureView("s17-refund", "Refund flow");
        expect(needsHuman({ ...view, approvals: [approval({ session: "s17-refund" })] }))
            .toBe("approve or refuse: Say hello to acme out loud");
    });

    const withdrawn = approval({
        state: "withdrawn", answered: "2026-12-04T11:59:30Z", answered_by: "plugin",
        reason: "replaced by plan p-2", session: "s17-refund",
    });

    it("says a withdrawn approval's reason as one line, and gives it no button", () => {
        expect(withdrawnLine(withdrawn)).toBe("Replaced by plan p-2");
        expect(approvalView(withdrawn, "", NOW))
            .toMatchObject({ waiting: false, life: "Replaced by plan p-2" });
        expect(withdrawnLine(approval({ state: "withdrawn" }))).toBe("Withdrawn");
    });

    it("shows the line until a later approval of the same plugin and project is there, and "
        + "for two minutes at most", () => {
        expect(withdrawnShown([withdrawn], NOW).map((entry) => entry.id)).toEqual(["a-1"]);
        const next = approval({ id: "a-2", asked: "2026-12-04T11:59:45Z" });
        expect(withdrawnShown([withdrawn, next], NOW)).toEqual([]);
        // An approval of another project, or one asked before the withdrawal, takes no place.
        const elsewhere = approval({ id: "a-3", project: "atlas", asked: "2026-12-04T11:59:45Z" });
        const earlier = approval({ id: "a-4", asked: "2026-12-04T11:58:00Z" });
        expect(withdrawnShown([withdrawn, elsewhere, earlier], NOW)).toHaveLength(1);
        expect(withdrawnShown([withdrawn], new Date("2026-12-04T12:01:31Z"))).toEqual([]);
        expect(withdrawnShown([approval(), approval({ state: "refused" })], NOW)).toEqual([]);
    });

    it("does not mark the row of a session for an approval that was withdrawn", () => {
        const view = fixtureView("s17-refund", "Refund flow");
        expect(needsHuman({ ...view, approvals: [withdrawn] }))
            .not.toBe("approve or refuse: Say hello to acme out loud");
        expect(needsHuman({ ...view, approvals: [withdrawn, approval({ id: "a-2" })] }))
            .toBe("approve or refuse: Say hello to acme out loud");
    });

    it("names a plugin's job by the title the plugin gave it", () => {
        const job = {
            id: "j-1", action: "plugin" as const, session: null, state: "running" as const,
            started: "2026-12-04T12:00:00Z", finished: null, log: [], error: null,
        };
        expect(jobName({ ...job, plugin: { id: "hello", title: "Wave at acme", project: "acme" } }))
            .toBe("Wave at acme");
        expect(jobName({ ...job, action: "up" })).toBe("up");
    });
});

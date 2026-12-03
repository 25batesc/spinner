// Goal: a row of the sessions list has one mark per state of its pull requests, and a
// mark's list names the pull requests of that state with a link to each. Method: the pure
// rules of `pr-marks.ts` on built views and on the fixture's Refund flow.
import { describe, expect, it } from "vitest";

import type { ChangePr, ChangeView, SessionView } from "@spinner/protocol";

import { initialSessions, session, stackView, view } from "../fixture/data.ts";
import {
    droppedTip, fittedMarks, markLabel, markList, markTone, popoverPlace, POPOVER_ROWS_MAX,
    prMarks, STATE_ROOM_PX, type PrMark,
} from "./pr-marks.ts";

function pull(number: number, partial: Partial<ChangePr> = {}): ChangePr {
    return {
        repo: "web", number, url: `https://github.com/acme/web/pull/${number}`, state: "open",
        ...partial,
    };
}

function change(id: string, prs: ChangePr[], partial: Partial<ChangeView> = {}): ChangeView {
    return {
        id, title: `Change ${id}`, branch: `feat/${id}`, current: false, state: "PR open",
        stage: "building", needs_human: null, prs, on: null,
        started: "2026-11-01T00:00:00Z", ended: null, ...partial,
    };
}

function made(changes: ChangeView[] | undefined): SessionView {
    const base = view(
        "s1", session({ id: "s1", slug: "x", title: "Checkout" }), stackView("s1", "none"),
    );
    return changes === undefined ? base : { ...base, changes };
}

function refund(): SessionView {
    const found = initialSessions().find((item) => item.summary.dir === "s17-refund-flow");
    if (found === undefined) {
        throw new Error("the fixture has the Refund flow");
    }
    return found;
}

const mark = (state: PrMark["state"], count: number): PrMark => ({
    state, count, tone: markTone(state, false), label: markLabel(state, count, false),
});

describe("the marks of a session", () => {
    it("count pull requests by state, one per repo of a change, a draft as open", () => {
        const marks = prMarks(made([
            change("c1", [pull(1, { state: "merged" })]),
            change("c2", [pull(2, { state: "closed" }), pull(3, { state: "merged", repo: "api" })]),
            change("c3", [pull(4), pull(5, { repo: "api" }), pull(6, { state: "draft" })]),
        ]));
        expect(marks.map((item) => [item.state, item.count])).toEqual([
            ["open", 3], ["merged", 2], ["closed", 1],
        ]);
    });

    it("leave out a state without a pull request, and are none without any", () => {
        expect(prMarks(made([change("c1", [pull(1, { state: "merged" })])])).map(
            (item) => item.state,
        )).toEqual(["merged"]);
        expect(prMarks(made([change("c1", [])]))).toEqual([]);
        expect(prMarks(made(undefined))).toEqual([]);
    });

    it("tone the open mark ok, and fail while a check of an open one fails", () => {
        const green = prMarks(made([change("c1", [pull(1, { checks: "green" }), pull(2)])]));
        expect(green.map((item) => item.tone)).toEqual(["ok"]);
        const red = prMarks(made([
            change("c1", [pull(1, { checks: "pending" }), pull(2, { checks: "red" })]),
        ]));
        expect(red.map((item) => item.tone)).toEqual(["fail"]);
        // A red check of a pull request that is over is no failure to act on.
        const over = prMarks(made([
            change("c1", [pull(1, { state: "closed", checks: "red" }), pull(2)]),
        ]));
        expect(over.map((item) => item.tone)).toEqual(["ok", "dim"]);
        expect(markTone("merged", true)).toBe("merged");
        expect(markTone("closed", false)).toBe("dim");
    });

    it("name the count and the state in words", () => {
        expect(markLabel("merged", 13, false)).toBe("13 merged pull requests");
        expect(markLabel("closed", 1, false)).toBe("1 closed pull request");
        expect(markLabel("open", 2, true)).toBe("2 open pull requests, a check fails");
        expect(prMarks(refund()).map((item) => item.label)).toEqual([
            "5 open pull requests, a check fails",
            "10 merged pull requests",
            "4 closed pull requests",
        ]);
    });
});

describe("the marks a list of a width draws", () => {
    const three = [mark("open", 5), mark("merged", 10), mark("closed", 4)];
    const states = (marks: readonly PrMark[]) => marks.map((item) => item.state);

    it("are all three at the default width", () => {
        const fit = fittedMarks(three, { width: 280, stack: true, cost: "$3.27" });
        expect(states(fit.shown)).toEqual(["open", "merged", "closed"]);
        expect(fit.dropped).toEqual([]);
        expect(droppedTip(fit.dropped)).toBe("");
    });

    it("lose the closed mark first at the minimum width, and the tooltip says so", () => {
        const fit = fittedMarks(three, { width: 220, stack: true, cost: "$3.27" });
        expect(states(fit.shown)).toEqual(["open", "merged"]);
        expect(droppedTip(fit.dropped)).toBe("not drawn at this width: 4 closed");
    });

    it("lose the merged mark next, and never the last mark", () => {
        const fit = fittedMarks(three, { width: 220, stack: true, cost: "$2,032.31" });
        expect(states(fit.shown)).toEqual(["open"]);
        expect(droppedTip(fit.dropped)).toBe("not drawn at this width: 10 merged · 4 closed");
        const alone = fittedMarks(
            [mark("closed", 4)], { width: 120, stack: true, cost: "$2,032.31" },
        );
        expect(states(alone.shown)).toEqual(["closed"]);
    });

    it("keep the room of about 14 letters for the state text", () => {
        expect(STATE_ROOM_PX).toBe(77);
        // Two marks, a dot and a short cost at 280 px: nothing gives way.
        const fit = fittedMarks([mark("open", 1), mark("merged", 2)], {
            width: 280, stack: true, cost: "$12.40",
        });
        expect(fit.dropped).toEqual([]);
    });
});

describe("the list of a mark", () => {
    it("says a pull request's facts and links to it", () => {
        const list = markList(made([
            change("c1", [pull(412, {
                title: "Refund button", author: "sam", checks: "green",
                diff: { files: 7, additions: 1243, deletions: 10 },
            })]),
        ]), "open");
        expect(list.name).toBe("Open pull requests of Checkout");
        expect(list.rows).toEqual([{
            ref: "web#412", title: "Refund button", state: "open", tone: "ok", draft: false,
            href: "https://github.com/acme/web/pull/412",
            diff: { additions: "+1243", deletions: "−10" }, checks: null, author: "sam",
        }]);
        expect(list.more).toBe(0);
    });

    it("says the checks of an open one in the PRs panel's words when they fail or run", () => {
        const list = markList(made([
            change("c1", [pull(1, { checks: "red", checks_failing: ["lint", "test"] })]),
            change("c2", [pull(2, { checks: "pending", state: "draft" })]),
            change("c3", [pull(3, { checks: "red", state: "merged" })]),
        ]), "open");
        expect(list.rows.map((row) => [row.ref, row.tone, row.draft, row.checks])).toEqual([
            ["web#2", "ok", true, { text: "… CI running", tone: "warn" }],
            ["web#1", "fail", false, { text: "✗ CI failing: lint, test", tone: "fail" }],
        ]);
    });

    it("takes the change's title for a bare record, and leaves out what is unknown", () => {
        const list = markList(made([
            change("c1", [pull(9, { state: "closed", url: null })], { title: "Old try" }),
        ]), "closed");
        expect(list.rows).toEqual([{
            ref: "web#9", title: "Old try", state: "closed", tone: "dim", draft: false,
            href: null, diff: null, checks: null, author: null,
        }]);
    });

    it("is the newest first, by the last activity, else by the change", () => {
        const list = markList(made([
            change("c1", [pull(1, { last_activity: "2026-11-03T00:00:00Z" })]),
            change("c2", [pull(2, { last_activity: "2026-11-05T00:00:00Z" })]),
            change("c3", [pull(3, { last_activity: "2026-11-04T00:00:00Z" })]),
        ]), "open");
        expect(list.rows.map((row) => row.ref)).toEqual(["web#2", "web#3", "web#1"]);
        const bare = markList(made([
            change("c1", [pull(1)]), change("c2", [pull(2)]),
        ]), "open");
        expect(bare.rows.map((row) => row.ref)).toEqual(["web#2", "web#1"]);
    });

    it("shows at most eight, and counts the rest for the PRs panel", () => {
        const many = Array.from({ length: 11 }, (_, index) => (
            change(`c${index}`, [pull(index + 1, { state: "merged" })])
        ));
        const list = markList(made(many), "merged");
        expect(POPOVER_ROWS_MAX).toBe(8);
        expect(list.rows.map((row) => row.ref)).toEqual([
            "web#11", "web#10", "web#9", "web#8", "web#7", "web#6", "web#5", "web#4",
        ]);
        expect(list.more).toBe(3);
        const fixture = markList(refund(), "merged");
        expect([fixture.rows.length, fixture.more]).toEqual([8, 2]);
        expect(markList(refund(), "closed").more).toBe(0);
    });
});

describe("the place of a mark's list", () => {
    const size = { width: 320, height: 200 };
    const win = { width: 1600, height: 1000 };

    it("is beside a list at the left edge, level with the row", () => {
        expect(popoverPlace({ left: 0, right: 280 }, 328, size, win)).toEqual({
            left: 284, top: 328,
        });
    });

    it("is at the left of a list at the right edge", () => {
        expect(popoverPlace({ left: 1320, right: 1600 }, 328, size, win)).toEqual({
            left: 996, top: 328,
        });
    });

    it("stays inside the window at its foot, and over a list as wide as its window", () => {
        expect(popoverPlace({ left: 0, right: 280 }, 950, size, win).top).toBe(792);
        const popOut = { width: 300, height: 600 };
        expect(popoverPlace({ left: 0, right: 300 }, 40, size, popOut)).toEqual({
            left: 8, top: 40,
        });
    });
});

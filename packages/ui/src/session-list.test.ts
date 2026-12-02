// Goal: the sessions list groups its rows by who has to act and orders them inside a
// group by when the operator last opened each session; a row says the title, one state
// text and at most three facts, and names all of it in words for a screen reader. Method:
// the pure rules of `session-list.ts` on built views and on the fixture's.
import { describe, expect, it } from "vitest";

import type { ChangeView, SessionView } from "@spinner/protocol";

import {
    chromeSessions, initialSessions, initialWorkSessions, session, setupDemoSessions, stackView,
    stallViews, view,
} from "../fixture/data.ts";
import { CARD_SORTS, DEFAULT_CARDS, type ListedSession } from "./session-cards.ts";
import { listGroups, listRow, ROW_PX } from "./session-list.ts";
import { needsHuman } from "./state.ts";

const NOW = new Date("2026-12-01T12:00:00Z");

function change(id: string, partial: Partial<ChangeView>): ChangeView {
    return {
        id, title: id, branch: `feat/${id}`, current: false, state: "building",
        stage: "building", needs_human: null, prs: [], on: null,
        started: "2026-11-01T00:00:00Z", ended: null, ...partial,
    };
}

function made(
    dir: string,
    partial: Partial<Parameters<typeof session>[0]> = {},
    stack: "up" | "none" = "none",
): SessionView {
    const base = session({
        id: dir, slug: "x", title: `Title of ${dir}`, project: "webshop",
        last_interaction: "2026-12-01T11:56:00Z", ...partial,
    });
    return view(dir, base, stackView(dir, stack));
}

const RUNNING = { lead: { harness: "rpc", model: "m", process: "running" } } as const;

const live = (dir: string, sessionView: SessionView): ListedSession => (
    { dir, view: sessionView, archived: false }
);

function fixture(dir: string): ListedSession {
    const all = [
        ...initialSessions(), ...initialWorkSessions(), ...chromeSessions(), ...stallViews(),
        ...setupDemoSessions(),
    ];
    const found = all.find((item) => item.summary.dir === dir);
    if (found === undefined) {
        throw new Error(`the fixture has ${dir}`);
    }
    return live(dir, found);
}

describe("the groups of the list", () => {
    const items: ListedSession[] = [
        { dir: "s1", view: made("s1", { title: "B", agents: RUNNING }), archived: false },
        { dir: "s2", view: made("s2", { title: "C", needs_human: "look" }), archived: false },
        { dir: "s3", view: made("s3", { title: "A" }), archived: false },
        { dir: "s4", view: made("s4", { title: "A2", agents: RUNNING }), archived: false },
        { dir: "s0", view: made("s0", { title: "Old" }), archived: true },
    ];
    const dirs = (groups: ReturnType<typeof listGroups>) =>
        groups.map((group) => [group.label, group.items.map((item) => item.dir)]);

    it("are Needs you, Working and Quiet, without the archived sessions", () => {
        expect(dirs(listGroups(items, DEFAULT_CARDS, "", {}))).toEqual([
            ["Needs you", ["s2"]], ["Working", ["s1", "s4"]], ["Quiet", ["s3"]],
        ]);
    });

    it("keep the sort inside each group", () => {
        const byName = listGroups(items, { filter: "active", sort: "name" }, "", {});
        expect(dirs(byName)[1]).toEqual(["Working", ["s4", "s1"]]);
    });

    it("follow the search and the filter, and show the archive as one group", () => {
        expect(dirs(listGroups(items, DEFAULT_CARDS, "title of s3", {}))).toEqual([]);
        expect(dirs(listGroups(items, DEFAULT_CARDS, "a2", {}))).toEqual([["Working", ["s4"]]]);
        expect(dirs(listGroups(items, { filter: "needs", sort: "worked" }, "", {})))
            .toEqual([["Needs you", ["s2"]]]);
        expect(dirs(listGroups(items, { filter: "archived", sort: "worked" }, "", {})))
            .toEqual([["Archived", ["s0"]]]);
        expect(listGroups([], { filter: "archived", sort: "worked" }, "", {})).toEqual([]);
    });

    it("hold for every sort the menu offers; none of them puts the needing ones first", () => {
        expect(CARD_SORTS).toEqual(["opened", "worked", "name", "cost"]);
        for (const sort of CARD_SORTS) {
            const labels = dirs(listGroups(items, { filter: "active", sort }, "", {}))
                .map(([label]) => label);
            expect(labels).toEqual(["Needs you", "Working", "Quiet"]);
        }
        expect(DEFAULT_CARDS).toEqual({ filter: "active", sort: "opened" });
    });
});

describe("the order inside a group", () => {
    const worked = (dir: string, at: string) => live(dir, made(dir, { last_interaction: at }));
    const items: ListedSession[] = [
        worked("a", "2026-12-01T10:00:00Z"),
        worked("b", "2026-12-01T11:00:00Z"),
        worked("c", "2026-12-01T09:00:00Z"),
        worked("d", "2026-12-01T08:00:00Z"),
        live("n", made("n", { needs_human: "look", last_interaction: "2026-11-01T00:00:00Z" })),
    ];
    const quiet = (opened: Record<string, string>) => listGroups(items, DEFAULT_CARDS, "", opened)
        .find((group) => group.label === "Quiet")?.items.map((item) => item.dir);

    it("is the last work while he opened none of them", () => {
        expect(quiet({})).toEqual(["b", "a", "c", "d"]);
    });

    it("puts the sessions he opened first, the most recent opening first", () => {
        const opened = { d: "2026-12-02T09:00:00.000Z", c: "2026-12-02T09:05:00.000Z" };
        expect(quiet(opened)).toEqual(["c", "d", "b", "a"]);
    });

    it("holds inside each group: an opening does not move a session to another group", () => {
        const opened = { d: "2026-12-02T09:00:00.000Z", n: "2026-12-02T08:00:00.000Z" };
        expect(listGroups(items, DEFAULT_CARDS, "", opened).map((group) => [
            group.label, group.items.map((item) => item.dir),
        ])).toEqual([["Needs you", ["n"]], ["Quiet", ["d", "b", "a", "c"]]]);
    });

    it("leaves the other sorts as they were", () => {
        const opened = { d: "2026-12-02T09:00:00.000Z" };
        const byWork = listGroups(items, { filter: "active", sort: "worked" }, "", opened);
        expect(byWork[1]?.items.map((item) => item.dir)).toEqual(["b", "a", "c", "d"]);
    });
});

describe("the state text of a row", () => {
    const state = (item: ListedSession) => listRow(item, NOW, {}).state;

    it("is why the session needs him, in the warn tone", () => {
        const refund = state(fixture("s17-refund-flow"));
        expect(refund).toMatchObject({ text: "Approve the refund copy in PR #412", tone: "warn" });
        expect(refund.tip).toBe("Approve the refund copy in PR #412");
        // A lead that still works is not lost: the tooltip has its line under the reason.
        const both = made("s1", { needs_human: "approve the copy", agents: RUNNING });
        both.activity = {
            lead: { kind: "tool", summary: "pnpm test", since: "2026-12-01T11:58:00Z" },
        };
        const tip = state(live("s1", both)).tip.split("\n");
        expect(tip[0]).toBe("approve the copy");
        expect(tip[1]).toContain("pnpm test");
        expect(state(fixture("s233-you"))).toMatchObject({ tone: "warn" });
        expect(state(fixture("s233-you")).text).toContain("send me status");
    });

    it("is a failed setup, a stalled agent and a spend pause as the card said them", () => {
        expect(state(fixture("s252-setup-failed")))
            .toMatchObject({ text: "setup failed: web · npm install", tone: "warn" });
        expect(state(fixture("s234-stalled")).tone).toBe("warn");
        expect(state(fixture("s234-stalled")).text).toMatch(/^stalled/);
        expect(state(fixture("s215-paused-spend")))
            .toMatchObject({ text: "paused at the spending limit", tone: "warn" });
    });

    it("is a failed stack in the fail tone, under a warning and over what it does", () => {
        const failed = made("s1", { agents: RUNNING });
        failed.stack = { ...failed.stack, state: "failed" };
        failed.activity = {
            lead: { kind: "tool", summary: "pnpm test", since: "2026-12-01T11:58:00Z" },
        };
        const row = state(live("s1", failed));
        expect(row).toMatchObject({ text: "stack failed", tone: "fail" });
        expect(row.tip.split("\n")).toHaveLength(2);
        const needs = made("s2", { needs_human: "look at it" });
        needs.stack = { ...needs.stack, state: "failed" };
        expect(state(live("s2", needs))).toEqual({
            text: "look at it", tone: "warn", tip: "look at it\nstack failed",
        });
    });

    it("is what the session does now, plainly", () => {
        const working = made("s1", { agents: RUNNING });
        working.activity = {
            lead: { kind: "tool", summary: "pnpm test", since: "2026-12-01T11:58:00Z" },
        };
        const row = state(live("s1", working));
        expect(row.tone).toBe("plain");
        expect(row.text).toContain("pnpm test");
    });

    it("is the age by the last work when nothing else is to say", () => {
        expect(state(live("s1", made("s1")))).toEqual({
            text: "4 min ago", tone: "dim", tip: "last worked 4 min ago",
        });
        // A session he never spoke to has its creation as its last work.
        const never = made("s2", { created: "2026-11-29T12:00:00Z" });
        delete never.summary.session.last_interaction;
        expect(state(live("s2", never)).text).toBe("2 d ago");
    });

    it("is the age for an archived session, whatever it did last", () => {
        const archived = { ...fixture("s17-refund-flow"), archived: true };
        expect(listRow(archived, NOW, {})).toMatchObject({
            state: { tone: "dim" }, unseen: false, working: false, stack: null,
        });
    });
});

describe("the right end of a row", () => {
    const pull = (number: number, checks: "green" | "red" = "green") => ({
        repo: "web", number, url: `https://github.com/acme/web/pull/${number}`,
        state: "open" as const, checks,
    });

    it("counts the pull requests in flight, and says when a check fails", () => {
        const refund = listRow(fixture("s17-refund-flow"), NOW, {});
        expect(refund.prs).toEqual({ open: 4, failing: true });
        expect(refund.factsTip).toContain("closed");
        expect(refund.factsTip).toContain("merged");
        const quiet = made("s1");
        quiet.changes = [change("c1", { state: "PR open", prs: [pull(7)] })];
        expect(listRow(live("s1", quiet), NOW, {}).prs).toEqual({ open: 1, failing: false });
    });

    it("has no pull-request mark when every one is merged or closed, or there is none", () => {
        expect(listRow(fixture("s229-dogfood"), NOW, {}).prs).toBeNull();
        expect(listRow(fixture("s229-dogfood"), NOW, {}).factsTip).toContain("1 merged");
        expect(listRow(live("s1", made("s1")), NOW, {}).prs).toBeNull();
    });

    it("shows the stack only while it is up or starting", () => {
        expect(listRow(live("s1", made("s1", {}, "up")), NOW, {}).stack).toBe("up");
        expect(listRow(fixture("s253-stack-starting"), NOW, {}).stack).toBe("starting");
        expect(listRow(fixture("s229-dogfood"), NOW, {})).toMatchObject({ stack: null });
        expect(listRow(fixture("s229-dogfood"), NOW, {}).factsTip).toContain("stack down");
        expect(listRow(live("s2", made("s2")), NOW, {}).stack).toBeNull();
    });

    it("shows the cost alone; the limit and the pause sentence are in the tooltip", () => {
        const near = listRow(fixture("s216-near-spend"), NOW, {});
        expect(near).toMatchObject({ cost: "$8.50", costWarn: false });
        expect(near.factsTip).toContain("cost $8.50 / $10.00");
        const paused = listRow(fixture("s215-paused-spend"), NOW, {});
        expect(paused).toMatchObject({ cost: "$12.40", costWarn: true });
        expect(paused.factsTip).toContain("$12.40 / $10.00");
    });

    it("keeps the age in the tooltip when the state text is something else", () => {
        const refund = fixture("s220-maze");
        expect(listRow(refund, NOW, {}).factsTip).not.toContain("last worked");
        const needs = made("s1", { needs_human: "look" });
        expect(listRow(live("s1", needs), NOW, {}).factsTip).toContain("last worked 4 min ago");
    });
});

describe("the dot of a needs-you line he has not seen", () => {
    it("shows until he has seen that line, and again when the line changes", () => {
        const refund = fixture("s17-refund-flow");
        const line = needsHuman(refund.view) ?? "";
        expect(listRow(refund, NOW, {}).unseen).toBe(true);
        expect(listRow(refund, NOW, { [refund.dir]: line }).unseen).toBe(false);
        expect(listRow(refund, NOW, { [refund.dir]: "an older line" }).unseen).toBe(true);
        expect(listRow(live("s1", made("s1")), NOW, {}).unseen).toBe(false);
    });
});

describe("the row for a screen reader", () => {
    it("says the title, the state and the counts in words", () => {
        const refund = fixture("s17-refund-flow");
        expect(listRow(refund, NOW, {}).label).toBe(
            "Refund flow. working. needs you: Approve the refund copy in PR #412, not seen yet. "
            + "4 open pull requests, a check fails. stack up. cost $3.27",
        );
        const seen = { [refund.dir]: needsHuman(refund.view) ?? "" };
        expect(listRow(refund, NOW, seen).label).not.toContain("not seen yet");
    });

    it("says the age as the last work, and one pull request in the singular", () => {
        const quiet = made("s1", {}, "up");
        quiet.changes = [change("c1", {
            state: "PR open",
            prs: [{ repo: "web", number: 7, url: "https://github.com/acme/web/pull/7", state: "open" }],
        })];
        expect(listRow(live("s1", quiet), NOW, {}).label).toBe(
            "Title of s1. last worked 4 min ago. 1 open pull request. stack up. cost $0.00",
        );
    });
});

describe("the height of a row", () => {
    it("is one constant: two lines", () => {
        expect(ROW_PX).toBe(44);
    });
});

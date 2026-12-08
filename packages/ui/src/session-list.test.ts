// Goal: the rows of the sessions list are in the order of its sort, by default by when
// the operator last changed something in each session (their groups by project are tested in
// `session-groups.test.ts`); a row says the title, one state
// text and at most three facts, and names all of it in words for a screen reader. Method:
// `visibleSessions` and the pure rules of `session-list.ts` on built views and on the
// fixture's.
import { describe, expect, it } from "vitest";

import type { ChangeView, SessionView } from "@spinner/protocol";

import {
    chromeSessions, initialSessions, initialWorkSessions, session, setupDemoSessions, stackView,
    stallViews, view,
} from "../fixture/data.ts";
import {
    CARD_SORTS, DEFAULT_CARDS, visibleSessions,
    type CardsChoice, type CardSort, type ListedSession,
} from "./session-cards.ts";
import { fittedRowState, listRow, ROW_PX } from "./session-list.ts";
import { fittedMarks, rowStateRoom } from "./pr-marks.ts";
import { needsHuman } from "./state.ts";
import { nextNeeding, sessionState } from "./switching.ts";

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

describe("the rows of the list", () => {
    const items: ListedSession[] = [
        { dir: "s1", view: made("s1", { title: "B", agents: RUNNING }), archived: false },
        { dir: "s2", view: made("s2", { title: "C", needs_human: "look" }), archived: false },
        { dir: "s3", view: made("s3", { title: "A" }), archived: false },
        { dir: "s4", view: made("s4", { title: "A2", agents: RUNNING }), archived: false },
        { dir: "s0", view: made("s0", { title: "Old" }), archived: true },
    ];
    const dirs = (choice: Pick<CardsChoice, "filter" | "sort">, query = "") => (
        visibleSessions(items, choice.filter, query, choice.sort, {}).map((item) => item.dir)
    );

    it("are one flat list, without the archived sessions and without a group by state", () => {
        // A working, a needing, a quiet and a working session, in the order of the sort.
        expect(dirs(DEFAULT_CARDS)).toEqual(["s1", "s2", "s3", "s4"]);
    });

    it("are in the order of the sort across the states", () => {
        expect(dirs({ filter: "active", sort: "name" })).toEqual(["s3", "s4", "s1", "s2"]);
    });

    it("follow the search and the filter, and the archive is a flat list too", () => {
        expect(dirs(DEFAULT_CARDS, "title of s3")).toEqual([]);
        expect(dirs(DEFAULT_CARDS, "a2")).toEqual(["s4"]);
        expect(dirs({ filter: "needs", sort: "worked" })).toEqual(["s2"]);
        expect(dirs({ filter: "archived", sort: "worked" })).toEqual(["s0"]);
        expect(visibleSessions([], "archived", "", "worked", {})).toEqual([]);
    });

    it("have five sorts; only `Needs you first` puts the needing ones first", () => {
        expect(CARD_SORTS).toEqual(["changed", "worked", "name", "cost", "needs"]);
        expect(dirs({ filter: "active", sort: "needs" })).toEqual(["s2", "s1", "s3", "s4"]);
        expect(DEFAULT_CARDS).toEqual({ filter: "active", sort: "changed", grouped: true });
    });
});

describe("the order of the list", () => {
    const worked = (dir: string, at: string) => live(dir, made(dir, { last_interaction: at }));
    const items: ListedSession[] = [
        worked("a", "2026-12-01T10:00:00Z"),
        worked("b", "2026-12-01T11:00:00Z"),
        worked("c", "2026-12-01T09:00:00Z"),
        worked("d", "2026-12-01T08:00:00Z"),
        live("n", made("n", { needs_human: "look", last_interaction: "2026-11-01T00:00:00Z" })),
    ];
    const order = (sort: CardSort, changed: Record<string, string>) => (
        visibleSessions(items, "active", "", sort, changed).map((item) => item.dir)
    );

    it("is the last work while he changed none of them", () => {
        expect(order("changed", {})).toEqual(["b", "a", "c", "d", "n"]);
    });

    it("puts the sessions he changed first, the most recent change first", () => {
        const changed = { d: "2026-12-03T09:00:00.000Z", c: "2026-12-03T09:05:00.000Z" };
        expect(order("changed", changed)).toEqual(["c", "d", "b", "a", "n"]);
    });

    it("holds across the states: a session that needs him stands where his change puts it", () => {
        const changed = { d: "2026-12-03T09:00:00.000Z", n: "2026-12-03T08:00:00.000Z" };
        expect(order("changed", changed)).toEqual(["d", "n", "b", "a", "c"]);
    });

    it("leaves the other sorts as they were", () => {
        const changed = { d: "2026-12-03T09:00:00.000Z" };
        expect(order("worked", changed)).toEqual(["b", "a", "c", "d", "n"]);
        expect(order("needs", changed)).toEqual(["n", "b", "a", "c", "d"]);
    });
});

describe("the state text of a row", () => {
    const state = (item: ListedSession) => listRow(item, NOW, {}).state;

    it("is why the session needs him, in the warn tone", () => {
        const needs = state(live("s1", made("s1", { needs_human: "approve the copy" })));
        expect(needs).toMatchObject({ text: "approve the copy", tone: "warn" });
        expect(needs.tip).toBe("approve the copy");
        // The lead's question to him stands before the session's needs-you line.
        const refund = state(fixture("s17-refund-flow"));
        expect(refund).toMatchObject({
            text: "Which of the 4 do you want me to build, and has the dat…", tone: "warn",
        });
        expect(refund.tip).toBe(
            "Which of the 4 do you want me to build, and has the data team agreed to the "
            + "one-table change?",
        );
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
            .toMatchObject({ text: "setup failed: web · npm install", tone: "fail" });
        const failed = listRow(fixture("s252-setup-failed"), NOW, {});
        expect(failed.mark).toBe("failed");
        expect(failed.label).toContain("needs you: setup failed: web · npm install");
        expect(state(fixture("s234-stalled")).tone).toBe("warn");
        expect(state(fixture("s234-stalled")).text).toMatch(/^stalled/);
        expect(state(fixture("s215-paused-spend")))
            .toMatchObject({ text: "paused at the spending limit", tone: "warn" });
    });

    it("is a step that does nothing as a stall is: a warning that is not his turn", () => {
        const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
        const call = {
            kind: "tool", since: ago(3), tool: "bash", summary: "cd ui && node look.mjs",
            step_since: ago(40),
        } as const;
        const idle = made("s1", { agents: RUNNING });
        idle.activity = { lead: { ...call, step: { kind: "idle", since: ago(16) } } };
        expect(state(live("s1", idle))).toMatchObject({
            text: "step idle 16 min: bash cd ui && node look.mjs", tone: "warn",
        });
        expect(listRow(live("s1", idle), NOW, {}).mark).toBe("seen");
        // As a stalled model today: not in Needs you, and no stop of the jump to the next.
        expect(sessionState(idle)).toBe("working");
        expect(sessionState(fixture("s234-stalled").view)).toBe("working");
        expect(nextNeeding([["s1", idle]], undefined)).toBeUndefined();
        // A worker's idle step is the session's line too.
        const worker = made("s2", { agents: RUNNING });
        worker.activity = { engine: { ...call, step: { kind: "idle", since: ago(20) } } };
        expect(state(live("s2", worker)).text).toMatch(/^step idle 20 min: bash cd ui/);
        // Under the bound, and when activity returned, the row reads as any call.
        const young = made("s3", { agents: RUNNING });
        young.activity = { lead: { ...call, step: { kind: "idle", since: ago(14) } } };
        expect(state(live("s3", young))).toMatchObject({
            text: "bash cd ui && node look.mjs · 40 min", tone: "plain",
        });
        // A sleep on purpose is plain, however long the agent has been silent.
        const asleep = made("s4", { agents: RUNNING });
        const until = new Date(2026, 11, 1, 14, 20).toISOString();
        asleep.activity = {
            lead: {
                kind: "tool", since: ago(40), tool: "bash", summary: "sleep 7200",
                step_since: ago(40), step: { kind: "sleeping", until },
            },
        };
        expect(state(live("s4", asleep))).toEqual({
            text: "sleeping until 14:20 (sleep 7200)", tone: "plain",
            tip: "sleeping until 14:20 (sleep 7200)",
        });
        expect(listRow(live("s4", asleep), NOW, {}).mark).toBeNull();
    });

    it("is a failed stack in the fail tone, under a warning and over what it does", () => {
        const failed = made("s1", { agents: RUNNING });
        failed.stack = { ...failed.stack, state: "failed" };
        failed.activity = {
            lead: { kind: "tool", summary: "pnpm test", since: "2026-12-01T11:58:00Z" },
        };
        const row = state(live("s1", failed));
        expect(row).toMatchObject({ text: "stack failed", tone: "fail" });
        expect(listRow(live("s1", failed), NOW, {}).mark).toBe("failed");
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

    it("draws the gear only when the line is the line of a setup that runs", () => {
        const gears = Object.fromEntries(setupDemoSessions().map((item) => {
            const row = listRow(live(item.summary.dir, item), NOW, {});
            return [row.state.text.split(":")[0], row.settingUp];
        }));
        // A working lead's line is its own with the setup as a suffix; a failed setup warns.
        expect(gears).toMatchObject({ "setting up": true, "setup failed": false });
        expect(Object.values(gears).filter((gear) => gear)).toHaveLength(1);
    });

    it("is the age for an archived session, whatever it did last", () => {
        const archived = { ...fixture("s17-refund-flow"), archived: true };
        expect(listRow(archived, NOW, {})).toMatchObject({
            state: { tone: "dim" }, mark: null, working: false, stack: null,
        });
    });
});

describe("the right end of a row", () => {
    const pull = (number: number, checks: "green" | "red" = "green") => ({
        repo: "web", number, url: `https://github.com/acme/web/pull/${number}`,
        state: "open" as const, checks,
    });

    const counts = (item: ListedSession) => (
        listRow(item, NOW, {}).marks.map((mark) => [mark.state, mark.count, mark.tone])
    );

    it("has a mark per state of its pull requests, and says when a check fails", () => {
        const refund = fixture("s17-refund-flow");
        expect(counts(refund)).toEqual([
            ["open", 5, "fail"], ["merged", 10, "merged"], ["closed", 4, "dim"],
        ]);
        expect(listRow(refund, NOW, {}).factsTip).toContain("closed");
        expect(listRow(refund, NOW, {}).factsTip).toContain("merged");
        const quiet = made("s1");
        quiet.changes = [change("c1", { state: "PR open", prs: [pull(7)] })];
        expect(counts(live("s1", quiet))).toEqual([["open", 1, "ok"]]);
    });

    it("has the merged mark alone when every one is merged, and none without one", () => {
        expect(counts(fixture("s229-dogfood"))).toEqual([["merged", 1, "merged"]]);
        expect(listRow(fixture("s229-dogfood"), NOW, {}).factsTip).toContain("1 merged");
        expect(listRow(live("s1", made("s1")), NOW, {}).marks).toEqual([]);
    });

    it("shows the stack only while it is up or starting", () => {
        expect(listRow(live("s1", made("s1", {}, "up")), NOW, {}).stack).toBe("up");
        const starting = listRow(fixture("s253-stack-starting"), NOW, {});
        expect(starting.stack).toBe("starting");
        expect(starting.factsTip).toContain("spinning up");
        expect(starting.label).toContain(". spinning up. ");
        expect(`${starting.factsTip} ${starting.label}`).not.toContain("stack starting");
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

describe("the mark before a row's state text", () => {
    it("is filled until he has seen the line, a ring after, and filled for a new line", () => {
        const refund = fixture("s17-refund-flow");
        const line = needsHuman(refund.view) ?? "";
        expect(listRow(refund, NOW, {}).mark).toBe("needs");
        expect(listRow(refund, NOW, { [refund.dir]: line }).mark).toBe("seen");
        expect(listRow(refund, NOW, { [refund.dir]: "an older line" }).mark).toBe("needs");
        expect(listRow(live("s1", made("s1")), NOW, {}).mark).toBeNull();
    });
});

describe("the row for a screen reader", () => {
    it("says the title, the state and the counts in words", () => {
        const refund = fixture("s17-refund-flow");
        expect(listRow(refund, NOW, {}).label).toBe(
            "Refund flow. working. needs you: "
            + "Which of the 4 do you want me to build, and has the dat…, not seen yet. "
            + "5 open pull requests, a check fails. 10 merged pull requests. "
            + "4 closed pull requests. stack up. cost $9.78",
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

describe("running subagents on a session row", () => {
    const runningFish = (count: number) => Array.from({ length: count }, (_, index) => ({
        run: "r1", step: index, agent: "builder", persona: null, state: "running" as const,
        model: "google/gemini-4-neon", tokens: 5000, usd: 0.12,
        started: "2026-12-01T11:56:00Z", ended: null, last_activity: "2026-12-01T11:59:00Z",
        transcript: true,
    }));

    it("turns the blade and shows short words on line 2 when room allows, no 2nd mark", () => {
        const s = made("s1");
        s.subagents = runningFish(2);
        const row = listRow(live("s1", s), NOW, {});
        expect(row.working).toBe(true);
        expect(row.mark).toBeNull();
        expect(row.subagents).toBe("2 builders running");

        const wide = fittedMarks(row.marks, { width: 280, cost: row.cost });
        const wideRoom = rowStateRoom(wide.shown, { width: 280, cost: row.cost }, false);
        expect(fittedRowState(row, wideRoom)).toMatchObject({
            text: "2 builders running", tone: "plain",
        });

        // Without enough room, falls back to the short age and keeps subagents in tip.
        const narrow = fittedRowState(row, 40);
        expect(narrow.text).toBe("4 min ago");
        expect(narrow.tone).toBe("dim");
        expect(narrow.tip).toContain("2 builders running");
    });

    it("appends to another state text only when both fit in the available room", () => {
        const s = made("s1", { agents: RUNNING });
        s.activity = {
            lead: {
                kind: "tool", tool: "bash", summary: "pytest -q",
                since: "2026-12-01T11:59:30Z",
            },
        };
        s.subagents = runningFish(1);
        const row = listRow(live("s1", s), NOW, {});
        expect(fittedRowState(row, 260).text).toBe("bash pytest -q · builder running");
        expect(fittedRowState(row, 100).text).toBe("bash pytest -q");
        expect(fittedRowState(row, 100).tip).toContain("builder running");
    });
});

describe("the height of a row", () => {
    it("is one constant: two lines", () => {
        expect(ROW_PX).toBe(44);
    });
});

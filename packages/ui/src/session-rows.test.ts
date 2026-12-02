// Goal: a row of the main view says what the session's card says, cell by cell, and leaves
// out only what its group label says already; the rows are grouped by who has to act, with
// the sort holding inside a group. Method: `rowCells` beside `cardFace` on the same views.
import { describe, expect, it } from "vitest";

import type { ChangeView, SessionView } from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import { cardFace, DEFAULT_CARDS, type ListedSession } from "./session-cards.ts";
import { ROW_SORTS, rowCells, rowGroups, rowsChoice } from "./session-rows.ts";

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

describe("the cells of a row", () => {
    it("are the card's facts: title, project, counts, stack, cost and when", () => {
        const quiet = made("s1", {}, "up");
        const face = cardFace(quiet, NOW);
        const cells = rowCells(quiet, NOW);
        expect(cells).toEqual({
            title: "Title of s1",
            project: "webshop",
            state: "quiet",
            now: null,
            prs: face.prs,
            stack: "up",
            cost: face.cost,
            costWarn: face.costWarn,
            worked: "4 min ago",
        });
        const bare = made("s2");
        delete bare.summary.session.project;
        expect(rowCells(bare, NOW).project).toBeNull();
        const failed = made("s3");
        failed.stack = { ...failed.stack, state: "failed" };
        expect(rowCells(failed, NOW).stack).toBe("failed");
    });

    it("gives the card's activity line for a session that works", () => {
        const working = made("s1", { agents: RUNNING });
        working.activity = {
            lead: { kind: "tool", summary: "pnpm test", since: "2026-12-01T11:58:00Z" },
        };
        const line = cardFace(working, NOW).activity;
        expect(line).not.toBeNull();
        expect(rowCells(working, NOW)).toMatchObject({
            state: "working",
            now: { text: line?.text, full: line?.full, warn: false },
        });
    });

    it("gives the reason alone for a session that needs him: the group says the rest", () => {
        const needs = made("s1", { needs_human: "verify locally (web#90)" });
        expect(cardFace(needs, NOW).activity?.text).toBe("needs you: verify locally (web#90)");
        expect(rowCells(needs, NOW)).toMatchObject({
            state: "needs",
            now: { text: "verify locally (web#90)", warn: true },
        });
        const asked = made("s2");
        asked.waiting_on_operator = {
            since: "2026-12-01T11:00:00Z", agent: "lead", excerpt: "Which bank?",
        };
        expect(rowCells(asked, NOW).now).toMatchObject({ text: "Which bank?", warn: true });
    });

    it("gives the reason also while the lead of that session still works", () => {
        const both = made("s1", { needs_human: "approve the copy", agents: RUNNING });
        both.activity = {
            lead: { kind: "tool", summary: "pnpm test", since: "2026-12-01T11:58:00Z" },
        };
        // The card shows the running tool; the row is in Needs you and says why.
        expect(cardFace(both, NOW).activity?.needsYou).toBe(false);
        expect(rowCells(both, NOW).now).toEqual({
            text: "approve the copy", full: "approve the copy", warn: true,
        });
    });

    it("counts a pull request that needs him as open in a Needs you row", () => {
        const needs = made("s1", { needs_human: "verify locally (web#90)" });
        const pull = (number: number) => ({
            repo: "web", number, url: `https://github.com/acme/web/pull/${number}`,
            state: "open" as const,
        });
        needs.changes = [
            change("c1", { state: "PR open", needs_human: "verify", prs: [pull(90)] }),
            change("c2", { state: "PR open", prs: [pull(91)] }),
        ];
        const words = (bits: { text: string }[]) => bits.map((bit) => bit.text);
        expect(words(cardFace(needs, NOW).prs)).toContain("needs you");
        const row = rowCells(needs, NOW).prs;
        expect(words(row)).toEqual(["open"]);
        // No pull request is lost: the counts of the card and of the row are the same sum.
        const total = (bits: { count: number }[]) => bits.reduce((sum, bit) => sum + bit.count, 0);
        expect(total(row)).toBe(total(cardFace(needs, NOW).prs));
    });
});

describe("the groups of the rows", () => {
    const items: ListedSession[] = [
        { dir: "s1", view: made("s1", { title: "B", agents: RUNNING }), archived: false },
        { dir: "s2", view: made("s2", { title: "C", needs_human: "look" }), archived: false },
        { dir: "s3", view: made("s3", { title: "A" }), archived: false },
        { dir: "s4", view: made("s4", { title: "A2", agents: RUNNING }), archived: false },
        { dir: "s0", view: made("s0", { title: "Old" }), archived: true },
    ];
    const dirs = (groups: ReturnType<typeof rowGroups>) =>
        groups.map((group) => [group.label, group.items.map((item) => item.dir)]);

    it("are Needs you, Working and Quiet, without the archived sessions", () => {
        expect(dirs(rowGroups(items, DEFAULT_CARDS, ""))).toEqual([
            ["Needs you", ["s2"]], ["Working", ["s1", "s4"]], ["Quiet", ["s3"]],
        ]);
    });

    it("keep the sort inside each group", () => {
        const byName = rowGroups(items, { filter: "active", sort: "name" }, "");
        expect(dirs(byName)[1]).toEqual(["Working", ["s4", "s1"]]);
    });

    it("follow the search and the filter, and show the archive as one group", () => {
        expect(dirs(rowGroups(items, DEFAULT_CARDS, "title of s3"))).toEqual([]);
        expect(dirs(rowGroups(items, DEFAULT_CARDS, "a2"))).toEqual([["Working", ["s4"]]]);
        expect(dirs(rowGroups(items, { filter: "needs", sort: "worked" }, "")))
            .toEqual([["Needs you", ["s2"]]]);
        expect(dirs(rowGroups(items, { filter: "archived", sort: "worked" }, "")))
            .toEqual([["Archived", ["s0"]]]);
        expect(rowGroups([], { filter: "archived", sort: "worked" }, "")).toEqual([]);
    });

    it("do not offer the sort the groups replace", () => {
        expect(ROW_SORTS).not.toContain("needs");
        expect(rowsChoice({ filter: "up", sort: "needs" }))
            .toEqual({ filter: "up", sort: "worked" });
        expect(rowsChoice({ filter: "up", sort: "cost" })).toEqual({ filter: "up", sort: "cost" });
    });
});

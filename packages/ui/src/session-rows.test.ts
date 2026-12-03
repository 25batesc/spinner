// Goal: the one line about a session (a row of the switcher, of the sessions list) says what
// the drawer's card says, cell by cell, and leaves out only what its group label says
// already. Method: `rowCells` beside `cardFace` on the same views.
import { describe, expect, it } from "vitest";

import type { ChangeView, SessionView } from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import { cardFace } from "./session-cards.ts";
import { rowCells } from "./session-rows.ts";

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
    it("are the title, the state, the line and the pull-request counts", () => {
        const quiet = made("s1", {}, "up");
        const face = cardFace(quiet, NOW);
        expect(rowCells(quiet, NOW)).toEqual({
            title: "Title of s1", state: "quiet", now: null, prs: face.prs,
        });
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

    it("drops the markdown marks of a needs-you line: a row is plain text", () => {
        const needs = made("s1", { needs_human: "**Still waiting** for `web#90`, __you__" });
        expect(rowCells(needs, NOW).now).toMatchObject({
            text: "Still waiting for web#90, you", full: "Still waiting for web#90, you",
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

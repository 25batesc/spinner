// Goal: the conveyor plays for a pull request that becomes merged while the panel shows it,
// and for nothing else. Method: a snapshot of one view, then the groups of the next view.
import { describe, expect, it } from "vitest";
import type { ChangePr, ChangeView, PrState, SessionView } from "@spinner/protocol";

import { departedGroups, mergeSnapshot, mergedGroups } from "./merge-moment.ts";

function pr(number: number, state: PrState): ChangePr {
    return { repo: "webshop", number, url: null, state };
}

function change(id: string, group: string | null, prs: ChangePr[]): ChangeView {
    return {
        id, title: id, branch: `feat/${id}`, current: false, state: "in review",
        stage: "peer-review", needs_human: null, prs, on: null, group,
        started: "2026-12-04T09:00:00Z", ended: null,
    };
}

function view(dir: string, changes: ChangeView[]): SessionView {
    return {
        summary: { dir, path: "/x", session: { title: "Refunds" } },
        kind: "session", board: null, stack: { state: "down" }, changes,
    } as unknown as SessionView;
}

const BEFORE = view("s17-refund-flow", [
    change("c1", "g1", [pr(412, "open"), pr(87, "open")]),
    change("c2", "g2", [pr(90, "draft")]),
    change("c3", null, [pr(77, "open")]),
    change("c4", "g1", [pr(60, "merged")]),
]);

function after(states: Record<number, PrState>): SessionView {
    const changes = (BEFORE.changes ?? []).map((item) => ({
        ...item,
        prs: item.prs.map((one) => ({ ...one, state: states[one.number] ?? one.state })),
    }));
    return view("s17-refund-flow", changes);
}

describe("the merge moment", () => {
    it("names the group of a pull request that was open and is merged now", () => {
        const before = mergeSnapshot(BEFORE);
        expect(mergedGroups(before, after({ 412: "merged" }))).toEqual(["g1"]);
        expect(mergedGroups(before, after({ 90: "merged", 77: "merged" }))).toEqual(["g2", ""]);
    });

    it("names a group once when two of its pull requests merge together", () => {
        const before = mergeSnapshot(BEFORE);
        expect(mergedGroups(before, after({ 412: "merged", 87: "merged" }))).toEqual(["g1"]);
    });

    it("is no moment on a first load, nor for a view that did not change", () => {
        expect(mergedGroups(null, BEFORE)).toEqual([]);
        expect(mergedGroups(mergeSnapshot(BEFORE), BEFORE)).toEqual([]);
    });

    it("is no moment when the panel shows another session", () => {
        const other = view("s18-gift-cards", [change("c1", "g1", [pr(412, "merged")])]);
        expect(mergedGroups(mergeSnapshot(BEFORE), other)).toEqual([]);
    });

    it("is no moment for a pull request the panel first sees merged, nor one that closes", () => {
        const before = mergeSnapshot(BEFORE);
        const arrived = view("s17-refund-flow", [
            ...(BEFORE.changes ?? []), change("c5", "g2", [pr(99, "merged")]),
        ]);
        expect(mergedGroups(before, arrived)).toEqual([]);
        expect(mergedGroups(before, after({ 412: "closed" }))).toEqual([]);
    });

    it("names a group that left the panel when its last pull request merged", () => {
        const before = mergeSnapshot(BEFORE);
        // g2's one pull request merged: no change of g2 is open, so its head is gone.
        expect(departedGroups(before, after({ 90: "merged" }), ["g1"])).toEqual(["g2"]);
        // One of g1's two merged: the group stays, and its own head plays the pass.
        expect(departedGroups(before, after({ 412: "merged" }), ["g1", "g2"])).toEqual([]);
        // Both merged in one read: the group left.
        const both = after({ 412: "merged", 87: "merged" });
        expect(departedGroups(before, both, ["g2"])).toEqual(["g1"]);
    });

    it("names none for a close without a merge, a first load, or another session", () => {
        const before = mergeSnapshot(BEFORE);
        expect(departedGroups(before, after({ 90: "closed" }), ["g1"])).toEqual([]);
        expect(departedGroups(null, after({ 90: "merged" }), ["g1"])).toEqual([]);
        const other = view("s18-gift-cards", [change("c2", "g2", [pr(90, "merged")])]);
        expect(departedGroups(before, other, [])).toEqual([]);
        // The changes in no group are no change group.
        expect(departedGroups(before, after({ 77: "merged" }), ["g1", "g2"])).toEqual([]);
        // The same view again: the pass played once.
        const merged = after({ 90: "merged" });
        expect(departedGroups(mergeSnapshot(merged), merged, ["g1"])).toEqual([]);
    });
});

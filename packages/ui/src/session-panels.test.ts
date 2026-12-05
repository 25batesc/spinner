// Goal: a session with no project has no PRs panel, unless it already holds what the panel
// shows. Method: `hasPrsPanel` on built views and on the fixture's sessions.
import { describe, expect, it } from "vitest";

import type { ChangeView, SessionView } from "@spinner/protocol";

import {
    chromeSessions, initialSessions, initialWorkSessions, session, stackView, view,
} from "../fixture/data.ts";
import { hasPrsPanel } from "./session-panels.ts";

function made(project: string | undefined, partial: Partial<SessionView> = {}): SessionView {
    const base = session({
        id: "s1", slug: "x", title: "Checkout", ...(project === undefined ? {} : { project }),
    });
    return { ...view("s1", base, stackView("s1", "none")), ...partial };
}

function change(partial: Partial<ChangeView>): ChangeView {
    return {
        id: "c1", title: "Checkout", branch: "feat/c1", current: true, state: "empty",
        stage: "building", needs_human: null, prs: [], on: null,
        started: "2026-11-01T00:00:00Z", ended: null, ...partial,
    };
}

describe("the PRs panel of a session", () => {
    it("is there with a project, whatever the session holds", () => {
        expect(hasPrsPanel(made("webshop"), [])).toBe(true);
        expect(hasPrsPanel(made("webshop", { changes: [] }), [])).toBe(true);
    });

    it("is not there without a project: the one empty change is nothing to show", () => {
        expect(hasPrsPanel(made(undefined), [])).toBe(false);
        expect(hasPrsPanel(made(undefined, { changes: [] }), [])).toBe(false);
        expect(hasPrsPanel(made(undefined, { changes: [change({})] }), [])).toBe(false);
        // A stack of its own is not a project.
        expect(hasPrsPanel({ ...made(undefined), stack: stackView("s1", "up") }, [])).toBe(false);
    });

    it("stays without a project for a pull request, a change that is not empty and a group", () => {
        const adopted = change({
            state: "in review",
            prs: [{
                repo: "web", number: 4, url: "https://github.com/acme/web/pull/4", state: "open",
            }],
        });
        expect(hasPrsPanel(made(undefined, { changes: [adopted] }), [])).toBe(true);
        const building = change({ state: "building" });
        expect(hasPrsPanel(made(undefined, { changes: [building] }), [])).toBe(true);
        const merged = change({ state: "merged", current: false });
        expect(hasPrsPanel(made(undefined, { changes: [merged, change({ id: "c2" })] }), []))
            .toBe(true);
        const groups = [{ id: "g1", name: "Refunds", purpose: "" }];
        expect(hasPrsPanel(made(undefined, { groups }), [])).toBe(true);
    });

    it("stays for what a plugin that draws in the panel holds of the session", () => {
        const ticketed = made(undefined, { plugins: { tickets: { linked: [] } } });
        expect(hasPrsPanel(ticketed, ["tickets"])).toBe(true);
        // The plugin is off, or draws no section in the panel: its slice shows nowhere there.
        expect(hasPrsPanel(ticketed, [])).toBe(false);
        expect(hasPrsPanel(ticketed, ["board"])).toBe(false);
    });

    it("sorts the fixture's sessions: every one with a project, and the adopted ones", () => {
        const sessions = [...initialSessions(), ...initialWorkSessions(), ...chromeSessions()];
        const shown = (dir: string) => {
            const found = sessions.find((entry) => entry.summary.dir === dir);
            return found === undefined ? undefined : hasPrsPanel(found, []);
        };
        expect(shown("s17-refund-flow")).toBe(true);
        expect(shown("s210-csv-export")).toBe(false);
        expect(shown("s220-maze")).toBe(false);
        expect(shown("s221-platform")).toBe(true);
        for (const entry of sessions) {
            if (entry.summary.session.project !== undefined) {
                expect(hasPrsPanel(entry, [])).toBe(true);
            }
        }
    });
});

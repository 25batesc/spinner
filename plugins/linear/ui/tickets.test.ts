// Goal: what the plugin puts in the base's slots. Each pull request gets its ticket's badge
// and a group its parent's; the Tickets tab lists the tickets by unit of work; the
// sessions search gets a ticket's id and title; a project's card and page name its team.
// Method: the plugin's pure functions on views whose `plugins.linear` is the session's
// block. That the base draws what a slot answers is the base's own test, with a plugin of
// its own.
import { describe, expect, it } from "vitest";
import type { ChangePr, ChangeView, ProjectView, SessionView } from "@spinner/protocol";
import { fixtureView } from "@spinner/ui/plugin-fixture";

import type { SessionLinear } from "../protocol/linear.ts";
import { plugin } from "./index.ts";
import {
    TICKET_ICON, groupChips, groupTicket, namedTicket, openTicketCount, prChips, prTicket,
    projectChips, projectFacts, searchTerms, ticketUnits,
} from "./tickets.ts";

function change(over: Partial<ChangeView>): ChangeView {
    return {
        id: "c1", title: "Parallel exports", branch: "feat/exports", current: false,
        state: "in review", stage: "peer-review", needs_human: null, prs: [], on: null,
        started: "2026-11-12T09:00:00Z", ended: null,
        ...over,
    };
}

const OPEN_PR: ChangePr = {
    repo: "backend", number: 482, url: "https://github.com/acme/backend/pull/482",
    state: "open", checks: "green", threads: { bots_open: 1, humans_open: 1, resolved: 3 },
    diff: { files: 4, additions: 84, deletions: 31 },
};

function view_with(changes: ChangeView[], linear?: SessionLinear): SessionView {
    const base = fixtureView("s9-exports", "Exports");
    return { ...base, changes, ...(linear === undefined ? {} : { plugins: { linear } }) };
}

describe("the Linear tickets of the pull requests", () => {
    const ticket = (number: number, state: string, parent: string | null = null) => ({
        id: `i${number}`, identifier: `GKA-${number}`, title: `ticket ${number}`, state, parent,
        url: `https://linear.app/knit/issue/GKA-${number}`, synced: "",
    });
    const api_url = "https://github.com/acme/api/pull/87";
    const api = { ...OPEN_PR, repo: "api", number: 87, url: api_url };
    const LANDED_URL = "https://github.com/acme/backend/pull/9";
    const both = change({ id: "c1", prs: [OPEN_PR, api], group: "g1" });
    const landed = change({
        id: "c2", state: "merged",
        prs: [{ ...OPEN_PR, number: 9, state: "merged", url: LANDED_URL }],
    });
    const linear = {
        prs: {
            [OPEN_PR.url ?? ""]: ticket(2, "In Review", "GKA-1"),
            [api.url]: ticket(3, "In Progress", "GKA-1"),
            [LANDED_URL]: ticket(4, "In Dev Env"),
        },
        parents: { g1: ticket(1, "In Progress") },
    };
    const view: SessionView = {
        ...view_with([landed, both], linear),
        groups: [{ id: "g1", name: "Exports", purpose: "Export every list" }],
    };

    it("gives each pull request its ticket, and a group its parent ticket", () => {
        expect(both.prs.map((pr) => [pr.repo, prTicket(view, pr)?.identifier ?? null]))
            .toEqual([["backend", "GKA-2"], ["api", "GKA-3"]]);
        expect(prTicket(view, landed.prs[0] ?? null)?.identifier).toBe("GKA-4");
        expect(groupTicket(view, "g1")?.identifier).toBe("GKA-1");
        // A session without tickets has none to show, and a change without a pull request.
        expect(prTicket(view_with([both]), OPEN_PR)).toBeNull();
        expect(prTicket(view, null)).toBeNull();
    });

    it("draws the ticket as the row's badge and the parent as the headline's", () => {
        expect(prChips(view, both, OPEN_PR)).toEqual({
            line: [{
                key: "GKA-2", text: "GKA-2", href: "https://linear.app/knit/issue/GKA-2",
                title: "GKA-2 in Linear: In Review", icon: TICKET_ICON,
            }],
            after: [],
        });
        expect(groupChips(view, "g1").map((chip) => chip.text)).toEqual(["GKA-1"]);
        expect(groupChips(view, "")).toEqual([]);
        expect(prChips(view_with([both]), both, OPEN_PR)).toEqual({ line: [], after: [] });
    });

    it("lists the tickets across sessions by unit of work, the open units first", () => {
        const sessions: [string, SessionView][] = [
            ["s9-exports", view], ["s1-none", view_with([both])],
        ];
        const units = ticketUnits(sessions);
        expect(units.open).toHaveLength(1);
        // The number beside the Tickets tab: the tickets of the open units.
        expect(openTicketCount(sessions)).toBe(2);
        expect(openTicketCount([])).toBe(0);
        expect(units.open[0]).toMatchObject({
            dir: "s9-exports", session: "Exports", parent: { identifier: "GKA-1" }, done: false,
        });
        expect(units.open[0]?.rows.map((row) => [
            row.ticket.identifier, row.ticket.state, row.pr?.name, row.pr?.status.text,
        ])).toEqual([
            ["GKA-2", "In Review", "backend #482", "in review"],
            ["GKA-3", "In Progress", "api #87", "in review"],
        ]);
        // A unit whose pull requests all ended is done; its ticket keeps Linear's state.
        const done = units.done.map((unit) => {
            const row = unit.rows[0];
            return [unit.parent, row?.ticket.state, row?.pr?.status.text];
        });
        expect(done).toEqual([[null, "In Dev Env", "merged"]]);
    });

    it("shows a linked ticket on a row whose branch names it, and lists it with the session",
        () => {
            const linked = {
                id: "i2688", identifier: "GKA-2688", title: "Weighting schemes",
                url: "https://linear.app/knit/issue/GKA-2688", state: "In Progress",
                state_type: "started", assignee: "Sam", linked_by: "operator" as const,
                at: "2026-12-01T00:00:00Z",
            };
            const named = change({
                id: "c9", branch: "feat/gka-2688-admin", prs: [OPEN_PR],
            });
            const withLinked = view_with([named], { prs: {}, parents: {}, linked: [linked] });
            expect(namedTicket(withLinked, named, OPEN_PR)?.identifier).toBe("GKA-2688");
            expect(prTicket(withLinked, OPEN_PR)).toBeNull();
            expect(prChips(withLinked, named, OPEN_PR).after.map((chip) => chip.text))
                .toEqual(["GKA-2688"]);
            const units = ticketUnits([["s9-exports", withLinked]]);
            expect(units.open[0]?.rows[0]).toMatchObject({
                ticket: { identifier: "GKA-2688" }, tie: "linked",
            });
        },
    );
});

describe("what the plugin answers the base's other slots", () => {
    it("gives the sessions search a linked ticket's id and title", () => {
        const linked = view_with([], {
            prs: {},
            parents: {},
            linked: [{
                id: "i1", identifier: "GKA-2688", title: "Weighting schemes",
                url: "https://linear.app/x", state: "In Progress", state_type: "started",
                assignee: null, linked_by: "operator" as const, at: "2026-12-01T00:00:00Z",
            }],
        });
        expect(searchTerms(linked)).toEqual(["GKA-2688", "Weighting schemes"]);
        // Without the slice, as when the plugin is off, it has nothing to add.
        expect(searchTerms(view_with([]))).toEqual([]);
    });

    it("puts the Linear chip on a project's card and its team on the project's page", () => {
        const project = (name: string, plugins?: ProjectView["plugins"]): ProjectView => ({
            name, path: `/home/projects/${name}/spinner.yaml`, source: "home", repos: [],
            services: [], ...(plugins === undefined ? {} : { plugins }),
        });
        const atlas = project("atlas", { linear: { team: "GKA", labels: { api: "API" } } });
        expect(projectChips(atlas)).toEqual(["Linear GKA"]);
        expect(projectChips(project("notes"))).toEqual([]);
        const page = {
            base: "main", repos: [], services: [], database: null,
            pipeline: {
                write_repos: [], bot_logins: [], merge_queue: "none" as const,
                approval_check: null, slack_channel: null, slack_post: "confirm" as const,
            },
        };
        expect(projectFacts({ ...page, plugins: atlas.plugins ?? {} })).toEqual([
            { label: "Linear", text: "team GKA, labels api: API" },
        ]);
        expect(projectFacts(page)).toEqual([{ label: "Linear", text: "No linear block" }]);
    });

    it("adds one tab of the main view, Tickets, no dock panel and no setting of its own", () => {
        expect(plugin.mainTabs?.map((tab) => [tab.id, tab.label]))
            .toEqual([["tickets", "Tickets"]]);
        expect(plugin.panels).toBeUndefined();
        expect(plugin.SettingsSection).toBeUndefined();
    });
});

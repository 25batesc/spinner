// Goal: what the plugin puts in the base's slots. Each row of the PR table gets its ticket's
// badge and a group its parent's; the Tickets panel lists the tickets by unit of work; the
// sessions search finds a session by a ticket; a project's card and page name its team; the
// switch reads and writes one key of the settings. Method: the pure functions on views
// whose `plugins.linear` is the session's block, and the base's own helpers with the plugin
// registered, as `main.tsx` registers it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SETTINGS_DEFAULT } from "@spinner/protocol";
import type { ChangePr, ChangeView, ProjectView, SessionView, Settings } from "@spinner/protocol";
import { session, stackView, view as fixtureView } from "@spinner/ui/fixture/data.ts";
import { prTableGroups, prTableRows } from "@spinner/ui/src/changes.ts";
import { allPanels, parseState } from "@spinner/ui/src/dock.ts";
import { setUiPlugins } from "@spinner/ui/src/plugins.ts";
import { filterCards, projectCards } from "@spinner/ui/src/projects-hub.ts";
import { matchesQuery } from "@spinner/ui/src/session-cards.ts";

import type { SessionLinear } from "../protocol/linear.ts";
import { plugin } from "./index.ts";
import {
    groupChips, groupTicket, linearSwitchOn, namedTicket, prChips, prTicket, projectFacts,
    ticketUnits, withLinearEnabled,
} from "./tickets.ts";

beforeAll(() => {
    setUiPlugins([plugin]);
});

afterAll(() => {
    setUiPlugins([]);
});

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
    const base = fixtureView(
        "s9-exports",
        session({ id: "s9", slug: "exports", title: "Exports" }),
        stackView("s9", "down"),
    );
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

    it("gives each row of the PR table its ticket, and a group its parent ticket", () => {
        const rows = prTableRows(view, new Date());
        expect(rows.open.map((row) => [row.name, prTicket(view, row.pr)?.identifier ?? null]))
            .toEqual([["backend #482", "GKA-2"], ["api #87", "GKA-3"]]);
        expect(prTicket(view, rows.finished[0]?.pr ?? null)?.identifier).toBe("GKA-4");
        const group = prTableGroups(view, new Date())[0]?.key ?? "";
        expect(groupTicket(view, group)?.identifier).toBe("GKA-1");
        // A session without tickets has none to show.
        const bare = view_with([both]);
        expect(prTicket(bare, prTableRows(bare, new Date()).open[0]?.pr ?? null)).toBeNull();
    });

    it("draws the ticket as the row's badge and the parent as the headline's", () => {
        const row = prTableRows(view, new Date()).open[0];
        expect(row === undefined ? null : prChips(view, row.change, row.pr)).toEqual({
            line: [{
                key: "GKA-2", text: "GKA-2", href: "https://linear.app/knit/issue/GKA-2",
                title: "GKA-2 in Linear: In Review", icon: plugin.panels[0]?.icon,
            }],
            after: [],
        });
        expect(groupChips(view, "g1").map((chip) => chip.text)).toEqual(["GKA-1"]);
        expect(groupChips(view, "")).toEqual([]);
        expect(prChips(view_with([both]), both, OPEN_PR)).toEqual({ line: [], after: [] });
    });

    it("lists the tickets across sessions by unit of work, the open units first", () => {
        const units = ticketUnits([["s9-exports", view], ["s1-none", view_with([both])]]);
        expect(units.open).toHaveLength(1);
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
            const row = prTableRows(withLinked, new Date()).open[0];
            expect(namedTicket(withLinked, named, row?.pr ?? null)?.identifier).toBe("GKA-2688");
            expect(prTicket(withLinked, row?.pr ?? null)).toBeNull();
            expect(prChips(withLinked, named, OPEN_PR).after.map((chip) => chip.text))
                .toEqual(["GKA-2688"]);
            const units = ticketUnits([["s9-exports", withLinked]]);
            expect(units.open[0]?.rows[0]).toMatchObject({
                ticket: { identifier: "GKA-2688" }, tie: "linked",
            });
        },
    );
});

describe("the base's helpers with the plugin in the build", () => {
    it("finds a session by a linked ticket's id and title", () => {
        const base = { dir: "s17-refund", view: view_with([]), archived: false };
        const item = {
            ...base,
            view: view_with([], {
                prs: {},
                parents: {},
                linked: [{
                    id: "i1", identifier: "GKA-2688", title: "Weighting schemes",
                    url: "https://linear.app/x", state: "In Progress", state_type: "started",
                    assignee: null, linked_by: "operator" as const, at: "2026-12-01T00:00:00Z",
                }],
            }),
        };
        expect(matchesQuery(item, "GKA-2688")).toBe(true);
        expect(matchesQuery(item, "weighting schemes")).toBe(true);
        expect(matchesQuery(base, "GKA-2688")).toBe(false);
    });

    it("puts the Linear chip on a project's card and its team on the project's page", () => {
        const project = (name: string, plugins?: ProjectView["plugins"]): ProjectView => ({
            name, path: `/home/projects/${name}/spinner.yaml`, source: "home", repos: [],
            services: [], ...(plugins === undefined ? {} : { plugins }),
        });
        const atlas = project("atlas", { linear: { team: "GKA", labels: { api: "API" } } });
        const cards = projectCards([atlas, project("notes")], [], new Date());
        expect(cards.map((card) => [card.name, card.plugins])).toEqual([
            ["atlas", ["Linear GKA"]], ["notes", []],
        ]);
        expect(filterCards(cards, "gka").map((card) => card.name)).toEqual(["atlas"]);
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

    it("adds the Tickets panel to the dock, so a saved layout keeps it", () => {
        expect(allPanels()).toContain("tickets");
        const saved = {
            version: 2,
            tree: { root: { kind: "group", id: "g", panels: ["sessions", "tickets"] } },
        };
        const panels = parseState(saved).tree.root;
        expect(panels.kind === "group" && panels.panels).toEqual(["sessions", "tickets"]);
    });
});

describe("the switch in Settings", () => {
    const BASE: Settings = { theme: "dark", agents: { github: "guarded" } };

    it("treats a missing Linear switch as on, and writes false without dropping GitHub", () => {
        expect(linearSwitchOn(SETTINGS_DEFAULT)).toBe(true);
        expect(linearSwitchOn({ theme: "system", integrations: {} })).toBe(true);
        const off = withLinearEnabled(BASE, false);
        expect(off.integrations?.["linear"]?.["enabled"]).toBe(false);
        expect(off.agents?.github).toBe("guarded");
        expect(linearSwitchOn(off)).toBe(false);
    });
});

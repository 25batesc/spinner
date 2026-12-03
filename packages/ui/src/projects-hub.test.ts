// Goal: a hub card names the facts the list serves, newest use first, and search keeps only
// the cards whose name, repo or plugin matches. A card that said nothing would fail these.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectView } from "@spinner/protocol";

import { EMPTY_PLUGIN } from "./plugin-stub.ts";
import { setUiPlugins } from "./plugins.ts";
import { filterCards, ownProject, projectCards, type ProjectUse } from "./projects-hub.ts";

const NOW = new Date("2026-11-30T12:00:00Z");

function project(partial: Partial<ProjectView> & Pick<ProjectView, "name">): ProjectView {
    return {
        path: `/home/projects/${partial.name}/spinner.yaml`,
        source: "home",
        repos: [],
        services: [],
        ...partial,
    };
}

const ATLAS = project({
    name: "atlas",
    repos: ["web", "api", "worker"],
    services: ["web", "api", "db"],
    repo_bases: [
        { key: "web", base: "main" },
        { key: "api", base: "develop" },
        { key: "worker", base: "main" },
    ],
    preview_services: ["web"],
    plugins: { tracker: { team: "ENG" } },
});

const NOTES = project({
    name: "notes",
    repos: ["notes"],
    services: [],
    repo_bases: [{ key: "notes", base: "main" }],
    preview_services: [],
});

// A plugin of the build puts a chip on the card of a project whose spec has its block.
beforeAll(() => {
    setUiPlugins([{
        ...EMPTY_PLUGIN,
        projectChips: (shown) => (shown.plugins?.["tracker"] === undefined ? [] : ["Tracker ENG"]),
    }]);
});

afterAll(() => {
    setUiPlugins([]);
});

describe("projectCards", () => {
    const uses: ProjectUse[] = [
        { project: "notes", at: "2026-11-30T11:00:00Z" },
        { project: "atlas", at: "2026-11-28T11:00:00Z" },
        { project: "atlas", at: "2026-11-30T11:50:00Z" },
        { project: "other", at: "2026-11-30T11:59:00Z" },
    ];

    it("sorts last used first and says the repos, services, sessions and plugin chip", () => {
        const cards = projectCards([NOTES, ATLAS, project({ name: "quiet" })], uses, NOW);
        expect(cards.map((card) => card.name)).toEqual(["atlas", "notes", "quiet"]);
        const atlas = cards[0];
        expect(atlas?.letter).toBe("A");
        expect(atlas?.repos).toEqual([
            { key: "web", base: "main" },
            { key: "api", base: "develop" },
            { key: "worker", base: "main" },
        ]);
        expect(atlas?.servicesLabel).toBe("3 services, 1 preview");
        expect(atlas?.sessions).toBe(2);
        expect(atlas?.plugins).toEqual(["Tracker ENG"]);
        expect(cards[1]?.plugins).toEqual([]);
        expect(atlas?.lastUsedLabel).toBe("Last used 10 min ago");
        expect(cards[2]?.lastUsedLabel).toBe("Not used yet");
        expect(cards[1]?.servicesLabel).toBe("No services");
    });

    it("knows a first run: no project but the examples that come with Spinner", () => {
        const example = project({ name: "sample-stack", source: "examples" });
        expect(ownProject([])).toBe(false);
        expect(ownProject([example])).toBe(false);
        expect(ownProject([example, NOTES])).toBe(true);
        expect(ownProject([project({ name: "relay", source: "local" })])).toBe(true);
    });

    it("searches the name, a repo and a plugin, and a blank query keeps every card", () => {
        const cards = projectCards([ATLAS, NOTES], [], NOW);
        expect(filterCards(cards, "  ").map((card) => card.name)).toEqual(["atlas", "notes"]);
        expect(filterCards(cards, "develop").map((card) => card.name)).toEqual(["atlas"]);
        expect(filterCards(cards, "eng").map((card) => card.name)).toEqual(["atlas"]);
        expect(filterCards(cards, "missing")).toEqual([]);
    });
});

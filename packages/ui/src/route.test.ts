import { describe, expect, it } from "vitest";

import {
    formatRoute, MAIN_ROUTE, parseRoute, SESSIONS_PAGE, shownPage, type Route,
} from "./route.ts";

const ROUTES: [string, Route][] = [
    ["#/", MAIN_ROUTE],
    ["#/projects", { level: "main", page: { tab: "projects", project: undefined } }],
    ["#/projects/webshop", { level: "main", page: { tab: "projects", project: "webshop" } }],
    ["#/settings", { level: "main", page: { tab: "settings", section: undefined } }],
    ["#/settings/integrations", {
        level: "main", page: { tab: "settings", section: "integrations" },
    }],
    ["#/new", { level: "main", page: { tab: "new" } }],
    ["#/archive/s200-old", { level: "main", page: { tab: "archive", dir: "s200-old" } }],
    ["#/tickets", { level: "main", page: { tab: "plugin", id: "tickets" } }],
    ["#/s/s201-refund-flow", { level: "session", dir: "s201-refund-flow", open: undefined }],
    ["#/s/s201-refund-flow/prs/c4", {
        level: "session", dir: "s201-refund-flow", open: { kind: "pr", change: "c4" },
    }],
    ["#/s/s201-refund-flow/file/notes/refund%20copy.md", {
        level: "session",
        dir: "s201-refund-flow",
        open: { kind: "file", path: "notes/refund copy.md" },
    }],
];

describe("the window's route", () => {
    it.each(ROUTES)("reads %s and writes it back", (hash, route) => {
        expect(parseRoute(hash)).toEqual(route);
        expect(formatRoute(route)).toBe(hash);
    });

    it("opens the main view for a launch without a hash and for the style guide's", () => {
        expect(parseRoute("")).toEqual(MAIN_ROUTE);
        expect(parseRoute("#")).toEqual(MAIN_ROUTE);
        expect(parseRoute("#style")).toEqual(MAIN_ROUTE);
    });

    it("reads a session link without a dir, or an archive link without one, as Sessions", () => {
        expect(parseRoute("#/s")).toEqual(MAIN_ROUTE);
        expect(parseRoute("#/s/")).toEqual(MAIN_ROUTE);
        expect(parseRoute("#/archive")).toEqual(MAIN_ROUTE);
    });

    it("enters the session of a deep link whose tail it does not know", () => {
        expect(parseRoute("#/s/s201/later/thing"))
            .toEqual({ level: "session", dir: "s201", open: undefined });
        expect(parseRoute("#/s/s201/prs"))
            .toEqual({ level: "session", dir: "s201", open: undefined });
    });

    it("keeps a stray percent sign as written", () => {
        expect(parseRoute("#/projects/50%"))
            .toEqual({ level: "main", page: { tab: "projects", project: "50%" } });
    });
});

describe("the page that is drawn", () => {
    const facts = { pluginTabs: ["tickets"], archived: ["s200-old"] };

    it("keeps a plugin's tab while the plugin is on, and falls back to Sessions without it", () => {
        const page = { tab: "plugin", id: "tickets" } as const;
        expect(shownPage(page, facts)).toBe(page);
        expect(shownPage(page, { ...facts, pluginTabs: [] })).toBe(SESSIONS_PAGE);
    });

    it("falls back to Sessions for an archived session that is gone", () => {
        const page = { tab: "archive", dir: "s199-gone" } as const;
        expect(shownPage(page, facts)).toBe(SESSIONS_PAGE);
        expect(shownPage({ tab: "archive", dir: "s200-old" }, facts).tab).toBe("archive");
    });
});

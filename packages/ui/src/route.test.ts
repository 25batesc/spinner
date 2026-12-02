import { describe, expect, it } from "vitest";

import {
    formatRoute, HOME_ROUTE, parseRoute, HOME, shownPage, type Route,
} from "./route.ts";

const ROUTES: [string, Route][] = [
    ["#/", HOME_ROUTE],
    ["#/projects", { show: "page", page: { tab: "projects", project: undefined } }],
    ["#/projects/webshop", { show: "page", page: { tab: "projects", project: "webshop" } }],
    ["#/settings", { show: "page", page: { tab: "settings", section: undefined } }],
    ["#/settings/integrations", {
        show: "page", page: { tab: "settings", section: "integrations" },
    }],
    ["#/archive/s200-old", { show: "page", page: { tab: "archive", dir: "s200-old" } }],
    ["#/tickets", { show: "page", page: { tab: "plugin", id: "tickets" } }],
    ["#/s/s201-refund-flow", { show: "session", dir: "s201-refund-flow", open: undefined }],
    ["#/s/s201-refund-flow/prs/c4", {
        show: "session", dir: "s201-refund-flow", open: { kind: "pr", change: "c4" },
    }],
    ["#/s/s201-refund-flow/file/notes/refund%20copy.md", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "file", path: "notes/refund copy.md" },
    }],
];

describe("the window's route", () => {
    it.each(ROUTES)("reads %s and writes it back", (hash, route) => {
        expect(parseRoute(hash)).toEqual(route);
        expect(formatRoute(route)).toBe(hash);
    });

    it("shows Home for a launch without a hash and for the style guide's", () => {
        expect(parseRoute("")).toEqual(HOME_ROUTE);
        expect(parseRoute("#")).toEqual(HOME_ROUTE);
        expect(parseRoute("#style")).toEqual(HOME_ROUTE);
    });

    it("reads a session link without a dir, or an archive link without one, as Home", () => {
        expect(parseRoute("#/s")).toEqual(HOME_ROUTE);
        expect(parseRoute("#/s/")).toEqual(HOME_ROUTE);
        expect(parseRoute("#/archive")).toEqual(HOME_ROUTE);
    });

    it("still reads the links of the two levels: the composer and Sessions are Home", () => {
        expect(parseRoute("#/new")).toEqual(HOME_ROUTE);
        expect(parseRoute("#/")).toEqual(HOME_ROUTE);
        // A link is written back in today's form.
        expect(formatRoute(parseRoute("#/new"))).toBe("#/");
    });

    it("enters the session of a deep link whose tail it does not know", () => {
        expect(parseRoute("#/s/s201/later/thing"))
            .toEqual({ show: "session", dir: "s201", open: undefined });
        expect(parseRoute("#/s/s201/prs"))
            .toEqual({ show: "session", dir: "s201", open: undefined });
    });

    it("keeps a stray percent sign as written", () => {
        expect(parseRoute("#/projects/50%"))
            .toEqual({ show: "page", page: { tab: "projects", project: "50%" } });
    });
});

describe("the page that is drawn", () => {
    const facts = { pluginTabs: ["tickets"], archived: ["s200-old"] };

    it("keeps a plugin's page while the plugin is on, and falls back to Home without it", () => {
        const page = { tab: "plugin", id: "tickets" } as const;
        expect(shownPage(page, facts)).toBe(page);
        expect(shownPage(page, { ...facts, pluginTabs: [] })).toBe(HOME);
    });

    it("falls back to Home for an archived session that is gone", () => {
        const page = { tab: "archive", dir: "s199-gone" } as const;
        expect(shownPage(page, facts)).toBe(HOME);
        expect(shownPage({ tab: "archive", dir: "s200-old" }, facts).tab).toBe("archive");
    });
});

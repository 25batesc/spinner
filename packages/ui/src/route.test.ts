import { describe, expect, it } from "vitest";

import type { CodeTarget } from "./code-view.ts";
import { LAST_SESSION_KEY, loadLastSession, saveLastSession } from "./last-session.ts";
import {
    formatRoute, HOME_ROUTE, isLaunch, launchRoute, liveRoute, parseRoute, HOME, renamedRoute,
    shownPage, type Route,
} from "./route.ts";

function code(
    path: string, kind: "file" | "dir", first: number | null, last: number | null,
): CodeTarget {
    return { repo: "web", path, kind, first, last };
}

const ROUTES: [string, Route][] = [
    ["#/new", HOME_ROUTE],
    ["#/projects", { show: "page", page: { tab: "projects", project: undefined } }],
    ["#/projects/webshop", { show: "page", page: { tab: "projects", project: "webshop" } }],
    ["#/projects/import", { show: "page", page: { tab: "import" } }],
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
    ["#/s/s201-refund-flow/code/web/src/domain/world/tile.ts", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "code", target: code("src/domain/world/tile.ts", "file", null, null) },
    }],
    ["#/s/s201-refund-flow/code/web/src/my%20notes.md:12", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "code", target: code("src/my notes.md", "file", 12, 12) },
    }],
    ["#/s/s201-refund-flow/code/web/src/a.ts:12-20", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "code", target: code("src/a.ts", "file", 12, 20) },
    }],
    // A file whose name ends in `:12` keeps its name: the colon is encoded, the lines are not.
    ["#/s/s201-refund-flow/code/web/odd%3A12", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "code", target: code("odd:12", "file", null, null) },
    }],
    ["#/s/s201-refund-flow/code/web/src/domain/", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "code", target: code("src/domain", "dir", null, null) },
    }],
    ["#/s/s201-refund-flow/code/web/", {
        show: "session",
        dir: "s201-refund-flow",
        open: { kind: "code", target: code("", "dir", null, null) },
    }],
    // The main checkout of a project's repo, on the project's page.
    ["#/projects/webshop/code/web/", {
        show: "page",
        page: { tab: "projects", project: "webshop", code: code("", "dir", null, null) },
    }],
    ["#/projects/webshop/code/web/src/domain/", {
        show: "page",
        page: { tab: "projects", project: "webshop", code: code("src/domain", "dir", null, null) },
    }],
    ["#/projects/my%20shop/code/web/src/a.ts:12-20", {
        show: "page",
        page: { tab: "projects", project: "my shop", code: code("src/a.ts", "file", 12, 20) },
    }],
];

describe("the window's route", () => {
    it.each(ROUTES)("reads %s and writes it back", (hash, route) => {
        expect(parseRoute(hash)).toEqual(route);
        expect(formatRoute(route)).toBe(hash);
    });

    it("reads an address without a place, and the style guide's, as Home", () => {
        expect(parseRoute("")).toEqual(HOME_ROUTE);
        expect(parseRoute("#")).toEqual(HOME_ROUTE);
        expect(parseRoute("#/")).toEqual(HOME_ROUTE);
        expect(parseRoute("#style")).toEqual(HOME_ROUTE);
    });

    it("gives Home an address of its own, so a reload on Home is not a launch", () => {
        const hash = formatRoute(HOME_ROUTE);
        expect(hash).toBe("#/new");
        expect(isLaunch(hash)).toBe(false);
        expect(parseRoute(hash)).toEqual(HOME_ROUTE);
    });

    it("reads a session link without a dir, or an archive link without one, as Home", () => {
        expect(parseRoute("#/s")).toEqual(HOME_ROUTE);
        expect(parseRoute("#/s/")).toEqual(HOME_ROUTE);
        expect(parseRoute("#/archive")).toEqual(HOME_ROUTE);
    });


    it("enters the session of a deep link whose tail it does not know", () => {
        expect(parseRoute("#/s/s201/later/thing"))
            .toEqual({ show: "session", dir: "s201", open: undefined });
        expect(parseRoute("#/s/s201/prs"))
            .toEqual({ show: "session", dir: "s201", open: undefined });
    });

    it("reads a project's code address without a repo as the project's page", () => {
        expect(parseRoute("#/projects/webshop/code"))
            .toEqual({ show: "page", page: { tab: "projects", project: "webshop" } });
        expect(parseRoute("#/projects/webshop/later"))
            .toEqual({ show: "page", page: { tab: "projects", project: "webshop" } });
        // A project cannot be named `import`: its code address is the import page too.
        expect(parseRoute("#/projects/import/code/web/")).toEqual(parseRoute("#/projects/import"));
    });

    it("keeps a stray percent sign as written", () => {
        expect(parseRoute("#/projects/50%"))
            .toEqual({ show: "page", page: { tab: "projects", project: "50%" } });
    });
});

describe("a launch", () => {
    // He entered `a`, then `b`: what the storage of his window holds at the next launch.
    const stored = new Map<string, string>();
    const storage = {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => {
            stored.set(key, value);
        },
    };
    saveLastSession(storage, "a", new Date("2026-12-02T09:00:00.000Z"));
    saveLastSession(storage, "b", new Date("2026-12-02T09:05:00.000Z"));
    const last = loadLastSession(storage)?.dir;
    const inB: Route = { show: "session", dir: "b", open: undefined };

    it("is an address that names no place", () => {
        expect(["", "#", "#/"].map(isLaunch)).toEqual([true, true, true]);
        expect(["#/new", "#/s/a", "#/settings", "#style"].map(isLaunch))
            .toEqual([false, false, false, false]);
    });

    it("starts on Home while he opened no session", () => {
        expect(launchRoute(loadLastSession({ getItem: () => null, setItem: () => undefined })?.dir))
            .toEqual(HOME_ROUTE);
    });

    it("starts in the session he opened most recently, and stays while it is live", () => {
        const start = launchRoute(last);
        expect(start).toEqual(inB);
        expect([...stored.keys()]).toEqual([LAST_SESSION_KEY]);
        expect(liveRoute(start, ["a", "b"])).toBe(start);
    });

    it("falls back to Home, not to an older session, when the last one is archived or gone", () => {
        expect(liveRoute(launchRoute(last), ["a"])).toEqual(HOME_ROUTE);
        expect(liveRoute(launchRoute(last), [])).toEqual(HOME_ROUTE);
    });

    it("leaves a page and a live session of any address where they are", () => {
        const settings = parseRoute("#/settings");
        expect(liveRoute(settings, [])).toBe(settings);
        expect(liveRoute(parseRoute("#/s/gone/prs/c4"), ["a"])).toEqual(HOME_ROUTE);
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

describe("a renamed project", () => {
    it("moves the page of the old name to the new one, and no other place", () => {
        const page = parseRoute("#/projects/webshop");
        expect(formatRoute(renamedRoute(page, "webshop", "storefront")))
            .toBe("#/projects/storefront");
        const file = parseRoute("#/projects/webshop/code/web/src/a.ts:12");
        expect(formatRoute(renamedRoute(file, "webshop", "storefront")))
            .toBe("#/projects/storefront/code/web/src/a.ts:12");
        for (const hash of ["#/projects", "#/projects/atlas", "#/s/s201-refund-flow", "#/new"]) {
            const route = parseRoute(hash);
            expect(renamedRoute(route, "webshop", "storefront")).toBe(route);
        }
    });
});

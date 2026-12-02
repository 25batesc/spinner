// The window's place, as the hash of its URL (the operator's ruling of 2026-12-01). The
// window has two levels: the main view (everything that is not about one session) and a
// session (the dock). A reload restores the hash, so it restores the level, the session and
// the main view's tab. A launch has no hash and opens the main view. No React, no DOM.
//
//   #/                      the main view, Sessions
//   #/projects              Projects
//   #/projects/<name>       one project's page
//   #/settings              Settings
//   #/settings/<section>    one section of Settings
//   #/new                   the composer of a new session
//   #/archive/<dir>         the read-only page of an archived session
//   #/<tab>                 a main-view tab a plugin adds (`UiMainTab.id`)
//   #/s/<dir>               a session
//   #/s/<dir>/prs/<change>  a session, with the PRs panel on that change
//   #/s/<dir>/file/<path>   a session, with the Library on that file
//
// `#style` is the style guide (`StyleGuide.tsx`) and `?pane=` a pop-out window; neither is
// a place of this table.

/** A page of the main view. */
export type MainPage =
    | { tab: "sessions" }
    | { tab: "projects"; project: string | undefined }
    | { tab: "settings"; section: string | undefined }
    | { tab: "new" }
    | { tab: "archive"; dir: string }
    | { tab: "plugin"; id: string };

/** What a deep link into a session opens beside the session itself. */
export type SessionOpen =
    | { kind: "pr"; change: string }
    | { kind: "file"; path: string };

export type Route =
    | { level: "main"; page: MainPage }
    | { level: "session"; dir: string; open: SessionOpen | undefined };

export type Level = Route["level"];

export const SESSIONS_PAGE: MainPage = { tab: "sessions" };
export const MAIN_ROUTE: Route = { level: "main", page: SESSIONS_PAGE };

/** Segments of one hash that are read; a real route has at most a path's worth. */
const SEGMENTS_MAX = 64;

function decode(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        // A stray `%` in a hand-typed link: the text as written.
        return segment;
    }
}

function sessionRoute(dir: string, rest: readonly string[]): Route {
    const [kind, ...more] = rest;
    if (kind === "prs" && more.length === 1 && more[0] !== undefined) {
        return { level: "session", dir, open: { kind: "pr", change: more[0] } };
    }
    if (kind === "file" && more.length > 0) {
        return { level: "session", dir, open: { kind: "file", path: more.join("/") } };
    }
    return { level: "session", dir, open: undefined };
}

/** The place a hash names. A hash outside the table is the main view's Sessions. */
export function parseRoute(hash: string): Route {
    if (!hash.startsWith("#/")) {
        return MAIN_ROUTE;
    }
    const parts = hash.slice(2).split("/").slice(0, SEGMENTS_MAX)
        .filter((part) => part !== "").map(decode);
    const [head, second, ...rest] = parts;
    if (head === undefined) {
        return MAIN_ROUTE;
    }
    if (head === "s") {
        return second === undefined ? MAIN_ROUTE : sessionRoute(second, rest);
    }
    if (head === "projects") {
        return { level: "main", page: { tab: "projects", project: second } };
    }
    if (head === "settings") {
        return { level: "main", page: { tab: "settings", section: second } };
    }
    if (head === "new") {
        return { level: "main", page: { tab: "new" } };
    }
    if (head === "archive") {
        return second === undefined
            ? MAIN_ROUTE
            : { level: "main", page: { tab: "archive", dir: second } };
    }
    return { level: "main", page: { tab: "plugin", id: head } };
}

function path(...segments: string[]): string {
    return `#/${segments.map(encodeURIComponent).join("/")}`;
}

function pageHash(page: MainPage): string {
    switch (page.tab) {
        case "sessions":
            return "#/";
        case "projects":
            return page.project === undefined ? "#/projects" : path("projects", page.project);
        case "settings":
            return page.section === undefined ? "#/settings" : path("settings", page.section);
        case "new":
            return "#/new";
        case "archive":
            return path("archive", page.dir);
        case "plugin":
            return path(page.id);
    }
}

/** The hash of a place. `parseRoute` reads it back to the same place. */
export function formatRoute(route: Route): string {
    if (route.level === "main") {
        return pageHash(route.page);
    }
    const { dir, open } = route;
    if (open === undefined) {
        return path("s", dir);
    }
    if (open.kind === "pr") {
        return path("s", dir, "prs", open.change);
    }
    return path("s", dir, "file", ...open.path.split("/"));
}

/** The ids a plugin's main-view tab may not take: the first segments of the table. */
export const RESERVED_TABS: readonly string[] = [
    "s", "sessions", "projects", "settings", "new", "archive",
];

export interface TabFacts {
    /** The ids of the main-view tabs of the plugins that are on. */
    pluginTabs: readonly string[];
    /** The archived sessions' dirs. */
    archived: readonly string[];
}

/**
 * The page that is drawn for a page the hash names: a plugin tab that is not there (its
 * plugin is off, or the link is from another build) and an archived session that is gone
 * fall back to Sessions.
 */
export function shownPage(page: MainPage, facts: TabFacts): MainPage {
    if (page.tab === "plugin" && !facts.pluginTabs.includes(page.id)) {
        return SESSIONS_PAGE;
    }
    if (page.tab === "archive" && !facts.archived.includes(page.dir)) {
        return SESSIONS_PAGE;
    }
    return page;
}

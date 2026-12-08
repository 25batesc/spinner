// The window's place, as the hash of its URL. The window is one level (the operator,
// 2026-12-02: "I think we actually want to go back to the previous way we worked"): the
// list of sessions at its edge, and beside it one work area that shows Home, a session or
// a page. A reload restores the hash, so it restores the place. A launch has no place in
// its address and starts in the session he opened last (asked on 2026-12-02 whether launch
// should open it instead of Home, he said: "yes"). No React, no DOM.
//
//   (none), #, #/           a launch: the session he opened last, else Home
//   #/new                   Home: the start box of a new session
//   #/projects              Projects
//   #/projects/<name>       one project's page
//   #/projects/<name>/code/<repo>/<path>[:<first>[-<last>]]
//                           the project's page on that file of the repo's main checkout,
//                           written as a session's code address is
//   #/projects/import       the import of a project file (a project cannot have this page
//                           under the name `import`; its card would open the import)
//   #/skills                Skills
//   #/settings              Settings
//   #/settings/<section>    one section of Settings
//   #/archive/<dir>         the read-only page of an archived session
//   #/<tab>                 a page a plugin adds (`UiMainTab.id`)
//   #/s/<dir>               a session
//   #/s/<dir>/prs/<change>  a session, with the PRs panel on that change
//   #/s/<dir>/file/<path>   a session, with the Library on that file
//   #/s/<dir>/code/<repo>/<path>[:<first>[-<last>]]
//                           a session, with the Library's Code root on that file of the
//                           repo's worktree, at those lines; a `/` at the end names a
//                           directory, and `#/s/<dir>/code/<repo>/` the repo's root
//
// `#style` is the style guide (`StyleGuide.tsx`) and `?pane=` a pop-out window; neither is
// a place of this table.

import type { CodeTarget } from "./code-view.ts";

/** The project's page, with `code` or `library` optionally open in place of the overview. */
export type Page =
    | { tab: "home" }
    | {
        tab: "projects";
        project: string | undefined;
        /** A place in the main checkout of one of the project's repos, in place of the page. */
        code?: CodeTarget | undefined;
        /** A document (or `""` for the list) of the project library, in place of the page. */
        library?: string | undefined;
    }
    | { tab: "import" }
    | { tab: "skills" }
    | { tab: "settings"; section: string | undefined }
    | { tab: "archive"; dir: string }
    | { tab: "plugin"; id: string };

/** What a deep link into a session opens beside the session itself. */
export type SessionOpen =
    | { kind: "pr"; change: string }
    | { kind: "file"; path: string }
    | { kind: "code"; target: CodeTarget }
    | { kind: "library"; path: string };

export type Route =
    | { show: "page"; page: Page }
    | { show: "session"; dir: string; open: SessionOpen | undefined };

/** The lines at the end of a code address: `:12` or `:12-20`, written unencoded. */
const CODE_LINES = /:(\d{1,6})(?:-(\d{1,6}))?$/;

/**
 * The place a code address names. `raw` are the segments after `code`, still encoded: a
 * `:12` is read as lines only when it is written as such, so a file whose name ends that
 * way (encoded, `%3A12`) keeps its name. `dir` is true for an address that ends in `/`.
 */
function codeTarget(raw: readonly string[], dir: boolean): CodeTarget | undefined {
    const [repo, ...rest] = raw;
    if (repo === undefined) {
        return undefined;
    }
    const lines = dir ? null : CODE_LINES.exec(rest[rest.length - 1] ?? "");
    if (lines !== null) {
        rest[rest.length - 1] = (rest[rest.length - 1] ?? "").slice(0, lines.index);
    }
    const path = rest.map(decode).join("/");
    const first = lines === null ? null : Number(lines[1]);
    const last = lines === null ? null : Number(lines[2] ?? lines[1]);
    const kind = dir || path === "" ? "dir" : "file";
    return { repo: decode(repo), path, kind, first, last };
}

export const HOME: Page = { tab: "home" };
export const HOME_ROUTE: Route = { show: "page", page: HOME };

/** The second segment of the import page's address, `#/projects/import`. */
const IMPORT_SEGMENT = "import";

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

function sessionRoute(dir: string, raw: readonly string[], ends: boolean): Route {
    const rest = raw.map(decode);
    const [kind, ...more] = rest;
    const target = kind === "code" ? codeTarget(raw.slice(1), ends) : undefined;
    if (target !== undefined) {
        return { show: "session", dir, open: { kind: "code", target } };
    }
    if (kind === "prs" && more.length === 1 && more[0] !== undefined) {
        return { show: "session", dir, open: { kind: "pr", change: more[0] } };
    }
    if (kind === "file" && more.length > 0) {
        return { show: "session", dir, open: { kind: "file", path: more.join("/") } };
    }
    if (kind === "library") {
        return { show: "session", dir, open: { kind: "library", path: more.join("/") } };
    }
    return { show: "session", dir, open: undefined };
}

/** The place a hash names. A hash outside the table is Home. */
export function parseRoute(hash: string): Route {
    if (!hash.startsWith("#/")) {
        return HOME_ROUTE;
    }
    const raw = hash.slice(2).split("/").slice(0, SEGMENTS_MAX).filter((part) => part !== "");
    const [head, second] = raw.map(decode);
    if (head === undefined) {
        return HOME_ROUTE;
    }
    if (head === "s") {
        return second === undefined
            ? HOME_ROUTE
            : sessionRoute(second, raw.slice(2), hash.endsWith("/"));
    }
    if (head === "projects") {
        if (second === IMPORT_SEGMENT) {
            return { show: "page", page: { tab: "import" } };
        }
        if (raw[2] === "library") {
            const library = raw.slice(3).map(decode).join("/");
            return { show: "page", page: { tab: "projects", project: second, library } };
        }
        const code = raw[2] === "code" ? codeTarget(raw.slice(3), hash.endsWith("/")) : undefined;
        return code === undefined
            ? { show: "page", page: { tab: "projects", project: second } }
            : { show: "page", page: { tab: "projects", project: second, code } };
    }
    if (head === "settings") {
        return { show: "page", page: { tab: "settings", section: second } };
    }
    if (head === "skills") {
        return { show: "page", page: { tab: "skills" } };
    }
    if (head === "new") {
        return HOME_ROUTE;
    }
    if (head === "archive") {
        return second === undefined
            ? HOME_ROUTE
            : { show: "page", page: { tab: "archive", dir: second } };
    }
    return { show: "page", page: { tab: "plugin", id: head } };
}

/** True for an address that names no place: the window was launched, not reloaded. */
export function isLaunch(hash: string): boolean {
    return hash === "" || hash === "#" || hash === "#/";
}

/**
 * Where a launch starts: in the session he opened most recently (`last`), on Home when he
 * opened none. Whether that session still exists is known later (`liveRoute`).
 */
export function launchRoute(last: string | undefined): Route {
    return last === undefined ? HOME_ROUTE : { show: "session", dir: last, open: undefined };
}

/**
 * The place once the live sessions are known: a session that is not among them (archived,
 * deleted, a stale link, the last one of a launch) is Home.
 */
export function liveRoute(route: Route, live: readonly string[]): Route {
    return route.show === "session" && !live.includes(route.dir) ? HOME_ROUTE : route;
}

/**
 * The place after the project `from` was renamed to `to`: the page of `from` is the page
 * of `to`, and every other place is itself.
 */
export function renamedRoute(route: Route, from: string, to: string): Route {
    if (route.show !== "page" || route.page.tab !== "projects" || route.page.project !== from) {
        return route;
    }
    return { show: "page", page: { ...route.page, project: to } };
}

function path(...segments: string[]): string {
    return `#/${segments.map(encodeURIComponent).join("/")}`;
}

/** A code address: the segments before the repo, then the place as `codeTarget` reads it. */
function codeHash(before: string[], target: CodeTarget): string {
    const { repo, path: file, kind, first, last } = target;
    const parts = file === "" ? [] : file.split("/");
    const lines = first === null ? "" : `:${first}${last === first ? "" : `-${last}`}`;
    return `${path(...before, "code", repo, ...parts)}${kind === "dir" ? "/" : lines}`;
}

function pageHash(page: Page): string {
    switch (page.tab) {
        case "home":
            return "#/new";
        case "projects":
            if (page.project === undefined) {
                return "#/projects";
            }
            if (page.library !== undefined) {
                const parts = page.library === "" ? [] : page.library.split("/");
                return page.library === ""
                    ? `${path("projects", page.project, "library")}/`
                    : path("projects", page.project, "library", ...parts);
            }
            return page.code === undefined
                ? path("projects", page.project)
                : codeHash(["projects", page.project], page.code);
        case "import":
            return path("projects", IMPORT_SEGMENT);
        case "skills":
            return "#/skills";
        case "settings":
            return page.section === undefined ? "#/settings" : path("settings", page.section);
        case "archive":
            return path("archive", page.dir);
        case "plugin":
            return path(page.id);
    }
}

/** The hash of a place. `parseRoute` reads it back to the same place. */
export function formatRoute(route: Route): string {
    if (route.show === "page") {
        return pageHash(route.page);
    }
    const { dir, open } = route;
    if (open === undefined) {
        return path("s", dir);
    }
    if (open.kind === "pr") {
        return path("s", dir, "prs", open.change);
    }
    if (open.kind === "code") {
        return codeHash(["s", dir], open.target);
    }
    if (open.kind === "library") {
        return open.path === ""
            ? `${path("s", dir, "library")}/`
            : path("s", dir, "library", ...open.path.split("/"));
    }
    return path("s", dir, "file", ...open.path.split("/"));
}

/** The ids a plugin's page may not take: the first segments of the table, old and new. */
export const RESERVED_TABS: readonly string[] = [
    "s", "sessions", "home", "projects", "settings", "skills", "new", "archive",
];

export interface TabFacts {
    /** The ids of the pages of the plugins that are on. */
    pluginTabs: readonly string[];
    /** The archived sessions' dirs. */
    archived: readonly string[];
}

/**
 * The page that is drawn for a page the hash names: a plugin's page that is not there (its
 * plugin is off, or the link is from another build) and an archived session that is gone
 * fall back to Home.
 */
export function shownPage(page: Page, facts: TabFacts): Page {
    if (page.tab === "plugin" && !facts.pluginTabs.includes(page.id)) {
        return HOME;
    }
    if (page.tab === "archive" && !facts.archived.includes(page.dir)) {
        return HOME;
    }
    return page;
}

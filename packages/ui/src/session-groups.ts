// A session's project in the window (the operator, 2026-12-03: "i like the idea of
// organizing sessions by project on the side bar, and if we create a new session in the
// project it will auto grab those settings", "and it will say at the top what project and
// session we are in"): the groups of the sessions list and their folding, the places Up
// and Down walk, the project a new session takes, and the project the title bar names.
// Which sessions the list shows, in which order, stays `visibleSessions`
// (`session-cards.ts`). Pure, so `SessionsPane.tsx` and `App.tsx` only draw.
import type { ProjectView, SessionView } from "@spinner/protocol";

import { NO_PROJECT_ROW } from "./project-picker.ts";
import { formatRoute } from "./route.ts";
import type { ListedSession } from "./session-cards.ts";
import { unseenNeed } from "./session-list.ts";
import type { Seen, SidebarStorage } from "./sidebar.ts";

/** The height of a group's header, in pixels: one line, lower than a row. */
export const GROUP_HEAD_PX = 28;

/** The group of the sessions that have no project, as the fold record names it. */
export const NO_PROJECT = "";

export interface SessionGroup {
    /** The project's name as its sessions record it; `NO_PROJECT` for those without one. */
    project: string;
    /** What the header reads. */
    name: string;
    /** A project of this machine has the name, so a new session can start in it. */
    known: boolean;
    rows: ListedSession[];
}

/**
 * The list's rows by project. `rows` are in the order of the sort, so a group stands where
 * its first row stood and the project he worked in last is on top; the sessions without a
 * project come last. A session whose project is gone keeps its group under the name it
 * recorded. `projects` are the names of the machine's projects, undefined until the daemon
 * answered: until then every group counts as known.
 */
export function groupSessions(
    rows: readonly ListedSession[],
    projects: readonly string[] | undefined,
): SessionGroup[] {
    const groups = new Map<string, SessionGroup>();
    for (const row of rows) {
        const project = row.view.summary.session.project ?? NO_PROJECT;
        const group = groups.get(project);
        if (group !== undefined) {
            group.rows.push(row);
            continue;
        }
        groups.set(project, {
            project,
            name: project === NO_PROJECT ? NO_PROJECT_ROW.name : project,
            known: project === NO_PROJECT || projects === undefined
                || projects.includes(project),
            rows: [row],
        });
    }
    const none = groups.get(NO_PROJECT);
    groups.delete(NO_PROJECT);
    return none === undefined ? [...groups.values()] : [...groups.values(), none];
}

/** What a folded header says for the rows it hides. */
export interface FoldedMarks {
    /** The sessions in the group with a needs-you line he has not seen: the warn dot. */
    needs: number;
    /** The group holds the session he is in: the accent edge. */
    current: boolean;
}

export function foldedMarks(
    group: SessionGroup,
    selected: string | undefined,
    seen: Seen,
): FoldedMarks {
    return {
        needs: group.rows.filter((row) => unseenNeed(row, seen)).length,
        current: group.rows.some((row) => !row.archived && row.dir === selected),
    };
}

/** A header for a screen reader: `webshop, 4 sessions, collapsed, 1 needs you`. */
export function groupLabel(group: SessionGroup, open: boolean, needs: number): string {
    const count = group.rows.length;
    const parts = [
        group.name,
        `${count} ${count === 1 ? "session" : "sessions"}`,
        open ? "expanded" : "collapsed",
    ];
    if (!open && needs > 0) {
        parts.push(needs === 1 ? "1 needs you" : `${needs} need you`);
    }
    return parts.join(", ");
}

/** The name of a header's `+`. */
export function newInLabel(group: SessionGroup): string {
    return group.project === NO_PROJECT
        ? "New session without a project"
        : `New session in ${group.name}`;
}

/** The projects whose group is folded, the one folded last at the end. */
export type Folds = readonly string[];

export const FOLDS_KEY = "spinner.session-folds.v1";

/** Names the record keeps. Past it the folds made first go first. */
export const FOLDS_MAX = 200;

/** The record after a click on the header of `project`. */
export function toggleFold(folds: Folds, project: string): Folds {
    return folds.includes(project)
        ? folds.filter((name) => name !== project)
        : [...folds, project];
}

/** The record after the project `from` was renamed to `to`: its group keeps its fold. */
export function renameFold(folds: Folds, from: string, to: string): Folds {
    return folds.includes(from) ? folds.map((name) => (name === from ? to : name)) : folds;
}

/**
 * The record without the projects that are gone, and with at most `FOLDS_MAX` names: the
 * ones folded last. `known` are the names of the projects and of every group a session
 * records; undefined is a list of projects that has not loaded, and drops nothing.
 */
export function pruneFolds(folds: Folds, known: readonly string[] | undefined): Folds {
    return folds
        .filter((name) => name === NO_PROJECT || known === undefined || known.includes(name))
        .slice(-FOLDS_MAX);
}

function isNames(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((name) => typeof name === "string");
}

/** Reads the record. A missing or broken one is a list with every group open. */
export function loadFolds(storage: SidebarStorage | undefined): Folds {
    try {
        const parsed: unknown = JSON.parse(storage?.getItem(FOLDS_KEY) ?? "[]");
        return isNames(parsed) ? [...new Set(parsed)].slice(-FOLDS_MAX) : [];
    } catch {
        return [];
    }
}

export function saveFolds(storage: SidebarStorage | undefined, folds: Folds): void {
    try {
        storage?.setItem(FOLDS_KEY, JSON.stringify(folds));
    } catch {
        // Private mode or a full quota: the folds last for this page only.
    }
}

/** The stops of the keyboard walk, as the list's buttons name themselves (`data-stop`). */
export const NEW_STOP = "new";
export const groupStop = (project: string): string => `group:${project}`;
export const rowStop = (dir: string): string => `row:${dir}`;

/**
 * The places Up and Down walk, from the top: `+ New session`, then the rows; in a grouped
 * list each header and, unless its group is among `shut`, its rows. A flat list has no
 * `groups`.
 */
export function listStops(
    hasNew: boolean,
    rows: readonly ListedSession[],
    groups: readonly SessionGroup[] | null,
    shut: Folds,
): string[] {
    const stops = hasNew ? [NEW_STOP] : [];
    if (groups === null) {
        return [...stops, ...rows.map((row) => rowStop(row.dir))];
    }
    for (const group of groups) {
        stops.push(groupStop(group.project));
        if (!shut.includes(group.project)) {
            stops.push(...group.rows.map((row) => rowStop(row.dir)));
        }
    }
    return stops;
}

/** Where Up from the first stop goes: the search box. */
export const SEARCH_STOP = "search";

/**
 * The stop one step from `at` (null: the search box). Up from the first stop is the search
 * box; past either end there is none.
 */
export function nextStop(stops: readonly string[], at: string | null, step: 1 | -1): string | null {
    const from = at === null ? -1 : stops.indexOf(at);
    if (at !== null && from === -1) {
        return null;
    }
    const next = from + step;
    return next === -1 ? SEARCH_STOP : stops[next] ?? null;
}

/**
 * Right and Left on a header, as a tree takes them: whether the group is open after the
 * key. Null for a key that changes nothing.
 */
export function foldKey(key: string, open: boolean): boolean | null {
    if (key === "ArrowRight" && !open) {
        return true;
    }
    if (key === "ArrowLeft" && open) {
        return false;
    }
    return null;
}

/** Where a new session was asked for. */
export type NewFrom =
    /** A header's `+`: `project` is the group's, `NO_PROJECT` for the group without one. */
    | { kind: "group"; project: string }
    /** The first row, `⌘N` or the strip's `+`: no project is asked for. */
    | { kind: "list" };

/**
 * The project a header's `+` asks for, as the draft holds it (a spec's path, "" for none).
 * Undefined when nothing is asked: the list's own `+ New session`, or a project that is
 * gone and has no spec to name.
 */
export function askedProject(
    from: NewFrom,
    projects: readonly ProjectView[],
): string | undefined {
    if (from.kind === "list") {
        return undefined;
    }
    if (from.project === NO_PROJECT) {
        return NO_PROJECT_ROW.value;
    }
    return projects.find((project) => project.name === from.project)?.path;
}

/**
 * The project the start box shows when a new session is asked for. A header's `+` asks for
 * its project. Anything else asks for none (the operator, 2026-12-04: "new session needs to
 * default to no project"): a box with no text starts from `fresh`, which is no project
 * unless Settings names a default, and a box he is writing in keeps the choice he made.
 */
export function boxProject(
    from: NewFrom,
    projects: readonly ProjectView[],
    draft: { text: string; project: string },
    fresh: string,
): string {
    const asked = askedProject(from, projects);
    if (asked !== undefined) {
        return asked;
    }
    if (from.kind === "group" || draft.text !== "") {
        return draft.project;
    }
    return fresh;
}

/** The project a session's title bar names before the session's name. */
export interface BarProject {
    name: string;
    /** The address of the project's page; null for a project that is gone. */
    href: string | null;
}

/**
 * What the title bar says before the session's name: null for a session without a project
 * (the bar is the session's name alone) and while the window holds no session. `projects`
 * are the names of the machine's projects, undefined until the daemon answered.
 */
export function barProject(
    view: SessionView | undefined,
    projects: readonly string[] | undefined,
): BarProject | null {
    const name = view?.summary.session.project;
    if (name === undefined) {
        return null;
    }
    const gone = projects !== undefined && !projects.includes(name);
    return {
        name,
        href: gone ? null : formatRoute({ show: "page", page: { tab: "projects", project: name } }),
    };
}

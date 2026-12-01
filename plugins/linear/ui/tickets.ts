// What the Linear plugin adds to the base's views, as pure functions: the units of the
// Tickets panel, the badges of a pull-request row and of a group headline, the words the
// sessions search finds a session by, and a project's chip and line. `index.ts` hands them
// to the base's slots; the components draw them.
import type {
    ChangePr, ChangeView, ProjectSummary, ProjectView, SessionView, Settings,
} from "@spinner/protocol";
import { changeStatus, type ChangeStatus } from "@spinner/ui/src/changes.ts";
import type { UiChip } from "@spinner/ui/src/plugins.ts";

import {
    LINEAR_ID, linear_enabled, linear_of, project_linear, type LinearLinked, type LinearTicket,
} from "../protocol/linear.ts";
import { foundTie, namedLinked, type TicketFace } from "./session-tickets.ts";

/** A circle cut by slanted lines, after Linear's mark: the rail icon and the badges' glyph. */
export const TICKET_ICON =
    "M8 2a6 6 0 1 0 0 12a6 6 0 1 0 0-12M3.2 9.6l3.2 3.2M2.4 6.6l7 7M4.6 3.4l8 8";

/** Absent, or anything but false, means the poller keeps syncing. */
export function linearSwitchOn(settings: Settings): boolean {
    return linear_enabled(settings.integrations?.[LINEAR_ID]);
}

export function withLinearEnabled(settings: Settings, enabled: boolean): Settings {
    return {
        ...settings,
        integrations: { ...settings.integrations, [LINEAR_ID]: { enabled } },
    };
}

function chipOf(ticket: Pick<LinearTicket, "identifier" | "url" | "state">): UiChip {
    return {
        key: ticket.identifier,
        text: ticket.identifier,
        href: ticket.url,
        title: `${ticket.identifier} in Linear: ${ticket.state}`,
        icon: TICKET_ICON,
    };
}

/** The pull request's Linear ticket, or null before one. */
export function prTicket(view: SessionView, pr: ChangePr | null): LinearTicket | null {
    return linear_of(view)?.prs[pr?.url ?? ""] ?? null;
}

/** A linked ticket named by this row's title or branch, besides the row's own. */
export function namedTicket(
    view: SessionView,
    change: ChangeView,
    pr: ChangePr | null,
): LinearLinked | null {
    const own = prTicket(view, pr)?.identifier ?? null;
    return namedLinked(linear_of(view), pr?.title ?? change.title, change.branch, own);
}

/** The group's parent ticket in Linear: it has one once it has two pull requests. */
export function groupTicket(view: SessionView, group: string): LinearTicket | null {
    return linear_of(view)?.parents[group] ?? null;
}

/** The row's own ticket among its quiet facts; a linked ticket it names after them. */
export function prChips(view: SessionView, change: ChangeView, pr: ChangePr | null): {
    line: UiChip[];
    after: UiChip[];
} {
    const ticket = prTicket(view, pr);
    const named = namedTicket(view, change, pr);
    return {
        line: ticket === null ? [] : [chipOf(ticket)],
        after: named === null ? [] : [chipOf(named)],
    };
}

export function groupChips(view: SessionView, group: string): UiChip[] {
    const ticket = groupTicket(view, group);
    return ticket === null ? [] : [chipOf(ticket)];
}

/** The id and the title of every ticket of the session. */
export function searchTerms(view: SessionView): string[] {
    const linear = linear_of(view);
    if (linear === undefined) {
        return [];
    }
    const tickets = [
        ...Object.values(linear.prs),
        ...Object.values(linear.parents),
        ...(linear.linked ?? []),
    ];
    return tickets.flatMap((ticket) => [ticket.identifier, ticket.title]);
}

/** `Linear GKA` when the spec names a team. */
export function projectChips(project: ProjectView): string[] {
    const linear = project_linear(project.plugins);
    return linear === undefined ? [] : [`Linear ${linear.team}`];
}

function labelText(labels: Record<string, string>): string {
    const pairs = Object.entries(labels);
    if (pairs.length === 0) {
        return "";
    }
    return `, labels ${pairs.map(([key, name]) => `${key}: ${name}`).join(", ")}`;
}

export function projectFacts(summary: ProjectSummary): { label: string; text: string }[] {
    const linear = project_linear(summary.plugins);
    const text = linear === undefined
        ? "No linear block"
        : `team ${linear.team}${labelText(linear.labels)}`;
    return [{ label: "Linear", text }];
}

/** One Linear ticket with the pull request it follows, for the Tickets view. */
export interface TicketRow {
    ticket: TicketFace;
    /** `backend #7`, and the pull request's place in plain words; null for a parent or a link. */
    pr: { name: string; url: string; status: ChangeStatus } | null;
    /** `linked` or `found in the title`, for a ticket that is not a pull request's. */
    tie?: string;
}

/** The tickets of one unit of work: a parent when it has one, and its pull requests'. */
export interface TicketUnit {
    key: string;
    dir: string;
    /** The session's title. */
    session: string;
    parent: LinearTicket | null;
    rows: TicketRow[];
    /** True when no pull request of the unit is open any more. */
    done: boolean;
}

/**
 * Every Linear ticket of the ordinary sessions, by unit of work: a group of changes, or a
 * change in no group. The units with an open pull request come first, newest session first;
 * the finished ones follow.
 */
export function ticketUnits(sessions: readonly [string, SessionView][]): {
    open: TicketUnit[];
    done: TicketUnit[];
} {
    const units: TicketUnit[] = [];
    for (const [dir, view] of sessions) {
        const linear = linear_of(view);
        if (linear === undefined) {
            continue;
        }
        const groups = view.groups ?? [];
        const found = new Map<string, TicketUnit>();
        for (const change of view.changes ?? []) {
            const unit = groups.find((group) => group.id === change.group)?.id ?? change.id;
            for (const pr of change.prs) {
                const ticket = linear.prs[pr.url ?? ""];
                if (ticket === undefined || pr.url === null) {
                    continue;
                }
                const entry = found.get(unit) ?? {
                    key: `${dir}#${unit}`, dir, session: view.summary.session.title,
                    parent: linear.parents[unit] ?? null, rows: [], done: true,
                };
                const open = pr.state === "open" || pr.state === "draft";
                const status: ChangeStatus = open
                    ? changeStatus(change)
                    : { text: pr.state, tone: "done", rank: 10 };
                entry.rows.push({
                    ticket,
                    pr: { name: `${pr.repo} #${pr.number}`, url: pr.url, status },
                });
                entry.done = entry.done && !open;
                found.set(unit, entry);
            }
        }
        const linked = linear.linked ?? [];
        if (linked.length > 0) {
            const done = linked.every((ticket) =>
                ticket.state_type === "completed" || ticket.state_type === "canceled",
            );
            found.set(`${dir}#linked`, {
                key: `${dir}#linked`,
                dir,
                session: view.summary.session.title,
                parent: null,
                done,
                rows: linked.map((ticket) => ({
                    ticket,
                    pr: null,
                    tie: foundTie(ticket),
                })),
            });
        }
        units.push(...[...found.values()].reverse());
    }
    return {
        open: units.filter((unit) => !unit.done),
        done: units.filter((unit) => unit.done),
    };
}

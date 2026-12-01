// The tickets of one session, as the PR panel lists them: linked by hand or found by id
// first, then each pull request's own. Pure. The panel draws `SessionTickets`.
import type { SessionView } from "@spinner/protocol";

import {
    linear_of,
    text_names_ticket,
    type LinearLinked,
    type LinearTicket,
    type SessionLinear,
} from "../protocol/linear.ts";

/** What a row may show of a ticket. A pull request's ticket and a linked one both have it. */
export interface TicketFace {
    id: string;
    identifier: string;
    url: string;
    title: string;
    state: string;
}

export type StateTone = "plain" | "ok" | "muted";

/** The state type's tone. Started is plain. No new colour. */
export function stateTone(stateType: string): StateTone {
    if (stateType === "completed") {
        return "ok";
    }
    if (stateType === "canceled" || stateType === "duplicate") {
        return "muted";
    }
    return "plain";
}

/** What ties a linked ticket to the session, in the quiet column. */
export function foundTie(ticket: LinearLinked): string {
    if (ticket.linked_by === "operator") {
        return "linked";
    }
    if (ticket.found_in === "title") {
        return "found in the title";
    }
    if (ticket.found_in === "first message") {
        return "found in the first message";
    }
    if (ticket.found_in?.startsWith("branch ") === true) {
        return `found in ${ticket.found_in.slice("branch ".length)}`;
    }
    if (ticket.found_in !== undefined) {
        return `found in ${ticket.found_in}`;
    }
    return "found";
}

export interface SessionTicketRow {
    key: string;
    face: TicketFace;
    /** Absent for a pull request's ticket: the badge stays plain. */
    stateType: string;
    tie: string;
    /** A linked ticket can be unlinked. A pull request's cannot. */
    unlink: boolean;
    /** Why a pull request's ticket stays, for the hover. */
    locked: string | null;
}

function faceOf(ticket: TicketFace): TicketFace {
    return {
        id: ticket.id,
        identifier: ticket.identifier,
        url: ticket.url,
        title: ticket.title,
        state: ticket.state,
    };
}

function linkedRow(ticket: LinearLinked): SessionTicketRow {
    return {
        key: `linked:${ticket.identifier}`,
        face: faceOf(ticket),
        stateType: ticket.state_type,
        tie: foundTie(ticket),
        unlink: true,
        locked: null,
    };
}

function prRow(ticket: LinearTicket, name: string, number: number): SessionTicketRow {
    return {
        key: `pr:${ticket.identifier}`,
        face: faceOf(ticket),
        stateType: "",
        tie: `PR ${name} #${number}`,
        unlink: false,
        locked: `Follows PR #${number}`,
    };
}

/**
 * Linked tickets first (a hand link before a found one), then each pull request's ticket.
 * A parent stays on the group headline; it is not a second row here.
 */
export function sessionTicketRows(view: SessionView): SessionTicketRow[] {
    const linear = linear_of(view);
    if (linear === undefined) {
        return [];
    }
    const linked = linear.linked ?? [];
    const hands = linked.filter((ticket) => ticket.linked_by === "operator").map(linkedRow);
    const found = linked.filter((ticket) => ticket.linked_by === "found").map(linkedRow);
    const own: SessionTicketRow[] = [];
    const seen = new Set<string>();
    for (const change of view.changes ?? []) {
        for (const pr of change.prs) {
            const ticket = linear.prs[pr.url ?? ""];
            if (ticket === undefined || seen.has(ticket.identifier)) {
                continue;
            }
            seen.add(ticket.identifier);
            own.push(prRow(ticket, pr.repo, pr.number));
        }
    }
    return [...hands, ...found, ...own];
}

/**
 * A linked ticket named by the pull request's title or the change's branch, so the row can
 * show its badge beside the pull request's own. The same identifier is not shown twice.
 */
export function namedLinked(
    linear: SessionLinear | undefined,
    title: string,
    branch: string,
    own: string | null,
): LinearLinked | null {
    for (const ticket of linear?.linked ?? []) {
        if (ticket.identifier === own) {
            continue;
        }
        const named = text_names_ticket(title, ticket.identifier)
            || text_names_ticket(branch, ticket.identifier);
        if (named) {
            return ticket;
        }
    }
    return null;
}

// The addresses of a session's services (docs/STACK_SPEC.md, "Addresses"): the hostnames
// `session.yaml` records, and the session's short name: given once at the first spin up,
// changed by the operator while the stack is down. The rules are the protocol's
// (`address.ts`); this module reads the other sessions and writes the file.
import assert from "node:assert/strict";
import {
    session_hosts,
    short_name_from_title,
    short_name_problem,
    unique_short_name,
} from "@spinner/protocol";
import type { Session, SessionSummary, StackSpec } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { list_projects } from "../projects.js";
import { list_sessions, write_session_field } from "../store/session-store.js";
import { hostname } from "./compose.js";

/** Service name to the hostname Spinner shows, for `session.stack.hosts`. */
export function spec_hosts(spec: StackSpec, session: Session): Record<string, string> {
    const [shown] = session_hosts(session, spec);
    assert.ok(shown !== undefined, "a session has at least the address with its id");
    const hosts: Record<string, string> = {};
    for (const [name, service] of Object.entries(spec.services)) {
        if (service.host !== undefined) {
            hosts[name] = hostname(service.host, shown);
        }
    }
    return hosts;
}

/**
 * The short names `summary`'s session may not take: those of the other live sessions of its
 * project. Two sessions with no project share `<name>.localhost` with each other and, as a
 * cookie's `Domain`, with every project of that name, so there the projects' names are
 * taken too.
 */
function taken_short_names(home: SpinnerHome, summary: SessionSummary): Map<string, string> {
    const taken = new Map<string, string>();
    const project = summary.session.project;
    if (project === undefined) {
        for (const entry of list_projects(home, () => undefined)) {
            taken.set(entry.name, `the project ${entry.name}`);
        }
    }
    for (const other of list_sessions(home).sessions) {
        const name = other.session.short_name;
        if (other.dir !== summary.dir && other.session.project === project && name !== undefined) {
            taken.set(name, `the session ${other.session.id}`);
        }
    }
    return taken;
}

/**
 * Gives the session its short name when it has none: from its title as it is now, made
 * unique. `up` calls it before anything starts; a session that has a name keeps it.
 */
export function give_short_name(home: SpinnerHome, summary: SessionSummary): void {
    const session = summary.session;
    if (session.short_name !== undefined) {
        return;
    }
    const made = short_name_from_title(session.title, session.project, session.id);
    session.short_name = unique_short_name(made, [...taken_short_names(home, summary).keys()]);
    write_session_field(summary, "short_name");
}

/** Why a short name is not taken; the route answers `status`. */
export class ShortNameRefusal extends Error {
    constructor(
        message: string,
        readonly status: 400 | 409,
    ) {
        super(message);
    }
}

/**
 * The operator's change of the short name. Refused while the stack is up or spinning up:
 * its routes and its services' environment carry the name, and nothing changes under a
 * running stack. `spec` is the session's stack spec, or null when it has none.
 */
export function change_short_name(
    home: SpinnerHome,
    summary: SessionSummary,
    spec: StackSpec | null,
    name: string,
): void {
    const session = summary.session;
    const state = session.stack?.state;
    if (state === "up" || state === "starting") {
        const word = state === "up" ? "up" : "spinning up";
        throw new ShortNameRefusal(
            `The stack of ${session.id} is ${word}, and its addresses carry the short name; ` +
                "spin it down, then change the short name.",
            409,
        );
    }
    const problem = short_name_problem(name, session.id);
    if (problem !== null) {
        throw new ShortNameRefusal(problem, 400);
    }
    const holder = taken_short_names(home, summary).get(name);
    if (holder !== undefined) {
        throw new ShortNameRefusal(`${holder} has the short name ${name}; pick another.`, 409);
    }
    session.short_name = name;
    write_session_field(summary, "short_name");
    if (spec !== null) {
        session.stack = { ...session.stack, hosts: spec_hosts(spec, session) };
        write_session_field(summary, "stack");
    }
}

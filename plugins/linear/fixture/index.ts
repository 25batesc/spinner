// The Linear plugin in the UI's fixture server: the tickets of the seeded sessions, the
// Linear block of the seeded projects, the integrations row and the two link routes, all in
// memory. No call to Linear is ever made here.
import type { PluginJson, PluginStatus, ProjectView } from "@spinner/protocol";
import type {
    FixtureAnswer, FixturePlugin, FixtureRequest,
} from "@spinner/ui/plugin-fixture";

import {
    LINEAR_ID,
    parse_linear_ref,
    project_linear,
    session_linear,
    type LinearLinked,
    type ProjectLinear,
    type SessionLinear,
} from "../protocol/linear.ts";

/** The mapping of the fixture's projects, as `linear_mapping_line` says it. */
const MAPPING =
    "working In Progress \u00b7 staged In Dev Env \u00b7 done Done \u00b7 production main";

/**
 * The tickets of the fixture's `Refund flow` session, one in each stage of the work: two
 * open pull requests in progress, one merged into the development branch, and one whose
 * change was found on the production branch.
 */
const REFUND: SessionLinear = {
    prs: {
        "https://github.com/example/web/pull/412": {
            id: "lin-412", identifier: "GKA-9", title: "Refund button",
            url: "https://linear.app/knit/issue/GKA-9", state: "In Progress",
            parent: null, synced: "",
        },
        "https://github.com/example/api/pull/64": {
            id: "lin-64", identifier: "GKA-8", title: "Refund reasons list",
            url: "https://linear.app/knit/issue/GKA-8", state: "In Dev Env",
            parent: null, synced: "",
            merge: { base: "dev", commit: "9e8d7c6b5a4f3e2d", at: "2026-10-14T16:30:00Z" },
        },
        "https://github.com/example/web/pull/41": {
            id: "lin-41", identifier: "GKA-7",
            title: "Earlier refund change 2: the quiet finished line",
            url: "https://linear.app/knit/issue/GKA-7", state: "Done",
            parent: null, synced: "",
            merge: { base: "dev", commit: "3c2b1a0f9e8d7c6b", at: "2026-09-19T18:00:00Z" },
            released: "5a4f3e2d1c0b9a8f",
        },
        "https://github.com/example/api/pull/87": {
            id: "lin-87", identifier: "GKA-10", title: "POST /refunds",
            url: "https://linear.app/knit/issue/GKA-10", state: "In Progress",
            parent: null, synced: "",
        },
    },
    parents: {},
    linked: [
        {
            id: "lin-2688", identifier: "GKA-2688",
            title: "Admin UX fixes for weighting schemes",
            url: "https://linear.app/knit/issue/GKA-2688",
            state: "In Progress", state_type: "started", assignee: "Sam",
            linked_by: "operator", at: "2026-12-01T10:00:00Z",
        },
        {
            id: "lin-12", identifier: "GKA-12", title: "Refund copy on the ticket",
            url: "https://linear.app/knit/issue/GKA-12",
            state: "Done", state_type: "completed", assignee: null,
            linked_by: "found", found_in: "title", at: "2026-12-01T10:05:00Z",
        },
    ],
};

const PROJECTS: Record<string, ProjectLinear> = {
    webshop: { team: "GKA", labels: { web: "Web", api: "API" }, mapping: MAPPING },
    atlas: { team: "GKA", labels: { api: "API" }, mapping: MAPPING },
    relay: { team: "WEB", labels: {}, mapping: MAPPING },
};

/** A project's block with a development branch and a production branch, as a spec has it. */
function specBlock(team: string): string {
    return [
        "pipeline:", "  linear:", `    team: ${team}`,
        "    states: { working: In Progress, staged: In Dev Env, done: Done }",
        "    production: main", "",
    ].join("\n");
}

/** Issues the link box can attach. The session's own tickets are refused as already linked. */
const LINKABLE: Record<string, Omit<LinearLinked, "identifier" | "linked_by" | "at">> = {
    "GKA-100": {
        id: "lin-100", title: "A ticket linked from the box",
        url: "https://linear.app/knit/issue/GKA-100",
        state: "In Review", state_type: "started", assignee: "Sam",
    },
    "GKA-77": {
        id: "lin-77", title: "Linked from a Linear URL",
        url: "https://linear.app/knit/issue/GKA-77",
        state: "Canceled", state_type: "canceled", assignee: null,
    },
};

function status(projects: readonly ProjectView[]): PluginStatus {
    const teams: string[] = [];
    for (const project of projects) {
        const team = project_linear(project.plugins)?.team;
        if (team !== undefined && !teams.includes(team)) {
            teams.push(team);
        }
    }
    if (teams.length === 0) {
        return { state: "no-project", detail: "no project has a linear block" };
    }
    const label = teams.length === 1 ? "team" : "teams";
    const detail = `${label} ${teams.join(", ")}, 4 tickets synced \u00b7 ${MAPPING}`;
    return { state: "on", detail };
}

function refuse(status: number, error: string): FixtureAnswer {
    return { status, body: { error } };
}

function withLinked(linear: SessionLinear, linked: LinearLinked[]): FixtureAnswer {
    const next: SessionLinear = { ...linear, linked };
    if (linked.length === 0) {
        delete next.linked;
    }
    return { status: 200, body: { ok: true }, stored: { slice: next } };
}

function unlink(linear: SessionLinear, identifier: string): FixtureAnswer {
    const linked = linear.linked ?? [];
    if (!linked.some((ticket) => ticket.identifier === identifier)) {
        const owned = Object.values(linear.prs).some((ticket) => ticket.identifier === identifier);
        return refuse(409, owned
            ? `${identifier} follows a pull request. It is not removed here.`
            : `${identifier} is not a linked ticket of this session.`);
    }
    return withLinked(linear, linked.filter((ticket) => ticket.identifier !== identifier));
}

function link(linear: SessionLinear, raw: PluginJson | undefined): FixtureAnswer {
    const ref = typeof raw === "string" ? parse_linear_ref(raw) : null;
    if (ref === null) {
        return refuse(400, "Give a ticket id like GKA-2688, or a Linear URL.");
    }
    const have = [
        ...Object.values(linear.prs),
        ...Object.values(linear.parents),
        ...(linear.linked ?? []),
    ];
    if (have.some((ticket) => ticket.identifier === ref)) {
        return refuse(409, `${ref} is already a ticket of this session.`);
    }
    const known = LINKABLE[ref];
    if (known === undefined) {
        return refuse(404, `Linear has no ticket ${ref}.`);
    }
    const ticket: LinearLinked = {
        ...known, identifier: ref, linked_by: "operator", at: new Date().toISOString(),
    };
    return withLinked(linear, [...(linear.linked ?? []), ticket]);
}

/** `POST link` and `DELETE link/:identifier`. A known extra id can be linked. */
function route(request: FixtureRequest): FixtureAnswer {
    const linear = session_linear(request.slice) ?? { prs: {}, parents: {} };
    if (request.method === "DELETE" && request.rest.startsWith("link/")) {
        return unlink(linear, decodeURIComponent(request.rest.slice("link/".length)));
    }
    if (request.method === "POST" && request.rest === "link") {
        return link(linear, request.body["ticket"]);
    }
    return refuse(404, `the fixture has no ${request.method} ${request.rest}`);
}

export const plugin: FixturePlugin = {
    id: LINEAR_ID,
    sessions: { s17: REFUND },
    projects: PROJECTS,
    specs: { atlas: specBlock("GKA"), relay: specBlock("WEB") },
    label: "Linear",
    status,
    route,
};

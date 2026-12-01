// What the Settings page's Integrations section can say without probing the machine. Linear
// is the first row. GitHub, Slack and Docker are not here: the daemon does not serve their
// state on a route, and this task does not add doctor-style probes.
import type {
    IntegrationView, SessionLinear, SessionSummary, Settings,
} from "@spinner/protocol";
import type { SpinnerHome } from "./home.js";
import { list_projects } from "./projects.js";
import { linear_enabled } from "./settings.js";

export const LINEAR_KEY_HINT = "no API key: put LINEAR_API_KEY in ~/.spinner/env";
export const LINEAR_OFF = "off";
export const LINEAR_NO_PROJECT = "no project has a linear block";

export interface LinearFacts {
    /** `integrations.linear.enabled`; absent on the settings document means on. */
    enabled: boolean;
    api_key: boolean;
    /** Team keys of projects whose spec has a `linear` block. */
    teams: readonly string[];
    /** Tickets recorded on live sessions. The switch never deletes them. */
    tickets: number;
}

/** The Linear row. Off wins over a missing key, which wins over a project with no block. */
export function linear_row(facts: LinearFacts): IntegrationView {
    if (!facts.enabled) {
        return { id: "linear", name: "Linear", enabled: false, state: "off", detail: LINEAR_OFF };
    }
    if (!facts.api_key) {
        return {
            id: "linear", name: "Linear", enabled: true, state: "no-key", detail: LINEAR_KEY_HINT,
        };
    }
    if (facts.teams.length === 0) {
        return {
            id: "linear", name: "Linear", enabled: true, state: "no-project",
            detail: LINEAR_NO_PROJECT,
        };
    }
    const teams = facts.teams.join(", ");
    const noun = facts.tickets === 1 ? "ticket" : "tickets";
    const label = facts.teams.length === 1 ? "team" : "teams";
    return {
        id: "linear",
        name: "Linear",
        enabled: true,
        state: "on",
        detail: `on: ${label} ${teams}, ${facts.tickets} ${noun} synced`,
    };
}

/** Team keys the listed projects name, in list order, each once. */
export function linear_teams(home: SpinnerHome, log: (line: string) => void): string[] {
    const teams: string[] = [];
    for (const project of list_projects(home, log)) {
        const team = project.linear_team;
        if (team !== undefined && team !== null && !teams.includes(team)) {
            teams.push(team);
        }
    }
    return teams;
}

/** Tickets stored on the sessions: pull-request tickets and parent tickets. */
export function synced_tickets(blocks: readonly (SessionLinear | undefined)[]): number {
    let count = 0;
    for (const linear of blocks) {
        if (linear === undefined) {
            continue;
        }
        count += Object.keys(linear.prs).length + Object.keys(linear.parents).length;
    }
    return count;
}

function ticket_blocks(sessions: readonly SessionSummary[]): (SessionLinear | undefined)[] {
    return sessions.map((summary) => summary.session.linear);
}

export function linear_facts(
    settings: Settings,
    home: SpinnerHome,
    sessions: readonly SessionSummary[],
    env: Readonly<Record<string, string | undefined>>,
    log: (line: string) => void,
): LinearFacts {
    const key = env["LINEAR_API_KEY"];
    return {
        enabled: linear_enabled(settings),
        api_key: key !== undefined && key !== "",
        teams: linear_teams(home, log),
        tickets: synced_tickets(ticket_blocks(sessions)),
    };
}

/** The list `GET /integrations` answers. Later integrations append a row. */
export function integration_rows(
    settings: Settings,
    home: SpinnerHome,
    sessions: readonly SessionSummary[],
    env: Readonly<Record<string, string | undefined>>,
    log: (line: string) => void,
): IntegrationView[] {
    return [linear_row(linear_facts(settings, home, sessions, env, log))];
}

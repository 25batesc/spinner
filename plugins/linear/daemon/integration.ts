// The plugin's row of `GET /integrations`, which Settings shows: what it can say without
// probing the machine or calling Linear.
import type { IntegrationView, PluginContext } from "@spinner/protocol";
import { LINEAR_ID, project_linear, type SessionLinear } from "../protocol/linear.js";
import { ticket_session } from "./store.js";

export const LINEAR_LABEL = "Linear";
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
export function linear_teams(ctx: Pick<PluginContext, "project_summaries">): string[] {
    const teams: string[] = [];
    for (const summary of ctx.project_summaries()) {
        const team = project_linear({ [LINEAR_ID]: summary })?.team;
        if (team !== undefined && !teams.includes(team)) {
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

export function linear_facts(ctx: PluginContext): LinearFacts {
    return {
        enabled: ctx.enabled(),
        api_key: ctx.env["LINEAR_API_KEY"] !== undefined,
        teams: linear_teams(ctx),
        tickets: synced_tickets(ctx.sessions().map((session) => ticket_session(session).linear)),
    };
}

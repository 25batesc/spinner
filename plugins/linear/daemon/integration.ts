// The plugin's line of its row in Settings, Integrations, while it is on: what it can say
// without probing the machine or calling Linear. The row and its switch are the base's.
import type { PluginContext, PluginStatus } from "@spinner/protocol";
import { LINEAR_ID, project_linear, type SessionLinear } from "../protocol/linear.js";
import { ticket_session } from "./store.js";

export const LINEAR_LABEL = "Linear";
export const LINEAR_KEY_HINT = "no API key: put LINEAR_API_KEY in ~/.spinner/env";
export const LINEAR_NO_PROJECT = "no project has a linear block";

export interface LinearMapping {
    team: string;
    line: string;
}

export interface LinearFacts {
    api_key: boolean;
    /** Team keys of projects whose spec has a `linear` block. */
    teams: readonly string[];
    /** `linear_mapping_line` of those projects, each once, with the first team that has it. */
    mappings: readonly LinearMapping[];
    /** Tickets recorded on live sessions. The switch never deletes them. */
    tickets: number;
}

/** The mapping of the projects: bare when they share one, else each with its team. */
function mapping_words(mappings: readonly LinearMapping[]): string {
    const [only] = mappings;
    if (only !== undefined && mappings.length === 1) {
        return ` \u00b7 ${only.line}`;
    }
    return mappings.map(({ team, line }) => ` \u00b7 ${team}: ${line}`).join("");
}

/** The plugin's state. A missing key wins over a project with no block. */
export function linear_status(facts: LinearFacts): PluginStatus {
    if (!facts.api_key) {
        return { state: "no-key", detail: LINEAR_KEY_HINT };
    }
    if (facts.teams.length === 0) {
        return { state: "no-project", detail: LINEAR_NO_PROJECT };
    }
    const teams = facts.teams.join(", ");
    const noun = facts.tickets === 1 ? "ticket" : "tickets";
    const label = facts.teams.length === 1 ? "team" : "teams";
    const mapping = mapping_words(facts.mappings);
    return { state: "on", detail: `${label} ${teams}, ${facts.tickets} ${noun} synced${mapping}` };
}

/** Team keys the listed projects name, and their mappings, in list order, each once. */
export function linear_projects(
    ctx: Pick<PluginContext, "project_summaries">,
): Pick<LinearFacts, "teams" | "mappings"> {
    const teams: string[] = [];
    const mappings: LinearMapping[] = [];
    for (const summary of ctx.project_summaries()) {
        const project = project_linear({ [LINEAR_ID]: summary });
        if (project !== undefined && !teams.includes(project.team)) {
            teams.push(project.team);
        }
        const line = project?.mapping;
        if (project !== undefined && line !== undefined &&
            !mappings.some((mapping) => mapping.line === line)) {
            mappings.push({ team: project.team, line });
        }
    }
    return { teams, mappings };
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
        api_key: ctx.env["LINEAR_API_KEY"] !== undefined,
        ...linear_projects(ctx),
        tickets: synced_tickets(ctx.sessions().map((session) => ticket_session(session).linear)),
    };
}

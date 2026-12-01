// Reads `pipeline.linear` of a project's `spinner.yaml` into a `LinearConfig` with every
// default filled in. The base hands the block over as parsed JSON and reads nothing of it.
import type { PluginBlock, PluginJson } from "@spinner/protocol";
import { LINEAR_STATES_DEFAULT, type LinearConfig } from "../protocol/linear.js";

function record(value: PluginJson | undefined): PluginBlock {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return value;
    }
    return {};
}

function string_value(value: PluginJson | undefined): string | undefined {
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The `linear:` block: on once it names a `team`. `labels` maps a repo key to a label name;
 * `states` renames the workflow state of each stage: `draft`, `open`, `merged`, `closed`
 * (a pull request closed without a merge) and `hold` (its group is on hold).
 */
export function linear_config(input: PluginJson | undefined): LinearConfig | undefined {
    const block = record(input);
    const team = string_value(block["team"]);
    if (team === undefined) {
        return undefined;
    }
    const labels: Record<string, string> = {};
    for (const [repo, name] of Object.entries(record(block["labels"]))) {
        const label = string_value(name);
        if (label !== undefined) {
            labels[repo] = label;
        }
    }
    const states = record(block["states"]);
    return {
        team,
        labels,
        states: {
            draft: string_value(states["draft"]) ?? LINEAR_STATES_DEFAULT.draft,
            open: string_value(states["open"]) ?? LINEAR_STATES_DEFAULT.open,
            merged: string_value(states["merged"]) ?? LINEAR_STATES_DEFAULT.merged,
            closed: string_value(states["closed"]) ?? LINEAR_STATES_DEFAULT.closed,
            hold: string_value(states["hold"]) ?? LINEAR_STATES_DEFAULT.hold,
        },
    };
}

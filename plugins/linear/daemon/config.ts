// Reads `pipeline.linear` of a project's `spinner.yaml` into a `LinearConfig` with every
// default filled in. The base hands the block over as parsed JSON and reads nothing of it.
import type { PluginBlock, PluginJson } from "@spinner/protocol";
import {
    LINEAR_STATES_DEFAULT, type LinearConfig, type LinearStates,
} from "../protocol/linear.js";

function record(value: PluginJson | undefined): PluginBlock {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return value;
    }
    return {};
}

function string_value(value: PluginJson | undefined): string | undefined {
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

function strings(value: PluginJson | undefined): Record<string, string> {
    const found: Record<string, string> = {};
    for (const [key, entry] of Object.entries(record(value))) {
        const text = string_value(entry);
        if (text !== undefined) {
            found[key] = text;
        }
    }
    return found;
}

/**
 * The state names. A spec written before 2026-12-01 names the pull request's states
 * `draft`, `open` and `merged`, and still loads: `draft` and `open` are both `working`, and
 * `merged` is `staged`. When the two differ, `open` wins and `note` is told, so the person
 * who wrote the spec learns which of the names is used.
 */
function state_names(block: PluginBlock, note: (line: string) => void): LinearStates {
    const draft = string_value(block["draft"]);
    const open = string_value(block["open"]);
    const stated = string_value(block["working"]);
    if (stated === undefined && draft !== undefined && open !== undefined && draft !== open) {
        note(`linear: the spec names \`states.draft\` "${draft}" and \`states.open\` ` +
            `"${open}"; both are now \`states.working\`, and "${open}" is used`);
    }
    const working = stated ?? open ?? draft ?? LINEAR_STATES_DEFAULT.working;
    return {
        working,
        staged: string_value(block["staged"]) ?? string_value(block["merged"]) ?? working,
        done: string_value(block["done"]) ?? LINEAR_STATES_DEFAULT.done,
        closed: string_value(block["closed"]) ?? LINEAR_STATES_DEFAULT.closed,
        hold: string_value(block["hold"]) ?? LINEAR_STATES_DEFAULT.hold,
    };
}

/**
 * The `linear:` block: on once it names a `team`. `labels` maps a repo key to a label name.
 * `states` names the workflow state of each stage: `working`, `staged`, `done`, `closed`
 * (a pull request closed without a merge) and `hold` (its group is on hold). `production`
 * is the production branch, one name or a name by repo key. `note` gets a sentence about a
 * spec that loads and should be rewritten.
 */
export function linear_config(
    input: PluginJson | undefined,
    note: (line: string) => void = () => undefined,
): LinearConfig | undefined {
    const block = record(input);
    const team = string_value(block["team"]);
    if (team === undefined) {
        return undefined;
    }
    const config: LinearConfig = {
        team,
        labels: strings(block["labels"]),
        states: state_names(record(block["states"]), note),
    };
    const every = string_value(block["production"]);
    const by_repo = strings(block["production"]);
    if (every !== undefined) {
        config.production = every;
    } else if (Object.keys(by_repo).length > 0) {
        config.production = by_repo;
    }
    return config;
}

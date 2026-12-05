// A plan and what is known of an environment, as the plugin's store holds them and as its
// routes answer them. A plan is one CloudFormation change set: the exact changes AWS would
// make of the project's infrastructure file for one environment. Nothing here is a secret.
// The readers at the end take the routes' JSON for the UI half; they throw nothing.
import type { PluginBlock, PluginJson } from "@spinner/protocol";

/** Plans the store keeps; the oldest that ended leave first. */
export const PLANS_KEPT_MAX = 20;
/** Changes of one plan the store keeps and the approval lists. */
export const PLAN_ITEMS_MAX = 150;
/** Lines of the cloud stack's events a record keeps for the page. */
export const APPLY_EVENTS_MAX = 30;
/** Outputs of a cloud stack that are kept, and characters of one value. */
export const OUTPUTS_MAX = 30;
export const OUTPUT_VALUE_CHARS_MAX = 512;
/** Reasons of failing resources a record keeps. */
export const REASONS_MAX = 10;
/** A plan's approval waits this long for the operator: a day. */
export const APPROVAL_LIFE_S = 24 * 3600;

/** One change of a plan: what AWS would do to one resource of the template. */
export type AwsPlanItem = {
    /** The logical id in the template. */
    id: string;
    /** The resource type, as `AWS::RDS::DBInstance`. */
    type: string;
    action: "add" | "change" | "remove";
    /** Whether a change replaces the resource: a new one is made and the old one deleted. */
    replaced: "true" | "false" | "conditional";
};

/** Who asked for a plan. */
export type AwsAsker =
    | { kind: "operator" }
    | { kind: "agent"; session: string; agent: string };

/**
 * Where a plan stands.
 *   planning    the plan job runs
 *   no-changes  AWS found nothing to change; the change set was deleted
 *   refused     Spinner refused it: a rule of the template, the data rule, or AWS's own check
 *   waiting     the approval waits for the operator
 *   declined    the operator refused it; the change set was deleted
 *   expired     the approval's time passed; the change set was deleted
 *   replaced    a newer plan of the environment took its place while it waited: its
 *               approval was withdrawn and its change set deleted (`replaced_by`)
 *   approved    approved; the apply has not executed the change set yet
 *   applying    the change set was handed to AWS, which works on the cloud stack
 *   applied     the cloud stack reached its new state
 *   failed      the plan or the apply failed; `detail` says why
 */
export type AwsPlanState =
    | "planning" | "no-changes" | "refused" | "waiting" | "declined" | "expired"
    | "replaced" | "approved" | "applying" | "applied" | "failed";

/** The states after which nothing more happens to a plan. */
export const ENDED: readonly AwsPlanState[] = [
    "no-changes", "refused", "declined", "expired", "replaced", "applied", "failed",
];

/** One output of a cloud stack. `hidden`: the value looked like a secret and was not kept. */
export type AwsOutput = { key: string; value: string; hidden: boolean };

export type AwsPlan = {
    /** `p-12`; the change set's name holds it. */
    id: string;
    project: string;
    environment: string;
    /** The profile and the account the plan was made with, and the region. */
    profile: string;
    account: string;
    region: string;
    asked_by: AwsAsker;
    /** Why, in the asker's words; empty when none were given. */
    reason: string;
    /** Where the template was read from. */
    repo: string;
    path: string;
    /** The commit the template was read at; of a worktree, its HEAD. */
    commit: string;
    /** `base`: the repo's base branch. `worktree`: a session's worktree, as it was on disk. */
    source: "base" | "worktree";
    /** The SHA-256 of the template's text. */
    hash: string;
    /** The cloud stack's name, and the change set's name and id (its ARN, once made). */
    stack: string;
    change_set: string;
    change_set_id: string;
    /** `CREATE` for a cloud stack that does not exist yet, else `UPDATE`. */
    type: "CREATE" | "UPDATE";
    items: AwsPlanItem[];
    /** ISO 8601, when the plan was asked. */
    time: string;
    state: AwsPlanState;
    /** The refusal or the failure, in a sentence; empty otherwise. */
    detail: string;
    /** The base's approval, once asked. */
    approval: string;
    /**
     * When the change set was handed to AWS, and the id of the cloud stack's newest event
     * just before: the events after it are this apply's. Empty before the apply.
     */
    executed: string;
    event_mark: string;
    /** When the apply ended, the cloud stack's last status, and what it left. */
    finished: string;
    stack_status: string;
    outputs: AwsOutput[];
    /** The failing resources' reasons of a failed apply. */
    reasons: string[];
    /** The last lines of the cloud stack's events while and after the apply. */
    events: string[];
    /**
     * ISO 8601, when the base branch was fetched from the remote for this plan: a plan of
     * a protected environment. Empty for a plan that fetched nothing, and in an older store.
     */
    fetched: string;
    /**
     * The plan that waited for this environment when this one was asked, which this one
     * replaces once AWS is about to make its change set; and, on a plan that was replaced,
     * the plan that took its place. Each empty when there is none, and in an older store.
     */
    replaces: string;
    replaced_by: string;
};

/** How the page words the state of an environment's cloud stack. */
export type AwsStackState = "none" | "in-progress" | "ok" | "failed" | "unknown";

/** What was last read of an environment's cloud stack from AWS. */
export type AwsStackRead = {
    state: AwsStackState;
    /** CloudFormation's own status, as `UPDATE_COMPLETE`; empty for `none` and `unknown`. */
    status: string;
    /** Why the read could not say, for `unknown`. */
    detail: string;
    outputs: AwsOutput[];
    /** ISO 8601, when it was read. */
    time: string;
};

/** One environment as the project's section shows it. */
export type AwsEnvironmentView = {
    name: string;
    protected: boolean;
    /** The cloud stack's name. */
    stack: string;
    /** The last read from AWS; absent before the first. */
    read?: AwsStackRead;
    /** The plan that waits for the operator, plans or applies now; absent when none does. */
    active?: AwsPlan;
    /** The last apply that ended; absent before the first. */
    last_apply?: AwsPlan;
    /** The last plan that ended without an apply, when it is newer than the last apply. */
    last_plan?: AwsPlan;
};

/** `GET /projects/:name/aws/environments`. */
export type AwsEnvironments = {
    /** The problems of the `aws:` block; with one, no environment is listed. */
    problems: string[];
    /** Why the last live read did not reach AWS; empty when it did, or before the first. */
    live_problem: string;
    /** The infrastructure file the block names; null while it names none. */
    template: { repo: string; path: string } | null;
    /** The region the block offers; empty when it names none. */
    region: string;
    environments: AwsEnvironmentView[];
};

/** The CloudFormation statuses of a cloud stack that has reached its state. */
const STACK_OK: readonly string[] = ["CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE"];

/**
 * A cloud stack's state from CloudFormation's status. The names are the values of
 * `StackStatus` in the AWS CLI reference, `cloudformation describe-stacks`. A stack in
 * `REVIEW_IN_PROGRESS` exists only because a change set of type CREATE was made for it, so
 * it reads as none yet.
 */
export function stack_state(status: string): AwsStackState {
    if (status === "" || status === "REVIEW_IN_PROGRESS" || status === "DELETE_COMPLETE") {
        return "none";
    }
    if (STACK_OK.includes(status)) {
        return "ok";
    }
    return status.endsWith("_IN_PROGRESS") ? "in-progress" : "failed";
}

function is_block(value: PluginJson | undefined): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: PluginJson | undefined): string {
    return typeof value === "string" ? value : "";
}

function texts(value: PluginJson | undefined): string[] {
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

function outputs_of(value: PluginJson | undefined): AwsOutput[] {
    const list = Array.isArray(value) ? value : [];
    return list.flatMap((entry) => is_block(entry) && typeof entry["key"] === "string"
        ? [{ key: entry["key"], value: text(entry["value"]), hidden: entry["hidden"] === true }]
        : []).slice(0, OUTPUTS_MAX);
}

function items_of(value: PluginJson | undefined): AwsPlanItem[] {
    const list = Array.isArray(value) ? value : [];
    return list.flatMap((entry): AwsPlanItem[] => {
        if (!is_block(entry)) {
            return [];
        }
        const { action, replaced } = entry;
        if (action !== "add" && action !== "change" && action !== "remove") {
            return [];
        }
        const how = replaced === "true" || replaced === "conditional" ? replaced : "false";
        return [{ id: text(entry["id"]), type: text(entry["type"]), action, replaced: how }];
    }).slice(0, PLAN_ITEMS_MAX);
}

const STATES: readonly AwsPlanState[] = [
    "planning", "no-changes", "refused", "waiting", "declined", "expired", "replaced",
    "approved", "applying", "applied", "failed",
];

function asker_of(value: PluginJson | undefined): AwsAsker {
    if (is_block(value) && value["kind"] === "agent") {
        return { kind: "agent", session: text(value["session"]), agent: text(value["agent"]) };
    }
    return { kind: "operator" };
}

/** A plan as parsed JSON holds it; null for anything else. A hand-edited store may be. */
export function plan_of(value: PluginJson | undefined): AwsPlan | null {
    if (!is_block(value)) {
        return null;
    }
    const state = STATES.find((known) => known === value["state"]);
    const id = text(value["id"]);
    if (state === undefined || !/^p-\d+$/.test(id) || text(value["project"]) === "") {
        return null;
    }
    return {
        id,
        project: text(value["project"]),
        environment: text(value["environment"]),
        profile: text(value["profile"]),
        account: text(value["account"]),
        region: text(value["region"]),
        asked_by: asker_of(value["asked_by"]),
        reason: text(value["reason"]),
        repo: text(value["repo"]),
        path: text(value["path"]),
        commit: text(value["commit"]),
        source: value["source"] === "worktree" ? "worktree" : "base",
        hash: text(value["hash"]),
        stack: text(value["stack"]),
        change_set: text(value["change_set"]),
        change_set_id: text(value["change_set_id"]),
        type: value["type"] === "UPDATE" ? "UPDATE" : "CREATE",
        items: items_of(value["items"]),
        time: text(value["time"]),
        state,
        detail: text(value["detail"]),
        approval: text(value["approval"]),
        executed: text(value["executed"]),
        event_mark: text(value["event_mark"]),
        finished: text(value["finished"]),
        stack_status: text(value["stack_status"]),
        outputs: outputs_of(value["outputs"]),
        reasons: texts(value["reasons"]),
        events: texts(value["events"]),
        fetched: text(value["fetched"]),
        replaces: text(value["replaces"]),
        replaced_by: text(value["replaced_by"]),
    };
}

const READ_STATES: readonly AwsStackState[] = ["none", "in-progress", "ok", "failed", "unknown"];

export function read_of(value: PluginJson | undefined): AwsStackRead | null {
    if (!is_block(value)) {
        return null;
    }
    const state = READ_STATES.find((known) => known === value["state"]);
    return state === undefined ? null : {
        state,
        status: text(value["status"]),
        detail: text(value["detail"]),
        outputs: outputs_of(value["outputs"]),
        time: text(value["time"]),
    };
}

function environment_of(value: PluginJson): AwsEnvironmentView | null {
    if (!is_block(value) || typeof value["name"] !== "string") {
        return null;
    }
    const view: AwsEnvironmentView = {
        name: value["name"],
        protected: value["protected"] !== false,
        stack: text(value["stack"]),
    };
    const read = read_of(value["read"]);
    if (read !== null) {
        view.read = read;
    }
    for (const key of ["active", "last_apply", "last_plan"] as const) {
        const plan = plan_of(value[key]);
        if (plan !== null) {
            view[key] = plan;
        }
    }
    return view;
}

/** The answer of the environments route as the UI half reads it; null for another shape. */
export function environments_of(value: PluginJson | undefined): AwsEnvironments | null {
    if (!is_block(value) || !Array.isArray(value["environments"])) {
        return null;
    }
    const template = value["template"];
    return {
        problems: texts(value["problems"]),
        live_problem: text(value["live_problem"]),
        template: is_block(template)
            ? { repo: text(template["repo"]), path: text(template["path"]) }
            : null,
        region: text(value["region"]),
        environments: value["environments"].flatMap((entry) => {
            const view = environment_of(entry);
            return view === null ? [] : [view];
        }),
    };
}

/** How many of each kind a plan holds, in the words of the approval's summary. */
function plan_counts(items: readonly AwsPlanItem[]): {
    adds: number; changes: number; replacements: number; removals: number;
} {
    let adds = 0;
    let changes = 0;
    let replacements = 0;
    let removals = 0;
    for (const item of items) {
        if (item.action === "add") {
            adds += 1;
        } else if (item.action === "remove") {
            removals += 1;
        } else if (item.replaced === "false") {
            changes += 1;
        } else {
            replacements += 1;
        }
    }
    return { adds, changes, replacements, removals };
}

function count(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
}

/** `2 adds, 1 change, no replacement, no removal.` */
export function counts_sentence(items: readonly AwsPlanItem[]): string {
    const { adds, changes, replacements, removals } = plan_counts(items);
    const none = (n: number, one: string, many: string): string =>
        n === 0 ? `no ${one}` : count(n, one, many);
    return `${none(adds, "add", "adds")}, ${none(changes, "change", "changes")}, ` +
        `${none(replacements, "replacement", "replacements")}, ` +
        `${none(removals, "removal", "removals")}.`;
}

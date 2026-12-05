// The CloudFormation part of the stand-in `aws` (`fake-aws.ts`). It calls nothing. It
// keeps cloud stacks and change sets in `stacks.json` of the stand-in's directory, by
// account, region and stack name, and answers the seven commands the plugin runs:
//   validate-template, create-change-set, describe-change-set, execute-change-set,
//   delete-change-set, describe-stacks, describe-stack-events
// A change set is computed as AWS computes one, from the template text: a resource the
// stack lacks is `Add`, one the template lacks is `Remove`, one whose body changed is
// `Modify`. The scenario file says what the template cannot: which resources a change
// replaces, which resource fails while the stack is made, and the stack's outputs. An
// executed change set plays out over the following `describe-stacks` calls, a few events
// per call, so a job that follows the stack sees it move without waiting. The JSON shapes
// follow the AWS CLI reference; the error texts are written after the CLI's as
// remembered, not recorded from one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";

/** What a test or the proof says of the cloud, under `cloudformation` of the scenario file. */
export interface CloudScenario {
    /** `validate-template` fails with this message. */
    invalid?: string;
    /** Logical ids whose `Modify` replaces the resource: `True` or `Conditional`. */
    replacement?: Record<string, "True" | "Conditional">;
    /** Logical ids that fail while a change set is executed, with the reason. */
    fail?: Record<string, string>;
    /** The outputs of a stack that reached its state, by stack name. */
    outputs?: Record<string, Record<string, string>>;
    /** Events one `describe-stacks` call moves an executing stack forward by; 3 when absent. */
    events_per_look?: number;
    /** `create-change-set` answers after this many milliseconds; at once when absent. */
    create_delay_ms?: number;
    /** `create-change-set` fails with this message, and makes nothing. */
    refuse_change_set?: string;
    /** `delete-change-set` fails with this message, and deletes nothing. */
    refuse_delete?: string;
}

/** The longest a scenario can hold one call: under the plugin's own bound of a call. */
const DELAY_MS_MAX = 10_000;

interface Event {
    EventId: string;
    Timestamp: string;
    LogicalResourceId: string;
    ResourceType: string;
    ResourceStatus: string;
    ResourceStatusReason?: string;
}

interface ResourceChange {
    Action: "Add" | "Modify" | "Remove";
    LogicalResourceId: string;
    ResourceType: string;
    Replacement?: "True" | "False" | "Conditional";
}

interface ChangeSet {
    name: string;
    id: string;
    type: string;
    status: "CREATE_COMPLETE" | "FAILED";
    reason: string;
    changes: ResourceChange[];
    template: string;
}

interface Stack {
    name: string;
    status: string;
    /** The template of the stack as it stands; empty before its first create ended. */
    template: string;
    outputs: Record<string, string>;
    change_sets: ChangeSet[];
    events: Event[];
    /** The events an executed change set still has to show, and the template it ends with. */
    pending: Event[];
    pending_template: string;
    pending_ok: boolean;
}

type Stacks = Record<string, Stack>;

export interface CloudCall {
    dir: string;
    operation: string;
    account: string;
    region: string;
    scenario: CloudScenario;
    option(name: string): string | undefined;
    fail(code: number, message: string): never;
}

const STACK_TYPE = "AWS::CloudFormation::Stack";

function resources_of(template: string): Record<string, { type: string; body: string }> {
    const document = parseDocument(template === "" ? "{}" : template, { logLevel: "silent" });
    const found: Record<string, { type: string; body: string }> = {};
    // SAFETY: a template is a mapping with a `Resources` mapping; anything else has none.
    const parsed = document.toJS() as { Resources?: Record<string, { Type?: string }> } | null;
    const resources = parsed?.Resources ?? {};
    for (const [id, resource] of Object.entries(resources)) {
        found[id] = { type: resource.Type ?? "", body: JSON.stringify(resource) };
    }
    return found;
}

function changes_between(before: string, after: string, scenario: CloudScenario): ResourceChange[] {
    const old = resources_of(before);
    const next = resources_of(after);
    const changes: ResourceChange[] = [];
    for (const [id, resource] of Object.entries(next)) {
        const was = old[id];
        if (was === undefined) {
            changes.push({ Action: "Add", LogicalResourceId: id, ResourceType: resource.type });
        } else if (was.body !== resource.body) {
            changes.push({
                Action: "Modify", LogicalResourceId: id, ResourceType: resource.type,
                Replacement: scenario.replacement?.[id] ?? "False",
            });
        }
    }
    for (const [id, resource] of Object.entries(old)) {
        if (next[id] === undefined) {
            changes.push({ Action: "Remove", LogicalResourceId: id, ResourceType: resource.type });
        }
    }
    return changes;
}

/** The events of an executed change set, oldest first, and whether the stack ends well. */
function script(
    stack: Stack,
    set: ChangeSet,
    scenario: CloudScenario,
): { events: Event[]; ok: boolean } {
    const create = set.type === "CREATE";
    const verb = create ? "CREATE" : "UPDATE";
    let count = stack.events.length;
    const event = (id: string, type: string, status: string, reason?: string): Event => {
        count += 1;
        return {
            EventId: `${stack.name}-${count}`, Timestamp: new Date().toISOString(),
            LogicalResourceId: id, ResourceType: type, ResourceStatus: status,
            ...(reason === undefined ? {} : { ResourceStatusReason: reason }),
        };
    };
    const events = [event(stack.name, STACK_TYPE, `${verb}_IN_PROGRESS`, "User Initiated")];
    const made: ResourceChange[] = [];
    for (const change of set.changes) {
        const id = change.LogicalResourceId;
        const how = change.Action === "Add" ? "CREATE" : change.Action === "Remove" ? "DELETE"
            : "UPDATE";
        events.push(event(id, change.ResourceType, `${how}_IN_PROGRESS`));
        const reason = scenario.fail?.[id];
        if (reason === undefined) {
            events.push(event(id, change.ResourceType, `${how}_COMPLETE`));
            made.push(change);
            continue;
        }
        events.push(event(id, change.ResourceType, `${how}_FAILED`, reason));
        const back = create ? "ROLLBACK" : "UPDATE_ROLLBACK";
        events.push(event(stack.name, STACK_TYPE, `${back}_IN_PROGRESS`,
            `The following resource(s) failed to ${how.toLowerCase()}: [${id}]. ` +
            "Rollback requested by user."));
        for (const undone of made.filter((entry) => entry.Action === "Add")) {
            events.push(event(undone.LogicalResourceId, undone.ResourceType, "DELETE_COMPLETE"));
        }
        events.push(event(stack.name, STACK_TYPE, `${back}_COMPLETE`));
        return { events, ok: false };
    }
    events.push(event(stack.name, STACK_TYPE, `${verb}_COMPLETE`));
    return { events, ok: true };
}

/** Moves an executing stack forward by a few events: one look of the job that follows it. */
function advance(stack: Stack, scenario: CloudScenario): void {
    const shown = stack.pending.splice(0, scenario.events_per_look ?? 3);
    stack.events.push(...shown);
    const own = shown.findLast((event) => event.ResourceType === STACK_TYPE);
    if (own !== undefined) {
        stack.status = own.ResourceStatus;
    }
    if (shown.length > 0 && stack.pending.length === 0 && stack.pending_ok) {
        stack.template = stack.pending_template;
        stack.outputs = scenario.outputs?.[stack.name] ?? {};
    }
}

/** Answers one `aws cloudformation <operation>` call: what it prints on standard output. */
export function cloudformation(call: CloudCall): string {
    const { operation, scenario, option, fail } = call;
    const file = join(call.dir, "stacks.json");
    // SAFETY: this file is the only writer of `stacks.json`.
    const stacks = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Stacks : {};
    const save = (): void => writeFileSync(file, JSON.stringify(stacks, null, 4));
    const key = (name: string): string => `${call.account}/${call.region}/${name}`;
    const validation = (op: string, message: string): never => fail(254,
        `An error occurred (ValidationError) when calling the ${op} operation: ${message}`);
    const template_of = (): string => {
        const body = option("--template-body") ?? "";
        if (!body.startsWith("file://")) {
            return fail(252, "the stand-in takes --template-body file://<path> only");
        }
        return readFileSync(body.slice("file://".length), "utf8");
    };
    const name = option("--stack-name") ?? "";
    const stack = stacks[key(name)];
    const set_name = option("--change-set-name") ?? "";
    /** A change set by its name on the named stack, or by its id on any stack. */
    const find_set = (): { stack: Stack; set: ChangeSet } | undefined => {
        for (const [owner_key, owner] of Object.entries(stacks)) {
            // A change set of another account or region is not this caller's to see.
            const set = owner_key !== key(owner.name) ? undefined
                : owner.change_sets.find((entry) =>
                    entry.id === set_name || (owner === stack && entry.name === set_name));
            if (set !== undefined) {
                return { stack: owner, set };
            }
        }
        return undefined;
    };
    const no_set = (op: string): never => fail(254, `An error occurred (ChangeSetNotFound) ` +
        `when calling the ${op} operation: ChangeSet [${set_name}] does not exist`);

    if (operation === "validate-template") {
        const template = template_of();
        if (scenario.invalid !== undefined) {
            return validation("ValidateTemplate", scenario.invalid);
        }
        return JSON.stringify({ Parameters: [], Description: `${template.length} characters` });
    }
    if (operation === "create-change-set") {
        if (scenario.create_delay_ms !== undefined) {
            // The proof holds a plan between its replace and its new change set with this.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0,
                Math.min(scenario.create_delay_ms, DELAY_MS_MAX));
        }
        if (scenario.refuse_change_set !== undefined) {
            return validation("CreateChangeSet", scenario.refuse_change_set);
        }
        const type = option("--change-set-type") ?? "UPDATE";
        const fresh = stack === undefined || stack.status === "REVIEW_IN_PROGRESS";
        if (type === "CREATE" && !fresh) {
            return validation("CreateChangeSet", `Stack [${name}] already exists`);
        }
        if (type === "UPDATE" && fresh) {
            return validation("CreateChangeSet", `Stack [${name}] does not exist`);
        }
        const owner: Stack = stack ?? {
            name, status: "REVIEW_IN_PROGRESS", template: "", outputs: {}, change_sets: [],
            events: [], pending: [], pending_template: "", pending_ok: false,
        };
        const template = template_of();
        const changes = changes_between(owner.template, template, scenario);
        const id = `arn:aws:cloudformation:${call.region}:${call.account}:changeSet/` +
            `${set_name}/${owner.change_sets.length + owner.events.length + 1}`;
        owner.change_sets.push({
            name: set_name, id, type, template, changes,
            status: changes.length === 0 ? "FAILED" : "CREATE_COMPLETE",
            reason: changes.length === 0
                ? "The submitted information didn't contain changes. Submit different " +
                    "information to create a change set."
                : "",
        });
        stacks[key(name)] = owner;
        save();
        const stack_id = `arn:aws:cloudformation:${call.region}:${call.account}:stack/${name}/1`;
        return JSON.stringify({ Id: id, StackId: stack_id });
    }
    if (operation === "describe-change-set") {
        const found = find_set() ?? no_set("DescribeChangeSet");
        return JSON.stringify({
            ChangeSetName: found.set.name, ChangeSetId: found.set.id,
            StackName: found.stack.name, Status: found.set.status,
            StatusReason: found.set.reason,
            ExecutionStatus: found.set.status === "FAILED" ? "UNAVAILABLE" : "AVAILABLE",
            Changes: found.set.changes.map((change) => (
                { Type: "Resource", ResourceChange: change }
            )),
        });
    }
    if (operation === "delete-change-set") {
        if (scenario.refuse_delete !== undefined) {
            return validation("DeleteChangeSet", scenario.refuse_delete);
        }
        const found = find_set();
        if (found !== undefined) {
            found.stack.change_sets = found.stack.change_sets.filter((set) => set !== found.set);
            save();
        }
        return "";
    }
    if (operation === "execute-change-set") {
        const found = find_set() ?? no_set("ExecuteChangeSet");
        const played = script(found.stack, found.set, scenario);
        found.stack.pending = played.events;
        found.stack.pending_ok = played.ok;
        found.stack.pending_template = found.set.template;
        // An executed change set is gone, and so are the others of the stack.
        found.stack.change_sets = [];
        advance(found.stack, { ...scenario, events_per_look: 1 });
        save();
        return "";
    }
    if (stack === undefined) {
        const op = operation === "describe-stacks" ? "DescribeStacks" : "DescribeStackEvents";
        return validation(op, `Stack with id ${name} does not exist`);
    }
    if (operation === "describe-stacks") {
        advance(stack, scenario);
        save();
        const outputs = Object.entries(stack.outputs).map(([OutputKey, OutputValue]) => (
            { OutputKey, OutputValue }
        ));
        return JSON.stringify({ Stacks: [{
            StackName: name, StackStatus: stack.status, Outputs: outputs,
        }] });
    }
    if (operation === "describe-stack-events") {
        return JSON.stringify({ StackEvents: [...stack.events].reverse() });
    }
    return fail(252, `the stand-in aws does not know: cloudformation ${operation}`);
}

// The CloudFormation commands the plugin runs, each through the operator's own `aws` with
// the project's profile and region passed explicitly. A plan is a change set: AWS computes
// what a template would change, and nothing changes until the change set is executed.
// `execute_change_set` is the one call here that changes a cloud resource; `plans.ts` calls
// it in one place, after an approval. The option and field names were read in the AWS CLI
// command reference (`cloudformation create-change-set`, `describe-change-set`,
// `execute-change-set`, `delete-change-set`, `validate-template`, `describe-stacks`,
// `describe-stack-events`) on 2026-12-04. The CLI's words for a stack or a change set that
// does not exist, and for a change set without changes, are from memory of its messages:
// a message this does not know reads as a failure, with the CLI's own last line.
import type { PluginBlock, PluginJson } from "@spinner/protocol";
import type { RunAws } from "./cli.js";
import { ENVIRONMENT_PARAMETER } from "./template.js";

/** The profile and the region every call names. */
export interface Target {
    profile: string;
    region: string;
}

/** `create-change-set` uploads the template; it gets longer than a question. */
const CREATE_MS = 60_000;

const EXPIRED = /expired|sso login|token has expired|refresh failed|session has expired/i;
const MISSING = /does not exist|ChangeSetNotFound/i;
/** The reason of a change set that failed because the template changes nothing. */
const NO_CHANGES = /didn.t contain changes|no updates are to be performed/i;

export interface CfnFailure {
    ok: false;
    /** The CLI's last line, or what went wrong with the call itself. */
    detail: string;
    /** True when the sign-in of the profile ended. */
    expired: boolean;
    /** True when AWS said the stack or the change set does not exist. */
    missing: boolean;
}

type Answer<T> = ({ ok: true } & T) | CfnFailure;

function last_line(text: string): string {
    return text.trim().split("\n").at(-1)?.trim() ?? "";
}

async function call(
    run: RunAws,
    target: Target,
    args: readonly string[],
    timeout_ms?: number,
): Promise<Answer<{ json: PluginJson }>> {
    const full = ["cloudformation", ...args, "--profile", target.profile,
        "--region", target.region, "--output", "json"];
    const result = await run(full, timeout_ms);
    if (result.code !== 0) {
        const detail = result.missing ? "the AWS CLI is not installed"
            : result.timed_out ? "aws did not answer in time"
            : last_line(result.stderr) || `aws ended with code ${result.code}`;
        return {
            ok: false, detail, expired: EXPIRED.test(result.stderr),
            missing: MISSING.test(result.stderr),
        };
    }
    try {
        // SAFETY: `JSON.parse` answers JSON or throws.
        const json = (result.stdout.trim() === "" ? {} : JSON.parse(result.stdout)) as PluginJson;
        return { ok: true, json };
    } catch {
        return { ok: false, detail: "aws answered something that is not JSON", expired: false,
            missing: false };
    }
}

/** A JSON object of AWS's answer; anything else reads as an empty one. */
function record(value: PluginJson | undefined): PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function text(value: PluginJson | undefined): string {
    return typeof value === "string" ? value : "";
}

function list(value: PluginJson | undefined): PluginJson[] {
    return Array.isArray(value) ? value : [];
}

/** `validate-template`: null when AWS takes the template, else its sentence. */
export async function validate_template(
    run: RunAws,
    target: Target,
    file: string,
): Promise<CfnFailure | null> {
    const answer = await call(run, target, ["validate-template", "--template-body",
        `file://${file}`]);
    return answer.ok ? null : answer;
}

export interface StackFacts {
    /** `StackStatus`, as `UPDATE_COMPLETE`; empty when the account has no such stack. */
    status: string;
    outputs: { key: string; value: string }[];
}

/** `describe-stacks --stack-name`. A stack that does not exist is an answer, not a failure. */
export async function describe_stack(
    run: RunAws,
    target: Target,
    stack: string,
): Promise<Answer<StackFacts>> {
    const answer = await call(run, target, ["describe-stacks", "--stack-name", stack]);
    if (!answer.ok) {
        return answer.missing ? { ok: true, status: "", outputs: [] } : answer;
    }
    const found = record(list(record(answer.json)["Stacks"])[0]);
    const outputs = list(found["Outputs"]).map((entry) => {
        const output = record(entry);
        return { key: text(output["OutputKey"]), value: text(output["OutputValue"]) };
    });
    return { ok: true, status: text(found["StackStatus"]), outputs };
}

export interface ChangeSetRequest {
    stack: string;
    /** The change set's name: letters, digits and hyphens, starting with a letter. */
    name: string;
    type: "CREATE" | "UPDATE";
    /** The file that holds the template's text. */
    file: string;
    /** The value of the template's `Environment` parameter. */
    environment: string;
    tags: Readonly<Record<string, string>>;
    description: string;
}

/**
 * The arguments of `create-change-set` after `cloudformation`. The parameters and the tags
 * are passed in the CLI's JSON syntax, one argument each, so a value with a comma or a
 * space is what it is. No `--capabilities`: a template with IAM resources is then refused
 * by AWS, which is what this step wants. No `--role-arn`: the project's profile does the
 * work, as the operator decided.
 */
export function create_change_set_args(request: ChangeSetRequest): string[] {
    const parameters = [
        { ParameterKey: ENVIRONMENT_PARAMETER, ParameterValue: request.environment },
    ];
    const tags = Object.entries(request.tags).map(([Key, Value]) => ({ Key, Value }));
    return [
        "create-change-set", "--stack-name", request.stack,
        "--change-set-name", request.name, "--change-set-type", request.type,
        "--template-body", `file://${request.file}`,
        "--parameters", JSON.stringify(parameters), "--tags", JSON.stringify(tags),
        "--description", request.description,
    ];
}

/** `create-change-set`: the change set's id (its ARN). */
export async function create_change_set(
    run: RunAws,
    target: Target,
    request: ChangeSetRequest,
): Promise<Answer<{ id: string }>> {
    const answer = await call(run, target, create_change_set_args(request), CREATE_MS);
    return answer.ok ? { ok: true, id: text(record(answer.json)["Id"]) } : answer;
}

export interface ResourceChange {
    /** `Add`, `Modify`, `Remove`, `Import`, `Dynamic` or `SyncWithActual`. */
    action: string;
    logical_id: string;
    type: string;
    /** `True`, `False` or `Conditional`; empty for an action that is not `Modify`. */
    replacement: string;
}

export interface ChangeSetFacts {
    id: string;
    /** `CREATE_PENDING`, `CREATE_IN_PROGRESS`, `CREATE_COMPLETE`, `FAILED`, … */
    status: string;
    /** `AVAILABLE` when it can be executed; `EXECUTE_COMPLETE`, `OBSOLETE`, … */
    execution_status: string;
    reason: string;
    /** True for a change set that failed because the template changes nothing. */
    no_changes: boolean;
    changes: ResourceChange[];
}

/** `describe-change-set`. One that is gone answers a failure with `missing`. */
export async function describe_change_set(
    run: RunAws,
    target: Target,
    stack: string,
    name: string,
): Promise<Answer<ChangeSetFacts>> {
    const answer = await call(run, target, ["describe-change-set", "--stack-name", stack,
        "--change-set-name", name]);
    if (!answer.ok) {
        return answer;
    }
    const found = record(answer.json);
    const changes = list(found["Changes"]).map((entry) => {
        const change = record(record(entry)["ResourceChange"]);
        return {
            action: text(change["Action"]),
            logical_id: text(change["LogicalResourceId"]),
            type: text(change["ResourceType"]),
            replacement: text(change["Replacement"]),
        };
    });
    const status = text(found["Status"]);
    const reason = text(found["StatusReason"]);
    return {
        ok: true,
        id: text(found["ChangeSetId"]),
        status,
        execution_status: text(found["ExecutionStatus"]),
        reason,
        no_changes: status === "FAILED" && changes.length === 0 && NO_CHANGES.test(reason),
        changes,
    };
}

/** The exact line an approval shows and the apply runs, after `aws cloudformation`. */
export function execute_change_set_args(id: string): string[] {
    return ["execute-change-set", "--change-set-name", id];
}

/** `execute-change-set`: AWS starts to change the cloud stack. */
export async function execute_change_set(
    run: RunAws,
    target: Target,
    id: string,
): Promise<CfnFailure | null> {
    const answer = await call(run, target, execute_change_set_args(id));
    return answer.ok ? null : answer;
}

/** `delete-change-set`. One that is gone already counts as deleted. */
export async function delete_change_set(
    run: RunAws,
    target: Target,
    stack: string,
    name: string,
): Promise<CfnFailure | null> {
    const answer = await call(run, target, ["delete-change-set", "--stack-name", stack,
        "--change-set-name", name]);
    return answer.ok || answer.missing ? null : answer;
}

export interface StackEvent {
    id: string;
    logical_id: string;
    type: string;
    status: string;
    reason: string;
}

/** Events read per look; the reference says they come newest first. */
const EVENTS_PER_LOOK = 50;

/** `describe-stack-events`, oldest first, at most `EVENTS_PER_LOOK` of the newest. */
export async function stack_events(
    run: RunAws,
    target: Target,
    stack: string,
): Promise<Answer<{ events: StackEvent[] }>> {
    const answer = await call(run, target, ["describe-stack-events", "--stack-name", stack,
        "--max-items", String(EVENTS_PER_LOOK)]);
    if (!answer.ok) {
        return answer;
    }
    const events = list(record(answer.json)["StackEvents"]).map((entry) => {
        const event = record(entry);
        return {
            id: text(event["EventId"]),
            logical_id: text(event["LogicalResourceId"]),
            type: text(event["ResourceType"]),
            status: text(event["ResourceStatus"]),
            reason: text(event["ResourceStatusReason"]),
        };
    });
    return { ok: true, events: events.reverse() };
}

/** A command as the operator would type it, for an approval's list. */
export function command_line(target: Target, args: readonly string[]): string {
    const quoted = args.map((arg) => /^[A-Za-z0-9_./:=@-]+$/.test(arg) ? arg
        : `'${arg.replace(/'/g, "'\\''")}'`);
    return ["aws", "cloudformation", ...quoted, "--profile", target.profile,
        "--region", target.region].join(" ");
}

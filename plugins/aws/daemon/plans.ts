// Plan and apply. A plan is a job that reads the project's infrastructure file, checks it
// against the project's rules, and asks AWS for a change set: the exact changes, with
// nothing changed. A plan that changes something asks the operator through the base's
// approval. The apply is a second job, started by the answer `approved` and by nothing
// else: it checks the account, the change set and the template again, executes the change
// set, and follows the cloud stack to its end. `execute_change_set` is called in one place
// in this file.
//
// What holds a change back here is Spinner's own mechanism, not AWS's: the project has one
// profile, so the agents' shell and this file have the same rights in the account. The
// rules that stand where a second role would stand: an agent cannot start an apply (the
// tool only plans); a plan that removes or replaces a data resource is refused in every
// environment; a protected environment is planned only from the base branch as the remote
// has it now, after a fetch of that branch. README.md says what that does and does not
// stop.
//
// Bounds on every wait:
//   the fetch of a protected plan takes at most 30 s (`git.ts`, `fetch_ms`);
//   a change set is looked at up to `CHANGE_SET_LOOKS_MAX` times, `poll_ms` apart;
//   an apply is followed for at most `APPLY_WAIT_MS_MAX` (a database takes many minutes);
//     past it the job ends, AWS goes on, and a refresh of the page finishes the record;
//   the tool waits `TOOL_WAIT_MS` for its plan, then answers that the plan still runs.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
    ApprovalItem, ApprovalView, Job, PluginContext, PluginJobTools, PluginProjectDetail,
} from "@spinner/protocol";
import {
    SIGN_IN_AGAIN, TAG_ENVIRONMENT, TAG_PROJECT, aws_block, ended_sentence,
    mismatch_sentence, stack_name,
    type AwsBinding, type AwsBlock, type AwsEnvironment, type AwsSignIn,
} from "../protocol/aws.js";
import {
    APPLY_EVENTS_MAX, APPROVAL_LIFE_S, ENDED, PLAN_ITEMS_MAX, REASONS_MAX, counts_sentence,
    stack_state, type AwsAsker, type AwsEnvironmentView, type AwsEnvironments, type AwsPlan,
    type AwsPlanItem, type AwsStackRead,
} from "../protocol/plans.js";
import {
    command_line, create_change_set, delete_change_set, describe_change_set, describe_stack,
    execute_change_set, execute_change_set_args, stack_events, validate_template,
    type CfnFailure, type ResourceChange, type StackEvent, type Target,
} from "./cloudformation.js";
import {
    fetch_base, fetch_ms, git_runner, read_from_base, read_from_worktree, type RunGit,
    type TemplateRead,
} from "./git.js";
import { shown_outputs } from "./outputs.js";
import type { AwsState } from "./state.js";
import { template_hash, template_problems } from "./template.js";

/** The wait between two looks at AWS while a job follows a change set or a cloud stack. */
const POLL_MS_DEFAULT = 5_000;
const POLL_MS_MIN = 10;
const POLL_MS_MAX = 60_000;
/** The variable that sets it: for the tests and the proof, which use a stand-in `aws`. */
export const POLL_ENV = "SPINNER_AWS_POLL_MS";
/** AWS computes a change set in seconds; sixty looks is five minutes at the default. */
const CHANGE_SET_LOOKS_MAX = 60;
/** How long an apply job follows the cloud stack: a new database takes 10 to 20 minutes. */
const APPLY_WAIT_MS_MAX = 90 * 60_000;
/** How long the agents' tool waits for its plan before it answers that the plan runs. */
const TOOL_WAIT_MS = 90_000;
const TOOL_LOOK_MS = 200;
/** Tries, 100 ms apart, for the daemon to be ready after a start, before recovery gives up. */
const RECOVER_TRIES_MAX = 50;

/**
 * The states in which a plan holds its environment. A plan that waits is replaced by a new
 * one; in the three other states no second plan or apply runs beside it.
 */
const HOLDING: readonly AwsPlan["state"][] = ["planning", "waiting", "approved", "applying"];

/** A plan Spinner refuses: the job ends with the sentence, and the record says `refused`. */
class PlanRefusal extends Error {}

function key_of(project: string, environment: string): string {
    return `${project}/${environment}`;
}

function short(commit: string): string {
    return commit.slice(0, 7);
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Why a sign-in that is not live stops a plan or an apply, with both ids for a mismatch. */
function account_refusal(binding: AwsBinding, sign_in: AwsSignIn): string | null {
    switch (sign_in.state) {
        case "live":
            return null;
        case "mismatch":
            return `${mismatch_sentence(binding.profile, sign_in.found, binding.account)} ` +
                "Nothing was run. Bind the project again on its page.";
        case "expired":
            return `${ended_sentence(binding.profile)} Nothing was run. Press ` +
                `\`${SIGN_IN_AGAIN}\` under AWS on the project's page, then ask again.`;
        case "unknown":
            return `AWS did not say who the profile ${binding.profile} is ` +
                `(${sign_in.detail}). Nothing was run.`;
    }
}

function item_of(change: ResourceChange): AwsPlanItem {
    const base = { id: change.logical_id, type: change.type };
    if (change.action === "Add") {
        return { ...base, action: "add", replaced: "false" };
    }
    if (change.action === "Remove") {
        return { ...base, action: "remove", replaced: "false" };
    }
    if (change.action === "Modify") {
        const replaced = change.replacement === "True" ? "true"
            : change.replacement === "Conditional" ? "conditional" : "false";
        return { ...base, action: "change", replaced };
    }
    // `Import`, `Dynamic` and any action this does not know: AWS could not say exactly, so
    // the item reads as a change that may replace the resource.
    return { ...base, action: "change", replaced: "conditional" };
}

/** The data resources a plan would remove or replace; `conditional` counts as replaced. */
export function data_losses(items: readonly AwsPlanItem[], block: AwsBlock): AwsPlanItem[] {
    return items.filter((item) => block.data.includes(item.type) &&
        (item.action === "remove" || (item.action === "change" && item.replaced !== "false")));
}

function approval_item(item: AwsPlanItem): ApprovalItem {
    const named = `${item.id}  ${item.type}`;
    if (item.action !== "change") {
        return { kind: item.action, text: named };
    }
    if (item.replaced === "false") {
        return { kind: "change", text: named };
    }
    const how = item.replaced === "true" ? "a new one is made and this one is deleted"
        : "replaced if AWS finds it must be";
    return { kind: "replace", text: `${named}  (${how})` };
}

function asker_words(asked: AwsAsker): string {
    return asked.kind === "operator" ? "you" : `${asked.agent} of session ${asked.session}`;
}

/** The line of one event of the cloud stack, as the job's log and the record keep it. */
function event_line(event: StackEvent): string {
    const reason = event.reason === "" ? "" : `: ${event.reason}`;
    return `${event.logical_id} ${event.status}${reason}`;
}

/** The context of one plan request, resolved before the job starts. */
interface Planned {
    binding: AwsBinding;
    block: AwsBlock;
    environment: AwsEnvironment;
    detail: PluginProjectDetail;
    /** The worktree to read the template from; null for the base branch. */
    worktree: string | null;
}

export interface PlanRequest {
    project: string;
    environment: string;
    asked_by: AwsAsker;
    reason: string;
    /** The session's worktrees by repo key, when an agent of a session asks. */
    worktrees?: Readonly<Record<string, string>>;
}

export class Plans {
    private readonly git: RunGit;
    private readonly poll_ms: number;
    /** The plans a job of this daemon works on now. */
    private readonly working = new Set<string>();
    /** Why the last live read of a project did not reach AWS, by project. */
    private readonly live_problems = new Map<string, string>();

    constructor(
        private readonly ctx: PluginContext,
        private readonly state: AwsState,
    ) {
        this.git = git_runner(ctx.env);
        const stated = Number.parseInt(ctx.env[POLL_ENV] ?? "", 10);
        this.poll_ms = Number.isFinite(stated)
            ? Math.min(POLL_MS_MAX, Math.max(POLL_MS_MIN, stated))
            : POLL_MS_DEFAULT;
    }

    private plans(): AwsPlan[] {
        return this.state.document.load().plans;
    }

    get(id: string): AwsPlan | null {
        return this.plans().find((plan) => plan.id === id) ?? null;
    }

    private save(): void {
        this.state.document.save();
    }

    /** Changes a plan's record and writes the store. */
    private update(plan: AwsPlan, change: Partial<AwsPlan>): void {
        Object.assign(plan, change);
        this.save();
    }

    private target(plan: Pick<AwsPlan, "profile" | "region">): Target {
        return { profile: plan.profile, region: plan.region };
    }

    private template_file(plan: AwsPlan): string {
        const dir = join(this.ctx.store.dir(), "plans");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return join(dir, `${plan.id}.template`);
    }

    /**
     * The block of a project with its problems, as the base holds them: the project loads
     * with a block that has one, and this plugin plans and reads nothing for it until the
     * block is right. The defaults when the file has no block.
     */
    private block_of(project: string): {
        detail: PluginProjectDetail | null; block: AwsBlock; problems: string[];
    } {
        const detail = this.ctx.project(project);
        const problems = detail?.problems ?? [];
        return { detail, block: aws_block(detail?.block, project), problems };
    }

    /** Everything the section shows of a project's environments, from the store alone. */
    environments(project: string): AwsEnvironments {
        const { block, problems } = this.block_of(project);
        const { reads } = this.state.document.load();
        const own = this.plans().filter((plan) => plan.project === project);
        const environments = problems.length > 0 ? [] : block.environments.map((environment) => {
            const { name } = environment;
            const of_env = own.filter((plan) => plan.environment === name);
            const view: AwsEnvironmentView = {
                name, protected: environment.protected, stack: stack_name(block, name),
            };
            const read = reads.get(key_of(project, name));
            if (read !== undefined) {
                view.read = read;
            }
            const active = of_env.findLast((plan) => HOLDING.includes(plan.state));
            if (active !== undefined) {
                view.active = active;
            }
            const last_apply = of_env.findLast((plan) => plan.executed !== "" &&
                ENDED.includes(plan.state));
            if (last_apply !== undefined) {
                view.last_apply = last_apply;
            }
            const last_plan = of_env.findLast((plan) => plan.executed === "" &&
                ENDED.includes(plan.state));
            if (last_plan !== undefined && last_plan.time > (last_apply?.time ?? "")) {
                view.last_plan = last_plan;
            }
            return view;
        });
        return {
            problems,
            live_problem: this.live_problems.get(project) ?? "",
            template: block.template,
            region: block.region,
            environments,
        };
    }

    /**
     * Reads each environment's cloud stack from AWS now, after the account check, and
     * keeps what it read. Called when the operator opens the section or presses refresh,
     * never on a timer. An apply that a restart left without a job is picked up here too.
     */
    async refresh(project: string): Promise<AwsEnvironments> {
        const binding = this.state.bindings.get(project);
        const { block, problems } = this.block_of(project);
        if (binding === null || problems.length > 0) {
            return this.environments(project);
        }
        const refusal = account_refusal(binding, await this.state.check(project, binding));
        if (refusal !== null) {
            this.live_problems.set(project, refusal);
            return this.environments(project);
        }
        this.live_problems.delete(project);
        const { reads } = this.state.document.load();
        for (const environment of block.environments) {
            const found = await describe_stack(this.state.run, binding,
                stack_name(block, environment.name));
            const time = new Date().toISOString();
            const read: AwsStackRead = found.ok
                ? {
                    state: stack_state(found.status), status: found.status, detail: "",
                    outputs: shown_outputs(found.outputs), time,
                }
                : { state: "unknown", status: "", detail: found.detail, outputs: [], time };
            reads.set(key_of(project, environment.name), read);
        }
        this.save();
        this.resume(project);
        return this.environments(project);
    }

    /**
     * Starts the plan job for one environment. Throws the sentence of a request that
     * cannot start: no binding, a block with problems, an unknown environment, no template
     * named, or an environment whose plan is being made, was approved or is being applied.
     * A plan that waits for the operator does not stop it: the new plan replaces it.
     */
    request(request: PlanRequest): { plan: AwsPlan; job: Job } {
        const { project, asked_by } = request;
        const binding = this.state.bindings.get(project);
        if (binding === null) {
            throw new Error(`${project} is not bound to an AWS profile. The operator binds ` +
                "one on the project's page.");
        }
        const problem = this.state.document.problem();
        if (problem !== null) {
            throw new Error(problem);
        }
        const { detail, block, problems } = this.block_of(project);
        if (detail === null) {
            throw new Error(`The project ${project} or its file does not load.`);
        }
        if (problems.length > 0) {
            throw new Error(`The \`aws\` block of ${project} has a problem: ` +
                `${problems.join("; ")}. Correct it in the project file, then plan again.`);
        }
        const environment = block.environments.find((entry) => entry.name === request.environment);
        if (environment === undefined) {
            const known = block.environments.map((entry) => entry.name).join(", ");
            throw new Error(`${project} has no environment "${request.environment}" ` +
                `(known: ${known}).`);
        }
        const { template } = block;
        const repo = detail.repos.find((entry) => entry.key === template?.repo);
        if (template === null || repo === undefined) {
            throw new Error(`The project file of ${project} names no infrastructure file. ` +
                "Add `aws.template` with the repo and the path of the CloudFormation template.");
        }
        const holders = this.plans().filter((plan) => plan.project === project &&
            plan.environment === environment.name && HOLDING.includes(plan.state));
        // A plan that waits for his answer is replaced by this one (`replace_waiting`).
        // One that is being made, was approved or is being applied is not: it holds.
        const busy = holders.find((plan) => plan.state !== "waiting");
        if (busy !== undefined) {
            throw new Error(`Plan ${busy.id} for ${project} ${environment.name} is ` +
                `${busy.state} now. Wait for it to end; then ask again.`);
        }
        const waits = holders.at(-1);
        // A protected environment never reads a session's worktree, whoever asks.
        const worktree = environment.protected ? null
            : request.worktrees?.[template.repo] ?? null;
        const loaded = this.state.document.load();
        const id = `p-${loaded.next_plan}`;
        const stack = stack_name(block, environment.name);
        const plan: AwsPlan = {
            id, project, environment: environment.name, profile: binding.profile,
            account: binding.account, region: binding.region, asked_by,
            reason: request.reason.slice(0, 200), repo: template.repo, path: template.path,
            commit: "", source: worktree === null ? "base" : "worktree", hash: "", stack,
            change_set: `spinner-${id}`, change_set_id: "", type: "CREATE", items: [],
            time: new Date().toISOString(), state: "planning", detail: "", approval: "",
            executed: "", event_mark: "", finished: "", stack_status: "", outputs: [],
            reasons: [], events: [], fetched: "", replaces: waits?.id ?? "", replaced_by: "",
        };
        loaded.next_plan += 1;
        loaded.plans.push(plan);
        this.save();
        const planned: Planned = { binding, block, environment, detail, worktree };
        const session = asked_by.kind === "agent" ? { session: asked_by.session } : {};
        try {
            const title = `Plan ${environment.name} of ${project}`;
            const job = this.ctx.jobs.start({ project, title, parallel: true, ...session },
                (tools) => this.tracked(plan, false, () => this.run_plan(plan, planned, tools)));
            return { plan, job };
        } catch (error) {
            this.update(plan, { state: "failed", detail: sentence_of(error) });
            throw error;
        }
    }

    /**
     * Runs a job's work with the plan marked as worked on, and records why it failed.
     * `tell`: the session whose agent asked is told how an apply ended.
     */
    private async tracked(plan: AwsPlan, tell: boolean, work: () => Promise<void>): Promise<void> {
        this.working.add(plan.id);
        try {
            await work();
        } catch (error) {
            const detail = sentence_of(error);
            if (error instanceof PlanRefusal) {
                this.update(plan, { state: "refused", detail });
            } else if (plan.state !== "applying" && !ENDED.includes(plan.state)) {
                // A failure while AWS works on the cloud stack leaves the plan `applying`:
                // the apply goes on in AWS, and a refresh finishes the record.
                this.update(plan, { state: "failed", detail });
            }
            throw error;
        } finally {
            this.working.delete(plan.id);
            if (ENDED.includes(plan.state)) {
                rmSync(this.template_file(plan), { force: true });
                if (tell) {
                    await this.tell(plan, plan.state === "applied"
                        ? `the plan ${plan.id} was applied to ${plan.environment}: the ` +
                            `cloud stack ${plan.stack} is ${plan.stack_status}.`
                        : `the apply of plan ${plan.id} to ${plan.environment} failed: ` +
                            `${plan.detail}`);
                }
            }
        }
    }

    private async read_template(
        plan: AwsPlan,
        planned: Planned,
        job: PluginJobTools,
    ): Promise<TemplateRead> {
        const repo = planned.detail.repos.find((entry) => entry.key === plan.repo);
        if (repo === undefined) {
            return { ok: false, why: `The project has no repo ${plan.repo}.` };
        }
        if (planned.environment.protected) {
            const fetched = await fetch_base(this.git, repo, fetch_ms(this.ctx.env),
                (line) => job.log(line));
            if (!fetched.ok) {
                return fetched;
            }
            this.update(plan, { fetched: fetched.time });
            job.log(`fetched: origin/${repo.base} is at ${short(fetched.commit)}`);
        }
        return planned.worktree === null
            ? read_from_base(this.git, repo, plan.path, planned.environment.protected)
            : read_from_worktree(this.git, planned.worktree, plan.path);
    }

    private async run_plan(plan: AwsPlan, planned: Planned, job: PluginJobTools): Promise<void> {
        const { binding, block } = planned;
        const target = this.target(plan);
        job.step(1, 6, `checking the account of profile ${plan.profile} (${plan.account})`);
        const refusal = account_refusal(binding, await this.state.check(plan.project, binding));
        if (refusal !== null) {
            throw new Error(refusal);
        }
        const where = planned.worktree === null
            ? `the base branch of ${plan.repo}` : `the session's worktree of ${plan.repo}`;
        job.step(2, 6, `reading ${plan.path} from ${where}`);
        const read = await this.read_template(plan, planned, job);
        if (!read.ok) {
            throw new PlanRefusal(read.why);
        }
        this.update(plan, { commit: read.commit, hash: template_hash(read.text) });
        job.log(`commit ${short(read.commit)}, sha256 ${plan.hash.slice(0, 12)}`);
        job.step(3, 6, "checking the template against the project's rules");
        const broken = template_problems(read.text, block);
        if (broken.length > 0) {
            throw new PlanRefusal(`${broken.join(" ")} AWS was not asked.`);
        }
        const file = this.template_file(plan);
        writeFileSync(file, read.text, { mode: 0o600 });
        job.step(4, 6, "aws cloudformation validate-template");
        const invalid = await validate_template(this.state.run, target, file);
        if (invalid !== null) {
            throw new PlanRefusal(`AWS does not take the template: ${invalid.detail}`);
        }
        const stack = await describe_stack(this.state.run, target, plan.stack);
        if (!stack.ok) {
            throw new Error(`AWS did not say whether ${plan.stack} exists: ${stack.detail}`);
        }
        const type = this.change_set_type(plan, stack.status);
        this.update(plan, { type });
        await this.replace_waiting(plan, job);
        job.step(5, 6, `aws cloudformation create-change-set (${type}) for ${plan.stack}`);
        const tags = { ...block.tags, [TAG_PROJECT]: plan.project,
            [TAG_ENVIRONMENT]: plan.environment };
        const made = await create_change_set(this.state.run, target, {
            stack: plan.stack, name: plan.change_set, type, file,
            environment: plan.environment, tags,
            description: `Spinner plan ${plan.id} for ${plan.project} ${plan.environment}`,
        });
        if (!made.ok) {
            throw new PlanRefusal(`AWS made no change set: ${made.detail}`);
        }
        this.update(plan, { change_set_id: made.id });
        const changes = await this.wait_for_change_set(plan, target);
        job.step(6, 6, "reading the changes");
        if (changes === null) {
            await this.drop_change_set(plan, job);
            this.update(plan, { state: "no-changes", detail: "AWS found nothing to change." });
            job.log("no changes; the change set was deleted");
            return;
        }
        const items = changes.map(item_of).slice(0, PLAN_ITEMS_MAX);
        this.update(plan, { items });
        const lost = data_losses(items, block);
        if (lost.length > 0) {
            await this.drop_change_set(plan, job);
            const named = lost.map((item) =>
                `${item.action === "remove" ? "remove" : "replace"} ${item.id} (${item.type})`);
            throw new PlanRefusal(`This plan would ${named.join(" and ")}. Spinner refuses a ` +
                "plan that removes or replaces a data resource, in every environment: such " +
                "a change is made outside Spinner with the operator's own tools. The " +
                "change set was deleted.");
        }
        if (changes.length > PLAN_ITEMS_MAX) {
            await this.drop_change_set(plan, job);
            throw new PlanRefusal(`This plan has ${changes.length} changes; Spinner shows ` +
                `at most ${PLAN_ITEMS_MAX} for an approval. Split the change.`);
        }
        this.ask(plan, planned.environment);
        job.log(`plan ${plan.id}: ${counts_sentence(items)} It waits for the operator.`);
    }

    /**
     * Replaces the plan that waited for this environment when `plan` was asked. The order,
     * and what each failure leaves:
     *   1. Everything that refuses a plan before AWS makes anything has passed: the
     *      account, the fetch, the template's rules, `validate-template`, the cloud
     *      stack's state. A plan refused there never comes here, so the old plan still
     *      waits, with its approval and its change set.
     *   2. The old approval is withdrawn, before its change set goes: he never holds an
     *      approval whose change set is gone. If he answered first, the base refuses the
     *      withdrawal, his answer stands, and this plan is refused.
     *   3. The old change set is deleted, before the new one is made: the environment
     *      never has two. If AWS does not delete it, this plan fails and makes none.
     *   4. The old plan is marked `replaced`. What AWS refuses from here on (the change
     *      set itself, the data rule) finds the old plan replaced: its change set was
     *      deleted already, so nothing of it could be approved.
     */
    private async replace_waiting(plan: AwsPlan, job: PluginJobTools): Promise<void> {
        const old = plan.replaces === "" ? null : this.get(plan.replaces);
        if (old === null || ENDED.includes(old.state)) {
            return;
        }
        if (old.state !== "waiting") {
            throw new PlanRefusal(`Plan ${old.id} was approved while this plan was being ` +
                "made, so it was not replaced. Wait for its apply to end; then ask again.");
        }
        try {
            this.ctx.approvals.withdraw(old.approval, `replaced by plan ${plan.id}`);
        } catch (error) {
            throw new PlanRefusal(`Plan ${old.id} was not replaced: ${sentence_of(error)} ` +
                "Ask again when it has ended.");
        }
        job.log(`plan ${old.id} waited: its approval ${old.approval} was withdrawn`);
        // A change set of another account or profile is not this binding's to delete.
        const reachable = old.account === plan.account && old.profile === plan.profile &&
            old.region === plan.region;
        const failed = reachable ? await delete_change_set(this.state.run, this.target(old),
            old.stack, old.change_set) : null;
        rmSync(this.template_file(old), { force: true });
        this.update(old, {
            state: "replaced", replaced_by: plan.id,
            detail: failed !== null ? `Its change set was not deleted: ${failed.detail}`
                : reachable ? "The change set was deleted."
                : `Its change set stays in account ${old.account}, which the project is ` +
                    "no longer bound to.",
        });
        if (old.asked_by.kind === "agent" && (plan.asked_by.kind !== "agent" ||
            plan.asked_by.session !== old.asked_by.session)) {
            await this.tell(old, `the plan ${old.id} for ${old.environment} was replaced ` +
                `by plan ${plan.id}. Nothing was applied.`);
        }
        if (failed !== null) {
            throw new Error(`The change set of plan ${old.id} was not deleted ` +
                `(${failed.detail}), so no second one was made for ${plan.environment}. ` +
                "Plan again.");
        }
        job.log(`replaced plan ${old.id}: its change set was deleted`);
    }

    /** CREATE for a cloud stack that does not exist yet; refusals for one that cannot change. */
    private change_set_type(plan: AwsPlan, status: string): "CREATE" | "UPDATE" {
        const state = stack_state(status);
        if (state === "none") {
            return "CREATE";
        }
        if (state === "in-progress") {
            throw new PlanRefusal(`The cloud stack ${plan.stack} is changing now (${status}). ` +
                "Wait for it to settle, then plan again.");
        }
        // After a create that failed, and after a rollback that failed, CloudFormation
        // takes no update of the stack. Removing it is not built: it is the operator's.
        const stuck = ["ROLLBACK_COMPLETE", "ROLLBACK_FAILED", "CREATE_FAILED", "DELETE_FAILED",
            "UPDATE_ROLLBACK_FAILED"];
        if (stuck.includes(status)) {
            throw new PlanRefusal(`The cloud stack ${plan.stack} is in ${status}, and ` +
                "CloudFormation takes no change of it in that state. Repair or delete it " +
                "with your own tools, then plan again. Spinner deletes no cloud stack.");
        }
        return "UPDATE";
    }

    /**
     * Looks at the change set until AWS has computed it: its changes, or null when the
     * template changes nothing. Bounded by `CHANGE_SET_LOOKS_MAX`.
     */
    private async wait_for_change_set(
        plan: AwsPlan,
        target: Target,
    ): Promise<ResourceChange[] | null> {
        for (let look = 0; look < CHANGE_SET_LOOKS_MAX; look += 1) {
            const found = await describe_change_set(this.state.run, target, plan.stack,
                plan.change_set);
            if (!found.ok) {
                throw new Error(`AWS did not show the change set: ${found.detail}`);
            }
            if (found.no_changes) {
                return null;
            }
            if (found.status === "CREATE_COMPLETE") {
                return found.changes;
            }
            if (found.status === "FAILED") {
                await delete_change_set(this.state.run, target, plan.stack, plan.change_set);
                throw new PlanRefusal(`AWS could not make the change set: ${found.reason}`);
            }
            await sleep(this.poll_ms);
        }
        throw new Error(`AWS did not finish the change set in ${CHANGE_SET_LOOKS_MAX} looks.`);
    }

    private async drop_change_set(plan: AwsPlan, job: PluginJobTools | null): Promise<void> {
        const failed = await delete_change_set(this.state.run, this.target(plan), plan.stack,
            plan.change_set);
        if (failed !== null) {
            const line = `the change set ${plan.change_set} was not deleted: ${failed.detail}`;
            job?.log(line);
            this.ctx.log(`aws: ${plan.project}: ${line}`);
        }
    }

    /** Deletes a plan's change set after the account check; true when AWS was asked. */
    private async drop_if_bound(plan: AwsPlan): Promise<boolean> {
        if (plan.change_set_id === "") {
            return true;
        }
        const binding = this.state.bindings.get(plan.project);
        const live = binding !== null && binding.account === plan.account &&
            binding.profile === plan.profile &&
            (await this.state.check(plan.project, binding)).state === "live";
        if (live) {
            await this.drop_change_set(plan, null);
        }
        return live;
    }

    /** Asks the operator through the base's approval, and marks the plan as waiting. */
    private ask(plan: AwsPlan, environment: AwsEnvironment): void {
        const target = this.target(plan);
        const from = plan.source === "worktree"
            ? `the worktree of session ${plan.asked_by.kind === "agent" ? plan.asked_by.session
                : ""} (HEAD ${short(plan.commit)}, as the file was on disk)`
            : `the base branch at ${short(plan.commit)}` + (plan.fetched === "" ? ""
                : `, fetched from the remote at ${plan.fetched.slice(11, 16)} UTC`);
        const summary = `${counts_sentence(plan.items)} Cloud stack ${plan.stack} in ` +
            `${plan.region} (${plan.type === "CREATE" ? "it does not exist yet" : "an update"}). ` +
            `${plan.path} of ${plan.repo}, from ${from}. Asked by ${asker_words(plan.asked_by)}` +
            `${plan.reason === "" ? "" : `: ${plan.reason}`}.`;
        const approval = this.ctx.approvals.ask({
            project: plan.project,
            ...(plan.asked_by.kind === "agent" ? { session: plan.asked_by.session } : {}),
            key: plan.id,
            title: `Apply plan ${plan.id} to ${plan.project} ${plan.environment} with ` +
                `profile ${plan.profile}, account ${plan.account}`,
            summary: summary.slice(0, 600),
            items: plan.items.map(approval_item),
            commands: [
                command_line(target, execute_change_set_args(plan.change_set_id)),
                `${command_line(target, ["describe-stacks", "--stack-name", plan.stack])}` +
                    "   # until the cloud stack settles",
                command_line(target, ["describe-stack-events", "--stack-name", plan.stack]),
            ],
            act: "Apply",
            ...(environment.protected ? { phrase: plan.environment } : {}),
            expires_in_s: APPROVAL_LIFE_S,
        });
        this.update(plan, { state: "waiting", approval: approval.id });
    }

    /** The operator's one answer to a plan's approval. Safe to call twice for one answer. */
    async answered(approval: ApprovalView): Promise<void> {
        const plan = this.get(approval.key);
        if (plan === null || plan.approval !== approval.id || plan.state !== "waiting") {
            return;
        }
        if (approval.state === "approved") {
            this.update(plan, { state: "approved" });
            this.start_apply(plan);
            return;
        }
        if (approval.state !== "refused" && approval.state !== "expired") {
            return;
        }
        const live = await this.drop_if_bound(plan);
        const declined = approval.state === "refused";
        this.update(plan, {
            state: declined ? "declined" : "expired",
            detail: live ? "The change set was deleted."
                : "The change set was not deleted: AWS was not reachable as the bound account.",
        });
        rmSync(this.template_file(plan), { force: true });
        await this.tell(plan, `the plan ${plan.id} for ${plan.environment} was ` +
            `${declined ? "refused by the operator" : "not answered in time"}. Nothing was ` +
            "applied. Ask the operator before you plan it again.");
    }

    private start_apply(plan: AwsPlan): void {
        const session = plan.asked_by.kind === "agent" ? { session: plan.asked_by.session } : {};
        const title = `Apply ${plan.id} to ${plan.project} ${plan.environment}`;
        try {
            this.ctx.jobs.start({ project: plan.project, title, parallel: true, ...session },
                (tools) => this.tracked(plan, true, () => this.run_apply(plan, tools)));
        } catch (error) {
            this.update(plan, { state: "failed", detail: `The apply did not start: ` +
                `${sentence_of(error)} Nothing was executed.` });
        }
    }

    /**
     * The apply, after an approval only. Everything the approval showed is checked again
     * before the one call that changes the cloud: the account, the change set, the template.
     */
    private async run_apply(plan: AwsPlan, job: PluginJobTools): Promise<void> {
        const target = this.target(plan);
        const binding = this.state.bindings.get(plan.project);
        job.log(`checking the account of profile ${plan.profile} (${plan.account})`);
        if (binding === null || binding.profile !== plan.profile ||
            binding.account !== plan.account) {
            throw new Error(`${plan.project} is no longer bound to profile ${plan.profile} ` +
                `and account ${plan.account}, which the plan was approved for. The change ` +
                "set was not executed.");
        }
        const refusal = account_refusal(binding, await this.state.check(plan.project, binding));
        if (refusal !== null) {
            throw new Error(`${refusal} The change set was not executed.`);
        }
        try {
            await this.check_approved(plan, job, target);
        } catch (error) {
            // The account is the bound one, so the change set can go: one that was
            // approved and not executed must not wait there for anyone to execute.
            await this.drop_change_set(plan, job);
            throw error;
        }
        const before = await stack_events(this.state.run, target, plan.stack);
        const event_mark = before.ok ? before.events.at(-1)?.id ?? "" : "";
        // The record says `applying` before the call: after a crash the plugin then looks
        // at AWS, and never executes a second time.
        this.update(plan, { state: "applying", executed: new Date().toISOString(), event_mark });
        job.log(command_line(target, execute_change_set_args(plan.change_set_id)));
        const failed = await execute_change_set(this.state.run, target, plan.change_set_id);
        if (failed !== null) {
            this.update(plan, { state: "failed", finished: new Date().toISOString(),
                detail: `AWS did not execute the change set: ${failed.detail}` });
            throw new Error(plan.detail);
        }
        await this.follow(plan, job);
    }

    /** The change set and the template are still what the approval showed; throws if not. */
    private async check_approved(
        plan: AwsPlan,
        job: PluginJobTools,
        target: Target,
    ): Promise<void> {
        job.log(`checking the change set ${plan.change_set}`);
        const found = await describe_change_set(this.state.run, target, plan.stack,
            plan.change_set);
        if (!found.ok) {
            throw new Error(found.missing
                ? `The change set of plan ${plan.id} is gone from AWS. Nothing was ` +
                    "executed. Plan again."
                : `AWS did not show the change set: ${found.detail}. Nothing was executed.`);
        }
        if (found.id !== plan.change_set_id || found.execution_status !== "AVAILABLE") {
            throw new Error(`The change set of plan ${plan.id} is not the one that was ` +
                `approved, or cannot be executed now (${found.execution_status}). Nothing ` +
                "was executed. Plan again.");
        }
        job.log(`checking the template of commit ${short(plan.commit)}`);
        let kept = "";
        try {
            kept = readFileSync(this.template_file(plan), "utf8");
        } catch {
            // No file: the hash below does not match, and the sentence says so.
        }
        if (template_hash(kept) !== plan.hash) {
            throw new Error("The template Spinner kept is not the one that was planned. " +
                "Nothing was executed. Plan again.");
        }
    }

    /**
     * Follows the cloud stack of a plan that is `applying` to its end and finishes the
     * record. The events after the plan's mark are the apply's: each resource that
     * completes is one step, and the stack's own event says when it has settled. Bounded
     * by `APPLY_WAIT_MS_MAX`; a sign-in that ends meanwhile ends the job, not the apply.
     */
    private async follow(plan: AwsPlan, job: PluginJobTools): Promise<void> {
        const target = this.target(plan);
        const looks_max = Math.ceil(APPLY_WAIT_MS_MAX / this.poll_ms);
        const seen = new Set<string>();
        const done = new Set<string>();
        const total = Math.max(1, plan.items.length);
        let ours: StackEvent[] = [];
        for (let look = 0; look < looks_max; look += 1) {
            const events = await stack_events(this.state.run, target, plan.stack);
            const stack = await describe_stack(this.state.run, target, plan.stack);
            if (!events.ok) {
                throw new Error(cannot_follow(events, plan.profile));
            }
            if (!stack.ok) {
                throw new Error(cannot_follow(stack, plan.profile));
            }
            const mark = events.events.findIndex((event) => event.id === plan.event_mark);
            ours = events.events.slice(mark + 1);
            for (const event of ours.filter((entry) => !seen.has(entry.id))) {
                seen.add(event.id);
                const settled = /_COMPLETE$/.test(event.status) &&
                    plan.items.some((item) => item.id === event.logical_id);
                if (settled && !done.has(event.logical_id)) {
                    done.add(event.logical_id);
                    job.step(done.size, total, event_line(event));
                } else {
                    job.log(event_line(event));
                }
                plan.events = [...plan.events, event_line(event)].slice(-APPLY_EVENTS_MAX);
            }
            const state = stack_state(stack.status);
            const ended = ours.some((event) =>
                event.type === "AWS::CloudFormation::Stack" && event.status === stack.status);
            if (ended && (state === "ok" || state === "failed")) {
                this.finish(plan, stack.status, shown_outputs(stack.outputs), ours);
                if (plan.state === "failed") {
                    throw new Error(plan.detail);
                }
                return;
            }
            this.save();
            await sleep(this.poll_ms);
        }
        throw new Error(`The cloud stack ${plan.stack} has not settled after ` +
            `${APPLY_WAIT_MS_MAX / 60_000} minutes. The apply goes on in AWS. Press Refresh ` +
            "on the project's page to read where it stands.");
    }

    private finish(
        plan: AwsPlan,
        status: string,
        outputs: AwsPlan["outputs"],
        events: readonly StackEvent[],
    ): void {
        const time = new Date().toISOString();
        const ok = stack_state(status) === "ok";
        // A resource that was cancelled because another one failed says nothing new.
        const reasons = events
            .filter((event) => event.status.endsWith("_FAILED") && event.reason !== "" &&
                !/cancelled/i.test(event.reason))
            .map((event) => `${event.logical_id}: ${event.reason}`).slice(0, REASONS_MAX);
        this.state.document.load().reads.set(key_of(plan.project, plan.environment), {
            state: stack_state(status), status, detail: "", outputs, time,
        });
        this.update(plan, {
            state: ok ? "applied" : "failed", finished: time, stack_status: status, outputs,
            reasons,
            detail: ok ? "" : `The cloud stack ${plan.stack} ended in ${status}.` +
                (reasons.length === 0 ? "" : ` ${reasons.join(" ")}`),
        });
    }

    /** One notice to the session whose agent asked, when one did. */
    private async tell(plan: AwsPlan, text: string): Promise<void> {
        if (plan.asked_by.kind !== "agent") {
            return;
        }
        try {
            await this.ctx.notify(plan.asked_by.session, `AWS, ${plan.project}: ${text}`);
        } catch (error) {
            this.ctx.log(`aws: ${plan.project}: the session was not told: ${sentence_of(error)}`);
        }
    }

    /**
     * Picks up the plans of a project that hold an environment without a job of this
     * daemon: a restart ended the job, and AWS may have gone on. A plan that was being
     * made is ended; one that waits or was approved is settled against the base's approval;
     * an apply is looked at in AWS and followed to its end, and is never executed again.
     */
    private resume(project: string | null): void {
        for (const plan of this.plans()) {
            const idle = !this.working.has(plan.id) &&
                (project === null || plan.project === project);
            if (!idle) {
                continue;
            }
            if (plan.state === "planning") {
                this.update(plan, { state: "failed", detail: "The daemon stopped while the " +
                    "plan was being made. Ask for it again." });
                void this.drop_if_bound(plan);
            } else if (plan.state === "waiting" || plan.state === "approved") {
                this.resume_answer(plan);
            } else if (plan.state === "applying") {
                this.start_finish(plan);
            }
        }
    }

    /**
     * A plan that waits, or that the record calls approved, against what the base says of
     * its approval. The apply starts only for an approval the base holds as approved: the
     * plugin's own record is not enough.
     */
    private resume_answer(plan: AwsPlan): void {
        const approval = this.ctx.approvals.get(plan.approval);
        if (approval === null) {
            this.update(plan, { state: "failed", detail: "The approval of this plan is " +
                "gone. Nothing was executed. Plan again." });
            void this.drop_if_bound(plan);
            return;
        }
        if (approval.state === "withdrawn") {
            // A restart between the withdrawal and the record: the replace is finished
            // here, and the plan is never applied.
            void this.drop_if_bound(plan).then((live) => this.update(plan, {
                state: "replaced",
                detail: live ? "The change set was deleted."
                    : "The change set was not deleted: AWS was not reachable as the bound " +
                        "account.",
            }));
            return;
        }
        if (plan.state === "approved" && approval.state === "approved") {
            this.start_apply(plan);
            return;
        }
        if (plan.state === "approved") {
            this.update(plan, { state: "waiting" });
        }
        if (approval.state !== "waiting") {
            void this.answered(approval);
        }
    }

    /** A job that finishes the record of an apply that a restart left running in AWS. */
    private start_finish(plan: AwsPlan): void {
        const title = `Finish ${plan.id} of ${plan.project} ${plan.environment}`;
        const work = async (job: PluginJobTools): Promise<void> => {
            const target = this.target(plan);
            const binding = this.state.bindings.get(plan.project);
            const refusal = binding === null ? `${plan.project} is not bound.`
                : account_refusal(binding, await this.state.check(plan.project, binding));
            if (refusal !== null) {
                throw new Error(refusal);
            }
            job.log(`reading where the cloud stack ${plan.stack} stands after a restart`);
            const found = await describe_change_set(this.state.run, target, plan.stack,
                plan.change_set);
            if (found.ok && found.id === plan.change_set_id &&
                found.execution_status === "AVAILABLE") {
                // The record said `applying`, and AWS never got the call.
                await this.drop_change_set(plan, job);
                this.update(plan, { state: "failed", finished: new Date().toISOString(),
                    detail: "The daemon stopped before the change set was executed. " +
                        "Nothing was applied, and the change set was deleted. Plan again." });
                throw new Error(plan.detail);
            }
            await this.follow(plan, job);
        };
        try {
            this.ctx.jobs.start({ project: plan.project, title, parallel: true },
                (tools) => this.tracked(plan, true, () => work(tools)));
        } catch (error) {
            const why = sentence_of(error);
            this.ctx.log(`aws: ${plan.project}: ${plan.id} was not picked up: ${why}`);
        }
    }

    /**
     * Called once when the daemon starts: picks up every plan a restart left. The daemon's
     * jobs and approvals exist a moment after the plugin is started, so this waits for
     * them, bounded; a host without a daemon (a test's own) has none, and nothing is done.
     */
    recover(tries = 0): void {
        const timer = setTimeout(() => {
            try {
                this.ctx.approvals.get("a-0");
            } catch {
                if (tries < RECOVER_TRIES_MAX) {
                    this.recover(tries + 1);
                }
                return;
            }
            try {
                this.resume(null);
            } catch (error) {
                this.ctx.log(`aws: recovery after the start failed: ${sentence_of(error)}`);
            }
        }, 100);
        timer.unref();
    }

    /** Waits for a plan to leave `planning`, for the agents' tool. Bounded by `TOOL_WAIT_MS`. */
    async planned(id: string): Promise<AwsPlan | null> {
        for (let waited = 0; waited < TOOL_WAIT_MS; waited += TOOL_LOOK_MS) {
            const plan = this.get(id);
            if (plan === null || plan.state !== "planning") {
                return plan;
            }
            await sleep(TOOL_LOOK_MS);
        }
        return this.get(id);
    }
}

/** The sentence of an apply job that lost sight of AWS while the apply goes on there. */
function cannot_follow(failure: CfnFailure, profile: string): string {
    const follow = "The apply goes on in AWS, but Spinner cannot follow it";
    return failure.expired
        ? `${follow}. ${ended_sentence(profile)} Press \`${SIGN_IN_AGAIN}\` under AWS on ` +
            "the project's page, then Refresh."
        : `${follow}: ${failure.detail}. Press Refresh on the project's page.`;
}

function sentence_of(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

// The daemon half of the AWS plugin (docs/PLUGINS.md). A project is bound to one AWS CLI
// profile of this machine, and its agents reach AWS through that profile only. A change to
// the cloud is a plan of the project's infrastructure file that the operator approves, and
// then the apply of that plan; `plans.ts` is the one place a cloud resource is changed
// from. The points of the seam it uses:
//   project_routes      the binding: choose a profile, sign it in again when its sign-in
//                       ended, confirm its account, change, unbind; the environments, a
//                       live read of them, and `plan`; `live`, what is in the account now
//   check_project_block the `aws:` block of a project's `spinner.yaml`
//   ctx.project         that block and the repos, by the project's name
//   ctx.jobs            the plan job, the apply job, and the sign-in the section started
//   ctx.sessions        whether an agent of the project started before its binding
//   ctx.approvals       every plan that changes something waits for the operator
//   approval_answered   `approved` starts the apply; `refused` and `expired` end the plan
//   tools               `aws_plan`, for the session's agents
//   ctx.notify          the session whose agent asked is told how its plan ended
//   project_summary     the binding on a project's row and page, without a secret
//   project_checks      the CLI, the profile, the sign-in and the account, in This machine;
//                       the fix of an ended sign-in is the CLI's own sign-in command
//   agent_env           the variables each agent of a session is started with; the hook is
//                       required, so an agent whose variables could not be set does not start
//   prompt_lines        four lines for the agents of a bound project
//   bash_guard          which `aws` commands an agent may run in its shell
//   integration_status  the row in Settings: the CLI, and how many projects are bound
//   rename_blocker      no rename of a project while a plan of it is made or applied
//   project_renamed     the binding, the pins, the reads and the plans follow a rename
// The Terminal panel's shell is the operator's own and is not touched: no hook reaches it.
import type {
    DaemonPlugin, PluginContext, PluginHooks, PluginSession, PluginStatus,
} from "@spinner/protocol";
import {
    AWS_ID, AWS_LABEL, block_problems, is_root, type ProjectAws,
} from "../protocol/aws.js";
import { agent_env, guide_path, prompt_lines } from "./agent.js";
import { project_checks } from "./checks.js";
import { CLI_ENV } from "./cli.js";
import { GUARD_TRIGGER, check_command } from "./guard.js";
import { FETCH_ENV, GIT_ENV } from "./git.js";
import { LIVE_CALL_ENV, Live } from "./live.js";
import { POLL_ENV, Plans } from "./plans.js";
import { project_routes } from "./routes.js";
import { AwsState } from "./state.js";
import { plan_tool } from "./tool.js";

function project_of(session: PluginSession): string | undefined {
    return session.summary.session.project;
}

/** The row's line. It reads what the plugin already knows and starts no process itself. */
function status(state: AwsState): PluginStatus {
    const bound = state.bindings.all().length;
    const projects = `${bound} ${bound === 1 ? "project is" : "projects are"} bound.`;
    const problem = state.bindings.problem();
    if (problem !== null) {
        return { state: "store", detail: problem };
    }
    const cli = state.known_cli();
    if (cli === undefined) {
        return { state: "looking", detail: `Looking for the AWS CLI. ${projects}` };
    }
    return cli === null
        ? { state: "no-cli", detail: `The AWS CLI is not installed. ${projects}` }
        : { state: "on", detail: `AWS CLI found (${cli}). ${projects}` };
}

function start(ctx: PluginContext): PluginHooks {
    const state = new AwsState(ctx);
    const guide = guide_path();
    const plans = new Plans(ctx, state);
    // An apply goes on in AWS while the daemon is down: what a restart left is picked up.
    plans.recover();
    return {
        integration_status: () => status(state),
        project_routes: project_routes(state, plans, new Live(ctx, state)),
        check_project_block: (block, spec) => block_problems(block, spec.name, spec.repos),
        approval_answered: (approval) => plans.answered(approval),
        tools: [plan_tool(plans)],
        project_summary: (_block, project) => {
            const binding = state.bindings.get(project.name);
            if (binding === null) {
                return undefined;
            }
            const { profile, account, region, agents } = binding;
            const summary: ProjectAws = {
                profile, account, region,
                ...(agents === undefined ? {} : { agents_profile: agents.profile }),
                ...(is_root(binding.arn) ? { root: true } : {}),
            };
            return summary;
        },
        project_checks: (project) => project_checks(state, project),
        agent_env: (session, inherited) =>
            agent_env(state.access(project_of(session)), inherited, state.empty_config()),
        // Without these variables an agent has the daemon's own AWS environment: a key or a
        // profile of another account. So a start that could not set them fails.
        agent_env_required: true,
        prompt_lines: (session) => prompt_lines(state.access(project_of(session)), guide),
        rename_blocker: (project) => state.rename_blocker(project.name),
        project_renamed: ({ from, to }) => state.rename_project(from, to),
        bash_guard: {
            trigger: GUARD_TRIGGER,
            check: (session, command) => check_command(command, state.access(project_of(session))),
        },
    };
}

export const plugin: DaemonPlugin = {
    id: AWS_ID,
    label: AWS_LABEL,
    env: [...CLI_ENV, ...GIT_ENV, POLL_ENV, FETCH_ENV, LIVE_CALL_ENV],
    start,
};

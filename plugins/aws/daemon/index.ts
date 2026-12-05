// The daemon half of the AWS plugin (docs/PLUGINS.md). A project is bound to one AWS CLI
// profile of this machine, and its agents reach AWS through that profile only. Nothing in
// this step creates or changes a cloud resource. The points of the seam it uses:
//   project_routes      the binding: choose a profile, confirm its account, change, unbind
//   project_summary     the binding on a project's row and page, without a secret
//   project_checks      the CLI, the profile, the sign-in and the account, in This machine
//   agent_env           the variables each agent of a session is started with
//   prompt_lines        four lines for the agents of a bound project
//   bash_guard          which `aws` commands an agent may run in its shell
//   integration_status  the row in Settings: the CLI, and how many projects are bound
// The Terminal panel's shell is the operator's own and is not touched: no hook reaches it.
import type {
    DaemonPlugin, PluginContext, PluginHooks, PluginSession, PluginStatus,
} from "@spinner/protocol";
import { AWS_ID, AWS_LABEL, type ProjectAws } from "../protocol/aws.js";
import { agent_env, prompt_lines } from "./agent.js";
import { project_checks } from "./checks.js";
import { CLI_ENV } from "./cli.js";
import { GUARD_TRIGGER, check_command } from "./guard.js";
import { project_routes } from "./routes.js";
import { AwsState } from "./state.js";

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
    return {
        integration_status: () => status(state),
        project_routes: project_routes(state),
        project_summary: (_block, project) => {
            const binding = state.bindings.get(project.name);
            if (binding === null) {
                return undefined;
            }
            const { profile, account, region, agents } = binding;
            const summary: ProjectAws = {
                profile, account, region,
                ...(agents === undefined ? {} : { agents_profile: agents.profile }),
            };
            return summary;
        },
        project_checks: (project) => project_checks(state, project),
        agent_env: (session, inherited) =>
            agent_env(state.access(project_of(session)), inherited, state.empty_config()),
        prompt_lines: (session) => prompt_lines(state.access(project_of(session))),
        bash_guard: {
            trigger: GUARD_TRIGGER,
            check: (session, command) => check_command(command, state.access(project_of(session))),
        },
    };
}

export const plugin: DaemonPlugin = {
    id: AWS_ID,
    label: AWS_LABEL,
    env: CLI_ENV,
    start,
};

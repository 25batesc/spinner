// The plugin's project routes, under `/projects/:name/aws/`. The project's section calls
// them. Binding is two steps on purpose: `identity` asks AWS who a profile is and changes
// nothing, and `binding` stores it only when the account is still the one the operator
// was shown and confirmed. No route takes or answers a credential.
import type {
    PluginBlock, PluginJson, PluginProjectRequest, PluginProjectResponse, PluginProjectRoute,
} from "@spinner/protocol";
import {
    ACCOUNT_PATTERN, AWS_ID, INSTALL_HELP, PROFILE_PATTERN, REGION_PATTERN, SIGN_IN_HELP,
    sso_login_command, type AwsBinding, type AwsCandidate, type AwsIdentity,
} from "../protocol/aws.js";
import { caller_identity, is_sso_profile, list_profiles, profile_region } from "./cli.js";
import type { Plans } from "./plans.js";
import type { AwsState } from "./state.js";

type Refusal = Extract<PluginProjectResponse, { error: string }>;

function refuse(status: Refusal["status"], error: string): Refusal {
    return { status, error };
}

function body_of(request: PluginProjectRequest): PluginBlock {
    const { body } = request;
    return typeof body === "object" && body !== null && !Array.isArray(body) ? body : {};
}

function text_of(value: PluginJson | undefined): string {
    return typeof value === "string" ? value.trim() : "";
}

/**
 * Who `profile` is now, with what the bind screen shows of it. A profile whose sign-in
 * ended, or that AWS refuses, is answered as a sentence with what to do.
 */
async function candidate(state: AwsState, profile: string): Promise<AwsCandidate | Refusal> {
    if (!PROFILE_PATTERN.test(profile)) {
        return refuse(400, "`profile` must be the name of a profile of this Mac.");
    }
    const { profiles } = await list_profiles(state.run);
    if (!profiles.includes(profile)) {
        return refuse(404, `This Mac has no AWS profile ${profile}.`);
    }
    const sso = await is_sso_profile(state.run, profile);
    const caller = await caller_identity(state.run, profile);
    if (!caller.ok) {
        if (caller.why === "no-cli") {
            return refuse(409, `The AWS CLI is not installed. ${INSTALL_HELP}`);
        }
        const repair = caller.why !== "expired" ? ""
            : sso ? ` Run \`${sso_login_command(profile)}\` in a terminal, then choose it again.`
            : ` ${SIGN_IN_HELP}`;
        return refuse(409, `AWS did not say who the profile ${profile} is: ${caller.detail}.` +
            repair);
    }
    if (!ACCOUNT_PATTERN.test(caller.account)) {
        return refuse(502, `AWS answered an account id that is not 12 digits for ${profile}.`);
    }
    const region = await profile_region(state.run, profile);
    return { profile, account: caller.account, arn: caller.arn, sso, region };
}

/**
 * The identity the operator confirmed, checked again: the account AWS answers now must be
 * the one the request names, which is the one his button named.
 */
async function confirmed(
    state: AwsState,
    request: PluginProjectRequest,
): Promise<AwsCandidate | Refusal> {
    const body = body_of(request);
    const account = text_of(body["account"]);
    if (!ACCOUNT_PATTERN.test(account)) {
        return refuse(400, "`account` must be the 12-digit account id you confirmed.");
    }
    const found = await candidate(state, text_of(body["profile"]));
    if ("error" in found) {
        return found;
    }
    if (found.account !== account) {
        return refuse(409, `The profile ${found.profile} is in account ${found.account}, not ` +
            `in ${account}, which you confirmed. Nothing was changed. Choose the profile again.`);
    }
    return found;
}

function identity_of(found: AwsCandidate): AwsIdentity {
    const { profile, account, arn, sso } = found;
    return { profile, account, arn, sso };
}

/** Writes a binding, and answers the section's status after it. */
async function stored(
    state: AwsState,
    project: string,
    binding: AwsBinding | null,
): Promise<PluginProjectResponse> {
    const problem = state.bindings.problem();
    if (problem !== null) {
        return refuse(409, problem);
    }
    state.bindings.set(project, binding);
    state.forget(project);
    return { status: 200, body: await state.status(project) };
}

async function bind(
    state: AwsState,
    request: PluginProjectRequest,
): Promise<PluginProjectResponse> {
    const project = request.project.name;
    const region = text_of(body_of(request)["region"]);
    if (!REGION_PATTERN.test(region)) {
        return refuse(400, "`region` must be a region name, as us-east-1.");
    }
    const found = await confirmed(state, request);
    if ("error" in found) {
        return found;
    }
    // A change keeps the agents' profile only when it is still in the project's account.
    const agents = state.bindings.get(project)?.agents;
    const kept = agents !== undefined && agents.account === found.account &&
        agents.profile !== found.profile;
    return stored(state, project, {
        ...identity_of(found),
        region,
        ...(kept ? { agents } : {}),
        bound: new Date().toISOString(),
    });
}

async function set_agents_profile(
    state: AwsState,
    request: PluginProjectRequest,
): Promise<PluginProjectResponse> {
    const project = request.project.name;
    const binding = state.bindings.get(project);
    if (binding === null) {
        return refuse(409, `${project} is not bound to an AWS profile yet.`);
    }
    const found = await confirmed(state, request);
    if ("error" in found) {
        return found;
    }
    if (found.account !== binding.account) {
        return refuse(409, `The profile ${found.profile} is in account ${found.account}. ` +
            `This project is bound to account ${binding.account}. The agents' profile must ` +
            "be in the same account.");
    }
    if (found.profile === binding.profile) {
        return refuse(409, `${found.profile} is the project's own profile. Agents use it ` +
            "already; choose another one that only reads.");
    }
    return stored(state, project, { ...binding, agents: identity_of(found) });
}

function unbind_agents(state: AwsState, project: string): Promise<PluginProjectResponse> {
    const binding = state.bindings.get(project);
    if (binding === null) {
        return Promise.resolve(refuse(409, `${project} is not bound to an AWS profile.`));
    }
    const { profile, account, arn, sso, region, bound } = binding;
    return stored(state, project, { profile, account, arn, sso, region, bound });
}

/** `POST plan`: the operator asks for a plan of one environment, from the base branch. */
function plan(plans: Plans, request: PluginProjectRequest): PluginProjectResponse {
    const environment = text_of(body_of(request)["environment"]);
    if (environment === "") {
        return refuse(400, "`environment` is required: the environment's name.");
    }
    try {
        const started = plans.request({
            project: request.project.name, environment, asked_by: { kind: "operator" },
            reason: "",
        });
        return { status: 200, body: { plan: started.plan.id, job: started.job.id } };
    } catch (error) {
        return refuse(409, error instanceof Error ? error.message : String(error));
    }
}

export function project_routes(state: AwsState, plans: Plans): PluginProjectRoute[] {
    const at = (rest: string): string => `/projects/:name/${AWS_ID}/${rest}`;
    return [
        {
            // What the store knows of the environments. It asks AWS nothing.
            method: "GET",
            path: at("environments"),
            handle: (request) => Promise.resolve(
                { status: 200, body: plans.environments(request.project.name) },
            ),
        },
        {
            // The live read: when the operator opens the section or presses refresh.
            method: "POST",
            path: at("environments/refresh"),
            handle: async (request) => (
                { status: 200, body: await plans.refresh(request.project.name) }
            ),
        },
        {
            method: "POST",
            path: at("plan"),
            handle: (request) => Promise.resolve(plan(plans, request)),
        },
        {
            method: "GET",
            path: at("binding"),
            handle: async (request) => (
                { status: 200, body: await state.status(request.project.name) }
            ),
        },
        {
            method: "GET",
            path: at("profiles"),
            handle: async () => ({ status: 200, body: await list_profiles(state.run) }),
        },
        {
            method: "POST",
            path: at("identity"),
            handle: async (request) => {
                const found = await candidate(state, text_of(body_of(request)["profile"]));
                return "error" in found ? found : { status: 200, body: found };
            },
        },
        { method: "POST", path: at("binding"), handle: (request) => bind(state, request) },
        {
            method: "DELETE",
            path: at("binding"),
            handle: (request) => stored(state, request.project.name, null),
        },
        {
            method: "POST",
            path: at("agents-profile"),
            handle: (request) => set_agents_profile(state, request),
        },
        {
            method: "DELETE",
            path: at("agents-profile"),
            handle: (request) => unbind_agents(state, request.project.name),
        },
    ];
}

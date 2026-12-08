// The plugin's project routes, under `/projects/:name/aws/`. The project's section calls
// them. Binding is two steps on purpose: `identity` asks AWS who a profile is and changes
// nothing, and `binding` stores it only when the account is still the one the operator
// was shown and confirmed. `sign-in` repairs a profile whose sign-in ended, also before a
// binding exists: the operator meets an ended sign-in first when he chooses a profile.
// `live` answers what matters for the project in the account now, `live/all` the whole
// account beside it, and neither changes anything there. `pins` keeps which things of the
// account the operator pinned for the project. No route takes or answers a credential.
import type {
    PluginBlock, PluginJson, PluginProjectRequest, PluginProjectResponse, PluginProjectRoute,
} from "@spinner/protocol";
import {
    ACCOUNT_PATTERN, AWS_ID, INSTALL_HELP, PROFILE_PATTERN, REGION_PATTERN, SIGN_IN_HELP,
    ended_sentence, type AwsBinding, type AwsCandidate, type AwsEnded, type AwsIdentity,
} from "../protocol/aws.js";
import { caller_identity, list_profiles, profile_region, sign_in_kind } from "./cli.js";
import { live_body, type Live } from "./live.js";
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

/** Why `profile` is not a profile of this Mac the plugin takes; null when it is one. */
async function profile_refusal(state: AwsState, profile: string): Promise<Refusal | null> {
    if (!PROFILE_PATTERN.test(profile)) {
        return refuse(400, "`profile` must be the name of a profile of this Mac.");
    }
    const { profiles } = await list_profiles(state.run);
    return profiles.includes(profile)
        ? null : refuse(404, `This Mac has no AWS profile ${profile}.`);
}

/**
 * Who `profile` is now, with what the bind screen shows of it. A profile whose sign-in
 * ended is answered as that, with its kind: the screen then has the button that repairs
 * it. A profile that AWS refuses is answered as a sentence.
 */
async function candidate(
    state: AwsState,
    profile: string,
): Promise<AwsCandidate | AwsEnded | Refusal> {
    const refusal = await profile_refusal(state, profile);
    if (refusal !== null) {
        return refusal;
    }
    const kind = await sign_in_kind(state.run, profile);
    const caller = await caller_identity(state.run, profile);
    if (!caller.ok) {
        if (caller.why === "no-cli") {
            return refuse(409, `The AWS CLI is not installed. ${INSTALL_HELP}`);
        }
        return caller.why === "expired"
            ? { profile, kind, ended: caller.detail }
            : refuse(409, `AWS did not say who the profile ${profile} is: ${caller.detail}.`);
    }
    if (!ACCOUNT_PATTERN.test(caller.account)) {
        return refuse(502, `AWS answered an account id that is not 12 digits for ${profile}.`);
    }
    const region = await profile_region(state.run, profile);
    return { profile, account: caller.account, arn: caller.arn, kind, region };
}

/**
 * `POST sign-in`: starts the repair of a profile's ended sign-in as a job, for a project
 * with or without a binding. Only a profile that `aws configure list-profiles` lists, and
 * one repair per project at a time.
 */
async function sign_in(
    state: AwsState,
    request: PluginProjectRequest,
): Promise<PluginProjectResponse> {
    const profile = text_of(body_of(request)["profile"]);
    const refusal = await profile_refusal(state, profile);
    if (refusal !== null) {
        return refusal;
    }
    const kind = await sign_in_kind(state.run, profile);
    if (kind === "other") {
        return refuse(409, SIGN_IN_HELP);
    }
    try {
        const job = state.start_repair(request.project.name, profile, kind);
        return { status: 200, body: { job: job.id } };
    } catch (error) {
        return refuse(409, error instanceof Error ? error.message : String(error));
    }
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
    if ("ended" in found) {
        return refuse(409, `${ended_sentence(found.profile)} Nothing was changed. Choose ` +
            "the profile again.");
    }
    if (found.account !== account) {
        return refuse(409, `The profile ${found.profile} is in account ${found.account}, not ` +
            `in ${account}, which you confirmed. Nothing was changed. Choose the profile again.`);
    }
    return found;
}

function identity_of(found: AwsCandidate): AwsIdentity {
    const { profile, account, arn, kind } = found;
    return { profile, account, arn, kind };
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
    // The agents of the project get another profile from now on: the binding's time moves,
    // so that the section counts the agents that still have the one of before.
    return stored(state, project, {
        ...binding, agents: identity_of(found), bound: new Date().toISOString(),
    });
}

function unbind_agents(state: AwsState, project: string): Promise<PluginProjectResponse> {
    const binding = state.bindings.get(project);
    if (binding === null) {
        return Promise.resolve(refuse(409, `${project} is not bound to an AWS profile.`));
    }
    const { profile, account, arn, kind, region, agents, bound } = binding;
    // Removing a profile that is not there changes nothing, so the time stays.
    return stored(state, project, {
        profile, account, arn, kind, region,
        bound: agents === undefined ? bound : new Date().toISOString(),
    });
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

/**
 * `POST pins` and `DELETE pins/:kind/:id`: pins or unpins one thing, and answers the
 * default read as it is kept, with the change. Neither asks AWS for the thing.
 */
async function pinned(
    live: Live,
    project: string,
    change: () => string | null,
): Promise<PluginProjectResponse> {
    try {
        const refusal = change();
        if (refusal !== null) {
            return refuse(409, refusal);
        }
    } catch (error) {
        return refuse(409, error instanceof Error ? error.message : String(error));
    }
    return { status: 200, body: live_body(await live.read(project, { fresh: false, all: false })) };
}

function pin(live: Live, request: PluginProjectRequest): Promise<PluginProjectResponse> {
    const body = body_of(request);
    const wanted = { kind: text_of(body["kind"]), id: text_of(body["id"]) };
    if (wanted.kind === "" || wanted.id === "") {
        return Promise.resolve(refuse(400, "`kind` and `id` are required: the thing to pin."));
    }
    return pinned(live, request.project.name, () => live.pin(request.project.name, wanted));
}

function unpin(live: Live, request: PluginProjectRequest): Promise<PluginProjectResponse> {
    const wanted = { kind: request.params["kind"] ?? "", id: request.params["id"] ?? "" };
    return pinned(live, request.project.name, () => {
        live.unpin(request.project.name, wanted);
        return null;
    });
}

export function project_routes(
    state: AwsState,
    plans: Plans,
    live: Live,
): PluginProjectRoute[] {
    const at = (rest: string): string => `/projects/:name/${AWS_ID}/${rest}`;
    return [
        {
            // What the group shows by default: the kept answer while it is younger than
            // 30 s, else a read. A project that is not bound answers `{ "bound": false }`.
            method: "GET",
            path: at("live"),
            handle: async (request) => ({
                status: 200,
                body: live_body(await live.read(
                    request.project.name, { fresh: false, all: false },
                )),
            }),
        },
        {
            // The same with the whole account, which he opened.
            method: "GET",
            path: at("live/all"),
            handle: async (request) => ({
                status: 200,
                body: live_body(await live.read(
                    request.project.name, { fresh: false, all: true },
                )),
            }),
        },
        {
            // The operator's `Refresh`: a read, unless the kept answer is younger than 10 s.
            // `{ "all": true }` reads the whole account too, which is open on his screen.
            method: "POST",
            path: at("live/refresh"),
            handle: async (request) => ({
                status: 200,
                body: live_body(await live.read(
                    request.project.name,
                    { fresh: true, all: body_of(request)["all"] === true },
                )),
            }),
        },
        { method: "POST", path: at("pins"), handle: (request) => pin(live, request) },
        {
            method: "DELETE",
            path: at("pins/:kind/:id"),
            handle: (request) => unpin(live, request),
        },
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
        { method: "POST", path: at("sign-in"), handle: (request) => sign_in(state, request) },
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

// The AWS plugin in the UI's fixture server: what its daemon half would answer, from
// memory. It runs no `aws` and reaches nothing. The fixture's machine has four profiles in
// two accounts; `webshop` is bound to `work` at the start, and a bind made in the page is
// kept until the server stops. `POST /projects/<name>/aws/fixture/scenario` with
// `{ "scenario": "ready" | "no-cli" | "expired" | "mismatch" }` switches what the machine
// is like, so that each face of the section can be drawn and photographed. The slices of
// the seeded projects are set once: the list in Settings shows the first bindings.
//
// The environments of a bound project are `staging` and `prod` (protected). `Plan` makes a
// plan that waits, with its approval; the answer applies it or ends it, as the daemon half
// would. `POST /projects/<name>/aws/fixture/cloud` with `{ "cloud": "none" | "waiting" |
// "waiting-prod" | "applying" | "ok" | "failed" | "refused" }` puts the cloud of the
// project in one state, for a picture of each. `GET live` answers what the group of a
// session's Services panel shows by default, and `GET live/all` a small account beside
// it, the same at every ask; `POST pins` and `DELETE pins/<kind>/<id>` keep a project's
// pins until the server stops.
import type {
    ApprovalView, IntegrationAgents, PluginBlock, PluginJson, PluginStatus, ProjectCheckLine,
} from "@spinner/protocol";
import type { FixturePlugin, FixtureProjectRequest } from "@spinner/ui/plugin-fixture";

import {
    ACCOUNT_PATTERN, AWS_ID, AWS_LABEL, CHANGE_REFUSAL, INSTALL_HELP, PLAN_TOOL,
    REGION_PATTERN, mismatch_sentence, sign_in_command, type AwsBinding, type AwsCandidate,
    type AwsSignIn, type AwsStatus, type ProjectAws,
} from "../protocol/aws.ts";
import {
    PINS_MAX, type AwsLive, type AwsLiveItem, type AwsLiveKind, type AwsPin,
} from "../protocol/live.ts";
import {
    APPROVAL_LIFE_S, counts_sentence, type AwsEnvironmentView, type AwsEnvironments,
    type AwsPlan, type AwsPlanItem, type AwsStackRead,
} from "../protocol/plans.ts";

const PERSONAL = "111122223333";
const WORK = "444455556666";
const CLI = "aws-cli/2.31.0 Python/3.13.7 Darwin/25.0.0 fixture";

const WORK_PROFILE: AwsCandidate = {
    profile: "work", account: WORK, kind: "sso", region: "eu-west-1",
    arn: `arn:aws:sts::${WORK}:assumed-role/developer/sam`,
};

/** The profiles of the fixture's machine. */
const PROFILES: Record<string, AwsCandidate> = {
    personal: {
        profile: "personal", account: PERSONAL, kind: "sso", region: "us-east-1",
        arn: `arn:aws:sts::${PERSONAL}:assumed-role/admin/sam`,
    },
    "personal-read": {
        profile: "personal-read", account: PERSONAL, kind: "sso", region: "us-east-1",
        arn: `arn:aws:sts::${PERSONAL}:assumed-role/read/sam`,
    },
    work: WORK_PROFILE,
    "work-read": {
        profile: "work-read", account: WORK, kind: "sso", region: "eu-west-1",
        arn: `arn:aws:sts::${WORK}:assumed-role/read/sam`,
    },
};

type Scenario = "ready" | "no-cli" | "expired" | "mismatch";
const SCENARIOS: readonly string[] = ["ready", "no-cli", "expired", "mismatch"];
let scenario: Scenario = "ready";

function binding_of(found: AwsCandidate): AwsBinding {
    return { ...found, bound: "2026-12-04T21:00:00.000Z" };
}

const bindings = new Map<string, AwsBinding>([["webshop", binding_of(WORK_PROFILE)]]);

function sign_in(profile: string, bound: string): AwsSignIn {
    if (scenario === "expired") {
        return { state: "expired", detail: "Token has expired and refresh failed" };
    }
    if (scenario === "mismatch") {
        const found = bound === PERSONAL ? WORK : PERSONAL;
        return { state: "mismatch", found, detail: mismatch_sentence(profile, found, bound) };
    }
    return { state: "live", arn: PROFILES[profile]?.arn ?? "" };
}

function status_of(project: string): AwsStatus {
    const cli = scenario === "no-cli" ? null : CLI;
    const binding = bindings.get(project) ?? null;
    if (binding === null || cli === null) {
        return { cli, binding };
    }
    return {
        cli,
        binding,
        sign_in: sign_in(binding.profile, binding.account),
        ...(binding.agents === undefined
            ? {}
            : { agents_sign_in: sign_in(binding.agents.profile, binding.account) }),
    };
}

function refuse(status: number, error: string): { status: number; body: PluginJson } {
    return { status, body: { error } };
}

function text(body: PluginBlock, key: string): string {
    const value = body[key];
    return typeof value === "string" ? value.trim() : "";
}

/** The profile a confirm names, when its account is the one the request confirms. */
function confirmed(body: PluginBlock): AwsCandidate | string {
    const found = PROFILES[text(body, "profile")];
    const account = text(body, "account");
    if (found === undefined || !ACCOUNT_PATTERN.test(account)) {
        return "`profile` and `account` name what you confirmed.";
    }
    return found.account === account
        ? found
        : `The profile ${found.profile} is in account ${found.account}, not in ${account}, ` +
            "which you confirmed. Nothing was changed. Choose the profile again.";
}

function bind(project: string, body: PluginBlock): { status: number; body: PluginJson } {
    const found = confirmed(body);
    const region = text(body, "region");
    if (typeof found === "string") {
        return refuse(409, found);
    }
    if (!REGION_PATTERN.test(region)) {
        return refuse(400, "`region` must be a region name, as us-east-1.");
    }
    bindings.set(project, { ...found, region, bound: new Date().toISOString() });
    return { status: 200, body: status_of(project) };
}

function set_agents(project: string, body: PluginBlock): { status: number; body: PluginJson } {
    const binding = bindings.get(project);
    const found = confirmed(body);
    if (binding === undefined || typeof found === "string") {
        return refuse(409, typeof found === "string" ? found : `${project} is not bound.`);
    }
    if (found.account !== binding.account) {
        return refuse(409, `The profile ${found.profile} is in account ${found.account}. ` +
            `This project is bound to account ${binding.account}. The agents' profile must ` +
            "be in the same account.");
    }
    const { profile, account, arn, kind } = found;
    bindings.set(project, { ...binding, agents: { profile, account, arn, kind } });
    return { status: 200, body: status_of(project) };
}

const ITEMS: AwsPlanItem[] = [
    { id: "DbGroup", type: "AWS::EC2::SecurityGroup", action: "add", replaced: "false" },
    { id: "DbSubnets", type: "AWS::RDS::DBSubnetGroup", action: "add", replaced: "false" },
    { id: "Db", type: "AWS::RDS::DBInstance", action: "add", replaced: "false" },
];

/** What the fixture knows of one environment of one project. */
interface Cloud {
    read: AwsStackRead;
    active?: AwsPlan;
    last_apply?: AwsPlan;
    last_plan?: AwsPlan;
}

const clouds = new Map<string, Cloud>();
const asked: ApprovalView[] = [];
let plans_made = 0;

function cloud_of(project: string, environment: string): Cloud {
    const key = `${project}/${environment}`;
    const known = clouds.get(key) ?? { read: read_as("none", "") };
    clouds.set(key, known);
    return known;
}

function read_as(state: AwsStackRead["state"], status: string): AwsStackRead {
    const outputs = state !== "ok" ? [] : [
        { key: "DbHost", value: "arena-staging.c1example.us-east-1.rds.amazonaws.com",
            hidden: false },
        { key: "DbPort", value: "5432", hidden: false },
        { key: "DbPassword", value: "", hidden: true },
    ];
    return { state, status, detail: "", outputs, time: new Date().toISOString() };
}

function plan_of(project: string, environment: string, state: AwsPlan["state"]): AwsPlan {
    const binding = bindings.get(project);
    plans_made += 1;
    const id = `p-${plans_made}`;
    return {
        id, project, environment, profile: binding?.profile ?? "",
        account: binding?.account ?? "", region: binding?.region ?? "",
        asked_by: { kind: "operator" }, reason: "", repo: "server", path: "infra/arena.yaml",
        commit: "4f2a9c1d0b7e4f2a9c1d0b7e4f2a9c1d0b7e4f2a", source: "base",
        hash: "9b1c".repeat(16), stack: `${project}-${environment}`,
        change_set: `spinner-${id}`,
        change_set_id: `arn:aws:cloudformation:${binding?.region}:${binding?.account}:` +
            `changeSet/spinner-${id}/1`,
        type: "CREATE", items: ITEMS, time: new Date().toISOString(), state, detail: "",
        approval: "", executed: "", event_mark: "", finished: "", stack_status: "",
        outputs: [], reasons: [], events: [], fetched: "", replaces: "", replaced_by: "",
    };
}

/** The approval of a plan that waits, as the daemon half asks the base for one. */
function ask(plan: AwsPlan, protect: boolean): void {
    const at = `--profile ${plan.profile} --region ${plan.region}`;
    const asked_at = new Date();
    plan.approval = `a-${asked.length + 1}`;
    plan.state = "waiting";
    asked.push({
        id: plan.approval, plugin: AWS_ID, plugin_label: AWS_LABEL, project: plan.project,
        key: plan.id,
        title: `Apply plan ${plan.id} to ${plan.project} ${plan.environment} with profile ` +
            `${plan.profile}, account ${plan.account}`,
        summary: `${counts_sentence(plan.items)} Cloud stack ${plan.stack} in ${plan.region} ` +
            `(it does not exist yet). ${plan.path} of ${plan.repo}, from the base branch at ` +
            `${plan.commit.slice(0, 7)}. Asked by you.`,
        items: plan.items.map((item) => ({ kind: "add", text: `${item.id}  ${item.type}` })),
        commands: [
            `aws cloudformation execute-change-set --change-set-name ${plan.change_set_id} ${at}`,
            `aws cloudformation describe-stacks --stack-name ${plan.stack} ${at}` +
                "   # until the cloud stack settles",
            `aws cloudformation describe-stack-events --stack-name ${plan.stack} ${at}`,
        ],
        act: "Apply",
        ...(protect ? { phrase: plan.environment } : {}),
        asked: asked_at.toISOString(),
        expires: new Date(asked_at.getTime() + APPROVAL_LIFE_S * 1000).toISOString(),
        state: "waiting",
    });
}

const EVENTS: readonly string[] = [
    "webshop-staging CREATE_IN_PROGRESS: User Initiated", "DbGroup CREATE_IN_PROGRESS",
    "DbGroup CREATE_COMPLETE", "DbSubnets CREATE_IN_PROGRESS", "DbSubnets CREATE_COMPLETE",
    "Db CREATE_IN_PROGRESS",
];

type CloudState = "none" | "waiting" | "waiting-prod" | "applying" | "ok" | "failed" | "refused";
const CLOUD_STATES: readonly string[] = [
    "none", "waiting", "waiting-prod", "applying", "ok", "failed", "refused",
];

/** Puts the project's cloud in one state, for a picture of that state. */
function set_cloud(project: string, state: CloudState): void {
    for (const environment of ["staging", "prod"]) {
        clouds.delete(`${project}/${environment}`);
    }
    for (const waiting of asked.filter((approval) => approval.project === project)) {
        waiting.state = waiting.state === "waiting" ? "refused" : waiting.state;
    }
    const staging = cloud_of(project, "staging");
    const done = new Date().toISOString();
    if (state === "waiting") {
        staging.active = plan_of(project, "staging", "waiting");
        ask(staging.active, false);
    } else if (state === "waiting-prod") {
        const prod = cloud_of(project, "prod");
        prod.active = plan_of(project, "prod", "waiting");
        ask(prod.active, true);
    } else if (state === "applying") {
        staging.read = read_as("in-progress", "CREATE_IN_PROGRESS");
        staging.active = { ...plan_of(project, "staging", "applying"), events: [...EVENTS] };
    } else if (state === "ok") {
        staging.read = read_as("ok", "CREATE_COMPLETE");
        staging.last_apply = {
            ...plan_of(project, "staging", "applied"), executed: done, finished: done,
            stack_status: "CREATE_COMPLETE", outputs: staging.read.outputs,
        };
    } else if (state === "failed") {
        staging.read = read_as("failed", "ROLLBACK_COMPLETE");
        const reasons = ["Db: The DB subnet group does not cover two Availability Zones."];
        staging.last_apply = {
            ...plan_of(project, "staging", "failed"), executed: done, finished: done,
            stack_status: "ROLLBACK_COMPLETE", reasons,
            detail: `The cloud stack ${project}-staging ended in ROLLBACK_COMPLETE. ${reasons[0]}`,
        };
    } else if (state === "refused") {
        staging.read = read_as("ok", "UPDATE_COMPLETE");
        staging.last_plan = {
            ...plan_of(project, "staging", "refused"), type: "UPDATE",
            detail: "This plan would replace Db (AWS::RDS::DBInstance). Spinner refuses a " +
                "plan that removes or replaces a data resource, in every environment: such " +
                "a change is made outside Spinner with the operator's own tools. The " +
                "change set was deleted.",
        };
    }
}

function environments_of(project: string): AwsEnvironments {
    const environments: AwsEnvironmentView[] = [
        { name: "staging", protected: false }, { name: "prod", protected: true },
    ].map((environment) => (
        { ...environment, stack: `${project}-${environment.name}`,
            ...cloud_of(project, environment.name) }
    ));
    return {
        problems: [], live_problem: "", region: "us-east-1",
        template: { repo: "server", path: "infra/arena.yaml" }, environments,
    };
}

/** `POST plan`: a plan that waits at once; the daemon half's job takes a few seconds. */
function plan(project: string, body: PluginBlock): { status: number; body: PluginJson } {
    const environment = text(body, "environment");
    const cloud = cloud_of(project, environment);
    if (cloud.active !== undefined) {
        return refuse(409, `Plan ${cloud.active.id} for ${project} ${environment} waits ` +
            "for the operator's answer. He approves or refuses it first; then ask again.");
    }
    cloud.active = plan_of(project, environment, "waiting");
    ask(cloud.active, environment === "prod");
    return { status: 200, body: { plan: cloud.active.id, job: "j-1" } };
}

/** The operator's answer, as the daemon half's `approval_answered` moves the record. */
function answered(id: string, answer: "approved" | "refused"): void {
    const approval = asked.find((entry) => entry.id === id);
    const found = [...clouds.values()].find((cloud) => cloud.active?.approval === id);
    if (approval === undefined || found?.active === undefined) {
        return;
    }
    approval.state = answer;
    const plan_ = found.active;
    delete found.active;
    const done = new Date().toISOString();
    if (answer === "approved") {
        found.read = read_as("ok", "CREATE_COMPLETE");
        found.last_apply = {
            ...plan_, state: "applied", executed: done, finished: done,
            stack_status: "CREATE_COMPLETE", outputs: found.read.outputs,
        };
    } else {
        found.last_plan = {
            ...plan_, state: "declined", detail: "The change set was deleted.",
        };
    }
}

function live_kind(id: string, label: string, items: AwsLiveItem[]): AwsLiveKind {
    const global = id === "s3" || id === "cloudfront";
    return { id, label, global, items, more: false, problem: "" };
}

/** One thing of each kind of the fixture's account in one word, as the daemon half says it. */
const WORDS: Readonly<Record<string, string>> = {
    ec2: "server", "rds-instances": "database", lambda: "function", s3: "bucket",
    cloudfront: "distribution",
};

/**
 * The fixture's account beside the project's own cloud stack: a few kinds, in the states
 * the group has words for.
 */
function kinds_of(region: string): AwsLiveKind[] {
    return [
        live_kind("ec2", "EC2 instances", [
            {
                id: "i-0a1b2c3d4e5f60001", name: "web-1", state: "running",
                detail: "t3.small · 203.0.113.10",
            },
            {
                id: "i-0a1b2c3d4e5f60002", name: "worker-1", state: "stopped",
                detail: "t3.micro",
            },
        ]),
        live_kind("rds-instances", "RDS databases", [{
            id: "shop-db", name: "shop-db", state: "modifying",
            detail: "postgres 16.4 · db.t4g.micro · " +
                `shop-db.c1example.${region}.rds.amazonaws.com`,
        }]),
        {
            ...live_kind("lambda", "Lambda functions", []),
            problem: "AWS did not answer in 15 s",
        },
        live_kind("s3", "S3 buckets", [
            { id: "shop-assets", name: "shop-assets", state: "", detail: "made 2025-03-02" },
        ]),
        live_kind("cloudfront", "CloudFront distributions", [{
            id: "E1ABCDEF234567", name: "d111111abcdef8.cloudfront.net", state: "Deployed",
            detail: "www.example.com, example.com",
        }]),
        live_kind("amplify", "Amplify apps", []),
        live_kind("apprunner", "App Runner services", []),
    ];
}

/** The pins of each project, as the daemon half's store keeps them. */
const pins = new Map<string, AwsPin[]>();

/**
 * What the group of the Services panel shows for a project: one cloud stack of Spinner's
 * own and the pinned things, and with `all` the fixture's account. A sign-in that is not
 * live has no list, as in the daemon half.
 */
function live_of_project(project: string, all: boolean): PluginJson {
    const binding = bindings.get(project);
    if (binding === undefined) {
        return { bound: false };
    }
    const { profile, account, region, kind } = binding;
    const head = { profile, account, region, kind, sign_in: sign_in(profile, account) };
    if (head.sign_in.state !== "live") {
        const none: AwsLive = { ...head, time: "", environments: [], pinned: [], all: null };
        return none;
    }
    const time = new Date().toISOString();
    const kinds = kinds_of(region);
    const live: AwsLive = {
        ...head,
        time,
        environments: [
            {
                name: "staging", protected: false, stack: `${project}-staging`, state: "none",
                status: "", changed: "", resources: [], more: false, problem: "",
            },
            {
                name: "prod", protected: true, stack: `${project}-prod`, state: "ok",
                status: "UPDATE_COMPLETE", changed: "2026-12-04T21:10:00Z", more: false,
                problem: "",
                resources: [
                    {
                        id: "Db", type: "AWS::RDS::DBInstance", physical: `${project}-prod-db`,
                        status: "CREATE_COMPLETE",
                    },
                    {
                        id: "DbGroup", type: "AWS::EC2::SecurityGroup",
                        physical: "sg-0123456789abcdef0", status: "CREATE_COMPLETE",
                    },
                ],
            },
        ],
        pinned: (pins.get(project) ?? []).map((pin) => {
            const item = kinds.find((entry) => entry.id === pin.kind)?.items
                .find((entry) => entry.id === pin.id);
            return {
                ...pin, word: WORDS[pin.kind] ?? "", found: item !== undefined,
                state: item?.state ?? "", detail: item?.detail ?? "", problem: "",
            };
        }),
        all: all ? { time, kinds } : null,
    };
    return live;
}

/** `POST pins`: only a thing of the fixture's account, at most `PINS_MAX`, once. */
function pin(project: string, body: PluginBlock): { status: number; body: PluginJson } {
    const kind = text(body, "kind");
    const id = text(body, "id");
    const region = bindings.get(project)?.region ?? "";
    const item = kinds_of(region).find((entry) => entry.id === kind)?.items
        .find((entry) => entry.id === id);
    const known = pins.get(project) ?? [];
    if (item === undefined || known.length >= PINS_MAX) {
        return refuse(409, "The last read of the account lists no such thing, or the " +
            `project has ${PINS_MAX} pinned things.`);
    }
    if (!known.some((entry) => entry.kind === kind && entry.id === id)) {
        pins.set(project, [...known, { kind, id, name: item.name }]);
    }
    return { status: 200, body: live_of_project(project, false) };
}

function projectRoute(request: FixtureProjectRequest): { status: number; body: PluginJson } {
    const { method, project, rest, body } = request;
    const what = `${method} ${rest}`;
    if (what === "GET live" || what === "GET live/all" || what === "POST live/refresh") {
        const all = rest === "live/all" || body["all"] === true;
        return { status: 200, body: live_of_project(project, all) };
    }
    if (what === "POST pins") {
        return pin(project, body);
    }
    if (method === "DELETE" && rest.startsWith("pins/")) {
        const [kind = "", id = ""] = rest.slice("pins/".length).split("/");
        const gone = decodeURIComponent(id);
        pins.set(project, (pins.get(project) ?? []).filter((entry) =>
            entry.kind !== kind || entry.id !== gone));
        return { status: 200, body: live_of_project(project, false) };
    }
    if (what === "POST fixture/cloud") {
        const named = text(body, "cloud");
        if (!CLOUD_STATES.includes(named)) {
            return refuse(400, `a cloud state is one of ${CLOUD_STATES.join(", ")}`);
        }
        // SAFETY: `CLOUD_STATES` lists the members of `CloudState`.
        set_cloud(project, named as CloudState);
        return { status: 200, body: { cloud: named } };
    }
    if (what === "GET environments" || what === "POST environments/refresh") {
        return { status: 200, body: environments_of(project) };
    }
    if (what === "POST plan") {
        return plan(project, body);
    }
    if (what === "POST fixture/scenario") {
        const named = text(body, "scenario");
        if (!SCENARIOS.includes(named)) {
            return refuse(400, `a scenario is one of ${SCENARIOS.join(", ")}`);
        }
        // SAFETY: `SCENARIOS` lists the members of `Scenario`.
        scenario = named as Scenario;
        return { status: 200, body: { scenario } };
    }
    if (what === "GET binding") {
        return { status: 200, body: status_of(project) };
    }
    if (what === "GET profiles") {
        return { status: 200, body: { profiles: Object.keys(PROFILES), skipped: 0 } };
    }
    if (what === "POST identity") {
        const found = PROFILES[text(body, "profile")];
        return found === undefined
            ? refuse(404, `This Mac has no AWS profile ${text(body, "profile")}.`)
            : { status: 200, body: found };
    }
    if (what === "POST binding") {
        return bind(project, body);
    }
    if (what === "POST agents-profile") {
        return set_agents(project, body);
    }
    const binding = bindings.get(project);
    if (what === "DELETE binding") {
        bindings.delete(project);
        return { status: 200, body: status_of(project) };
    }
    if (what === "DELETE agents-profile" && binding !== undefined) {
        const { profile, account, arn, kind, region, bound } = binding;
        bindings.set(project, { profile, account, arn, kind, region, bound });
        return { status: 200, body: status_of(project) };
    }
    return refuse(404, `the fixture has no ${what}`);
}

/** The plugin's lines of a project's check; the fixture puts the plugin's id before each. */
function checks(project: string): ProjectCheckLine[] {
    const status = status_of(project);
    const { binding } = status;
    if (binding === null) {
        return [{ id: "binding", name: "AWS", state: "ok", detail: "not bound" }];
    }
    if (status.cli === null) {
        return [{
            id: "cli", name: "AWS CLI", state: "missing", help: INSTALL_HELP,
            detail: "aws is not on the daemon's PATH",
        }];
    }
    const ended = status.sign_in?.state === "expired";
    const other = status.sign_in?.state === "mismatch" ? status.sign_in.detail : null;
    const lines: ProjectCheckLine[] = [
        { id: "cli", name: "AWS CLI", state: "ok", detail: status.cli },
        {
            id: "profile", name: `AWS profile ${binding.profile}`, state: "ok",
            detail: "in the AWS config of this Mac",
        },
        ended
            ? {
                id: "sign-in", name: `AWS sign-in of ${binding.profile}`, state: "missing",
                detail: "the sign-in ended: Token has expired and refresh failed",
                help: "The fix opens the sign-in page in your browser.",
                fix: { label: `Run: ${sign_in_command("sso", binding.profile, binding.region)}` },
            }
            : {
                id: "sign-in", name: `AWS sign-in of ${binding.profile}`, state: "ok",
                detail: `signed in as ${binding.arn}`,
            },
    ];
    const account = `AWS account of ${binding.profile}`;
    if (other !== null) {
        lines.push({ id: "account", name: account, state: "missing", detail: other });
    } else if (ended) {
        lines.push({
            id: "account", name: account, state: "unknown",
            detail: "the sign-in ended, so AWS did not say",
        });
    } else {
        lines.push({
            id: "account", name: account, state: "ok", detail: `account ${binding.account}`,
        });
    }
    return lines;
}

function status(): PluginStatus {
    const noun = bindings.size === 1 ? "project is" : "projects are";
    const projects = `${bindings.size} ${noun} bound.`;
    return scenario === "no-cli"
        ? { state: "no-cli", detail: `The AWS CLI is not installed. ${projects}` }
        : { state: "on", detail: `AWS CLI found (${CLI}). ${projects}` };
}

/** What the row in Settings shows of an agent, as the daemon's host records a start. */
function agents(): IntegrationAgents {
    const lines = [
        `AWS: profile work (account ${WORK}) and region eu-west-1 are set for you. ` +
            "Pass no --profile.",
        "AWS is read-only for you: describe, list, get. Spinner refuses every other aws command.",
        "Never print or read a secret's value (Secrets Manager, SSM --with-decryption, keys).",
        CHANGE_REFUSAL,
    ];
    return {
        env: {
            session: "s17-refund", agent: "lead",
            set: ["AWS_DEFAULT_REGION", "AWS_PROFILE", "AWS_REGION"],
            unset: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
        },
        prompt: { session: "s17-refund", lines, chars: lines.join("\n").length },
        bash_guard: true,
        tools: { names: [PLAN_TOOL], chars: 374 },
    };
}

const SEEDED: ProjectAws = {
    profile: "work", account: WORK, arn: WORK_PROFILE.arn, region: "eu-west-1",
};

export const plugin: FixturePlugin = {
    id: AWS_ID,
    label: AWS_LABEL,
    sessions: {},
    projects: { webshop: SEEDED },
    specs: {},
    status,
    // The plugin has no route about a session.
    route: (request) => ({ status: 404, body: { error: `the fixture has no ${request.rest}` } }),
    projectRoute,
    checks,
    fix: (project, id) => {
        // The one fix is the sign-in: the fixture's machine is signed in again after it.
        scenario = "ready";
        const profile = bindings.get(project)?.profile ?? "";
        return [
            `running ${sign_in_command("sso", profile, "")}`,
            `Successfully logged into Start URL: https://example.awsapps.com/start (${id})`,
        ];
    },
    agents,
    approvals: () => asked,
    answerApproval: answered,
};

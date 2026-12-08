// The types of the AWS plugin's data and the pure rules its parts share. The daemon half,
// the UI half and the fixture part all import this file. It imports nothing but the seam's
// types, so it runs in Node and in a browser.
//
// A binding ties one project to one AWS CLI profile of this machine. It holds no secret:
// a profile's name, the account the operator confirmed, who the profile was at that
// moment, and a region. The credentials stay where the AWS CLI keeps them.
//
// The second half is the `aws:` block of a project's `spinner.yaml`: the plugin's own
// top-level key. It holds names and bounds only. It never holds an account id, an ARN, a
// profile name or a secret: those are of one machine or one account, and the file is
// shared. The base carries the block; `block_problems` is what the plugin's
// `check_project_block` hook answers, and `aws_block` reads a block with its defaults.
// The two halves are one file because the fixture server runs these sources as they are,
// and a file that imports nothing of the plugin loads there and in the daemon's build.
import type { PluginBlock, PluginJson } from "@spinner/protocol";

/** The plugin's id: its key of the settings, its store, and the segment of its routes. */
export const AWS_ID = "aws";
export const AWS_LABEL = "AWS";

/**
 * The version of the store's document. Version 1 held the bindings alone; version 2 adds
 * the plans and what was last read of each environment. A document of version 1, or
 * without a version, loads as it is and is written as version 2 at the next write; a
 * higher number was written by a later Spinner and is left alone.
 */
export const STORE_VERSION = 2;

/** The store names at most this many bound projects. */
export const BINDINGS_MAX = 500;
/** `aws configure list-profiles` is read up to this many names. */
export const PROFILES_MAX = 200;

/**
 * A profile name the plugin takes. It is handed to `aws` as one argument and shown in a
 * command the operator can copy, so it starts with a letter, a digit or `_` (never `-`,
 * which would read as an option) and holds no space and no quote.
 */
export const PROFILE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.@+=,-]{0,63}$/;
/** An AWS account id: twelve digits. */
export const ACCOUNT_PATTERN = /^\d{12}$/;
/** A region name, as `us-east-1`. The CLI has the last word on whether it exists. */
export const REGION_PATTERN = /^[a-z]{2}(-[a-z0-9]+){1,4}$/;
const ARN_CHARS_MAX = 512;

/** How a profile signs in. It says what repairs a sign-in that ended. */
export type AwsSignInKind =
    /** IAM Identity Center: the profile names `sso_session` or `sso_start_url`. */
    | "sso"
    /** `aws login`, the sign-in with console credentials: it names `login_session`. */
    | "login"
    /** Any other: keys, a `credential_process`, a role. The plugin has no repair for it. */
    | "other";

/** A profile, and who it was when the operator confirmed it. */
export type AwsIdentity = {
    profile: string;
    /** The 12-digit account id of `sts get-caller-identity`. */
    account: string;
    /** The identity's ARN. */
    arn: string;
    kind: AwsSignInKind;
};

/** One project's binding, as the store holds it. A `type`, so that it is JSON to the seam. */
export type AwsBinding = AwsIdentity & {
    region: string;
    /** The optional profile the project's agents use instead: a read-only one, same account. */
    agents?: AwsIdentity;
    /**
     * ISO 8601, when the operator last confirmed the binding or changed which profile its
     * agents use: an agent that started before this time has the variables of before.
     */
    bound: string;
};

function is_block(value: PluginJson | undefined): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stated_kind(value: PluginJson | undefined): AwsSignInKind | null {
    return value === "sso" || value === "login" || value === "other" ? value : null;
}

/**
 * True for an identity as a Spinner before the kinds stored it, with `sso: false`. That
 * Spinner knew Identity Center or not, so the profile may be one of `aws login`. It reads
 * as `other` until the daemon half looks its kind up at the next account check and writes
 * it (`state.ts`). `sso: true` reads as `sso` and is not looked up.
 */
export function kind_is_a_guess(value: PluginJson | undefined): boolean {
    return is_block(value) && stated_kind(value["kind"]) === null && value["sso"] !== true;
}

function identity_of(value: PluginJson | undefined): AwsIdentity | null {
    if (!is_block(value)) {
        return null;
    }
    const { profile, account, arn } = value;
    const fits = typeof profile === "string" && PROFILE_PATTERN.test(profile) &&
        typeof account === "string" && ACCOUNT_PATTERN.test(account) &&
        typeof arn === "string" && arn.length <= ARN_CHARS_MAX;
    const kind = stated_kind(value["kind"]) ?? (value["sso"] === true ? "sso" : "other");
    return fits ? { profile, account, arn, kind } : null;
}

/** A binding as parsed JSON holds it; null for anything else. A hand-edited file may be. */
export function binding_of(value: PluginJson | undefined): AwsBinding | null {
    const identity = identity_of(value);
    if (identity === null || !is_block(value)) {
        return null;
    }
    const { region, bound } = value;
    if (typeof region !== "string" || !REGION_PATTERN.test(region)) {
        return null;
    }
    const agents = identity_of(value["agents"]);
    return {
        ...identity,
        region,
        // An agents' profile of another account is not one: the rule is the same account.
        ...(agents !== null && agents.account === identity.account ? { agents } : {}),
        bound: typeof bound === "string" ? bound : "",
    };
}

/** The profile a project's agents use: the agents' own when one is set, else the project's. */
export function agents_profile(binding: AwsBinding): string {
    return binding.agents?.profile ?? binding.profile;
}

/** Where the sign-in of a bound profile stands, as the account check found it. */
export type AwsSignIn =
    /** `sts get-caller-identity` answered with the bound account. */
    | { state: "live"; arn: string }
    /** The sign-in ended. The identity's `kind` says what repairs it. */
    | { state: "expired"; detail: string }
    /** The profile answers with another account than the one the project was bound to. */
    | { state: "mismatch"; found: string; detail: string }
    /** The check could not say: no CLI, no network, a profile that is gone, a refusal. */
    | { state: "unknown"; detail: string };

/** `GET /projects/:name/aws/binding`: everything the project's section shows. */
export type AwsStatus = {
    /** The first line of `aws --version`; null when the CLI is not installed. */
    cli: string | null;
    binding: AwsBinding | null;
    /** The sign-in of the project's profile; absent when not bound. */
    sign_in?: AwsSignIn;
    /** The sign-in of the agents' profile; absent without one. */
    agents_sign_in?: AwsSignIn;
    /**
     * How many agents of the project's sessions run now and started before the binding's
     * time: each has the variables of before. Absent when there is none.
     */
    agents_before?: number;
};

function sign_in_of(value: PluginJson | undefined): AwsSignIn | null {
    if (!is_block(value)) {
        return null;
    }
    const { state, arn, detail, found } = value;
    const text = typeof detail === "string" ? detail : "";
    if (state === "live" && typeof arn === "string") {
        return { state, arn };
    }
    if (state === "mismatch" && typeof found === "string") {
        return { state, found, detail: text };
    }
    return state === "expired" || state === "unknown" ? { state, detail: text } : null;
}

/** The status as the UI half reads the route's JSON; null for another shape. */
export function status_of(value: PluginJson | undefined): AwsStatus | null {
    if (!is_block(value)) {
        return null;
    }
    const { cli } = value;
    const status: AwsStatus = {
        cli: typeof cli === "string" ? cli : null,
        binding: binding_of(value["binding"]),
    };
    const sign_in = sign_in_of(value["sign_in"]);
    if (sign_in !== null) {
        status.sign_in = sign_in;
    }
    const agents_sign_in = sign_in_of(value["agents_sign_in"]);
    if (agents_sign_in !== null) {
        status.agents_sign_in = agents_sign_in;
    }
    const before = value["agents_before"];
    if (typeof before === "number" && Number.isInteger(before) && before > 0) {
        status.agents_before = before;
    }
    return status;
}

/** `POST /projects/:name/aws/identity`: who a profile is now, before the operator confirms. */
export type AwsCandidate = AwsIdentity & {
    /** The region the profile has (`aws configure get region`); empty when it has none. */
    region: string;
};

export function candidate_of(value: PluginJson | undefined): AwsCandidate | null {
    const identity = identity_of(value);
    if (identity === null || !is_block(value)) {
        return null;
    }
    const { region } = value;
    return { ...identity, region: typeof region === "string" ? region : "" };
}

/**
 * `POST /projects/:name/aws/identity` for a profile whose sign-in ended: AWS did not say
 * who it is. `kind` says whether `POST sign-in` repairs it.
 */
export type AwsEnded = {
    profile: string;
    kind: AwsSignInKind;
    /** The CLI's own last line. */
    ended: string;
};

export function ended_of(value: PluginJson | undefined): AwsEnded | null {
    if (!is_block(value)) {
        return null;
    }
    const { profile, ended } = value;
    const kind = stated_kind(value["kind"]);
    return typeof profile === "string" && typeof ended === "string" && kind !== null
        ? { profile, kind, ended } : null;
}

/** `plugins.aws` of a project's row and page: the binding without the time. */
export type ProjectAws = {
    profile: string;
    account: string;
    /** The ARN of who the project's profile was when it was bound. */
    arn: string;
    region: string;
    /** The agents' profile and its ARN; both absent when agents use the project's. */
    agents_profile?: string;
    agents_arn?: string;
};

export function project_aws(slice: PluginJson | undefined): ProjectAws | null {
    if (!is_block(slice)) {
        return null;
    }
    const { profile, account, arn, region } = slice;
    if (typeof profile !== "string" || typeof account !== "string" ||
        typeof arn !== "string" || typeof region !== "string") {
        return null;
    }
    const { agents_profile, agents_arn } = slice;
    return {
        profile, account, arn, region,
        ...(typeof agents_profile === "string" && typeof agents_arn === "string"
            ? { agents_profile, agents_arn } : {}),
    };
}

/** The sentence for a profile that answers with another account than the bound one. */
export function mismatch_sentence(profile: string, found: string, bound: string): string {
    return `The profile ${profile} is now in account ${found}. This project was bound to ${bound}.`;
}

/** The sentence for a sign-in that ended, wherever the plugin says it. */
export function ended_sentence(profile: string): string {
    return `The sign-in of ${profile} has ended.`;
}

/** The one button that repairs an ended sign-in of kind `sso` or `login`. */
export const SIGN_IN_AGAIN = "Sign in again";

/**
 * The arguments of the command that signs a profile in again. `aws login` needs a region
 * and does not save it to the profile, so every run names one. `--remote` is never among
 * them: that flow has no local callback and asks for a code typed into a terminal, which
 * a job does not have.
 */
export function sign_in_args(
    kind: Exclude<AwsSignInKind, "other">,
    profile: string,
    region: string,
): string[] {
    return kind === "sso"
        ? ["sso", "login", "--profile", profile]
        : ["login", "--profile", profile, "--region", region];
}

/** The same command as one line, for a log and for the label of a fix. */
export function sign_in_command(
    kind: Exclude<AwsSignInKind, "other">,
    profile: string,
    region: string,
): string {
    return `aws ${sign_in_args(kind, profile, region).join(" ")}`;
}

/**
 * What to do about an ended sign-in of kind `other`. The plugin knows that the profile
 * names neither kind it can repair, and nothing else about it, so it guesses nothing.
 */
export const SIGN_IN_HELP =
    "Spinner has no button for this profile: it is not one of IAM Identity Center and not " +
    "one of `aws login`. Renew its credentials the way you made them, then check again.";

/** True for the ARN of an account's root user, as `arn:aws:iam::111122223333:root`. */
export function is_root(arn: string): boolean {
    return /^arn:aws[a-z-]*:iam::\d{12}:root$/.test(arn);
}

/**
 * The sentence for a profile that is the account's root user. `read_only_agents`: the
 * project's agents have a second profile, so the half about them does not hold.
 */
export function root_sentence(read_only_agents: boolean): string {
    return "This is the account's root user. It can do everything in the account" +
        (read_only_agents ? "." : ", and so can an agent of this project unless you add a " +
            "read-only profile for agents.");
}

/** How to install the CLI, where it is missing. */
export const INSTALL_HELP =
    "Install the AWS CLI (`brew install awscli`, or the installer from the AWS CLI user " +
    "guide), then restart Spinner so that its PATH has it.";

/** The plugin's one tool for agents. */
export const PLAN_TOOL = "aws_plan";

/** The two refusals an agent reads most. The guard and the UI's help use the same words. */
export const CHANGE_REFUSAL =
    "A change to AWS is an edit of the project's infrastructure file, then the " +
    `\`${PLAN_TOOL}\` tool. Nothing applies without the operator.`;
export const UNBOUND_REFUSAL =
    "This project is not bound to an AWS profile. The operator binds one on the project's page.";

/** `aws.prefix`, and so the first part of every cloud stack's name. */
export const PREFIX_PATTERN = /^[a-z][a-z0-9-]{0,19}$/;
/** An environment's name; with the prefix it is the cloud stack's name. */
export const ENVIRONMENT_PATTERN = /^[a-z][a-z0-9-]{0,15}$/;
export const ENVIRONMENTS_MAX = 8;
export const TAGS_MAX = 8;
export const TAG_KEY_CHARS_MAX = 64;
export const TAG_VALUE_CHARS_MAX = 128;
/** Entries of `aws.resources` and of `aws.data`. */
export const TYPES_MAX = 32;
/** A resource type or a prefix of one, as `AWS::RDS::` or `AWS::EC2::SecurityGroup`. */
export const TYPE_PATTERN = /^[A-Za-z0-9]+::[A-Za-z0-9]+::[A-Za-z0-9]*$/;
export const TEMPLATE_PATH_CHARS_MAX = 200;

/** The tag keys Spinner sets on every cloud stack; a block cannot set them. */
export const TAG_PROJECT = "spinner:project";
export const TAG_ENVIRONMENT = "spinner:environment";

/** The resource types a template may use when the block names none: a small database. */
export const RESOURCES_DEFAULT: readonly string[] = [
    "AWS::RDS::", "AWS::EC2::SecurityGroup", "AWS::EC2::Subnet", "AWS::EC2::VPC",
    "AWS::DynamoDB::Table", "AWS::S3::Bucket",
];

/**
 * The resource types treated as data when the block names none: a removal or a replacement
 * of one loses what it holds.
 */
export const DATA_DEFAULT: readonly string[] = [
    "AWS::RDS::DBInstance", "AWS::RDS::DBCluster", "AWS::DynamoDB::Table", "AWS::S3::Bucket",
    "AWS::EFS::FileSystem",
];

export type AwsEnvironment = {
    name: string;
    /**
     * True: the template is read from the base branch at a commit that is on the remote,
     * and the approval asks for the environment's name typed.
     */
    protected: boolean;
};

/** The block with its defaults filled in. */
export type AwsBlock = {
    /** Offered by the bind form; the binding's region wins on a machine. Empty when absent. */
    region: string;
    prefix: string;
    environments: AwsEnvironment[];
    /** Where the infrastructure file is; null while the block names none. */
    template: { repo: string; path: string } | null;
    tags: Record<string, string>;
    resources: string[];
    data: string[];
};

/** One thing wrong with the block; `path` is inside the block. */
export type BlockProblem = { path: (string | number)[]; message: string };

const KEYS: readonly string[] = [
    "region", "prefix", "environments", "template", "tags", "resources", "data",
];

/** Text that would tie the file to one account: a 12-digit id or an ARN. */
const ACCOUNT_BOUND = /\b\d{12}\b|arn:aws/;

function type_list_problems(block: PluginBlock, key: "resources" | "data"): BlockProblem[] {
    const value = block[key];
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value) || value.length === 0 || value.length > TYPES_MAX) {
        return [{ path: [key], message: `\`aws.${key}\` must be a list of 1 to ${TYPES_MAX} ` +
            "resource types" }];
    }
    const problems: BlockProblem[] = [];
    value.forEach((entry, index) => {
        if (typeof entry !== "string" || !TYPE_PATTERN.test(entry)) {
            problems.push({ path: [key, index], message: `\`aws.${key}[${index}]\` must be a ` +
                "resource type or a prefix of one, as AWS::RDS:: or AWS::EC2::SecurityGroup" });
        }
    });
    return problems;
}

function environment_problems(value: PluginJson | undefined): BlockProblem[] {
    if (value === undefined) {
        return [];
    }
    const names = is_block(value) ? Object.keys(value) : [];
    if (!is_block(value) || names.length === 0 || names.length > ENVIRONMENTS_MAX) {
        return [{ path: ["environments"], message: "`aws.environments` must be a mapping of " +
            `1 to ${ENVIRONMENTS_MAX} environments` }];
    }
    const problems: BlockProblem[] = [];
    for (const name of names) {
        const entry = value[name];
        const at = ["environments", name];
        if (!ENVIRONMENT_PATTERN.test(name)) {
            problems.push({ path: at, message: `\`aws.environments.${name}\`: a name is a ` +
                "lower-case letter, then at most 15 letters, digits and dashes" });
        } else if (entry !== null && (!is_block(entry) ||
            Object.keys(entry).some((key) => key !== "protected") ||
            (entry["protected"] !== undefined && typeof entry["protected"] !== "boolean"))) {
            problems.push({ path: at, message: `\`aws.environments.${name}\` has one key, ` +
                "`protected`, which is true or false" });
        }
    }
    return problems;
}

function template_problems(
    value: PluginJson | undefined,
    repos: readonly string[],
): BlockProblem[] {
    if (value === undefined) {
        return [];
    }
    const at = ["template"];
    if (!is_block(value) || Object.keys(value).some((key) => key !== "repo" && key !== "path")) {
        return [{ path: at, message: "`aws.template` has two keys: `repo` and `path`" }];
    }
    const { repo, path } = value;
    const problems: BlockProblem[] = [];
    if (typeof repo !== "string" || !repos.includes(repo)) {
        problems.push({ path: [...at, "repo"], message: "`aws.template.repo` must be a key " +
            `of \`repos\`${repos.length === 0 ? "" : ` (${repos.join(", ")})`}` });
    }
    const relative = typeof path === "string" && path !== "" &&
        path.length <= TEMPLATE_PATH_CHARS_MAX && !path.startsWith("/") &&
        !path.split("/").includes("..") && /\.(ya?ml|json)$/.test(path) && !/\s/.test(path);
    if (!relative) {
        problems.push({ path: [...at, "path"], message: "`aws.template.path` must be a " +
            "path inside the repo, without `..`, that ends in .yaml, .yml or .json" });
    }
    return problems;
}

function tag_problems(value: PluginJson | undefined): BlockProblem[] {
    if (value === undefined) {
        return [];
    }
    const entries = is_block(value) ? Object.entries(value) : [];
    if (!is_block(value) || entries.length > TAGS_MAX) {
        return [{ path: ["tags"], message: `\`aws.tags\` must be a mapping of at most ` +
            `${TAGS_MAX} tags` }];
    }
    const problems: BlockProblem[] = [];
    for (const [key, text] of entries) {
        const reserved = key.startsWith("aws:") || key.startsWith("spinner:");
        const fits = key !== "" && key.length <= TAG_KEY_CHARS_MAX && !reserved &&
            typeof text === "string" && text.length <= TAG_VALUE_CHARS_MAX;
        if (!fits) {
            problems.push({ path: ["tags", key], message: `\`aws.tags.${key}\`: a key has ` +
                `at most ${TAG_KEY_CHARS_MAX} characters and does not start with aws: or ` +
                `spinner:, and a value is text of at most ${TAG_VALUE_CHARS_MAX}` });
        }
    }
    return problems;
}

/**
 * Everything wrong with the block, one sentence each, in the loader's style. `project` is
 * the file's `name` and `repos` the keys under its `repos`.
 */
export function block_problems(
    block: PluginJson,
    project: string,
    repos: readonly string[],
): BlockProblem[] {
    if (!is_block(block)) {
        return [{ path: [], message: "`aws` must be a mapping" }];
    }
    const problems: BlockProblem[] = [];
    for (const key of Object.keys(block)) {
        if (!KEYS.includes(key)) {
            problems.push({ path: [key], message: `\`aws.${key}\` is not a key of the block ` +
                `(known: ${KEYS.join(", ")})` });
        }
    }
    const { region, prefix } = block;
    if (region !== undefined && (typeof region !== "string" || !REGION_PATTERN.test(region))) {
        problems.push({ path: ["region"], message: "`aws.region` must be a region name, as " +
            "us-east-1" });
    }
    if (prefix !== undefined && (typeof prefix !== "string" || !PREFIX_PATTERN.test(prefix))) {
        problems.push({ path: ["prefix"], message: "`aws.prefix` must be a lower-case " +
            "letter, then at most 19 letters, digits and dashes" });
    }
    if (prefix === undefined && !PREFIX_PATTERN.test(project)) {
        problems.push({ path: [], message: "`aws.prefix` is needed: the project's name " +
            `"${project}" cannot start a cloud stack's name (a lower-case letter, then at ` +
            "most 19 letters, digits and dashes)" });
    }
    problems.push(
        ...environment_problems(block["environments"]),
        ...template_problems(block["template"], repos),
        ...tag_problems(block["tags"]),
        ...type_list_problems(block, "resources"),
        ...type_list_problems(block, "data"),
    );
    // The file is shared: nothing in the block may name one account.
    if (ACCOUNT_BOUND.test(JSON.stringify(block))) {
        problems.push({ path: [], message: "`aws` holds an account id or an ARN. The block " +
            "holds names and bounds only; the account is the binding's, on each machine" });
    }
    return problems;
}

function string_list(value: PluginJson | undefined, fallback: readonly string[]): string[] {
    const listed = Array.isArray(value)
        ? value.filter((entry) => typeof entry === "string").slice(0, TYPES_MAX)
        : [];
    return listed.length === 0 ? [...fallback] : listed;
}

/**
 * The block as the plugin uses it, with the defaults: the prefix is the project's name, and
 * one environment `prod`, protected. A block with problems is not read: the caller asks
 * `block_problems` first.
 */
export function aws_block(block: PluginJson | undefined, project: string): AwsBlock {
    const given = is_block(block) ? block : {};
    const { region, prefix, template, tags, environments } = given;
    const listed = is_block(environments) ? Object.entries(environments) : [];
    const named: AwsEnvironment[] = listed.slice(0, ENVIRONMENTS_MAX).map(([name, entry]) => (
        { name, protected: !is_block(entry) || entry["protected"] !== false }
    ));
    const kept: Record<string, string> = {};
    for (const [key, text] of is_block(tags) ? Object.entries(tags).slice(0, TAGS_MAX) : []) {
        if (typeof text === "string") {
            kept[key] = text;
        }
    }
    const repo = is_block(template) ? template["repo"] : undefined;
    const path = is_block(template) ? template["path"] : undefined;
    return {
        region: typeof region === "string" ? region : "",
        prefix: typeof prefix === "string" ? prefix : project,
        environments: named.length === 0 ? [{ name: "prod", protected: true }] : named,
        template: typeof repo === "string" && typeof path === "string" ? { repo, path } : null,
        tags: kept,
        resources: string_list(given["resources"], RESOURCES_DEFAULT),
        data: string_list(given["data"], DATA_DEFAULT),
    };
}

/** The cloud stack's name of an environment: `<prefix>-<environment>`. */
export function stack_name(block: AwsBlock, environment: string): string {
    return `${block.prefix}-${environment}`;
}

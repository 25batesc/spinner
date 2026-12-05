// The types of the AWS plugin's data and the pure rules its parts share. The daemon half,
// the UI half and the fixture part all import this file. It imports nothing but the seam's
// types, so it runs in Node and in a browser.
//
// A binding ties one project to one AWS CLI profile of this machine. It holds no secret:
// a profile's name, the account the operator confirmed, who the profile was at that
// moment, and a region. The credentials stay where the AWS CLI keeps them.
import type { PluginBlock, PluginJson } from "@spinner/protocol";

/** The plugin's id: its key of the settings, its store, and the segment of its routes. */
export const AWS_ID = "aws";
export const AWS_LABEL = "AWS";

/**
 * The version of the store's document. This is the first. A document without a version
 * reads as this one; a higher number was written by a later Spinner and is left alone.
 */
export const STORE_VERSION = 1;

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

/** A profile, and who it was when the operator confirmed it. */
export type AwsIdentity = {
    profile: string;
    /** The 12-digit account id of `sts get-caller-identity`. */
    account: string;
    /** The identity's ARN. */
    arn: string;
    /** True when the profile signs in through IAM Identity Center, so `sso login` repairs it. */
    sso: boolean;
};

/** One project's binding, as the store holds it. A `type`, so that it is JSON to the seam. */
export type AwsBinding = AwsIdentity & {
    region: string;
    /** The optional profile the project's agents use instead: a read-only one, same account. */
    agents?: AwsIdentity;
    /** ISO 8601, when the operator confirmed the binding. */
    bound: string;
};

function is_block(value: PluginJson | undefined): value is PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identity_of(value: PluginJson | undefined): AwsIdentity | null {
    if (!is_block(value)) {
        return null;
    }
    const { profile, account, arn, sso } = value;
    const fits = typeof profile === "string" && PROFILE_PATTERN.test(profile) &&
        typeof account === "string" && ACCOUNT_PATTERN.test(account) &&
        typeof arn === "string" && arn.length <= ARN_CHARS_MAX;
    return fits ? { profile, account, arn, sso: sso === true } : null;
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
    /** The sign-in ended. `sso`: `aws sso login --profile <name>` repairs it. */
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

/** `plugins.aws` of a project's row and page: the binding without the time. */
export type ProjectAws = {
    profile: string;
    account: string;
    region: string;
    /** The agents' profile; absent when agents use the project's. */
    agents_profile?: string;
};

export function project_aws(slice: PluginJson | undefined): ProjectAws | null {
    if (!is_block(slice)) {
        return null;
    }
    const { profile, account, region } = slice;
    if (typeof profile !== "string" || typeof account !== "string" || typeof region !== "string") {
        return null;
    }
    const agents = slice["agents_profile"];
    return {
        profile, account, region,
        ...(typeof agents === "string" ? { agents_profile: agents } : {}),
    };
}

/** The sentence for a profile that answers with another account than the bound one. */
export function mismatch_sentence(profile: string, found: string, bound: string): string {
    return `The profile ${profile} is now in account ${found}. This project was bound to ${bound}.`;
}

/** The command that repairs an ended sign-in of an IAM Identity Center profile. */
export function sso_login_command(profile: string): string {
    return `aws sso login --profile ${profile}`;
}

/** What to do about an ended sign-in of a profile that is not an Identity Center one. */
export const SIGN_IN_HELP =
    "Renew this profile's credentials the way you made them (for example your " +
    "`credential_process` helper, or new keys), then check again.";

/** How to install the CLI, where it is missing. */
export const INSTALL_HELP =
    "Install the AWS CLI (`brew install awscli`, or the installer from the AWS CLI user " +
    "guide), then restart Spinner so that its PATH has it.";

/** The two refusals an agent reads most. The guard and the UI's help use the same words. */
export const CHANGE_REFUSAL =
    "A change to AWS goes through a plan the operator approves. That step is not built " +
    "yet: say what you would change and stop.";
export const UNBOUND_REFUSAL =
    "This project is not bound to an AWS profile. The operator binds one on the project's page.";

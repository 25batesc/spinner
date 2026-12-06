// What an agent of a session has of AWS: the variables it is started with and the lines of
// its prompt. Both follow the project's binding. An agent of a bound project reaches AWS
// through the project's profile only; an agent of any other session finds no profile at
// all. This is set at each start of an agent, from the daemon's own environment.
//
// It stops a mistake, not intent: an agent runs as the same macOS user as the operator and
// can set a variable again in its shell. The guard (`guard.ts`) refuses that where it sees
// it, and the README says what it does not see.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
    PLUGIN_ENV_UNSET_MAX, PLUGIN_PROMPT_LINE_CHARS_MAX, type PluginAgentEnv,
} from "@spinner/protocol";
import { CHANGE_REFUSAL, UNBOUND_REFUSAL } from "../protocol/aws.js";

/** What a session's agents may use of AWS now. */
export type AgentAccess =
    | { bound: true; profile: string; account: string; region: string }
    /** `why` is the sentence an agent reads when it tries: not bound, or bound and refused. */
    | { bound: false; why: string };

export const NOT_BOUND: AgentAccess = { bound: false, why: UNBOUND_REFUSAL };

const AWS_PREFIX = "AWS_";

/**
 * The inherited variables that carry a credential: they are unset first, so that they are
 * among the names the base takes even from a daemon with more `AWS_*` variables than its
 * bound on one plugin's list.
 */
const CREDENTIALS: readonly string[] = [
    "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE",
    "AWS_DEFAULT_PROFILE", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_ROLE_ARN", "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "AWS_CONTAINER_AUTHORIZATION_TOKEN",
];

/** Every inherited `AWS_*` name, the credential ones first, within the base's bound. */
function inherited_aws(inherited: readonly string[]): string[] {
    const names = inherited.filter((name) => name.startsWith(AWS_PREFIX));
    const first = names.filter((name) => CREDENTIALS.includes(name));
    const rest = names.filter((name) => !CREDENTIALS.includes(name)).sort();
    return [...first, ...rest].slice(0, PLUGIN_ENV_UNSET_MAX);
}

/**
 * The variables of an agent that starts now.
 *
 * Every inherited `AWS_*` variable is removed first. The AWS CLI user guide, "Configuring
 * settings for the AWS CLI", section "Configuration and credentials precedence", puts
 * environment variables above every profile source (assume role, IAM Identity Center, the
 * credentials file), and "Environment variables to configure the AWS CLI" says of
 * `AWS_ACCESS_KEY_ID` that it "overrides the value for the profile setting
 * aws_access_key_id". So a key in the daemon's environment would win over the project's
 * profile if it stayed.
 *
 * Bound: `AWS_PROFILE` names the profile ("Specifies the name of the AWS CLI profile with
 * the credentials and options to use"), and both region variables are set, because
 * `AWS_REGION` "overrides the values in the environment variable AWS_DEFAULT_REGION and
 * the profile setting region" and older tools read only the second.
 *
 * Not bound: `AWS_CONFIG_FILE` ("the location of the file that the AWS CLI uses to store
 * configuration profiles. The default path is ~/.aws/config") and
 * `AWS_SHARED_CREDENTIALS_FILE` ("... to store access keys. The default path is
 * ~/.aws/credentials") both name one empty file of the plugin, so `aws` finds no profile
 * and no `[default]`. `AWS_EC2_METADATA_DISABLED=true` ("user credentials or configuration
 * ... are not requested from IMDS") closes the one source left that is no file. That an
 * empty file reads as "no profile" follows from those sentences; the CLI's exact message
 * for it was not checked against a real `aws`.
 */
export function agent_env(
    access: AgentAccess,
    inherited: readonly string[],
    empty_config: string,
): PluginAgentEnv {
    const unset = inherited_aws(inherited);
    if (access.bound) {
        const { profile, region } = access;
        return {
            set: { AWS_PROFILE: profile, AWS_REGION: region, AWS_DEFAULT_REGION: region },
            unset,
        };
    }
    return {
        set: {
            AWS_CONFIG_FILE: empty_config,
            AWS_SHARED_CREDENTIALS_FILE: empty_config,
            AWS_EC2_METADATA_DISABLED: "true",
        },
        unset,
    };
}

/** Levels above this module where the plugin's README is looked for. */
const GUIDE_LEVELS_MAX = 3;

/**
 * The plugin's README on this machine, or null. This module runs from `daemon/` in the
 * source tree and from `dist/daemon/` in the built one, so the README is one or two levels
 * up; the example beside it tells the plugin's own README from another one.
 */
export function guide_path(from: string = dirname(fileURLToPath(import.meta.url))): string | null {
    let dir = from;
    for (let level = 0; level < GUIDE_LEVELS_MAX; level += 1) {
        dir = dirname(dir);
        const readme = join(dir, "README.md");
        if (existsSync(readme) && existsSync(join(dir, "examples", "postgres.yaml"))) {
            return readme;
        }
    }
    return null;
}

/**
 * Where an agent reads how the `aws:` block and the infrastructure file are written. The
 * operator wanted the session's own agent to write both (2026-12-06: "i want the spinner
 * session to hanlde this"), and nothing told the agent the block's keys or the template's
 * rules. The path is left out where the line would pass the seam's bound: the base drops
 * every line of a plugin for one line that is too long.
 */
function guide_line(guide: string | null): string {
    const head = "How to write the `aws:` block and the infrastructure file: read ";
    const line = `${head}${guide ?? ""} and examples/postgres.yaml beside it.`;
    if (guide !== null && line.length <= PLUGIN_PROMPT_LINE_CHARS_MAX) {
        return line;
    }
    return `${head}plugins/aws/README.md of Spinner's checkout.`;
}

/**
 * The lines an agent of a bound project reads, at most five. An agent of another session
 * gets none: it has no AWS to be told about, and the operator pays for every line.
 */
export function prompt_lines(access: AgentAccess, guide: string | null): string[] {
    if (!access.bound) {
        return [];
    }
    const { profile, account, region } = access;
    return [
        `AWS: profile ${profile} (account ${account}) and region ${region} are set for you. ` +
            "Pass no --profile.",
        "AWS is read-only for you: describe, list, get. Spinner refuses every other aws command.",
        "Never print or read a secret's value (Secrets Manager, SSM --with-decryption, keys).",
        CHANGE_REFUSAL,
        guide_line(guide),
    ];
}

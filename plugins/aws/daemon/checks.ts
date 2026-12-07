// The plugin's lines of a project's check of the machine ("This machine" on the project's
// page, and `spinner project check`). For a bound project: the CLI is installed, the
// profile exists, its sign-in is live, and the account is the one the project was bound
// to; then the same three for the agents' profile. For a project without a binding: one
// line that says so and is not a failure, because a project need not use AWS.
import type { PluginCheck, PluginProject, ProjectCheckState } from "@spinner/protocol";
import {
    INSTALL_HELP, SIGN_IN_HELP, sign_in_command, type AwsIdentity, type AwsSignIn,
} from "../protocol/aws.js";
import { cli_version, list_profiles } from "./cli.js";
import type { AwsState } from "./state.js";

interface Found {
    state: ProjectCheckState;
    detail: string;
}

const NO_CLI: Found = { state: "unknown", detail: "the AWS CLI is not installed" };

/** A value looked up once per run of the check, whichever line asks first. */
function once<T>(look: () => Promise<T>): () => Promise<T> {
    let found: Promise<T> | null = null;
    return () => {
        found ??= look();
        return found;
    };
}

function sign_in_found(sign_in: AwsSignIn): Found {
    switch (sign_in.state) {
        case "live":
            return { state: "ok", detail: `signed in as ${sign_in.arn}` };
        case "expired":
            return { state: "missing", detail: `the sign-in ended: ${sign_in.detail}` };
        case "mismatch":
            // The sign-in itself answers; the account line says what is wrong.
            return { state: "ok", detail: "signed in" };
        case "unknown":
            return { state: "unknown", detail: sign_in.detail };
    }
}

function account_found(sign_in: AwsSignIn, bound: AwsIdentity): Found {
    switch (sign_in.state) {
        case "live":
            return { state: "ok", detail: `account ${bound.account}` };
        case "mismatch":
            return { state: "missing", detail: sign_in.detail };
        case "expired":
            return { state: "unknown", detail: "the sign-in ended, so AWS did not say" };
        case "unknown":
            return { state: "unknown", detail: sign_in.detail };
    }
}

/**
 * The three lines of one profile. `prefix` and `whose` tell the agents' profile apart, and
 * `region` is the binding's, which `aws login` is run with.
 */
function profile_checks(
    state: AwsState,
    project: string,
    bound: AwsIdentity,
    region: string,
    prefix: string,
    whose: string,
    cli: () => Promise<string | null>,
): PluginCheck[] {
    const { profile, kind } = bound;
    const sign_in = once(() => state.check(project, bound));
    const with_cli = async (look: () => Promise<Found>): Promise<Found> =>
        (await cli()) === null ? NO_CLI : look();
    const sign_in_line: PluginCheck = {
        id: `${prefix}sign-in`,
        name: `AWS sign-in of ${whose}${profile}`,
        look: () => with_cli(async () => sign_in_found(await sign_in())),
    };
    if (kind === "other") {
        sign_in_line.help = SIGN_IN_HELP;
    } else {
        sign_in_line.help = "The fix opens the sign-in page in your browser.";
        sign_in_line.fix = {
            label: `Run: ${sign_in_command(kind, profile, region)}`,
            run: (log) => state.repair(project, profile, kind, log),
        };
    }
    return [
        {
            id: `${prefix}profile`,
            name: `AWS profile ${whose}${profile}`,
            help: "Make it in a terminal (`aws configure sso`), or bind another profile " +
                "under AWS on this page.",
            look: () => with_cli(async () => {
                const { profiles } = await list_profiles(state.run);
                return profiles.includes(profile)
                    ? { state: "ok", detail: "in the AWS config of this Mac" }
                    : { state: "missing", detail: "not in `aws configure list-profiles`" };
            }),
        },
        sign_in_line,
        {
            id: `${prefix}account`,
            name: `AWS account of ${whose}${profile}`,
            help: "Bind the project again under AWS on this page, after you looked at why " +
                "the profile changed.",
            look: () => with_cli(async () => account_found(await sign_in(), bound)),
        },
    ];
}

export function project_checks(state: AwsState, project: PluginProject): PluginCheck[] {
    const binding = state.bindings.get(project.name);
    if (binding === null) {
        return [{
            id: "binding",
            name: "AWS",
            look: () => Promise.resolve({ state: "ok", detail: "not bound" }),
        }];
    }
    const cli = once(() => cli_version(state.run));
    return [
        {
            id: "cli",
            name: "AWS CLI",
            help: INSTALL_HELP,
            look: async () => {
                const version = await cli();
                return version === null
                    ? { state: "missing", detail: "aws is not on the daemon's PATH" }
                    : { state: "ok", detail: version };
            },
        },
        ...profile_checks(state, project.name, binding, binding.region, "", "", cli),
        ...(binding.agents === undefined
            ? []
            : profile_checks(
                state, project.name, binding.agents, binding.region, "agents-",
                "the agents' profile ", cli,
            )),
    ];
}

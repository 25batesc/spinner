#!/usr/bin/env node
// A stand-in for the `aws` command in tests and in the proof on a scratch daemon. It calls
// nothing: it answers from `scenario.json` in the directory `FAKE_AWS_DIR` names, and
// appends each call to `calls.jsonl` there, with its arguments and every `AWS_*` variable
// it was started with. So a test can assert which profile each call named and that no
// credential variable reached it. It knows the few commands the plugin runs:
//   --version
//   configure list-profiles
//   configure get <key> --profile <name>
//   sts get-caller-identity --profile <name> --output json
//   sso login --profile <name>      (makes an expired profile live again)
//   login --profile <name> [--region <region>]      (the same, for a profile of `aws login`)
//   cloudformation <operation>      (`fake-cloudformation.ts`: stacks and change sets)
// What `login` prints, its error without a region, and the sentence of an ended `aws login`
// session were seen on the operator's machine on 2026-12-06 (AWS CLI 2.43.3), and so was
// that such a profile holds `login_session = <ARN>` and that `--remote` exists. Of the
// sign-in URL only the host and the path were seen; its query is written after the names
// OAuth with PKCE uses. Every other error text is written after the AWS CLI's as
// remembered, not recorded from one.
// Plain TypeScript that Node 24 runs directly, like the daemon's fake pi.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cloudformation, type CloudScenario } from "./fake-cloudformation.ts";

interface Profile {
    account?: string;
    arn?: string;
    region?: string;
    sso_session?: string;
    sso_start_url?: string;
    /** Of a profile made with `aws login`: the ARN of who signed in. */
    login_session?: string;
    /** `live` when absent. */
    state?: "live" | "expired" | "denied";
}

interface Scenario {
    version: string;
    profiles: Record<string, Profile>;
    cloudformation?: CloudScenario;
    /** How long a sign-in waits for the browser before it ends well; none when absent. */
    sign_in_wait_ms?: number;
}

const dir = process.env["FAKE_AWS_DIR"] ?? "";
const scenario_file = join(dir, "scenario.json");
const args = process.argv.slice(2);
const aws_env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.startsWith("AWS_")),
);
appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify({ args, aws_env })}\n`);

// SAFETY: the test wrote the file as a `Scenario`.
const scenario = JSON.parse(readFileSync(scenario_file, "utf8")) as Scenario;

function fail(code: number, message: string): never {
    process.stderr.write(`\n${message}\n`);
    process.exit(code);
}

/** An error as AWS CLI 2.43 prints it, with the exit code 255. */
function cli_error(message: string): never {
    process.stderr.write(`\naws: [ERROR]: ${message}\n`);
    process.exit(255);
}

/** The sign-in of `profile` ended: the CLI's sentence for its kind of sign-in. */
function ended(profile: Profile): never {
    if (profile.login_session !== undefined) {
        cli_error("Your session has expired. Please reauthenticate using 'aws login'.");
    }
    if (profile.sso_session !== undefined || profile.sso_start_url !== undefined) {
        fail(255, "Error when retrieving token from sso: Token has expired and refresh failed");
    }
    fail(254, "An error occurred (ExpiredToken) when calling the GetCallerIdentity " +
        "operation: The security token included in the request is expired");
}

/** Waits as a sign-in waits for the browser, then makes the profile live again. */
async function signed_in(name: string, profile: Profile): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, scenario.sign_in_wait_ms ?? 0));
    // The scenario is read again: a test may have changed it during the wait.
    // SAFETY: the test wrote the file as a `Scenario`.
    const now = JSON.parse(readFileSync(scenario_file, "utf8")) as Scenario;
    now.profiles[name] = { ...profile, state: "live" };
    writeFileSync(scenario_file, JSON.stringify(now, null, 4));
}

function option(name: string): string | undefined {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
}

/** The profile a call uses, as the CLI resolves it: the option, the variable, `default`. */
function profile_of(): [string, Profile] {
    const name = option("--profile") ?? process.env["AWS_PROFILE"] ?? "default";
    const profile = scenario.profiles[name];
    if (profile === undefined) {
        fail(255, `The config profile (${name}) could not be found`);
    }
    return [name, profile];
}

const [service, operation] = args.filter((arg, index) =>
    !arg.startsWith("--") && !(args[index - 1] ?? "").startsWith("--"));

if (args.includes("--version")) {
    process.stdout.write(`${scenario.version}\n`);
} else if (service === "configure" && operation === "list-profiles") {
    process.stdout.write(Object.keys(scenario.profiles).map((name) => `${name}\n`).join(""));
} else if (service === "configure" && operation === "get") {
    const key = args[args.indexOf("get") + 1] ?? "";
    const [, profile] = profile_of();
    const value = key === "region" ? profile.region
        : key === "sso_session" ? profile.sso_session
        : key === "sso_start_url" ? profile.sso_start_url
        : key === "login_session" ? profile.login_session
        : undefined;
    if (value === undefined) {
        process.exit(1);
    }
    process.stdout.write(`${value}\n`);
} else if (service === "sts" && operation === "get-caller-identity") {
    const [, profile] = profile_of();
    if (profile.state === "expired") {
        ended(profile);
    }
    if (profile.state === "denied") {
        fail(254, "An error occurred (AccessDenied) when calling the GetCallerIdentity " +
            "operation: User is not authorized to perform: sts:GetCallerIdentity");
    }
    const identity = { UserId: "AIDASTANDIN", Account: profile.account, Arn: profile.arn };
    process.stdout.write(`${JSON.stringify(identity, null, 4)}\n`);
} else if (service === "sso" && operation === "login") {
    const [name, profile] = profile_of();
    await signed_in(name, profile);
    process.stdout.write("Successfully logged into Start URL: https://example.awsapps.com/start\n");
} else if (service === "login" && operation === undefined) {
    if (args.includes("--remote")) {
        fail(252, "the stand-in refuses `aws login --remote`: it asks for a code in a " +
            "terminal, and the plugin must never run it");
    }
    const [name, profile] = profile_of();
    const region = option("--region") ?? profile.region;
    if (region === undefined) {
        // The real CLI asks for a region here and cannot read one from a job's input.
        cli_error("[Errno 22] Invalid argument");
    }
    const query = "response_type=code&client_id=arn%3Aaws%3Asignin%3A%3A%3Adevtools%2F" +
        "same-device&state=5a1c0f6e-stand-in&code_challenge_method=SHA-256&scope=openid&" +
        "redirect_uri=http%3A%2F%2F127.0.0.1%3A53412%2Foauth%2Fcallback&code_challenge=" +
        "stand-in-challenge-not-a-real-one";
    process.stdout.write("Attempting to open your default browser. If the browser does " +
        "not open, open the following URL.\n\n" +
        `https://${region}.signin.aws.amazon.com/v1/authorize?${query}\n`);
    await signed_in(name, profile);
    const who = profile.login_session ?? profile.arn ?? "";
    process.stdout.write(`\nUpdated profile ${name} to use ${who} credentials.\n`);
} else if (service === "cloudformation" && operation !== undefined) {
    const [, profile] = profile_of();
    if (profile.state === "expired") {
        ended(profile);
    }
    const region = option("--region") ?? process.env["AWS_REGION"] ?? profile.region ?? "";
    process.stdout.write(cloudformation({
        dir, operation, account: profile.account ?? "", region,
        scenario: scenario.cloudformation ?? {}, option, fail,
    }));
} else {
    fail(252, `the stand-in aws does not know: aws ${args.join(" ")}`);
}

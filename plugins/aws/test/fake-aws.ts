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
//   cloudformation <operation>      (`fake-cloudformation.ts`: stacks and change sets)
// The error texts are written after the AWS CLI's as remembered, not recorded from one.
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
    /** `live` when absent. */
    state?: "live" | "expired" | "denied";
}

interface Scenario {
    version: string;
    profiles: Record<string, Profile>;
    cloudformation?: CloudScenario;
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
        : undefined;
    if (value === undefined) {
        process.exit(1);
    }
    process.stdout.write(`${value}\n`);
} else if (service === "sts" && operation === "get-caller-identity") {
    const [, profile] = profile_of();
    if (profile.state === "expired") {
        fail(255, "Error when retrieving token from sso: Token has expired and refresh failed");
    }
    if (profile.state === "denied") {
        fail(254, "An error occurred (AccessDenied) when calling the GetCallerIdentity " +
            "operation: User is not authorized to perform: sts:GetCallerIdentity");
    }
    const identity = { UserId: "AIDASTANDIN", Account: profile.account, Arn: profile.arn };
    process.stdout.write(`${JSON.stringify(identity, null, 4)}\n`);
} else if (service === "sso" && operation === "login") {
    const [name, profile] = profile_of();
    scenario.profiles[name] = { ...profile, state: "live" };
    writeFileSync(scenario_file, JSON.stringify(scenario, null, 4));
    process.stdout.write("Successfully logged into Start URL: https://example.awsapps.com/start\n");
} else if (service === "cloudformation" && operation !== undefined) {
    const [, profile] = profile_of();
    if (profile.state === "expired") {
        fail(255, "Error when retrieving token from sso: Token has expired and refresh failed");
    }
    const region = option("--region") ?? process.env["AWS_REGION"] ?? profile.region ?? "";
    process.stdout.write(cloudformation({
        dir, operation, account: profile.account ?? "", region,
        scenario: scenario.cloudformation ?? {}, option, fail,
    }));
} else {
    fail(252, `the stand-in aws does not know: aws ${args.join(" ")}`);
}

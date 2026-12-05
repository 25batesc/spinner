// The one place the plugin starts a process: the operator's own `aws` command. Every call
// that needs credentials names its profile with `--profile`, and the child's environment
// is built from the few variables the plugin declared, none of which starts with `AWS_`.
// So a key or an `AWS_PROFILE` in the daemon's environment never decides which account a
// call of the plugin reaches. Nothing here creates or changes a cloud resource: the calls
// are `--version`, `configure list-profiles`, `configure get`, `sts get-caller-identity`
// and, as a fix the operator pressed, `sso login`. The CloudFormation calls of a plan and
// an apply are in `cloudformation.ts`, through the same runner.
import { execFile } from "node:child_process";
import { PROFILE_PATTERN, PROFILES_MAX } from "../protocol/aws.js";

/**
 * The variables of the daemon the plugin reads, and hands to `aws`: where to find the
 * command and the operator's `~/.aws`, the locale, and the proxy a work network may need.
 * No name starts with `AWS_`.
 */
export const CLI_ENV: readonly string[] = [
    "PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "SSL_CERT_FILE",
    "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
];

/** One question to `aws` may take this long; `sts` answers in a second or two. */
const QUESTION_MS = 20_000;
/** A sign-in waits for the operator in a browser. The base's fix job has 30 minutes. */
const SIGN_IN_MS = 25 * 60_000;
/** Bytes of output kept from one call. */
const OUTPUT_BYTES_MAX = 256 * 1024;

export interface CliResult {
    /** The exit code; null when the command did not run or was stopped. */
    code: number | null;
    stdout: string;
    stderr: string;
    /** True when there is no `aws` on the PATH. */
    missing: boolean;
    timed_out: boolean;
}

export type RunAws = (args: readonly string[], timeout_ms?: number) => Promise<CliResult>;

/** The variables of `CLI_ENV` that `env` holds: what a child of the plugin is started with. */
export function child_env(env: Readonly<Record<string, string>>): Record<string, string> {
    return Object.fromEntries(Object.entries(env).filter(([name]) => CLI_ENV.includes(name)));
}

/** `aws` with the given environment. It never throws: a failure is a result. */
export function aws_runner(env: Readonly<Record<string, string>>): RunAws {
    return (args, timeout_ms = QUESTION_MS) => new Promise((resolve) => {
        const options = { env: child_env(env), timeout: timeout_ms, maxBuffer: OUTPUT_BYTES_MAX };
        execFile("aws", [...args], options, (error, stdout, stderr) => {
            const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
            resolve({
                code,
                stdout,
                stderr,
                missing: error !== null && error.code === "ENOENT",
                timed_out: error !== null && error.killed === true,
            });
        });
    });
}

function last_line(text: string): string {
    return text.trim().split("\n").at(-1)?.trim() ?? "";
}

/** The first line of `aws --version`; null when the CLI is not installed or does not run. */
export async function cli_version(run: RunAws): Promise<string | null> {
    const result = await run(["--version"]);
    return result.code === 0 ? (result.stdout.trim().split("\n")[0] ?? "") : null;
}

/** The profiles of this machine the plugin takes, and how many names it does not. */
export async function list_profiles(run: RunAws): Promise<{ profiles: string[]; skipped: number }> {
    const result = await run(["configure", "list-profiles"]);
    const names = result.code === 0
        ? result.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "")
        : [];
    const profiles = names.filter((name) => PROFILE_PATTERN.test(name)).slice(0, PROFILES_MAX);
    return { profiles, skipped: names.length - profiles.length };
}

/** One setting of a profile (`aws configure get`); empty when the profile does not state it. */
async function setting(run: RunAws, profile: string, key: string): Promise<string> {
    const result = await run(["configure", "get", key, "--profile", profile]);
    return result.code === 0 ? result.stdout.trim() : "";
}

export function profile_region(run: RunAws, profile: string): Promise<string> {
    return setting(run, profile, "region");
}

/** True for a profile of IAM Identity Center: it names an `sso_session` or a start URL. */
export async function is_sso_profile(run: RunAws, profile: string): Promise<boolean> {
    return (await setting(run, profile, "sso_session")) !== "" ||
        (await setting(run, profile, "sso_start_url")) !== "";
}

/** Who a profile is now, or why `sts get-caller-identity` did not say. */
export type Caller =
    | { ok: true; account: string; arn: string }
    | { ok: false; why: "no-cli" | "expired" | "failed"; detail: string };

/**
 * The CLI's words for a sign-in that ended. They are from memory of the CLI's messages,
 * not from its documentation, so a message this does not know reads as `failed`, and the
 * operator sees the CLI's own last line either way.
 */
const EXPIRED = /expired|sso login|token has expired|refresh failed|session has expired/i;

/**
 * `aws sts get-caller-identity --profile <profile> --output json`, with `--region` when the
 * caller knows the project's: a bound project's calls all name both.
 */
export async function caller_identity(
    run: RunAws,
    profile: string,
    region = "",
): Promise<Caller> {
    const args = ["sts", "get-caller-identity", "--profile", profile,
        ...(region === "" ? [] : ["--region", region]), "--output", "json"];
    const result = await run(args);
    if (result.missing) {
        return { ok: false, why: "no-cli", detail: "the AWS CLI is not installed" };
    }
    if (result.timed_out) {
        return { ok: false, why: "failed", detail: "aws did not answer in time" };
    }
    if (result.code !== 0) {
        const detail = last_line(result.stderr) || `aws ended with code ${result.code}`;
        return { ok: false, why: EXPIRED.test(result.stderr) ? "expired" : "failed", detail };
    }
    try {
        const parsed: unknown = JSON.parse(result.stdout);
        if (typeof parsed === "object" && parsed !== null && "Account" in parsed &&
            typeof parsed.Account === "string" && "Arn" in parsed &&
            typeof parsed.Arn === "string") {
            return { ok: true, account: parsed.Account, arn: parsed.Arn };
        }
    } catch {
        // Not JSON: the sentence below.
    }
    return { ok: false, why: "failed", detail: "aws answered something that is not an identity" };
}

/** `aws sso login --profile <profile>`, its output to `log`. Throws when it fails. */
export async function sso_login(
    run: RunAws,
    profile: string,
    log: (line: string) => void,
): Promise<void> {
    const result = await run(["sso", "login", "--profile", profile], SIGN_IN_MS);
    const output = `${result.stdout}${result.stderr}`.trim();
    if (output !== "") {
        log(output);
    }
    if (result.code !== 0) {
        const why = result.missing ? "the AWS CLI is not installed"
            : result.timed_out ? "it waited too long and was stopped"
            : `exit code ${result.code}`;
        throw new Error(`the sign-in failed: ${why}`);
    }
}

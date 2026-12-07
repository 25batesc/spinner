// The one place the plugin starts a process: the operator's own `aws` command. Every call
// that needs credentials names its profile with `--profile`, and the child's environment
// is built from the few variables the plugin declared, none of which starts with `AWS_`.
// So a key or an `AWS_PROFILE` in the daemon's environment never decides which account a
// call of the plugin reaches. Nothing here creates or changes a cloud resource: the calls
// are `--version`, `configure list-profiles`, `configure get`, `sts get-caller-identity`
// and, as a repair the operator pressed, `sso login` or `login`. The CloudFormation calls
// of a plan and an apply are in `cloudformation.ts`, and the reads of the live view in
// `live.ts` and `kinds.ts`, through the same runner.
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import {
    PROFILE_PATTERN, PROFILES_MAX, sign_in_args, type AwsSignInKind,
} from "../protocol/aws.js";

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
/**
 * Bytes of output one call may print. Fifty instances or distributions of the live read
 * are a few hundred kilobytes of JSON; a call that prints more is stopped.
 */
const OUTPUT_BYTES_MAX = 4 * 1024 * 1024;

export interface CliResult {
    /** The exit code; null when the command did not run or was stopped. */
    code: number | null;
    stdout: string;
    stderr: string;
    /** True when there is no `aws` on the PATH. */
    missing: boolean;
    timed_out: boolean;
}

/** `on_line` gets each line of the command's output as it is printed, for a job's log. */
export type RunAws = (
    args: readonly string[],
    timeout_ms?: number,
    on_line?: (line: string) => void,
) => Promise<CliResult>;

/** The variables of `CLI_ENV` that `env` holds: what a child of the plugin is started with. */
export function child_env(env: Readonly<Record<string, string>>): Record<string, string> {
    return Object.fromEntries(Object.entries(env).filter(([name]) => CLI_ENV.includes(name)));
}

/** `aws` with the given environment. It never throws: a failure is a result. */
export function aws_runner(env: Readonly<Record<string, string>>): RunAws {
    return (args, timeout_ms = QUESTION_MS, on_line) => new Promise((resolve) => {
        const options = { env: child_env(env), timeout: timeout_ms, maxBuffer: OUTPUT_BYTES_MAX };
        const child = execFile("aws", [...args], options, (error, stdout, stderr) => {
            const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
            resolve({
                code,
                stdout,
                stderr,
                missing: error !== null && error.code === "ENOENT",
                timed_out: error !== null && error.killed === true,
            });
        });
        if (on_line !== undefined) {
            follow(child.stdout, on_line);
            follow(child.stderr, on_line);
        }
    });
}

/** Hands each line of a child's stream that holds something to `on_line`, as it arrives. */
function follow(stream: Readable | null, on_line: (line: string) => void): void {
    if (stream === null) {
        return;
    }
    createInterface({ input: stream }).on("line", (line) => {
        if (line.trim() !== "") {
            on_line(line);
        }
    });
}

export function last_line(text: string): string {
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

/**
 * How a profile signs in, from what it names. A profile made with `aws login` holds
 * `login_session = <the ARN of who signed in>` (seen with AWS CLI 2.43.3); one of IAM
 * Identity Center names an `sso_session` or a start URL.
 */
export async function sign_in_kind(run: RunAws, profile: string): Promise<AwsSignInKind> {
    if ((await setting(run, profile, "sso_session")) !== "" ||
        (await setting(run, profile, "sso_start_url")) !== "") {
        return "sso";
    }
    return (await setting(run, profile, "login_session")) !== "" ? "login" : "other";
}

/** Who a profile is now, or why `sts get-caller-identity` did not say. */
export type Caller =
    | { ok: true; account: string; arn: string }
    | { ok: false; why: "no-cli" | "expired" | "failed"; detail: string };

/**
 * The CLI's words for a sign-in that ended. One sentence was seen (AWS CLI 2.43.3, a
 * profile made with `aws login`): "Your session has expired. Please reauthenticate using
 * 'aws login'." The others are from memory of the CLI's messages for Identity Center. A
 * message this does not know reads as `failed`, and the operator sees the CLI's own last
 * line either way.
 */
const EXPIRED = /expired|refresh failed|sso login/i;

/** True when what `aws` wrote to its error stream says that the profile's sign-in ended. */
export function sign_in_ended(stderr: string): boolean {
    return EXPIRED.test(stderr);
}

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
        return { ok: false, why: sign_in_ended(result.stderr) ? "expired" : "failed", detail };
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

/**
 * Signs a profile in again: `aws sso login --profile <profile>`, or `aws login --profile
 * <profile> --region <region>`. Each line the CLI prints goes to `log` as it comes, the
 * line with the sign-in URL as it is: he opens it himself when the browser did not open.
 * That URL holds no secret a reader of the page should not see. It is an OAuth authorize
 * URL: its parts are a state and a PKCE code challenge, whose verifier stays in the CLI's
 * process, and no token. After the URL the CLI waits for the browser without a word, so
 * the log then says that it waits, and for how long at most (`SIGN_IN_MS`). Throws when the
 * command fails.
 */
export async function sign_in_again(
    run: RunAws,
    kind: Exclude<AwsSignInKind, "other">,
    profile: string,
    region: string,
    log: (line: string) => void,
): Promise<void> {
    let waiting = false;
    const result = await run(sign_in_args(kind, profile, region), SIGN_IN_MS, (line) => {
        log(line);
        if (!waiting && line.startsWith("https://")) {
            waiting = true;
            log(`Waiting for the sign-in in your browser, at most ${SIGN_IN_MS / 60_000} ` +
                "minutes.");
        }
    });
    if (result.code !== 0) {
        const why = result.missing ? "the AWS CLI is not installed"
            : result.timed_out ? "it waited too long and was stopped"
            : `exit code ${result.code}`;
        throw new Error(`the sign-in failed: ${why}`);
    }
}

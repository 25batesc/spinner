// Puts the stand-in `aws` (`fake-aws.ts`) in a directory of a test's own: `<dir>/bin/aws`
// is a two-line script that runs it with Node and tells it where its scenario is. A test
// puts `<dir>/bin` first on the PATH the plugin sees, so the real `aws`, if the machine has
// one, is never reached. The names are neutral: the profiles `personal` and `work`, the
// accounts 111122223333 and 444455556666.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CloudScenario } from "./fake-cloudformation.ts";
import type { LiveScenario } from "./fake-live.ts";

export type { CloudScenario } from "./fake-cloudformation.ts";
export type { LiveResource, LiveScenario } from "./fake-live.ts";

const FAKE_AWS = resolve(dirname(fileURLToPath(import.meta.url)), "fake-aws.ts");

/** What the stand-in prints for `aws --version`. */
export const STAND_IN_VERSION = "aws-cli/2.31.0 Python/3.13.7 Darwin/25.0.0 stand-in";
export const PERSONAL_ACCOUNT = "111122223333";
export const WORK_ACCOUNT = "444455556666";

export interface StandInProfile {
    account?: string;
    arn?: string;
    region?: string;
    sso_session?: string;
    sso_start_url?: string;
    /** Of a profile made with `aws login`: the ARN of who signed in. */
    login_session?: string;
    state?: "live" | "expired" | "denied";
}

export type StandInProfiles = Record<string, StandInProfile>;

/** One call the stand-in recorded. */
export interface StandInCall {
    args: string[];
    /** Every `AWS_*` variable the stand-in was started with. */
    aws_env: Record<string, string>;
}

/** Two accounts: a personal one with a second, read-only profile, and a work one. */
export function two_accounts(): StandInProfiles {
    return {
        personal: {
            account: PERSONAL_ACCOUNT, region: "us-east-1", sso_session: "me",
            arn: `arn:aws:sts::${PERSONAL_ACCOUNT}:assumed-role/admin/sam`,
        },
        "personal-read": {
            account: PERSONAL_ACCOUNT, region: "us-east-1", sso_session: "me",
            arn: `arn:aws:sts::${PERSONAL_ACCOUNT}:assumed-role/read/sam`,
        },
        work: {
            account: WORK_ACCOUNT, region: "eu-west-1",
            arn: `arn:aws:iam::${WORK_ACCOUNT}:user/sam`,
        },
        "work-read": {
            account: WORK_ACCOUNT, region: "eu-west-1",
            arn: `arn:aws:iam::${WORK_ACCOUNT}:user/sam-read`,
        },
    };
}

/** The scenario file as the stand-in reads it. */
interface Scenario {
    version: string;
    profiles: StandInProfiles;
    cloudformation?: CloudScenario;
    live?: LiveScenario;
    sign_in_wait_ms?: number;
}

export interface StandIn {
    /** The directory to put first on `PATH`. */
    bin: string;
    /** Replaces the profiles the stand-in answers from. */
    set(profiles: StandInProfiles): void;
    /** Changes one profile and keeps the others. */
    change(name: string, profile: StandInProfile): void;
    /** The profiles as the scenario file holds them now (a sign-in fix writes it). */
    profiles(): StandInProfiles;
    /** Every call so far, oldest first. */
    calls(): StandInCall[];
    /** A sign-in from now on waits this long for the browser before it ends well. */
    sign_in_waits(ms: number): void;
    /** Says what the template cannot of the cloud: replacements, failures, outputs. */
    cloud(scenario: CloudScenario): void;
    /** Says what the account holds for the live view, and which of its reads fail. */
    live(scenario: LiveScenario): void;
    /** The most calls that ran at the same moment, from the stand-in's own record. */
    most_at_once(): number;
    /** Removes every change set of every stack, as if someone deleted them in AWS. */
    drop_change_sets(): void;
    /** The names of the change sets that exist now, of every stack. */
    change_sets(): string[];
}

export function make_stand_in(dir: string, profiles: StandInProfiles = two_accounts()): StandIn {
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const run = `exec '${process.execPath}' '${FAKE_AWS}' "$@"`;
    const script = `#!/bin/sh\nFAKE_AWS_DIR='${dir}' ${run}\n`;
    writeFileSync(join(bin, "aws"), script);
    chmodSync(join(bin, "aws"), 0o755);
    const scenario_file = join(dir, "scenario.json");
    const calls_file = join(dir, "calls.jsonl");
    const stacks_file = join(dir, "stacks.json");
    const write = (scenario: Scenario): void => {
        writeFileSync(scenario_file, JSON.stringify(scenario, null, 4));
    };
    // SAFETY: `write` wrote the file, and the stand-in writes the same shape.
    const scenario = (): Scenario => JSON.parse(readFileSync(scenario_file, "utf8")) as Scenario;
    const set = (next: StandInProfiles): void => {
        const kept = existsSync(scenario_file) ? scenario() : undefined;
        write({ ...kept, version: STAND_IN_VERSION, profiles: next });
    };
    const read = (): StandInProfiles => scenario().profiles;
    set(profiles);
    return {
        bin,
        set,
        change: (name, profile) => set({ ...read(), [name]: profile }),
        profiles: read,
        calls: () => {
            if (!existsSync(calls_file)) {
                return [];
            }
            // SAFETY: the stand-in wrote each line as one `StandInCall`.
            return readFileSync(calls_file, "utf8").split("\n").filter((line) => line !== "")
                .map((line) => JSON.parse(line) as StandInCall);
        },
        sign_in_waits: (ms) => write({ ...scenario(), sign_in_wait_ms: ms }),
        cloud: (cloud) => write({ ...scenario(), cloudformation: cloud }),
        live: (live) => write({ ...scenario(), live }),
        most_at_once: () => {
            const spans_file = join(dir, "spans.jsonl");
            if (!existsSync(spans_file)) {
                return 0;
            }
            // SAFETY: the stand-in wrote each line: when one of its processes started or ended.
            const marks = readFileSync(spans_file, "utf8").split("\n")
                .filter((line) => line !== "")
                .map((line) => JSON.parse(line) as { at: "start" | "end"; time: number });
            // At one millisecond an end counts before a start: the count is never too high.
            marks.sort((a, b) => a.time - b.time || (a.at === "end" ? -1 : 1));
            let running = 0;
            let most = 0;
            for (const mark of marks) {
                running += mark.at === "start" ? 1 : -1;
                most = Math.max(most, running);
            }
            return most;
        },
        drop_change_sets: () => {
            if (!existsSync(stacks_file)) {
                return;
            }
            // SAFETY: the stand-in wrote the file: stacks by key, each with its change sets.
            const stacks = JSON.parse(readFileSync(stacks_file, "utf8")) as
                Record<string, { change_sets: unknown[] }>;
            for (const stack of Object.values(stacks)) {
                stack.change_sets = [];
            }
            writeFileSync(stacks_file, JSON.stringify(stacks, null, 4));
        },
        change_sets: () => {
            if (!existsSync(stacks_file)) {
                return [];
            }
            // SAFETY: the stand-in wrote the file: stacks by key, each with its change sets.
            const stacks = JSON.parse(readFileSync(stacks_file, "utf8")) as
                Record<string, { change_sets: { name: string }[] }>;
            return Object.values(stacks).flatMap((stack) =>
                stack.change_sets.map((set) => set.name));
        },
    };
}

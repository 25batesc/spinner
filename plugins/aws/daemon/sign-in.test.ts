// Goal: a sign-in that ended is repaired by a button, whatever made it: the plugin knows
// the kind of each profile's sign-in, runs the CLI's own sign-in command as a job for a
// project with or without a binding, and gives `aws login` a region by one rule. A store
// from before the kinds still loads. A project's row has who its profile is.
// Method: the plugin on a real daemon (`plugin_bed`) with the stand-in `aws`, through HTTP
// and the store's file. The stand-in prints what the operator's own CLI printed on
// 2026-12-06 and records every call, so each test also asserts the exact command. No test
// calls AWS, and no command ever holds `--remote`.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    Job, JobResponse, PluginJson, ProjectCheckLine, ProjectCheckResponse, ProjectsResponse,
} from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import { SIGN_IN_HELP } from "../protocol/aws.js";
import {
    PERSONAL_ACCOUNT, WORK_ACCOUNT, make_stand_in, two_accounts, type StandIn,
    type StandInProfiles,
} from "../test/stand-in.js";
import { sign_in_ended } from "./cli.js";
import { plugin } from "./index.js";

let bed: PluginBed;
let aws: StandIn;
let base: string;
let stand_in_dir: string;

const ROOT = `arn:aws:iam::${PERSONAL_ACCOUNT}:root`;
const USER = `arn:aws:iam::${PERSONAL_ACCOUNT}:user/sam`;
/** The CLI's sentence for an ended `aws login` session, as the operator's machine printed it. */
const ENDED = "aws: [ERROR]: Your session has expired. Please reauthenticate using 'aws login'.";

/**
 * `two_accounts` and three more: `console` is the operator's own case, a profile made with
 * `aws login` as the root user and without a region; `console-eu` is one of an IAM user
 * with a region; `start-url` is an Identity Center profile of the older form.
 */
function profiles(): StandInProfiles {
    return {
        ...two_accounts(),
        console: { account: PERSONAL_ACCOUNT, arn: ROOT, login_session: ROOT },
        "console-eu": {
            account: PERSONAL_ACCOUNT, arn: USER, login_session: USER, region: "eu-west-1",
        },
        "start-url": {
            account: WORK_ACCOUNT, region: "eu-west-1",
            sso_start_url: "https://example.awsapps.com/start",
            arn: `arn:aws:sts::${WORK_ACCOUNT}:assumed-role/admin/sam`,
        },
    };
}

async function serve(): Promise<void> {
    aws = make_stand_in(stand_in_dir, profiles());
    bed = plugin_bed({
        plugins: [{ plugin, default_enabled: true }],
        env: { PATH: `${aws.bin}:/usr/bin:/bin`, HOME: join(stand_in_dir, "home") },
    });
    base = await bed.serve();
    bed.create_project("acme");
    bed.create_project("atlas");
}

beforeEach(() => {
    stand_in_dir = mkdtempSync(join(tmpdir(), "spinner-aws-sign-in-"));
});

afterEach(async () => {
    expect(aws.calls().filter((entry) => entry.args.includes("--remote"))).toEqual([]);
    await bed.close();
    rmSync(stand_in_dir, { recursive: true, force: true });
});

async function call<T = PluginJson>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: PluginJson,
): Promise<[number, T]> {
    const response = await fetch(`${base}${path}`, {
        method,
        ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    // SAFETY: every route of the daemon answers JSON, of the type its caller names.
    return [response.status, (await response.json()) as T];
}

async function bind(project: string, profile: string, region: string): Promise<void> {
    const account = profiles()[profile]?.account ?? "";
    const confirm = { profile, account, region };
    expect((await call("POST", `/projects/${project}/aws/binding`, confirm))[0]).toBe(200);
}

function end_sign_in(profile: string): void {
    aws.change(profile, { ...profiles()[profile], state: "expired" });
}

/** The job, once it has ended. Bounded by the poll's own second. */
async function ended(id: string): Promise<Job> {
    const job = async (): Promise<Job> => (await call<JobResponse>("GET", `/jobs/${id}`))[1].job;
    await expect.poll(async () => (await job()).state, { timeout: 5_000 }).not.toBe("running");
    return job();
}

/** Starts the section's repair of `profile` and answers the job as it ended. */
async function repair(project: string, profile: string): Promise<Job> {
    const [status, body] = await call<{ job: string }>(
        "POST", `/projects/${project}/aws/sign-in`, { profile },
    );
    expect(status).toBe(200);
    return ended(body.job);
}

async function sign_in_lines(project: string): Promise<ProjectCheckLine[]> {
    const [, body] = await call<ProjectCheckResponse>("GET", `/projects/${project}/check`);
    return body.lines.filter((line) => line.id.endsWith("sign-in"));
}

/** The sign-in commands the stand-in was run with, each as one line. */
function sign_ins(): string[] {
    return aws.calls().map((entry) => entry.args.join(" "))
        .filter((line) => line.startsWith("login") || line.startsWith("sso login"));
}

function stored_bindings(): Record<string, Record<string, PluginJson>> {
    const file = join(bed.home.root, "plugins", "aws", "state.json");
    // SAFETY: the base wrote the plugin's document as JSON, with its bindings by project.
    return (JSON.parse(readFileSync(file, "utf8")) as {
        bindings: Record<string, Record<string, PluginJson>>;
    }).bindings;
}

describe("the CLI's words for a sign-in that ended", () => {
    it("knows the sentence the operator's machine printed and the ones of Identity Center, "
        + "and keeps a message it does not know as `Could not check` with the CLI's last line",
        async () => {
            expect(sign_in_ended(ENDED)).toBe(true);
            expect(sign_in_ended("Error when retrieving token from sso: Token has expired " +
                "and refresh failed")).toBe(true);
            expect(sign_in_ended("Error loading SSO Token: run aws sso login")).toBe(true);
            expect(sign_in_ended("aws: [ERROR]: [Errno 22] Invalid argument")).toBe(false);
            await serve();
            await bind("acme", "work", "eu-west-1");
            aws.change("work", { ...profiles()["work"], state: "denied" });
            const [, status] = await call("GET", "/projects/acme/aws/binding");
            expect(status).toMatchObject({ sign_in: {
                state: "unknown", detail: expect.stringContaining("AccessDenied"),
            } });
        });
});

describe("the kind of a profile's sign-in", () => {
    it("is `sso`, `login` or `other`, from what the profile names", async () => {
        await serve();
        const kinds: Record<string, PluginJson | undefined> = {};
        for (const profile of ["personal", "start-url", "console", "console-eu", "work"]) {
            const [, found] = await call<Record<string, PluginJson>>(
                "POST", "/projects/acme/aws/identity", { profile },
            );
            kinds[profile] = found["kind"];
        }
        expect(kinds).toEqual({
            personal: "sso", "start-url": "sso", console: "login", "console-eu": "login",
            work: "other",
        });
        await bind("acme", "console", "us-east-1");
        await call("POST", "/projects/acme/aws/agents-profile", {
            profile: "personal-read", account: PERSONAL_ACCOUNT,
        });
        expect(stored_bindings()["acme"]).toMatchObject({
            profile: "console", kind: "login", agents: { profile: "personal-read", kind: "sso" },
        });
    });
});

describe("a store from before the kinds (version 2, `sso: true` or `sso: false`)", () => {
    it("reads `sso: true` as `sso`, and looks `sso: false` up at the next check and writes it",
        async () => {
            await serve();
            await bed.restart();
            const dir = join(bed.home.root, "plugins", "aws");
            mkdirSync(dir, { recursive: true });
            const old = (profile: string, arn: string, sso: boolean): PluginJson => ({
                profile, account: PERSONAL_ACCOUNT, arn, sso, region: "us-east-1",
                bound: "2026-12-05T10:00:00.000Z",
            });
            writeFileSync(join(dir, "state.json"), JSON.stringify({
                version: 2, plans: [], reads: {}, next_plan: 1,
                bindings: {
                    acme: {
                        ...old("personal", "arn:aws:sts::1:assumed-role/admin/sam", true),
                        agents: old("console-eu", USER, false),
                    },
                    atlas: old("console", ROOT, false),
                },
            }));
            base = await bed.serve();
            const [, acme] = await call("GET", "/projects/acme/aws/binding");
            expect(acme).toMatchObject({ binding: {
                profile: "personal", kind: "sso", agents: { profile: "console-eu", kind: "login" },
            } });
            const [, atlas] = await call("GET", "/projects/atlas/aws/binding");
            expect(atlas).toMatchObject({ binding: { profile: "console", kind: "login" } });
            // `sso: true` was not looked up; each `sso: false` was, once.
            const looked = aws.calls().map((entry) => entry.args.join(" "))
                .filter((line) => line.startsWith("configure get login_session"));
            expect(looked).toEqual([
                "configure get login_session --profile console-eu",
                "configure get login_session --profile console",
            ]);
            expect(stored_bindings()).toMatchObject({
                acme: { kind: "sso", agents: { kind: "login" } }, atlas: { kind: "login" },
            });
            expect(stored_bindings()["atlas"]).not.toHaveProperty("sso");
            await call("GET", "/projects/atlas/aws/binding");
            expect(aws.calls().map((entry) => entry.args.join(" "))
                .filter((line) => line.startsWith("configure get login_session"))).toEqual(looked);
            // SAFETY: the base wrote the plugin's document as JSON.
            const file = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as
                Record<string, PluginJson>;
            expect(file["version"]).toBe(2);
        });
});

describe("the repair of an ended sign-in, before a binding exists", () => {
    it("answers an ended sign-in with its kind, signs in again as a job, and then AWS says "
        + "who the profile is", async () => {
        await serve();
        end_sign_in("console");
        const asked = await call("POST", "/projects/acme/aws/identity", { profile: "console" });
        expect(asked).toEqual([200, { profile: "console", kind: "login", ended: ENDED }]);
        const job = await repair("acme", "console");
        expect(job).toMatchObject({ state: "ok", plugin: {
            // The section draws this job's log itself, so the base draws no strip for it.
            id: "aws", project: "acme", title: "Sign in again: console", in_section: true,
        } });
        // The log has the CLI's own lines, the sign-in URL as it was printed.
        expect(job.log).toEqual([
            "us-east-1 is the default, because neither the profile nor the project names " +
                "one. `aws login` needs a region and does not keep it.",
            "running aws login --profile console --region us-east-1",
            "Attempting to open your default browser. If the browser does not open, open " +
                "the following URL.",
            expect.stringMatching(new RegExp(
                "^https://us-east-1\\.signin\\.aws\\.amazon\\.com/v1/authorize\\?" +
                    ".*&state=.*code_challenge=",
            )),
            "Waiting for the sign-in in your browser, at most 25 minutes.",
            `Updated profile console to use ${ROOT} credentials.`,
            `AWS says console is ${ROOT} in account ${PERSONAL_ACCOUNT}`,
        ]);
        expect(sign_ins()).toEqual(["login --profile console --region us-east-1"]);
        const again = await call("POST", "/projects/acme/aws/identity", { profile: "console" });
        expect(again).toEqual([200, {
            profile: "console", account: PERSONAL_ACCOUNT, arn: ROOT, kind: "login", region: "",
        }]);
        // Nothing was bound by any of it.
        expect((await call("GET", "/projects/acme/aws/binding"))[1])
            .toMatchObject({ binding: null });
    });

    it("gives `aws login` the profile's own region, else the project file's", async () => {
        await serve();
        end_sign_in("console-eu");
        const own = await repair("acme", "console-eu");
        expect(own.log[0]).toBe("eu-west-1 is the profile's own region. `aws login` needs a " +
            "region and does not keep it.");
        const file = bed.create_project("atlas");
        writeFileSync(file, `${readFileSync(file, "utf8")}aws:\n  region: ap-southeast-2\n`);
        end_sign_in("console");
        const block = await repair("atlas", "console");
        expect(block.log[0]).toBe("ap-southeast-2 is the region of the project file's `aws:` " +
            "block. `aws login` needs a region and does not keep it.");
        expect(sign_ins()).toEqual([
            "login --profile console-eu --region eu-west-1",
            "login --profile console --region ap-southeast-2",
        ]);
    });

    it("runs `aws sso login` for an Identity Center profile, without a region", async () => {
        await serve();
        end_sign_in("personal");
        const asked = await call("POST", "/projects/acme/aws/identity", { profile: "personal" });
        expect(asked[1]).toMatchObject({ profile: "personal", kind: "sso" });
        const job = await repair("acme", "personal");
        expect(job.log).toEqual([
            "running aws sso login --profile personal",
            "Successfully logged into Start URL: https://example.awsapps.com/start",
            `AWS says personal is arn:aws:sts::${PERSONAL_ACCOUNT}:assumed-role/admin/sam in ` +
                `account ${PERSONAL_ACCOUNT}`,
        ]);
        expect(sign_ins()).toEqual(["sso login --profile personal"]);
    });

    it("refuses a name that is not a listed profile, a kind it cannot repair, and a second "
        + "repair while one runs", async () => {
        await serve();
        const route = "/projects/acme/aws/sign-in";
        expect(await call("POST", route, { profile: "nobody" }))
            .toEqual([404, { error: "This Mac has no AWS profile nobody." }]);
        expect((await call("POST", route, { profile: "--remote" }))[0]).toBe(400);
        expect(await call("POST", route, { profile: "work" }))
            .toEqual([409, { error: SIGN_IN_HELP }]);
        expect(sign_ins()).toEqual([]);
        end_sign_in("console");
        aws.sign_in_waits(600);
        const [, first] = await call<{ job: string }>("POST", route, { profile: "console" });
        const second = await call<{ error: string }>("POST", route, { profile: "console-eu" });
        expect(second[0]).toBe(409);
        expect(second[1].error).toBe(`AWS already runs "Sign in again: console" for acme ` +
            `(job ${first.job}); wait for it to end`);
        expect((await ended(first.job)).state).toBe("ok");
        expect(sign_ins()).toEqual(["login --profile console --region us-east-1"]);
    });
});

describe("the repair of a bound project", () => {
    it("is the fix of the sign-in line for both kinds and both profiles, and `aws login` "
        + "gets the binding's region", async () => {
        await serve();
        await bind("acme", "console-eu", "us-west-2");
        await call("POST", "/projects/acme/aws/agents-profile", {
            profile: "personal-read", account: PERSONAL_ACCOUNT,
        });
        end_sign_in("console-eu");
        end_sign_in("personal-read");
        const [, status] = await call("GET", "/projects/acme/aws/binding");
        expect(status).toMatchObject({
            binding: { kind: "login", agents: { kind: "sso" } },
            sign_in: { state: "expired", detail: ENDED },
            agents_sign_in: { state: "expired" },
        });
        expect((await sign_in_lines("acme")).map((line) => [line.id, line.state, line.fix]))
            .toEqual([
                ["aws.sign-in", "missing",
                    { label: "Run: aws login --profile console-eu --region us-west-2" }],
                ["aws.agents-sign-in", "missing",
                    { label: "Run: aws sso login --profile personal-read" }],
            ]);
        for (const line of ["aws.sign-in", "aws.agents-sign-in"]) {
            const [, { job }] = await call<JobResponse>(
                "POST", `/projects/acme/check/${line}/fix`, {},
            );
            const done = await ended(job.id);
            expect(done).toMatchObject({ state: "ok", action: "fix" });
            if (line === "aws.sign-in") {
                expect(done.log[0]).toBe("us-west-2 is the region of the project's binding. " +
                    "`aws login` needs a region and does not keep it.");
            }
        }
        expect(sign_ins()).toEqual([
            "login --profile console-eu --region us-west-2",
            "sso login --profile personal-read",
        ]);
        expect((await sign_in_lines("acme")).map((line) => line.state)).toEqual(["ok", "ok"]);
        expect((await call("GET", "/projects/acme/aws/binding"))[1]).toMatchObject({
            sign_in: { state: "live" }, agents_sign_in: { state: "live" },
        });
    });

    it("has a help sentence that guesses nothing, and no fix, for a profile of kind `other`",
        async () => {
            await serve();
            await bind("acme", "work", "eu-west-1");
            end_sign_in("work");
            const [line] = await sign_in_lines("acme");
            expect(line?.fix).toBeUndefined();
            expect(line?.help).toBe(SIGN_IN_HELP);
            expect(SIGN_IN_HELP).not.toMatch(/credential_process|keys/);
        });
});

describe("the project's row", () => {
    it("has who the profile is, the root user or an IAM user", async () => {
        await serve();
        await bind("acme", "console", "us-east-1");
        await bind("atlas", "console-eu", "eu-west-1");
        const [, { projects }] = await call<ProjectsResponse>("GET", "/projects");
        const slice = (name: string) =>
            projects.find((project) => project.name === name)?.plugins?.["aws"];
        expect(slice("acme")).toEqual({
            profile: "console", account: PERSONAL_ACCOUNT, arn: ROOT, region: "us-east-1",
        });
        expect(slice("atlas")).toEqual({
            profile: "console-eu", account: PERSONAL_ACCOUNT, arn: USER, region: "eu-west-1",
        });
    });
});

describe("agents that started before the binding", () => {
    it("are counted for the section while they run, also after their profile changed, "
        + "and not an agent started after", async () => {
        await serve();
        await bind("atlas", "personal", "us-east-1");
        await bed.start_lead("After", "atlas");
        await bed.start_lead("Before", "acme");
        // The base records a start to the second, and `ps` may print it a second
        // early: the bind is more than the plugin's slack of two seconds later.
        await new Promise((resolve) => setTimeout(resolve, 3_200));
        await bind("acme", "personal", "us-east-1");
        expect((await call("GET", "/projects/acme/aws/binding"))[1])
            .toMatchObject({ agents_before: 1 });
        expect((await call("GET", "/projects/atlas/aws/binding"))[1])
            .not.toHaveProperty("agents_before");
        // The agent of atlas has the project's profile. A read-only one for agents,
        // added now, is not what it has: it is counted from then on.
        const read = { profile: "personal-read", account: PERSONAL_ACCOUNT };
        expect((await call("POST", "/projects/atlas/aws/agents-profile", read))[1])
            .toMatchObject({ agents_before: 1 });
    });
});

describe("the stand-in's `aws login`", () => {
    it("refuses `--remote`, and ends as the real one without a region", async () => {
        await serve();
        const run = (...args: string[]): string =>
            spawnSync(join(aws.bin, "aws"), args, { encoding: "utf8" }).stderr;
        expect(run("login", "--remote", "--profile", "console")).toContain("refuses");
        expect(run("login", "--profile", "console").trim())
            .toBe("aws: [ERROR]: [Errno 22] Invalid argument");
        // Those two were the test's own calls of the stand-in, not the plugin's.
        rmSync(join(stand_in_dir, "calls.jsonl"));
    });
});

// Goal: the plugin on a real daemon, with a stand-in `aws` and the daemon's fake pi. A
// project is bound to a profile only after the account was shown and confirmed; the
// account is checked again wherever the profile is used; and the agents of a session have
// exactly the AWS variables the binding gives them, read from the agent's own process.
// Method: the daemon's test kit (`plugin_bed`) and `test/stand-in.ts`, through HTTP and
// the files. No test calls AWS: the only `aws` on the plugin's PATH is the stand-in, which
// records every call, so the tests also assert which profile each call named.
import {
    existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    BashGuardResponse, IntegrationsResponse, JobResponse, PluginJson, ProjectCheckLine,
    ProjectCheckResponse, ProjectsResponse, SessionResponse,
} from "@spinner/protocol";
import { is_secret_name } from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import { CHANGE_REFUSAL, UNBOUND_REFUSAL } from "../protocol/aws.js";
import {
    PERSONAL_ACCOUNT, WORK_ACCOUNT, make_stand_in, two_accounts, type StandIn,
} from "../test/stand-in.js";
import { plugin } from "./index.js";

let bed: PluginBed;
let aws: StandIn;
let base: string;
/** Where the stand-in `aws` of one test lives: its script, its scenario, its call record. */
let stand_in_dir: string;

/** What the daemon's own environment holds in these tests, and must never hand on. */
const DAEMON_AWS = {
    AWS_ACCESS_KEY_ID: "AKIASTANDINSTANDIN00",
    AWS_SECRET_ACCESS_KEY: "stand-in-secret-key-not-a-real-one",
    AWS_PROFILE: "work",
};

async function serve(default_enabled = true): Promise<void> {
    aws = make_stand_in(stand_in_dir);
    bed = plugin_bed({
        plugins: [{ plugin, default_enabled }],
        // The plugin sees this PATH and no other: the stand-in first, then the system's.
        env: { PATH: `${aws.bin}:/usr/bin:/bin`, HOME: join(stand_in_dir, "home") },
        report_env: ["AWS_"],
    });
    base = await bed.serve();
    bed.create_project("acme");
    bed.create_project("atlas");
}

beforeEach(() => {
    stand_in_dir = mkdtempSync(join(tmpdir(), "spinner-aws-test-"));
    Object.assign(process.env, DAEMON_AWS);
});

afterEach(async () => {
    for (const name of Object.keys(DAEMON_AWS)) {
        delete process.env[name];
    }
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

/** Binds a project the way the section does: who is it, then the confirmed account. */
async function bind(project: string, profile: string, account: string): Promise<void> {
    const [, found] = await call("POST", `/projects/${project}/aws/identity`, { profile });
    expect(found).toMatchObject({ profile, account });
    const confirm = { profile, account, region: "us-east-1" };
    expect((await call("POST", `/projects/${project}/aws/binding`, confirm))[0]).toBe(200);
}

async function check_lines(project: string): Promise<ProjectCheckLine[]> {
    const [, body] = await call<ProjectCheckResponse>("GET", `/projects/${project}/check`);
    return body.lines.filter((line) => line.id.startsWith("aws."));
}

/** The `AWS_*` variables of the last agent the daemon started, from the fake pi itself. */
function last_agent_env(): Record<string, string> {
    return bed.agent_starts().at(-1)?.env ?? {};
}

describe("binding a project", () => {
    it("shows who a profile is before anything is stored, and stores what he confirmed",
        async () => {
            await serve();
            expect((await call("GET", "/projects/acme/aws/binding"))[1]).toEqual({
                cli: "aws-cli/2.31.0 Python/3.13.7 Darwin/25.0.0 stand-in", binding: null,
            });
            expect((await call("GET", "/projects/acme/aws/profiles"))[1]).toEqual({
                profiles: ["personal", "personal-read", "work", "work-read"], skipped: 0,
            });
            const who = await call("POST", "/projects/acme/aws/identity", { profile: "personal" });
            expect(who).toEqual([200, {
                profile: "personal", account: PERSONAL_ACCOUNT, kind: "sso", region: "us-east-1",
                arn: `arn:aws:sts::${PERSONAL_ACCOUNT}:assumed-role/admin/sam`,
            }]);
            // Asking is not binding.
            expect(existsSync(join(bed.home.root, "plugins", "aws", "state.json"))).toBe(false);
            const [status, bound] = await call("POST", "/projects/acme/aws/binding", {
                profile: "personal", account: PERSONAL_ACCOUNT, region: "us-west-2",
            });
            expect(status).toBe(200);
            expect(bound).toMatchObject({
                binding: { profile: "personal", account: PERSONAL_ACCOUNT, region: "us-west-2" },
                sign_in: { state: "live" },
            });
        });

    it("keeps the binding in the plugin's store with its version, and no secret", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        const file = join(bed.home.root, "plugins", "aws", "state.json");
        // SAFETY: the base wrote the plugin's document as JSON.
        const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, PluginJson>;
        expect(stored).toMatchObject({
            version: 2,
            bindings: { acme: {
                profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1", kind: "sso",
                arn: `arn:aws:sts::${PERSONAL_ACCOUNT}:assumed-role/admin/sam`,
            } },
        });
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(readFileSync(file, "utf8")).not.toContain(DAEMON_AWS.AWS_SECRET_ACCESS_KEY);
        // The project's own file holds none of it; the row and the page do.
        const spec = join(bed.home.root, "projects", "acme", "spinner.yaml");
        expect(readFileSync(spec, "utf8")).not.toContain("personal");
        const [, { projects }] = await call<ProjectsResponse>("GET", "/projects");
        expect(projects.find((project) => project.name === "acme")?.plugins).toEqual({
            aws: {
                profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1",
                arn: `arn:aws:sts::${PERSONAL_ACCOUNT}:assumed-role/admin/sam`,
            },
        });
        expect(projects.find((project) => project.name === "atlas")?.plugins).toBeUndefined();
    });

    it("refuses a confirm whose account is not the one the profile has now", async () => {
        await serve();
        const refused = await call("POST", "/projects/acme/aws/binding", {
            profile: "personal", account: WORK_ACCOUNT, region: "us-east-1",
        });
        expect(refused).toEqual([409, {
            error: `The profile personal is in account ${PERSONAL_ACCOUNT}, not in ` +
                `${WORK_ACCOUNT}, which you confirmed. Nothing was changed. Choose the ` +
                "profile again.",
        }]);
        expect((await call("GET", "/projects/acme/aws/binding"))[1])
            .toMatchObject({ binding: null });
    });

    it("answers a profile whose sign-in ended as that, and one AWS refuses as a sentence",
        async () => {
        await serve();
        aws.change("personal", { ...two_accounts()["personal"], state: "expired" });
        aws.change("work", { ...two_accounts()["work"], state: "denied" });
        const ended = await call("POST", "/projects/acme/aws/identity", { profile: "personal" });
        expect(ended).toEqual([200, {
            profile: "personal", kind: "sso", ended: "Error when retrieving token from sso: " +
                "Token has expired and refresh failed",
        }]);
        // A confirm of a profile whose sign-in ended stores nothing.
        const confirm = { profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1" };
        expect(await call("POST", "/projects/acme/aws/binding", confirm)).toEqual([409, {
            error: "The sign-in of personal has ended. Nothing was changed. Choose the " +
                "profile again.",
        }]);
        const denied = await call("POST", "/projects/acme/aws/identity", { profile: "work" });
        expect(denied[1]).toMatchObject({ error: expect.stringContaining("AccessDenied") });
        const gone = await call("POST", "/projects/acme/aws/identity", { profile: "nobody" });
        expect(gone).toEqual([404, { error: "This Mac has no AWS profile nobody." }]);
        const option = await call("POST", "/projects/acme/aws/identity", { profile: "--debug" });
        expect(option[0]).toBe(400);
    });

    it("changes to another profile, and unbinds", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        await bind("acme", "work", WORK_ACCOUNT);
        expect((await call("GET", "/projects/acme/aws/binding"))[1]).toMatchObject({
            binding: { profile: "work", account: WORK_ACCOUNT }, sign_in: { state: "live" },
        });
        expect(await call("DELETE", "/projects/acme/aws/binding")).toMatchObject([
            200, { binding: null },
        ]);
        expect((await check_lines("acme")).map((line) => [line.id, line.state, line.detail]))
            .toEqual([["aws.binding", "ok", "not bound"]]);
    });

    it("answers 404 for every route while the plugin is off", async () => {
        await serve(false);
        expect((await call("GET", "/projects/acme/aws/binding"))[0]).toBe(404);
        expect(await check_lines("acme")).toEqual([]);
    });
});

describe("the agents' profile", () => {
    it("must be in the project's account: another one is refused with both ids", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        const other = await call("POST", "/projects/acme/aws/agents-profile", {
            profile: "work-read", account: WORK_ACCOUNT,
        });
        expect(other).toEqual([409, {
            error: `The profile work-read is in account ${WORK_ACCOUNT}. This project is bound ` +
                `to account ${PERSONAL_ACCOUNT}. The agents' profile must be in the same account.`,
        }]);
        const same = await call("POST", "/projects/acme/aws/agents-profile", {
            profile: "personal-read", account: PERSONAL_ACCOUNT,
        });
        expect(same).toMatchObject([200, {
            binding: { profile: "personal", agents: { profile: "personal-read" } },
            agents_sign_in: { state: "live" },
        }]);
        const removed = await call("DELETE", "/projects/acme/aws/agents-profile");
        expect(removed[1]).toMatchObject({ binding: { profile: "personal" } });
        expect(removed[1]).not.toMatchObject({ binding: { agents: expect.anything() } });
    });
});

describe("the account check", () => {
    it("refuses a profile that is now in another account, with both ids", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        aws.change("personal", { ...two_accounts()["personal"], account: WORK_ACCOUNT });
        const sentence = `The profile personal is now in account ${WORK_ACCOUNT}. This ` +
            `project was bound to ${PERSONAL_ACCOUNT}.`;
        expect((await call("GET", "/projects/acme/aws/binding"))[1]).toMatchObject({
            sign_in: { state: "mismatch", found: WORK_ACCOUNT, detail: sentence },
        });
        const lines = await check_lines("acme");
        expect(lines.find((line) => line.id === "aws.account"))
            .toMatchObject({ state: "missing", detail: sentence });
        // An agent that starts now gets no AWS: the account is not the confirmed one.
        const dir = await bed.start_lead("After the change", "acme");
        expect(last_agent_env()).toMatchObject({ AWS_EC2_METADATA_DISABLED: "true" });
        expect(last_agent_env()["AWS_PROFILE"]).toBeUndefined();
        const [, verdict] = await call<BashGuardResponse>(
            "POST", `/sessions/${dir}/bash-guard`, { command: "aws s3 ls" },
        );
        expect(verdict.refuse).toContain(sentence);
    });
});

describe("the check of the machine", () => {
    it("has four lines for a bound project, and three more with an agents' profile",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            expect((await check_lines("acme")).map((line) => [line.id, line.state])).toEqual([
                ["aws.cli", "ok"], ["aws.profile", "ok"], ["aws.sign-in", "ok"],
                ["aws.account", "ok"],
            ]);
            await call("POST", "/projects/acme/aws/agents-profile", {
                profile: "personal-read", account: PERSONAL_ACCOUNT,
            });
            expect((await check_lines("acme")).map((line) => line.id).slice(4)).toEqual([
                "aws.agents-profile", "aws.agents-sign-in", "aws.agents-account",
            ]);
        });

    it("offers `aws sso login` as the fix of an ended sign-in, and runs it as a job",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            aws.change("personal", { ...two_accounts()["personal"], state: "expired" });
            const ended = (await check_lines("acme")).find((line) => line.id === "aws.sign-in");
            expect(ended).toMatchObject({
                state: "missing", fix: { label: "Run: aws sso login --profile personal" },
            });
            const [, { job }] = await call<JobResponse>(
                "POST", "/projects/acme/check/aws.sign-in/fix", {},
            );
            await expect.poll(async () =>
                (await call<JobResponse>("GET", `/jobs/${job.id}`))[1].job.state,
            ).toBe("ok");
            expect(aws.calls().map((entry) => entry.args.join(" ")))
                .toContain("sso login --profile personal");
            expect((await check_lines("acme")).find((line) => line.id === "aws.sign-in")?.state)
                .toBe("ok");
        });

    it("has a help sentence and no fix for a profile that is not an Identity Center one",
        async () => {
            await serve();
            await bind("acme", "work", WORK_ACCOUNT);
            aws.change("work", { ...two_accounts()["work"], state: "expired" });
            const ended = (await check_lines("acme")).find((line) => line.id === "aws.sign-in");
            expect(ended?.state).toBe("missing");
            expect(ended?.fix).toBeUndefined();
            expect(ended?.help).toContain("Renew its credentials the way you made them");
            aws.change("work", { ...two_accounts()["work"], state: "denied" });
            expect((await check_lines("acme")).find((line) => line.id === "aws.sign-in")?.state)
                .toBe("unknown");
        });
});

describe("what an agent gets", () => {
    it("bound: the project's profile and region, and none of the daemon's AWS variables",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            await bed.start_lead("Bound", "acme");
            expect(last_agent_env()).toEqual({
                AWS_PROFILE: "personal", AWS_REGION: "us-east-1", AWS_DEFAULT_REGION: "us-east-1",
            });
        });

    it("a project whose `aws:` block has a problem: the same variables as before, and its "
        + "check says so", async () => {
        await serve();
        const file = bed.create_project("acme");
        writeFileSync(file, `${readFileSync(file, "utf8")}aws:\n  profile: personal\n`);
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        await bed.start_lead("Bound, bad block", "acme");
        expect(last_agent_env()).toEqual({
            AWS_PROFILE: "personal", AWS_REGION: "us-east-1", AWS_DEFAULT_REGION: "us-east-1",
        });
        expect((await check_lines("acme"))[0]).toMatchObject({
            id: "aws.block", state: "missing", name: "A valid `aws` block in the project file",
            detail: "line 6: `aws.profile` is not a key of the block (known: region, prefix, " +
                "environments, template, tags, resources, data)",
        });
    });

    it("bound with an agents' profile: that profile", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        await call("POST", "/projects/acme/aws/agents-profile", {
            profile: "personal-read", account: PERSONAL_ACCOUNT,
        });
        await bed.start_lead("Read only", "acme");
        expect(last_agent_env()).toEqual({
            AWS_PROFILE: "personal-read", AWS_REGION: "us-east-1",
            AWS_DEFAULT_REGION: "us-east-1",
        });
    });

    it("not bound, and a session with no project: an empty config and no profile",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            const empty = join(bed.home.root, "plugins", "aws", "empty-config");
            const expected = {
                AWS_CONFIG_FILE: empty, AWS_SHARED_CREDENTIALS_FILE: empty,
                AWS_EC2_METADATA_DISABLED: "true",
            };
            await bed.start_lead("Another project", "atlas");
            expect(last_agent_env()).toEqual(expected);
            await bed.start_lead("No project");
            expect(last_agent_env()).toEqual(expected);
            expect(statSync(empty).size).toBe(0);
        });

    it("plugin off: the agent's environment is the daemon's, untouched", async () => {
        await serve(false);
        await bed.start_lead("Off", "acme");
        expect(last_agent_env()).toEqual(DAEMON_AWS);
    });

    it("two projects, two profiles: each agent has its own, and no call crossed over",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            const before_atlas = aws.calls().length;
            await bind("atlas", "work", WORK_ACCOUNT);
            await call("GET", "/projects/atlas/aws/binding");
            await check_lines("atlas");
            await bed.start_lead("Work", "atlas");
            expect(last_agent_env()["AWS_PROFILE"]).toBe("work");
            await bed.start_lead("Personal", "acme");
            expect(last_agent_env()["AWS_PROFILE"]).toBe("personal");
            // Everything the plugin ran for atlas named `work`, and never `personal`.
            const for_atlas = aws.calls().slice(before_atlas).map((entry) => entry.args);
            expect(for_atlas.length).toBeGreaterThan(4);
            expect(for_atlas.filter((args) => args.includes("personal"))).toEqual([]);
            // No call ran without `--profile` but the two that need no credentials, and
            // none of the daemon's `AWS_*` variables reached the command.
            for (const entry of aws.calls()) {
                const plain = entry.args.join(" ");
                const named = entry.args.includes("--profile");
                expect(named || plain === "--version" || plain === "configure list-profiles")
                    .toBe(true);
                expect(entry.aws_env).toEqual({});
            }
        });
});

describe("what an agent is told, and what its shell may run", () => {
    it("adds four prompt lines for a bound project's session, and none for another",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            const seam = async (dir: string) => {
                const [, body] = await call<SessionResponse>("GET", `/sessions/${dir}`);
                return body.session.agent_seam;
            };
            const bound = await seam(await bed.start_lead("Bound", "acme"));
            expect(bound?.prompt_lines).toEqual([
                `AWS: profile personal (account ${PERSONAL_ACCOUNT}) and region us-east-1 are ` +
                    "set for you. Pass no --profile.",
                "AWS is read-only for you: describe, list, get. Spinner refuses every other " +
                    "aws command.",
                "Never print or read a secret's value (Secrets Manager, SSM --with-decryption, " +
                    "keys).",
                CHANGE_REFUSAL,
                expect.stringMatching(new RegExp(
                    "^How to write the `aws:` block and the infrastructure file: read " +
                        "/.+/plugins/aws/README\\.md and examples/postgres\\.yaml beside it\\.$",
                )),
            ]);
            // The fifth line names a file that exists: an agent told to "set up the
            // database" reads there what the block and the template must hold.
            const guide = /read (\/.+README\.md) and/.exec(bound?.prompt_lines[4] ?? "")?.[1];
            expect(existsSync(guide ?? "")).toBe(true);
            expect(existsSync(join(dirname(guide ?? ""), "examples", "postgres.yaml"))).toBe(true);
            // Step 1 had 397 characters and step 2 had 403 in four lines.
            expect(bound?.prompt_lines.slice(0, 4).join("\n").length).toBe(403);
            expect(CHANGE_REFUSAL).toBe("A change to AWS is an edit of the project's " +
                "infrastructure file, then the `aws_plan` tool. Nothing applies without the " +
                "operator.");
            const other = await seam(await bed.start_lead("Unbound", "atlas"));
            expect(other?.prompt_lines).toEqual([]);
            expect(other?.bash_triggers.map((entry) => entry.plugin)).toEqual(["aws"]);
        });

    it("judges a command by the session's project", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        const verdict = async (dir: string, command: string): Promise<string | undefined> => {
            const route = `/sessions/${dir}/bash-guard`;
            return (await call<BashGuardResponse>("POST", route, { command }))[1].refuse;
        };
        const bound = await bed.start_lead("Bound", "acme");
        expect(await verdict(bound, "aws ec2 describe-instances")).toBeUndefined();
        expect(await verdict(bound, "aws ec2 terminate-instances --instance-ids i-1"))
            .toBe(CHANGE_REFUSAL);
        expect(await verdict(bound, "aws s3 ls --profile work")).toContain("--profile work");
        const unbound = await bed.start_lead("Unbound", "atlas");
        expect(await verdict(unbound, "aws ec2 describe-instances")).toBe(UNBOUND_REFUSAL);
        expect(await verdict(unbound, "ls -la")).toBeUndefined();
    });
});

describe("the row in Settings", () => {
    it("says whether the CLI was found and how many projects are bound", async () => {
        await serve();
        await bind("acme", "personal", PERSONAL_ACCOUNT);
        const [, body] = await call<IntegrationsResponse>("GET", "/integrations");
        const [row] = body.integrations;
        expect(row).toMatchObject({
            id: "aws", name: "AWS", enabled: true, state: "on",
            detail: "AWS CLI found (aws-cli/2.31.0 Python/3.13.7 Darwin/25.0.0 stand-in). " +
                "1 project is bound.",
        });
    });
});

describe("a store of another shape", () => {
    it("loads one without a version, and leaves out an entry that is not a binding",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            const file = join(bed.home.root, "plugins", "aws", "state.json");
            // SAFETY: the base wrote the plugin's document as JSON.
            const stored = JSON.parse(readFileSync(file, "utf8")) as {
                bindings: Record<string, PluginJson>;
            };
            await bed.restart();
            writeFileSync(file, JSON.stringify({
                bindings: { ...stored.bindings, atlas: { profile: "work" } },
            }));
            base = await bed.serve();
            expect((await call("GET", "/projects/acme/aws/binding"))[1])
                .toMatchObject({ binding: { profile: "personal" } });
            expect((await call("GET", "/projects/atlas/aws/binding"))[1])
                .toMatchObject({ binding: null });
        });

    it("does not write over a store of a later version", async () => {
        await serve();
        await bed.restart();
        const dir = join(bed.home.root, "plugins", "aws");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 3, bindings: {} }));
        base = await bed.serve();
        const refused = await call("POST", "/projects/acme/aws/binding", {
            profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1",
        });
        expect(refused[0]).toBe(409);
        expect(refused[1]).toMatchObject({ error: expect.stringContaining("later Spinner") });
        expect(readFileSync(join(dir, "state.json"), "utf8")).toContain('"version":3');
    });

    it("loads the store step 1 wrote (version 1), and writes version 2 at the next write",
        async () => {
            await serve();
            await bind("acme", "personal", PERSONAL_ACCOUNT);
            const file = join(bed.home.root, "plugins", "aws", "state.json");
            // SAFETY: the base wrote the plugin's document as JSON.
            const stored = JSON.parse(readFileSync(file, "utf8")) as {
                bindings: Record<string, PluginJson>;
            };
            await bed.restart();
            // The whole of a version 1 document: the bindings and nothing else.
            writeFileSync(file, JSON.stringify({ version: 1, bindings: stored.bindings }));
            base = await bed.serve();
            expect((await call("GET", "/projects/acme/aws/binding"))[1])
                .toMatchObject({ binding: { profile: "personal", account: PERSONAL_ACCOUNT } });
            expect(readFileSync(file, "utf8")).toContain('"version":1');
            await bind("atlas", "work", WORK_ACCOUNT);
            // SAFETY: as above.
            const after = JSON.parse(readFileSync(file, "utf8")) as Record<string, PluginJson>;
            expect(after).toMatchObject({
                version: 2, plans: [], reads: {}, next_plan: 1,
                bindings: { acme: { profile: "personal" }, atlas: { profile: "work" } },
            });
        });
});

describe("a start whose variables could not be set", () => {
    it("does not start the agent, and says so in the job and on the plugin's row", async () => {
        await serve();
        // The plugin's directory cannot be made: a file stands where it would be.
        mkdirSync(join(bed.home.root, "plugins"), { recursive: true });
        writeFileSync(join(bed.home.root, "plugins", "aws"), "");
        const started = await fetch(`${base}/sessions`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "Blocked", text: "go", project: "acme" }),
        });
        // SAFETY: `POST /sessions` answers the job that makes the session.
        const { job } = (await started.json()) as JobResponse;
        const error = async (): Promise<string> =>
            (await call<JobResponse>("GET", `/jobs/${job.id}`))[1].job.error ?? "";
        await expect.poll(error)
            .toMatch(/^The AWS plugin could not set the variables of lead \(.*\), so the /);
        expect(await error()).toMatch(/so the agent was not started\.$/);
        expect(bed.agent_starts()).toEqual([]);
        const [, body] = await call<IntegrationsResponse>("GET", "/integrations");
        expect(body.integrations[0]?.agents?.problem).toContain("the agent was not started");
    });

    it("names its secret variables as secrets to the base, by the base's own rule", () => {
        expect(is_secret_name("AWS_SECRET_ACCESS_KEY")).toBe(true);
        expect(is_secret_name("AWS_SESSION_TOKEN")).toBe(true);
        // The key's id is not a secret: it names the key and appears in AWS's own logs.
        expect(is_secret_name("AWS_ACCESS_KEY_ID")).toBe(false);
    });
});

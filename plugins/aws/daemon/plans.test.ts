// Goal: plan and apply on a real daemon, with a stand-in `aws` and the daemon's fake pi. A
// plan reads the infrastructure file from where the rules say, refuses what the rules
// refuse before AWS is asked, and waits for the operator; the apply runs after `approved`
// and after nothing else. Method: the daemon's test kit and `test/stand-in.ts`, through
// HTTP and the files. No test calls AWS: the only `aws` on the plugin's PATH is the
// stand-in, which records every call, so each scenario also asserts what was run and when.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    ApprovalResponse, ApprovalView, ApprovalsResponse, JobResponse, PluginJson,
    PluginToolResponse, ProjectsResponse, SessionResponse,
} from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import {
    environments_of, type AwsEnvironmentView, type AwsPlan,
} from "../protocol/plans.js";
import { BLOCK, TEMPLATE, TEMPLATE_PATH, make_arena, type Arena } from "../test/arena.js";
import {
    PERSONAL_ACCOUNT, WORK_ACCOUNT, make_stand_in, two_accounts, type StandIn,
} from "../test/stand-in.js";
import { plugin } from "./index.js";

let bed: PluginBed;
let aws: StandIn;
let arena: Arena;
let base: string;
let stand_in_dir: string;

async function serve(block: string = BLOCK, env: Record<string, string> = {}): Promise<void> {
    aws = make_stand_in(stand_in_dir);
    bed = plugin_bed({
        plugins: [{ plugin, default_enabled: true }],
        env: {
            PATH: `${aws.bin}:/usr/bin:/bin`, HOME: join(stand_in_dir, "home"),
            SPINNER_AWS_POLL_MS: "10", ...env,
        },
    });
    arena = make_arena(bed.root, bed.home.root, block);
    base = await bed.serve();
    const confirm = { profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1" };
    expect((await call("POST", "/projects/arena/aws/binding", confirm))[0]).toBe(200);
}

beforeEach(() => {
    stand_in_dir = mkdtempSync(join(tmpdir(), "spinner-aws-plan-"));
});

afterEach(async () => {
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

async function job_of(id: string): Promise<JobResponse["job"]> {
    return (await call<JobResponse>("GET", `/jobs/${id}`))[1].job;
}

async function ended(id: string): Promise<JobResponse["job"]> {
    await expect.poll(async () => (await job_of(id)).state, { timeout: 15_000 })
        .not.toBe("running");
    return job_of(id);
}

/** Asks for a plan as the page does and waits for the plan job to end. */
async function plan(environment: string): Promise<JobResponse["job"]> {
    const [status, started] = await call<{ job: string; error?: string }>(
        "POST", "/projects/arena/aws/plan", { environment },
    );
    expect([status, started.error]).toEqual([200, undefined]);
    return ended(started.job);
}

async function environment(name: string): Promise<AwsEnvironmentView> {
    const [, body] = await call("GET", "/projects/arena/aws/environments");
    const found = environments_of(body)?.environments.find((entry) => entry.name === name);
    if (found === undefined) {
        throw new Error(`no environment ${name}`);
    }
    return found;
}

async function approvals(): Promise<ApprovalView[]> {
    return (await call<ApprovalsResponse>("GET", "/approvals"))[1].approvals;
}

async function waiting(): Promise<ApprovalView> {
    const [found, ...more] = (await approvals()).filter((approval) => approval.state === "waiting");
    if (found === undefined || more.length > 0) {
        throw new Error(`${more.length + (found === undefined ? 0 : 1)} approvals wait, not one`);
    }
    return found;
}

async function answer(id: string, verb: "approve" | "refuse", phrase?: string): Promise<number> {
    const body = phrase === undefined ? {} : { phrase };
    return (await call<ApprovalResponse>("POST", `/approvals/${id}/${verb}`, body))[0];
}

/** Waits for the environment's plan to end and answers it. */
async function settled(name: string): Promise<AwsPlan> {
    await expect.poll(async () => (await environment(name)).active, { timeout: 15_000 })
        .toBeUndefined();
    const { last_apply, last_plan } = await environment(name);
    const plan_ = last_plan ?? last_apply;
    if (plan_ === undefined) {
        throw new Error(`no plan of ${name} ended`);
    }
    return plan_;
}

/** The CloudFormation operations the stand-in was asked, in order. */
function operations(): string[] {
    return aws.calls().filter((entry) => entry.args[0] === "cloudformation")
        .map((entry) => entry.args[1] ?? "");
}

function count(operation: string): number {
    return operations().filter((name) => name === operation).length;
}

/** Every call that names a service of AWS passed the project's profile and region. */
function expect_explicit_target(): void {
    const reaching = aws.calls().filter((entry) =>
        entry.args[0] === "cloudformation" || entry.args[0] === "sts");
    expect(reaching.length).toBeGreaterThan(0);
    for (const entry of reaching.slice(1)) {
        const at = (name: string): string | undefined => entry.args[entry.args.indexOf(name) + 1];
        expect([at("--profile"), at("--region")], entry.args.join(" "))
            .toEqual(["personal", "us-east-1"]);
        // No `AWS_*` variable of the daemon reached the command.
        expect(entry.aws_env).toEqual({});
    }
}

describe("a first create", () => {
    it("plans from the base branch, waits for the operator, and applies after his approval",
        async () => {
            await serve();
            aws.cloud({ outputs: { "arena-staging": {
                DbHost: "arena-staging.example.rds.amazonaws.com", DbPassword: "hunter2hunter2",
            } } });
            const job = await plan("staging");
            expect(job).toMatchObject({
                state: "ok", action: "plugin",
                plugin: { id: "aws", title: "Plan staging of arena", project: "arena" },
            });
            expect(job.log.filter((line) => line.startsWith("step")).map((line) =>
                line.replace(/\(.*\)/, "").trim())).toEqual([
                "step 1 of 6: checking the account of profile personal",
                "step 2 of 6: reading infra/arena.yaml from the base branch of server",
                "step 3 of 6: checking the template against the project's rules",
                "step 4 of 6: aws cloudformation validate-template",
                "step 5 of 6: aws cloudformation create-change-set  for arena-staging",
                "step 6 of 6: reading the changes",
            ]);
            // Before the approval: the plan's reads and its change set, and nothing else.
            expect(operations()).toEqual([
                "validate-template", "describe-stacks", "create-change-set",
                "describe-change-set",
            ]);
            const approval = await waiting();
            expect(approval).toMatchObject({
                plugin: "aws", project: "arena", key: "p-1", act: "Apply",
                title: "Apply plan p-1 to arena staging with profile personal, account " +
                    PERSONAL_ACCOUNT,
                items: [
                    { kind: "add", text: "DbGroup  AWS::EC2::SecurityGroup" },
                    { kind: "add", text: "Db  AWS::RDS::DBInstance" },
                    { kind: "add", text: "Assets  AWS::S3::Bucket" },
                ],
            });
            expect(approval.phrase).toBeUndefined();
            expect(approval.summary).toContain("3 adds, no change, no replacement, no removal.");
            expect(approval.commands[0]).toBe(
                "aws cloudformation execute-change-set --change-set-name " +
                `arn:aws:cloudformation:us-east-1:${PERSONAL_ACCOUNT}:changeSet/spinner-p-1/1 ` +
                "--profile personal --region us-east-1",
            );
            const active = (await environment("staging")).active;
            expect(active).toMatchObject({
                id: "p-1", state: "waiting", account: PERSONAL_ACCOUNT, repo: "server",
                path: TEMPLATE_PATH, source: "base", type: "CREATE", stack: "arena-staging",
                asked_by: { kind: "operator" },
            });
            expect(active?.commit).toMatch(/^[0-9a-f]{40}$/);
            expect(active?.hash).toMatch(/^[0-9a-f]{64}$/);
            expect(count("execute-change-set")).toBe(0);

            expect(await answer(approval.id, "approve")).toBe(200);
            const applied = await settled("staging");
            expect(applied).toMatchObject({
                state: "applied", stack_status: "CREATE_COMPLETE",
                outputs: [
                    { key: "DbHost", value: "arena-staging.example.rds.amazonaws.com",
                        hidden: false },
                    // A value whose key looks like a secret is never stored.
                    { key: "DbPassword", value: "", hidden: true },
                ],
            });
            expect(applied.events).toContain("Db CREATE_COMPLETE");
            expect(count("execute-change-set")).toBe(1);
            expect(operations().indexOf("execute-change-set"))
                .toBeGreaterThan(operations().lastIndexOf("create-change-set"));
            expect_explicit_target();
            const store = join(bed.home.root, "plugins", "aws", "state.json");
            const stored = readFileSync(store, "utf8");
            expect(stored).not.toContain("hunter2");
            expect(JSON.parse(stored)).toMatchObject({ version: 2 });
            expect((await environment("staging")).read)
                .toMatchObject({ state: "ok", status: "CREATE_COMPLETE" });
        });

    it("shows the apply's steps as the resources complete", async () => {
        await serve();
        await plan("staging");
        await answer((await waiting()).id, "approve");
        await settled("staging");
        const jobs = (await call<{ jobs: JobResponse["job"][] }>("GET", "/jobs"))[1].jobs;
        const apply = jobs.find((job) => job.plugin?.title === "Apply p-1 to arena staging");
        expect(apply?.state).toBe("ok");
        expect(apply?.log.filter((line) => line.startsWith("step"))).toEqual([
            "step 1 of 3: DbGroup CREATE_COMPLETE",
            "step 2 of 3: Db CREATE_COMPLETE",
            "step 3 of 3: Assets CREATE_COMPLETE",
        ]);
    });
});

describe("an update", () => {
    async function created(): Promise<void> {
        await plan("staging");
        await answer((await waiting()).id, "approve");
        expect((await settled("staging")).state).toBe("applied");
    }

    it("lists a change, and applies it as an update", async () => {
        await serve();
        await created();
        arena.commit(TEMPLATE.replace("db.t4g.micro", "db.t4g.small"));
        expect((await plan("staging")).state).toBe("ok");
        const approval = await waiting();
        expect(approval.items).toEqual([{ kind: "change", text: "Db  AWS::RDS::DBInstance" }]);
        expect(approval.summary).toContain("no add, 1 change, no replacement, no removal.");
        await answer(approval.id, "approve");
        expect(await settled("staging"))
            .toMatchObject({ state: "applied", type: "UPDATE", stack_status: "UPDATE_COMPLETE" });
        expect(count("execute-change-set")).toBe(2);
    });

    it.each(["True", "Conditional"] as const)(
        "refuses a plan that would replace the database (%s), names it, and leaves nothing "
            + "waiting",
        async (replacement) => {
            await serve();
            await created();
            aws.cloud({ replacement: { Db: replacement } });
            arena.commit(TEMPLATE.replace("MasterUsername: arena", "MasterUsername: admin"));
            const job = await plan("staging");
            expect(job.state).toBe("failed");
            expect(job.error).toBe(
                "This plan would replace Db (AWS::RDS::DBInstance). Spinner refuses a plan " +
                "that removes or replaces a data resource, in every environment: such a " +
                "change is made outside Spinner with the operator's own tools. The change " +
                "set was deleted.",
            );
            expect(await settled("staging")).toMatchObject({ state: "refused" });
            expect((await approvals()).filter((entry) => entry.state === "waiting")).toEqual([]);
            expect(operations().at(-1)).toBe("delete-change-set");
            expect(count("execute-change-set")).toBe(1);
        },
    );

    it("refuses a plan that would remove a bucket", async () => {
        await serve();
        await created();
        arena.commit(TEMPLATE.slice(0, TEMPLATE.indexOf("  Assets:")) +
            TEMPLATE.slice(TEMPLATE.indexOf("Outputs:")));
        const job = await plan("staging");
        expect(job.error).toContain("This plan would remove Assets (AWS::S3::Bucket).");
        expect(operations().at(-1)).toBe("delete-change-set");
    });

    it("says so when nothing changes, and deletes its change set", async () => {
        await serve();
        await created();
        const job = await plan("staging");
        expect(job.state).toBe("ok");
        expect(job.log.at(-1)).toBe("no changes; the change set was deleted");
        expect(await settled("staging"))
            .toMatchObject({ state: "no-changes", detail: "AWS found nothing to change." });
        expect((await approvals()).filter((entry) => entry.state === "waiting")).toEqual([]);
        expect(operations().at(-1)).toBe("delete-change-set");
    });
});

describe("a create that fails", () => {
    it("reports the failing resource's reason, and a later plan says what the operator "
        + "must do", async () => {
        await serve();
        aws.cloud({ fail: { Db: "DB subnet group does not exist" } });
        await plan("staging");
        await answer((await waiting()).id, "approve");
        const failed = await settled("staging");
        expect(failed).toMatchObject({
            state: "failed", stack_status: "ROLLBACK_COMPLETE",
            reasons: ["Db: DB subnet group does not exist"],
            detail: "The cloud stack arena-staging ended in ROLLBACK_COMPLETE. Db: DB subnet " +
                "group does not exist",
        });
        expect((await environment("staging")).read?.state).toBe("failed");
        const again = await plan("staging");
        expect(again.error).toContain("is in ROLLBACK_COMPLETE, and CloudFormation takes no " +
            "change of it in that state.");
        expect(count("execute-change-set")).toBe(1);
    });
});

describe("what is checked again at apply time", () => {
    it("does not execute when the sign-in ended between the plan and the approval",
        async () => {
            await serve();
            await plan("staging");
            aws.change("personal", { ...two_accounts()["personal"], state: "expired" });
            await answer((await waiting()).id, "approve");
            const failed = await settled("staging");
            expect(failed.state).toBe("failed");
            expect(failed.detail).toContain("The sign-in of personal has ended. Nothing was " +
                "run. Press `Sign in again` under AWS on the project's page, then ask again.");
            expect(failed.detail).toContain("The change set was not executed.");
            expect(count("execute-change-set")).toBe(0);
        });

    it("refuses a plan that meets an ended sign-in with the section's words, and starts no "
        + "sign-in itself", async () => {
        await serve();
        aws.change("personal", { ...two_accounts()["personal"], state: "expired" });
        const refused = await plan("staging");
        expect(refused).toMatchObject({
            state: "failed", error: "The sign-in of personal has ended. Nothing was run. " +
                "Press `Sign in again` under AWS on the project's page, then ask again.",
        });
        const ran = aws.calls().map((entry) => entry.args.slice(0, 2).join(" "));
        expect(ran.filter((line) => line.includes("login"))).toEqual([]);
        expect(ran).not.toContain("cloudformation create-change-set");
    });

    it("refuses with both ids when the profile answers another account", async () => {
        await serve();
        await plan("staging");
        aws.change("personal", { ...two_accounts()["personal"], account: WORK_ACCOUNT });
        await answer((await waiting()).id, "approve");
        const failed = await settled("staging");
        expect(failed.detail).toContain(`The profile personal is now in account ` +
            `${WORK_ACCOUNT}. This project was bound to ${PERSONAL_ACCOUNT}.`);
        expect(count("execute-change-set")).toBe(0);
        // Nothing was asked of the other account after the check.
        expect(operations().at(-1)).toBe("describe-change-set");
    });

    it("does not execute when the change set is gone", async () => {
        await serve();
        await plan("staging");
        aws.drop_change_sets();
        await answer((await waiting()).id, "approve");
        const failed = await settled("staging");
        expect(failed.detail).toBe("The change set of plan p-1 is gone from AWS. Nothing was " +
            "executed. Plan again.");
        expect(count("execute-change-set")).toBe(0);
    });
});

describe("the approval", () => {
    it("deletes the change set when he refuses, and takes no second answer", async () => {
        await serve();
        await plan("staging");
        const { id } = await waiting();
        expect(await answer(id, "refuse")).toBe(200);
        expect(await settled("staging")).toMatchObject({
            state: "declined", detail: "The change set was deleted.",
        });
        expect(operations().at(-1)).toBe("delete-change-set");
        expect(await answer(id, "approve")).toBe(409);
        expect(count("execute-change-set")).toBe(0);
    });

    it("asks for the environment's name typed for a protected environment", async () => {
        await serve();
        await plan("prod");
        const approval = await waiting();
        expect(approval.phrase).toBe("prod");
        expect(await answer(approval.id, "approve")).toBe(400);
        expect(await answer(approval.id, "approve", "staging")).toBe(400);
        expect(count("execute-change-set")).toBe(0);
        expect(await answer(approval.id, "approve", "prod")).toBe(200);
        expect((await settled("prod")).state).toBe("applied");
    });

    it("is there after a daemon restart, and its apply follows the approval", async () => {
        await serve();
        await plan("staging");
        const { id } = await waiting();
        await bed.restart();
        base = await bed.serve();
        expect((await waiting()).id).toBe(id);
        expect((await environment("staging")).active?.state).toBe("waiting");
        await answer(id, "approve");
        expect((await settled("staging")).state).toBe("applied");
        expect(count("execute-change-set")).toBe(1);
    });

    it("ends the plan and deletes the change set when it expired while the daemon was "
        + "down", async () => {
        await serve();
        await plan("staging");
        await bed.restart();
        const file = join(bed.home.root, "approvals.json");
        // SAFETY: the base wrote the file: a document with a list of approvals.
        const document = JSON.parse(readFileSync(file, "utf8")) as {
            approvals: { expires: string }[];
        };
        for (const approval of document.approvals) {
            approval.expires = "2026-01-01T00:00:00.000Z";
        }
        writeFileSync(file, JSON.stringify(document));
        base = await bed.serve();
        expect(await settled("staging")).toMatchObject({
            state: "expired",
            detail: "The change set was deleted.",
        });
        expect((await approvals())[0]).toMatchObject({ state: "expired", answered_by: "timer" });
        expect(count("execute-change-set")).toBe(0);
    });

    it("holds the environment while a plan is applied: a second plan is refused", async () => {
        await serve();
        await plan("staging");
        // The cloud stack does not move, so the apply stays an apply.
        aws.cloud({ events_per_look: 0 });
        await answer((await waiting()).id, "approve");
        await expect.poll(async () => (await environment("staging")).active?.state)
            .toBe("applying");
        expect(await call("POST", "/projects/arena/aws/plan", { environment: "staging" }))
            .toEqual([409, { error: "Plan p-1 for arena staging is applying now. Wait for " +
                "it to end; then ask again." }]);
        // Another environment is not held.
        expect((await plan("prod")).state).toBe("ok");
    });
});

describe("a new plan for an environment whose plan waits", () => {
    it("replaces it: the old approval is withdrawn, its change set deleted, and one "
        + "change set is left", async () => {
        await serve();
        await plan("staging");
        const old = await waiting();
        arena.commit(TEMPLATE.replace("micro", "small"));
        const job = await plan("staging");
        expect(job.state).toBe("ok");
        expect(job.log).toContain(`plan p-1 waited: its approval ${old.id} was withdrawn`);
        expect(job.log).toContain("replaced plan p-1: its change set was deleted");
        // The old change set went before the new one was made, and after the withdrawal.
        expect(operations().slice(4)).toEqual([
            "validate-template", "describe-stacks", "delete-change-set", "create-change-set",
            "describe-change-set",
        ]);
        expect(aws.change_sets()).toEqual(["spinner-p-2"]);
        const all = await approvals();
        expect(all.find((entry) => entry.id === old.id)).toMatchObject({
            state: "withdrawn", answered_by: "plugin", reason: "replaced by plan p-2",
        });
        expect((await waiting()).key).toBe("p-2");
        expect((await environment("staging")).active)
            .toMatchObject({ id: "p-2", state: "waiting", replaces: "p-1" });
        const store = join(bed.home.root, "plugins", "aws", "state.json");
        // SAFETY: the plugin's document, with its plans.
        const stored = JSON.parse(readFileSync(store, "utf8")) as { plans: AwsPlan[] };
        expect(stored.plans[0]).toMatchObject({
            id: "p-1", state: "replaced", replaced_by: "p-2",
            detail: "The change set was deleted.",
        });

        // The old approval takes no answer, now and after a restart; nothing ran for it.
        const refused = await call<{ error: string }>("POST", `/approvals/${old.id}/approve`, {});
        expect(refused[0]).toBe(409);
        expect(refused[1].error).toMatch(new RegExp(`^Approval ${old.id} was withdrawn by AWS ` +
            "at \\S+ \\(replaced by plan p-2\\), so it takes no answer and nothing ran\\.$"));
        await bed.restart();
        base = await bed.serve();
        expect(await answer(old.id, "approve")).toBe(409);
        expect(await answer(old.id, "refuse")).toBe(409);
        expect(count("execute-change-set")).toBe(0);
        // The new one applies as any plan does.
        expect(await answer((await waiting()).id, "approve")).toBe(200);
        expect((await settled("staging")).id).toBe("p-2");
        expect(count("execute-change-set")).toBe(1);
        expect(aws.calls().filter((entry) => entry.args[1] === "execute-change-set")
            .map((entry) => entry.args.join(" "))).toEqual([
            expect.stringContaining("changeSet/spinner-p-2/"),
        ]);
    });

    it("leaves the old plan waiting when a rule refuses the new one: nothing of the old "
        + "one was touched", async () => {
        await serve();
        await plan("staging");
        const old = await waiting();
        arena.commit(TEMPLATE.replace("StorageEncrypted: true", "StorageEncrypted: false"));
        const job = await plan("staging");
        expect(job.error).toContain("is a database without `StorageEncrypted: true`.");
        expect((await waiting()).id).toBe(old.id);
        expect((await environment("staging")).active)
            .toMatchObject({ id: "p-1", state: "waiting" });
        expect(aws.change_sets()).toEqual(["spinner-p-1"]);
        expect(count("delete-change-set")).toBe(0);
        // His approval still applies the plan he read.
        expect(await answer(old.id, "approve")).toBe(200);
        await expect.poll(() => count("execute-change-set"), { timeout: 15_000 }).toBe(1);
    });

    it("has replaced the old plan when AWS refuses the new change set: no approval is "
        + "left whose change set is gone, and no change set at all", async () => {
        await serve();
        await plan("staging");
        const old = await waiting();
        aws.cloud({ refuse_change_set: "Parameters: [Size] must have values" });
        const job = await plan("staging");
        expect(job.error).toBe("AWS made no change set: An error occurred (ValidationError) " +
            "when calling the CreateChangeSet operation: Parameters: [Size] must have values");
        expect((await approvals()).filter((entry) => entry.state === "waiting")).toEqual([]);
        expect((await approvals()).find((entry) => entry.id === old.id)?.state)
            .toBe("withdrawn");
        expect(aws.change_sets()).toEqual([]);
        expect(await settled("staging")).toMatchObject({ id: "p-2", state: "refused" });
        expect(await answer(old.id, "approve")).toBe(409);
        expect(count("execute-change-set")).toBe(0);
    });

    it("makes no second change set when AWS does not delete the old one", async () => {
        await serve();
        await plan("staging");
        const old = await waiting();
        aws.cloud({ refuse_delete: "Rate exceeded" });
        const job = await plan("staging");
        expect(job.error).toContain("The change set of plan p-1 was not deleted (");
        expect(job.error).toContain("so no second one was made for staging. Plan again.");
        expect(aws.change_sets()).toEqual(["spinner-p-1"]);
        expect(count("create-change-set")).toBe(1);
        // The change set that stayed has no approval: nobody can apply it from here.
        expect(await answer(old.id, "approve")).toBe(409);
        expect((await approvals()).filter((entry) => entry.state === "waiting")).toEqual([]);
        expect(count("execute-change-set")).toBe(0);
    });

    it("does not replace a plan he approved first: his answer stands", async () => {
        await serve();
        await plan("staging");
        const old = await waiting();
        // He approves while the second plan is still at its account check.
        aws.cloud({ events_per_look: 0 });
        const [, started] = await call<{ job: string }>(
            "POST", "/projects/arena/aws/plan", { environment: "staging" },
        );
        expect(await answer(old.id, "approve")).toBe(200);
        const job = await ended(started.job);
        expect(job.state).toBe("failed");
        expect((await approvals()).find((entry) => entry.id === old.id)?.state).toBe("approved");
        await expect.poll(() => count("execute-change-set"), { timeout: 15_000 }).toBe(1);
        expect(aws.change_sets().filter((name) => name === "spinner-p-2")).toEqual([]);
    });
});

describe("an apply and a daemon restart", () => {
    it("goes on in AWS, and the record is finished after the restart, without a second "
        + "execute", async () => {
        await serve();
        await plan("staging");
        // The cloud stack does not move while the daemon that started the apply lives.
        aws.cloud({ events_per_look: 0 });
        await answer((await waiting()).id, "approve");
        await expect.poll(async () => (await environment("staging")).active?.state)
            .toBe("applying");
        await bed.restart();
        aws.cloud({ outputs: { "arena-staging": { DbHost: "arena.example" } } });
        base = await bed.serve();
        const applied = await settled("staging");
        expect(applied).toMatchObject({
            state: "applied", stack_status: "CREATE_COMPLETE",
            outputs: [{ key: "DbHost", value: "arena.example", hidden: false }],
        });
        expect(count("execute-change-set")).toBe(1);
    });
});

describe("what a restart leaves, by the state the store holds", () => {
    /** Stops the daemon, rewrites the one plan of the store, and starts the daemon again. */
    async function restart_with(state: AwsPlan["state"]): Promise<void> {
        await bed.restart();
        const file = join(bed.home.root, "plugins", "aws", "state.json");
        // SAFETY: the base wrote the plugin's document as JSON, with its plans.
        const document = JSON.parse(readFileSync(file, "utf8")) as { plans: AwsPlan[] };
        for (const stored of document.plans) {
            stored.state = state;
        }
        writeFileSync(file, JSON.stringify(document));
        base = await bed.serve();
    }

    it("ends a plan that was being made, and deletes the change set it had", async () => {
        await serve();
        await plan("staging");
        await restart_with("planning");
        expect(await settled("staging")).toMatchObject({
            state: "failed",
            detail: "The daemon stopped while the plan was being made. Ask for it again.",
        });
        await expect.poll(() => operations().at(-1)).toBe("delete-change-set");
        expect(count("execute-change-set")).toBe(0);
    });

    /** Marks the one approval of the base's file as approved and handed over. */
    function approve_in_file(): void {
        const file = join(bed.home.root, "approvals.json");
        // SAFETY: the base wrote the file: a document with a list of approvals.
        const document = JSON.parse(readFileSync(file, "utf8")) as {
            approvals: { state: string; answered: string; delivered: boolean }[];
        };
        for (const approval of document.approvals) {
            Object.assign(approval, {
                state: "approved", answered: "2026-12-04T12:00:00.000Z", delivered: true,
            });
        }
        writeFileSync(file, JSON.stringify(document));
    }

    it("starts the apply of a plan that was approved and not yet executed, once", async () => {
        await serve();
        await plan("staging");
        await bed.restart();
        approve_in_file();
        await restart_with("approved");
        expect((await settled("staging")).state).toBe("applied");
        expect(count("execute-change-set")).toBe(1);
    });

    it("does not apply a plan its own record calls approved while the approval still waits",
        async () => {
            await serve();
            await plan("staging");
            await restart_with("approved");
            await expect.poll(async () => (await environment("staging")).active?.state)
                .toBe("waiting");
            expect((await waiting()).key).toBe("p-1");
            expect(count("execute-change-set")).toBe(0);
        });

    it("does not execute a plan the record calls applying when AWS never got the call",
        async () => {
            await serve();
            await plan("staging");
            await restart_with("applying");
            expect(await settled("staging")).toMatchObject({
                state: "failed",
                detail: "The daemon stopped before the change set was executed. Nothing was " +
                    "applied, and the change set was deleted. Plan again.",
            });
            expect(operations().at(-1)).toBe("delete-change-set");
            expect(count("execute-change-set")).toBe(0);
        });
});

describe("the template's rules", () => {
    const DB = TEMPLATE.slice(TEMPLATE.indexOf("  Db:"), TEMPLATE.indexOf("  Assets:"));

    it.each([
        ["a template that is too large", `${TEMPLATE}# ${"x".repeat(52_000)}\n`,
            "The template has 52701 bytes; CloudFormation takes at most 51200 in a request."],
        ["a resource type outside `aws.resources`",
            `${TEMPLATE.replace("Outputs:", "  Queue:\n    Type: AWS::SQS::Queue\nOutputs:")}`,
            "Queue is a AWS::SQS::Queue, which `aws.resources` of the project file does not " +
            "allow (AWS::RDS::, AWS::EC2::SecurityGroup, AWS::EC2::Subnet, AWS::EC2::VPC, " +
            "AWS::DynamoDB::Table, AWS::S3::Bucket)."],
        ["a database without `DeletionPolicy`",
            TEMPLATE.replace("    DeletionPolicy: Snapshot\n", ""),
            "Db (AWS::RDS::DBInstance) holds data and has no `DeletionPolicy` of Retain or " +
            "Snapshot."],
        ["a bucket whose `UpdateReplacePolicy` is Delete",
            TEMPLATE.replace("    UpdateReplacePolicy: Retain", "    UpdateReplacePolicy: Delete"),
            "Assets (AWS::S3::Bucket) holds data and has no `UpdateReplacePolicy` of Retain."],
        ["a database without deletion protection",
            TEMPLATE.replace("      DeletionProtection: true\n", ""),
            "Db (AWS::RDS::DBInstance) is a database without `DeletionProtection: true`. It " +
            "must be the literal true, so that it can be checked here."],
        ["a database whose deletion protection is a reference",
            TEMPLATE.replace("DeletionProtection: true", "DeletionProtection: !Ref Protect"),
            "Db (AWS::RDS::DBInstance) is a database without `DeletionProtection: true`. It " +
            "must be the literal true, so that it can be checked here."],
        ["a template without the `Environment` parameter",
            TEMPLATE.replace("  Environment: { Type: String }", "  Size: { Type: String }"),
            "The template has no `Environment` parameter. Spinner passes the environment's " +
            "name in it, so one file serves every environment."],
    ])("refuses %s before AWS is asked", async (_what, text, sentence) => {
        expect(DB).toContain("DeletionProtection: true");
        await serve();
        arena.commit(text);
        const job = await plan("staging");
        expect(job.state).toBe("failed");
        expect(job.error).toBe(`${sentence} AWS was not asked.`);
        expect((await settled("staging")).state).toBe("refused");
        // No CloudFormation call at all: the refusal came before the first one.
        expect(operations()).toEqual([]);
    });

    it("lists every broken rule of a database at once, and makes no change set", async () => {
        await serve();
        arena.commit(TEMPLATE.replace("      BackupRetentionPeriod: 7\n", "")
            .replace("StorageEncrypted: true", "StorageEncrypted: false")
            .replace("PubliclyAccessible: false", "PubliclyAccessible: true")
            .replace("ManageMasterUserPassword: true", "MasterUserPassword: hunter2hunter2"));
        const job = await plan("staging");
        expect(job.error).toBe(
            "Db (AWS::RDS::DBInstance) is a database without backups. Write " +
            "`BackupRetentionPeriod` as a literal number of days from 1 to 35, so that it " +
            "can be checked here. " +
            "Db (AWS::RDS::DBInstance) is a database without `StorageEncrypted: true`. It " +
            "must be the literal true, so that it can be checked here. " +
            "Db (AWS::RDS::DBInstance) is a database without `PubliclyAccessible: false`. " +
            "It must be the literal false: an absent value can end as public. " +
            "Db (AWS::RDS::DBInstance) has its master password in the template. Write " +
            "`ManageMasterUserPassword: true`, a dynamic reference " +
            "(`{{resolve:secretsmanager:…}}`), or a `Ref` to a parameter with `NoEcho: " +
            "true` and no `Default`. AWS was not asked.",
        );
        expect((await settled("staging")).state).toBe("refused");
        expect(operations()).toEqual([]);
    });

    it("refuses what AWS's own validation refuses, with AWS's sentence", async () => {
        await serve();
        aws.cloud({ invalid: "Template format error: unsupported structure." });
        const job = await plan("staging");
        expect(job.error).toBe("AWS does not take the template: An error occurred " +
            "(ValidationError) when calling the ValidateTemplate operation: Template format " +
            "error: unsupported structure.");
        expect(operations()).toEqual(["validate-template"]);
    });
});

describe("where the template is read from", () => {
    it("refuses a protected environment whose base branch has a commit that was not pushed",
        async () => {
            await serve();
            const commit = arena.commit(TEMPLATE.replace("micro", "small"), false);
            const job = await plan("prod");
            expect(job.error).toBe(`main of server is at ${commit.slice(0, 7)}, which is not ` +
                "on origin/main. A protected environment is planned only from a commit that " +
                "is on the remote: push it, or merge the pull request, then plan again.");
            expect(operations()).toEqual([]);
            // An unprotected environment takes the base branch as this machine has it.
            expect((await plan("staging")).state).toBe("ok");
            expect((await environment("staging")).active?.commit).toBe(commit);
        });

    function git(cwd: string, ...args: string[]): string {
        return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
    }

    /** The local branch, the index and the working tree of the project's clone, as text. */
    function clone_state(): string {
        return [
            git(arena.repo, "rev-parse", "refs/heads/main"), git(arena.repo, "ls-files", "-s"),
            git(arena.repo, "status", "--porcelain"),
            readFileSync(join(arena.repo, TEMPLATE_PATH), "utf8"),
        ].join("\n");
    }

    const FETCH = "git fetch --no-tags --no-recurse-submodules origin " +
        "+refs/heads/main:refs/remotes/origin/main";

    it("fetches for a protected environment, and sees a commit that was pushed after the "
        + "last fetch, with the clone's branch and files untouched", async () => {
        await serve();
        // Somebody else pushes: a second clone of the same remote, which this one never saw.
        const other = join(bed.root, "other");
        execFileSync("git", ["clone", "--quiet", join(bed.root, "origin.git"), other]);
        writeFileSync(join(other, TEMPLATE_PATH), TEMPLATE.replace("micro", "small"));
        git(other, "-c", "user.email=o@example.com", "-c", "user.name=o", "commit", "--quiet",
            "-am", "a larger database");
        git(other, "push", "--quiet", "origin", "main");
        const pushed = git(other, "rev-parse", "HEAD");
        const before = clone_state();
        expect(before.split("\n")[0]).not.toBe(pushed);

        const job = await plan("prod");
        expect(job.state).toBe("ok");
        const at = job.log.indexOf(FETCH);
        expect(job.log[at + 1]).toBe(`fetched: origin/main is at ${pushed.slice(0, 7)}`);
        const active = (await environment("prod")).active;
        expect(active?.commit).toBe(pushed);
        expect(Date.parse(active?.fetched ?? "")).toBeGreaterThan(Date.now() - 60_000);
        expect((await waiting()).summary).toMatch(new RegExp(
            `from the base branch at ${pushed.slice(0, 7)}, fetched from the remote at ` +
            "\\d\\d:\\d\\d UTC\\.",
        ));
        expect(clone_state()).toBe(before);
    });

    it("fetches nothing for an unprotected environment", async () => {
        await serve();
        git(arena.repo, "remote", "remove", "origin");
        const job = await plan("staging");
        expect(job.state).toBe("ok");
        expect(job.log.join("\n")).not.toContain("git fetch");
        expect((await environment("staging")).active?.fetched).toBe("");
    });

    it("refuses a protected plan when the repo has no remote, before AWS is asked",
        async () => {
            await serve();
            git(arena.repo, "remote", "remove", "origin");
            const before = clone_state();
            const job = await plan("prod");
            expect(job.error).toBe(`The repo server has no remote origin at ${arena.repo}, ` +
                "so main could not be fetched. A protected environment is planned only " +
                "from what is on the remote now.");
            expect(job.log).toContain(FETCH);
            expect((await settled("prod")).state).toBe("refused");
            expect(operations()).toEqual([]);
            expect(clone_state()).toBe(before);
        });

    it("refuses a protected plan when the remote is gone, with git's own reason", async () => {
        await serve();
        rmSync(join(bed.root, "origin.git"), { recursive: true });
        const job = await plan("prod");
        expect(job.error)
            .toMatch(/^The fetch of main of server from origin failed \(fatal: .+\)\. /);
        expect(job.error).toContain("A protected environment is planned only from what is " +
            "on the remote now. Check the network and the remote, then plan again.");
        expect(operations()).toEqual([]);
    });

    it("refuses a protected plan whose fetch hangs, at the time bound", async () => {
        // The bound is 300 ms here; the remote is a helper that answers nothing for 20 s.
        await serve(BLOCK, { SPINNER_AWS_FETCH_MS: "300" });
        const helper = join(aws.bin, "git-remote-hang");
        writeFileSync(helper, "#!/bin/sh\nexec sleep 20\n");
        chmodSync(helper, 0o755);
        git(arena.repo, "remote", "set-url", "origin", "hang::nowhere");
        const before = clone_state();
        const started = Date.now();
        const job = await plan("prod");
        expect(job.error).toBe("The fetch of main of server from origin failed (no answer " +
            "in 0.3 s). A protected environment is planned only from what is on the remote " +
            "now. Check the network and the remote, then plan again.");
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(operations()).toEqual([]);
        expect(clone_state()).toBe(before);
    });

    it("the tool plans an unprotected environment from the session's worktree, and a "
        + "protected one from the base branch", async () => {
        await serve();
        const dir = await bed.start_lead("The database", "arena");
        const session = (await call<SessionResponse>("GET", `/sessions/${dir}`))[1].session;
        expect(session.agent_seam?.tools?.map((tool) => [tool.name, tool.roles]))
            .toEqual([["aws_plan", ["lead", "worker"]]]);
        const worktree = session.summary.session.repos?.["server"]?.worktree ?? "";
        expect(worktree).not.toBe("");
        // An edit the session has not committed: only its worktree has the second bucket.
        writeFileSync(
            join(bed.home.sessions, dir, worktree, TEMPLATE_PATH),
            TEMPLATE.replace("Outputs:", "  Logs:\n    Type: AWS::S3::Bucket\n" +
                "    DeletionPolicy: Retain\n    UpdateReplacePolicy: Retain\nOutputs:"),
        );
        const tool = async (agent: string, environment_: string): Promise<PluginToolResponse> =>
            (await call<PluginToolResponse>("POST", `/sessions/${dir}/plugin-tool`, {
                tool: "aws_plan", agent,
                args: { environment: environment_, reason: "a bucket for the logs" },
            }))[1];
        const staging = await tool("lead", "staging");
        expect(staging.error).toBeUndefined();
        expect(staging.text.split("\n")).toEqual([
            "Plan p-1 for arena staging: 4 adds, no change, no replacement, no removal.",
            "  add DbGroup AWS::EC2::SecurityGroup",
            "  add Db AWS::RDS::DBInstance",
            "  add Assets AWS::S3::Bucket",
            "  add Logs AWS::S3::Bucket",
            "Nothing is applied yet. The operator must approve it: it waits on the " +
                "project's page and in this session. Tell him it waits. Plan again only " +
                "after you changed the file: a new plan replaces this one.",
        ]);
        expect((await environment("staging")).active).toMatchObject({
            source: "worktree", asked_by: { kind: "agent", session: dir, agent: "lead" },
            reason: "a bucket for the logs",
        });
        // The approval is in that session's view: its chat shows it and its row is marked.
        const asked = (await call<SessionResponse>("GET", `/sessions/${dir}`))[1].session;
        expect(asked.approvals?.map((approval) => approval.key)).toEqual(["p-1"]);

        // A worker asks for prod: the worktree's edit is not read.
        const prod = await tool("builder", "prod");
        expect(prod.text.split("\n")[0])
            .toBe("Plan p-2 for arena prod: 3 adds, no change, no replacement, no removal.");
        expect((await environment("prod")).active).toMatchObject({
            source: "base", asked_by: { kind: "agent", session: dir, agent: "builder" },
        });
        // A second plan of an environment that waits replaces the first, and says so.
        const again = await tool("lead", "staging");
        expect(again.error).toBeUndefined();
        expect(again.text.split("\n")[0])
            .toBe("Plan p-3 for arena staging: 4 adds, no change, no replacement, no removal.");
        expect(again.text.split("\n").slice(-2)).toEqual([
            "It replaced plan p-1, which waited: that approval was withdrawn and its change " +
                "set deleted.",
            "Nothing is applied yet. The operator must approve it: it waits on the " +
                "project's page and in this session. Tell him it waits. Plan again only " +
                "after you changed the file: a new plan replaces this one.",
        ]);
        // The session's view: the new approval waits, and the old one says why it left.
        const replaced = (await call<SessionResponse>("GET", `/sessions/${dir}`))[1].session;
        expect(replaced.approvals?.map((approval) => [approval.key, approval.state,
            approval.reason])).toEqual([
            ["p-1", "withdrawn", "replaced by plan p-3"], ["p-2", "waiting", undefined],
            ["p-3", "waiting", undefined],
        ]);
        // The session is told when the operator refuses.
        const third = (await approvals()).find((approval) => approval.key === "p-3");
        await answer(third?.id ?? "", "refuse");
        await expect.poll(() => readFileSync(join(bed.home.sessions, dir, "MISSION.md"), "utf8"))
            .toContain("aws: AWS, arena: the plan p-3 for staging was refused by the operator.");
        expect(count("execute-change-set")).toBe(0);
    });
});

describe("the `aws:` block", () => {
    it("is flagged when it has a problem, and the project loads: a plan, the tool and the "
        + "live read are refused with the problems, and the binding still works", async () => {
        await serve();
        writeFileSync(arena.spec, readFileSync(arena.spec, "utf8").replace("region: us-east-1",
            "region: us-east-1\n  account: \"111122223333\""));
        const PROBLEMS = [
            "line 8: `aws.account` is not a key of the block (known: region, prefix, " +
                "environments, template, tags, resources, data)",
            "line 7: `aws` holds an account id or an ARN. The block holds names and bounds " +
                "only; the account is the binding's, on each machine",
        ];
        // The project is in the list and opens, with the problems as the base carries them.
        const [, listed] = await call<ProjectsResponse>("GET", "/projects");
        expect(listed.projects.find((project) => project.name === "arena")?.block_problems)
            .toEqual(PROBLEMS.map((message) => ({ plugin: "aws", message })));
        expect((await call("GET", "/projects/arena"))[0]).toBe(200);
        // An import of the same text is not refused either: the file loads.
        const [, inspected] = await call<{ problems: string[]; name: string }>(
            "POST", "/projects/import/inspect", { text: readFileSync(arena.spec, "utf8") },
        );
        expect(inspected).toMatchObject({ problems: [], name: "arena" });

        const refusal = `The \`aws\` block of arena has a problem: ${PROBLEMS.join("; ")}. ` +
            "Correct it in the project file, then plan again.";
        const before = aws.calls().length;
        expect(await call("POST", "/projects/arena/aws/plan", { environment: "staging" }))
            .toEqual([409, { error: refusal }]);
        const [, live] = await call("POST", "/projects/arena/aws/environments/refresh", {});
        expect(environments_of(live)).toMatchObject({ problems: PROBLEMS, environments: [] });
        // A session starts, and its agent's tool is refused with the same sentence.
        const dir = await bed.start_lead("With a bad block", "arena");
        expect((await call<PluginToolResponse>("POST", `/sessions/${dir}/plugin-tool`, {
            tool: "aws_plan", agent: "lead", args: { environment: "staging", reason: "try" },
        }))[1]).toEqual({ text: refusal, error: true });
        // AWS was asked nothing for any of the three.
        expect(aws.calls().slice(before).filter((entry) => entry.args[0] === "cloudformation"))
            .toEqual([]);
        // The binding is the machine's, not the block's: he can still unbind and bind.
        expect((await call("DELETE", "/projects/arena/aws/binding"))[0]).toBe(200);
        const confirm = { profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1" };
        expect((await call("POST", "/projects/arena/aws/binding", confirm))[0]).toBe(200);
        // With the block corrected, the plan goes on.
        writeFileSync(arena.spec, readFileSync(arena.spec, "utf8")
            .replace("  account: \"111122223333\"\n", ""));
        expect((await plan("staging")).state).toBe("ok");
    });

    it("lists the environments of the block, and one protected `prod` without a block",
        async () => {
            await serve();
            const [, listed] = await call("GET", "/projects/arena/aws/environments");
            expect(environments_of(listed)).toEqual({
                problems: [], live_problem: "", region: "us-east-1",
                template: { repo: "server", path: TEMPLATE_PATH },
                environments: [
                    { name: "staging", protected: false, stack: "arena-staging" },
                    { name: "prod", protected: true, stack: "arena-prod" },
                ],
            });
            bed.create_project("atlas");
            const [, bare] = await call("GET", "/projects/atlas/aws/environments");
            expect(environments_of(bare)?.environments)
                .toEqual([{ name: "prod", protected: true, stack: "atlas-prod" }]);
            expect(await call("POST", "/projects/atlas/aws/plan", { environment: "prod" }))
                .toEqual([409, { error: "atlas is not bound to an AWS profile. The operator " +
                    "binds one on the project's page." }]);
        });

    it("reads the cloud stacks live only when asked, after the account check", async () => {
        await serve();
        const before = aws.calls().length;
        await call("GET", "/projects/arena/aws/environments");
        expect(aws.calls()).toHaveLength(before);
        const [, live] = await call("POST", "/projects/arena/aws/environments/refresh", {});
        expect(environments_of(live)?.environments.map((entry) => entry.read?.state))
            .toEqual(["none", "none"]);
        expect(aws.calls().slice(before).map((entry) => entry.args.slice(0, 2).join(" ")))
            .toEqual(["sts get-caller-identity", "cloudformation describe-stacks",
                "cloudformation describe-stacks"]);
        aws.change("personal", { ...two_accounts()["personal"], account: WORK_ACCOUNT });
        const [, refused] = await call("POST", "/projects/arena/aws/environments/refresh", {});
        expect(environments_of(refused)?.live_problem).toContain(
            `The profile personal is now in account ${WORK_ACCOUNT}.`,
        );
        // The other account was asked nothing about the project's stacks.
        expect(aws.calls().at(-1)?.args.slice(0, 2)).toEqual(["sts", "get-caller-identity"]);
    });
});

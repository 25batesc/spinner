// Goal: a rename of a project takes the plugin's state with it, and is refused while it
// would not. Method: the daemon's test kit and `test/stand-in.ts`, through the base's own
// rename route and the store's file. A project gets a binding, a plan that waits, a read
// of its cloud stack, a live answer and a pin; after the rename each is under the new name
// and the plan still applies to the cloud stack it was made for. No test calls AWS.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    ApprovalsResponse, BashGuardResponse, JobResponse, PluginBlock, PluginJson,
    ProjectRenameBlockersResponse,
} from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import { environments_of } from "../protocol/plans.js";
import { BLOCK, make_arena } from "../test/arena.js";
import {
    PERSONAL_ACCOUNT, WORK_ACCOUNT, make_stand_in, two_accounts, type StandIn,
} from "../test/stand-in.js";
import { plugin } from "./index.js";

/** The block with the prefix written down, as a project that can be renamed has it. */
const PINNED = BLOCK.replace("aws:\n", "aws:\n  prefix: arena\n");
/** A server of the stand-in's account `every`. */
const WEB = "i-0a1b2c3d4e5f60001";

let bed: PluginBed;
let aws: StandIn;
let base: string;
let stand_in_dir: string;

async function serve(block: string): Promise<void> {
    aws = make_stand_in(stand_in_dir);
    bed = plugin_bed({
        plugins: [{ plugin, default_enabled: true }],
        env: {
            PATH: `${aws.bin}:/usr/bin:/bin`, HOME: join(stand_in_dir, "home"),
            SPINNER_AWS_POLL_MS: "10",
        },
    });
    make_arena(bed.root, bed.home.root, block);
    base = await bed.serve();
    await bind("arena");
}

beforeEach(() => {
    stand_in_dir = mkdtempSync(join(tmpdir(), "spinner-aws-rename-"));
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

async function bind(project: string): Promise<void> {
    const confirm = { profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1" };
    expect((await call("POST", `/projects/${project}/aws/binding`, confirm))[0]).toBe(200);
}

async function job_state(id: string): Promise<string> {
    return (await call<JobResponse>("GET", `/jobs/${id}`))[1].job.state;
}

/** A plan of arena's `staging`, made: it waits for the operator. */
async function plan_staging(): Promise<void> {
    const [status, started] = await call<{ job: string }>(
        "POST", "/projects/arena/aws/plan", { environment: "staging" },
    );
    expect(status).toBe(200);
    await expect.poll(() => job_state(started.job), { timeout: 15_000 }).toBe("ok");
}

async function blockers(project: string): Promise<string[]> {
    const [status, body] = await call<ProjectRenameBlockersResponse>(
        "GET", `/projects/${project}/rename`,
    );
    expect(status).toBe(200);
    return body.blockers;
}

function rename(from: string, to: string): Promise<[number, { error?: string }]> {
    return call("POST", `/projects/${from}/rename`, { to });
}

function store_text(): string {
    return readFileSync(join(bed.home.root, "plugins", "aws", "state.json"), "utf8");
}

/** The store's document: each of its keys is a mapping or a list. */
function store(): Record<string, PluginBlock> {
    // SAFETY: the plugin wrote the file as one JSON document of mappings.
    return JSON.parse(store_text()) as Record<string, PluginBlock>;
}

async function plan_state(project: string): Promise<string | undefined> {
    const [, body] = await call("GET", `/projects/${project}/aws/environments`);
    const staging = environments_of(body)?.environments.find((entry) => entry.name === "staging");
    return (staging?.active ?? staging?.last_apply ?? staging?.last_plan)?.state;
}

describe("a rename of a bound project", () => {
    it("moves the binding, the pin, the reads, the live answer and the plan", async () => {
        await serve(PINNED);
        await plan_staging();
        expect((await call("POST", "/projects/arena/aws/environments/refresh"))[0]).toBe(200);
        aws.live({ account: "every" });
        expect((await call("GET", "/projects/arena/aws/live/all"))[0]).toBe(200);
        expect((await call("POST", "/projects/arena/aws/pins", { kind: "ec2", id: WEB }))[0])
            .toBe(200);
        expect((await call("GET", "/projects/arena/aws/live"))[0]).toBe(200);
        const before = store();
        expect(Object.keys(before["bindings"] ?? {})).toEqual(["arena"]);
        expect(Object.keys(before["pins"] ?? {})).toEqual(["arena"]);
        expect(Object.keys(before["live"] ?? {})).toEqual(["arena"]);
        expect(Object.keys(before["reads"] ?? {})).toEqual(["arena/staging", "arena/prod"]);

        // A plan that waits for the operator does not block: its approval moves with it.
        expect(await blockers("arena")).toEqual([]);
        expect((await rename("arena", "storefront"))[0]).toBe(200);

        // The whole document is the one before with the name changed, and nothing else.
        expect(store_text()).toBe(JSON.stringify(before, null, 4)
            .replaceAll('"arena":', '"storefront":')
            .replaceAll('"arena/', '"storefront/')
            .replaceAll('"project": "arena"', '"project": "storefront"') + "\n");
        expect((await call("GET", "/projects/storefront/aws/binding"))[1]).toMatchObject({
            binding: { profile: "personal", account: PERSONAL_ACCOUNT },
        });
        expect(await plan_state("storefront")).toBe("waiting");

        // The approval is the renamed project's, and the plan applies to the cloud stack
        // it was made for: the prefix is written, so the stack's name did not follow.
        const [, listed] = await call<ApprovalsResponse>("GET", "/approvals");
        expect(listed.approvals.map((approval) => [approval.project, approval.state]))
            .toEqual([["storefront", "waiting"]]);
        const id = listed.approvals[0]?.id ?? "";
        expect((await call("POST", `/approvals/${id}/approve`, {}))[0]).toBe(200);
        await expect.poll(() => plan_state("storefront"), { timeout: 15_000 }).toBe("applied");
        const [, body] = await call("GET", "/projects/storefront/aws/environments");
        const staging = environments_of(body)?.environments.find((entry) =>
            entry.name === "staging");
        expect(staging).toMatchObject({
            stack: "arena-staging",
            last_apply: { project: "storefront", stack: "arena-staging", state: "applied" },
        });
    });

    it("keeps a profile that answered with another account away from the agents", async () => {
        aws = make_stand_in(stand_in_dir);
        bed = plugin_bed({
            plugins: [{ plugin, default_enabled: true }],
            env: { PATH: `${aws.bin}:/usr/bin:/bin`, HOME: join(stand_in_dir, "home") },
        });
        base = await bed.serve();
        const spec = bed.create_project("acme");
        writeFileSync(spec, `${readFileSync(spec, "utf8")}aws:\n  prefix: acme\n`);
        await bind("acme");
        aws.change("personal", { ...two_accounts()["personal"], account: WORK_ACCOUNT });
        const sentence = `The profile personal is now in account ${WORK_ACCOUNT}. This ` +
            `project was bound to ${PERSONAL_ACCOUNT}.`;
        expect((await call("GET", "/projects/acme/aws/binding"))[1])
            .toMatchObject({ sign_in: { state: "mismatch", detail: sentence } });

        expect((await rename("acme", "storefront"))[0]).toBe(200);
        // No check ran since: what was remembered of the profile moved with the project.
        const dir = await bed.start_lead("After the rename", "storefront");
        const [, verdict] = await call<BashGuardResponse>(
            "POST", `/sessions/${dir}/bash-guard`, { command: "aws s3 ls" },
        );
        expect(verdict.refuse).toContain(sentence);
    });
});

describe("a rename the plugin holds back", () => {
    it("blocks a project whose cloud stacks are named after it", async () => {
        await serve(BLOCK);
        const sentence = "The cloud stacks of arena are named after the project, because " +
            "its `aws:` block writes no `prefix`. Add `prefix: arena` to the block in the " +
            "project file, then rename; else Spinner would look for cloud stacks under the " +
            "new name.";
        expect(await blockers("arena")).toEqual([sentence]);
        expect(await rename("arena", "storefront"))
            .toEqual([409, { error: sentence, blockers: [sentence] }]);
        // A project the plugin keeps nothing of is not its business.
        bed.create_project("atlas");
        expect(await blockers("atlas")).toEqual([]);
    });

    it("blocks while a plan of the project is being applied", async () => {
        await serve(PINNED);
        await plan_staging();
        // The cloud stack does not move, so the apply stays an apply.
        aws.cloud({ events_per_look: 0 });
        const [, listed] = await call<ApprovalsResponse>("GET", "/approvals");
        const id = listed.approvals[0]?.id ?? "";
        expect((await call("POST", `/approvals/${id}/approve`, {}))[0]).toBe(200);
        await expect.poll(() => plan_state("arena")).toBe("applying");
        const found = await blockers("arena");
        expect(found).toContain("AWS plan p-1 for arena staging is being applied; wait for " +
            "it to end, then rename.");
        expect((await rename("arena", "storefront"))[0]).toBe(409);
        expect(Object.keys(store()["bindings"] ?? {})).toEqual(["arena"]);
    });

    it("is undone when the store keeps something of an earlier project of the new name",
        async () => {
            await serve(PINNED);
            bed.create_project("atlas");
            await bind("atlas");
            expect((await call("DELETE", "/projects/atlas"))[0]).toBe(200);
            const before = store_text();
            const [status, body] = await rename("arena", "atlas");
            expect(status).toBe(500);
            expect(body.error).toContain("the AWS plugin could not move what it keeps for " +
                'arena (its store keeps something of an earlier project "atlas")');
            expect(body.error).toContain("Every change was undone.");
            expect(store_text()).toBe(before);
            expect((await call("GET", "/projects/arena"))[0]).toBe(200);
        });
});

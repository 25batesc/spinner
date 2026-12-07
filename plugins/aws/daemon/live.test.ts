// Goal: the live read of a bound project's account. It answers the project's own cloud
// stacks with their resources and the other kinds with their states; a resource of an own
// stack shows once; one kind that fails is its own line and the others still show; the
// account is checked before any list is read; an answer is kept for 30 s and a refresh
// reads again at most once in 10 s; and no password, secret or tag value is in an answer
// or in the store.
// Method: the plugin on a real daemon (`plugin_bed`) with the stand-in `aws`, through HTTP
// and the store's file. The stand-in records every call, so each test also asserts what
// ran: `--profile` and `--region` on every read, nothing that changes (the guard's own
// rule for an agent's shell must let every recorded call run), at most four at once. The
// clock of the two time bounds is the test's own. No test calls AWS.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginJson } from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import { LIVE_HIDDEN, live_of, type AwsLive, type AwsLiveKind } from "../protocol/live.js";
import {
    PERSONAL_ACCOUNT, WORK_ACCOUNT, make_stand_in, two_accounts, type LiveScenario,
    type StandIn, type StandInCall,
} from "../test/stand-in.js";
import { check_command } from "./guard.js";
import { plugin } from "./index.js";
import { KINDS, list_kind, type Asked } from "./kinds.js";

let bed: PluginBed;
let aws: StandIn;
let base: string;
let stand_in_dir: string;

/** One call of the stand-in may take this long in these tests; the default is 15 s. */
const CALL_MS = 4_000;

/** The cloud stack Spinner made for acme's one environment, `prod`. */
const OWN: NonNullable<LiveScenario["stacks"]> = {
    "acme-prod": {
        status: "UPDATE_COMPLETE",
        resources: [
            {
                logical: "Db", type: "AWS::RDS::DBInstance", physical: "acme-prod-db",
                status: "CREATE_COMPLETE",
            },
            {
                logical: "DbGroup", type: "AWS::EC2::SecurityGroup",
                physical: "sg-0123456789abcdef0", status: "CREATE_COMPLETE",
            },
            {
                logical: "Assets", type: "AWS::S3::Bucket", physical: "acme-prod-assets",
                status: "UPDATE_COMPLETE",
            },
            {
                logical: "Feed", type: "Custom::Feed", status: "CREATE_COMPLETE",
                physical: "postgres://feed:stand-in-pass@db.example.com/feed",
            },
        ],
    },
};

async function serve(default_enabled = true): Promise<void> {
    aws = make_stand_in(stand_in_dir);
    bed = plugin_bed({
        plugins: [{ plugin, default_enabled }],
        env: {
            PATH: `${aws.bin}:/usr/bin:/bin`, HOME: join(stand_in_dir, "home"),
            SPINNER_AWS_LIVE_CALL_MS: String(CALL_MS),
        },
    });
    base = await bed.serve();
    bed.create_project("acme");
    bed.create_project("atlas");
}

beforeEach(() => {
    stand_in_dir = mkdtempSync(join(tmpdir(), "spinner-aws-live-"));
});

afterEach(async () => {
    vi.useRealTimers();
    await bed.close();
    rmSync(stand_in_dir, { recursive: true, force: true });
});

async function call(
    method: "GET" | "POST",
    path: string,
    body?: PluginJson,
): Promise<[number, PluginJson]> {
    const response = await fetch(`${base}${path}`, {
        method,
        ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    // SAFETY: every route of the daemon answers JSON.
    return [response.status, (await response.json()) as PluginJson];
}

async function bind(project: string): Promise<void> {
    const confirm = { profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1" };
    expect((await call("POST", `/projects/${project}/aws/binding`, confirm))[0]).toBe(200);
}

/** The route's answer for a bound project. */
async function read(project: string, refresh = false): Promise<AwsLive> {
    const [status, body] = refresh
        ? await call("POST", `/projects/${project}/aws/live/refresh`)
        : await call("GET", `/projects/${project}/aws/live`);
    expect(status).toBe(200);
    const live = live_of(body);
    if (live === null) {
        throw new Error(`not a live answer: ${JSON.stringify(body)}`);
    }
    return live;
}

function kind(live: AwsLive, id: string): AwsLiveKind {
    const found = live.kinds.find((entry) => entry.id === id);
    if (found === undefined) {
        throw new Error(`the answer has no kind ${id}`);
    }
    return found;
}

/** The recorded calls that read the account: every one but the plugin's looks at the CLI. */
function reads(): StandInCall[] {
    return aws.calls().filter(({ args }) =>
        args[0] !== "configure" && args[0] !== "sts" && !args.includes("--version"));
}

function option(entry: StandInCall, name: string): string | undefined {
    const index = entry.args.indexOf(name);
    return index === -1 ? undefined : entry.args[index + 1];
}

describe("the live read of a full account", () => {
    it("answers the binding, the own cloud stack with its resources, and each kind's rows",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "every", stacks: OWN, delay_ms: 60 });
            const live = await read("acme");
            expect(live).toMatchObject({
                profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1",
                kind: "sso", sign_in: { state: "live" },
            });
            expect(Date.parse(live.time)).toBeGreaterThan(Date.now() - 60_000);
            expect(live.environments).toEqual([{
                name: "prod", stack: "acme-prod", state: "ok", status: "UPDATE_COMPLETE",
                more: false, problem: "",
                resources: [
                    {
                        id: "Db", type: "AWS::RDS::DBInstance", physical: "acme-prod-db",
                        status: "CREATE_COMPLETE",
                    },
                    {
                        id: "DbGroup", type: "AWS::EC2::SecurityGroup",
                        physical: "sg-0123456789abcdef0", status: "CREATE_COMPLETE",
                    },
                    {
                        id: "Assets", type: "AWS::S3::Bucket", physical: "acme-prod-assets",
                        status: "UPDATE_COMPLETE",
                    },
                    // A physical id that looks like a secret is never kept.
                    {
                        id: "Feed", type: "Custom::Feed", physical: LIVE_HIDDEN,
                        status: "CREATE_COMPLETE",
                    },
                ],
            }]);
            const rows = Object.fromEntries(live.kinds.map((entry) => [entry.id, entry.items]));
            const arn = `arn:aws:ecs:us-east-1:${PERSONAL_ACCOUNT}:service/shop`;
            expect(rows).toEqual({
                // The own stack is under its environment, not here.
                cloudformation: [{
                    id: "legacy-network", name: "legacy-network",
                    state: "UPDATE_ROLLBACK_COMPLETE", detail: "",
                }],
                ec2: [
                    {
                        id: "i-0a1b2c3d4e5f60001", name: "web-1", state: "running",
                        detail: "t3.small · 203.0.113.10",
                    },
                    {
                        id: "i-0a1b2c3d4e5f60002", name: "worker-1", state: "stopped",
                        detail: "t3.micro",
                    },
                ],
                // `acme-prod-db` is a resource of the own stack: it shows once, there.
                "rds-instances": [{
                    id: "shop-db", name: "shop-db", state: "available",
                    detail: "postgres 16.4 · db.t4g.micro · " +
                        "shop-db.c1example.us-east-1.rds.amazonaws.com",
                }],
                "rds-clusters": [{
                    id: "shop-aurora", name: "shop-aurora", state: "available",
                    detail: "aurora-postgresql 16.4 · " +
                        "shop-aurora.cluster-c1example.us-east-1.rds.amazonaws.com",
                }],
                ecs: [
                    {
                        id: `${arn}/api`, name: "api", state: "ACTIVE",
                        detail: "2 of 2 running · cluster shop",
                    },
                    {
                        // Fewer tasks run than the service wants: not AWS's `ACTIVE`.
                        id: `${arn}/jobs`, name: "jobs", state: "not all running",
                        detail: "0 of 1 running · cluster shop",
                    },
                ],
                lambda: [
                    {
                        id: "resize-images", name: "resize-images", state: "",
                        detail: "python3.12 · changed 2026-11-20",
                    },
                    {
                        id: "nightly-report", name: "nightly-report", state: "",
                        detail: "nodejs22.x · changed 2026-10-03",
                    },
                ],
                "lightsail-instances": [{
                    id: "blog", name: "blog", state: "running", detail: "nano_3_0 · wordpress",
                }],
                "lightsail-databases": [{
                    id: "blog-db", name: "blog-db", state: "available",
                    detail: "micro_2_0 · mysql_8_0",
                }],
                elasticbeanstalk: [{
                    id: "shop-env", name: "shop-env", state: "Ready",
                    detail: "health green · shop-env.us-east-1.elasticbeanstalk.com",
                }],
                apprunner: [{
                    id: `arn:aws:apprunner:us-east-1:${PERSONAL_ACCOUNT}:service/shop-web/` +
                        "0123456789abcdef",
                    name: "shop-web", state: "RUNNING",
                    detail: "abc123def4.us-east-1.awsapprunner.com",
                }],
                amplify: [{
                    id: "d1a2b3c4d5e6f7", name: "shop-site", state: "",
                    detail: "d1a2b3c4d5e6f7.amplifyapp.com",
                }],
                s3: ["shop-assets", "shop-logs"].map((name) => (
                    { id: name, name, state: "", detail: "made 2025-03-02" }
                )),
                cloudfront: [{
                    id: "E1ABCDEF234567", name: "d111111abcdef8.cloudfront.net",
                    state: "Deployed", detail: "www.example.com, example.com",
                }],
                route53: [{
                    id: "Z0123456789ABCDEFGHIJ", name: "example.com.", state: "",
                    detail: "12 records",
                }],
            });
            expect(live.kinds.filter((entry) => entry.global).map((entry) => entry.id))
                .toEqual(["s3", "cloudfront", "route53"]);
            expect(live.kinds.every((entry) => entry.problem === "" && !entry.more)).toBe(true);
        });

    it("names the profile and the region on every read, changes nothing, and runs at most "
        + "four calls at once", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "every", stacks: OWN, delay_ms: 150 });
        await read("acme");
        const ran = reads();
        // The account, two for the one environment, one per kind and ECS's two more.
        expect(ran.length).toBe(2 + KINDS.length + 2);
        for (const entry of ran) {
            expect([entry.args, option(entry, "--profile")]).toEqual([entry.args, "personal"]);
            expect([entry.args, option(entry, "--region")]).toEqual([entry.args, "us-east-1"]);
            expect(entry.args).toContain("--no-cli-pager");
            expect(option(entry, "--output")).toBe("json");
            expect(entry.aws_env).toEqual({});
            // The guard's rule for an agent's shell: a command that changes is refused.
            const refusal = check_command(`aws ${entry.args.join(" ")}`, {
                bound: true, profile: "personal", account: PERSONAL_ACCOUNT,
                region: "us-east-1",
            });
            expect([entry.args, refusal]).toEqual([entry.args, null]);
        }
        const bounded = ran.filter(({ args }) => args.includes("--max-items") ||
            args.includes("--max-results"));
        // Every list is bounded; the two that are not are a named stack and ten services.
        expect(ran.length - bounded.length).toBe(2);
        expect(aws.most_at_once()).toBeGreaterThan(1);
        expect(aws.most_at_once()).toBeLessThanOrEqual(4);
    });

    it("keeps no password, no secret and no tag's value, in the answer or in the store",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "every", stacks: OWN });
            const answered = JSON.stringify(await read("acme"));
            const file = join(bed.home.root, "plugins", "aws", "state.json");
            const stored = readFileSync(file, "utf8");
            for (const text of [answered, stored]) {
                // An instance's other tag, a function's and an app's variables, the master
                // user and the ARN of its secret, and the address with a password in it.
                expect(text).not.toContain("tag-value-never-shown");
                expect(text).not.toContain("stand-in-variable-never-shown");
                expect(text).not.toContain("shopadmin");
                expect(text).not.toContain("dbmasteruser");
                expect(text).not.toContain("secretsmanager");
                expect(text).not.toContain("stand-in-pass");
                expect(text).not.toMatch(/password/i);
            }
            // SAFETY: the base wrote the plugin's document as JSON.
            const document = JSON.parse(stored) as {
                version: number; live: Record<string, PluginJson>;
            };
            expect(document.version).toBe(2);
            expect(live_of(document.live["acme"])).toMatchObject({ account: PERSONAL_ACCOUNT });
        });
});

describe("an account with nothing, and kinds that fail", () => {
    it("answers every kind with no row and no problem, and the environment with no stack",
        async () => {
            await serve();
            await bind("acme");
            const live = await read("acme");
            expect(live.kinds.map((entry) => entry.id)).toEqual(KINDS.map((entry) => entry.id));
            expect(live.kinds.every((entry) => entry.items.length === 0 &&
                entry.problem === "")).toBe(true);
            expect(live.environments).toEqual([{
                name: "prod", stack: "acme-prod", state: "none", status: "", resources: [],
                more: false, problem: "",
            }]);
        });

    it("folds a refusal, an error and a call that hangs into their own kinds' lines, and "
        + "still shows the others", async () => {
        await serve();
        await bind("acme");
        aws.live({
            account: "full",
            denied: ["ec2 describe-instances", "s3api list-buckets"],
            fails: { "rds describe-db-clusters": "Could not connect to the endpoint URL" },
            hangs: ["lambda list-functions"],
        });
        const live = await read("acme");
        expect(kind(live, "ec2")).toMatchObject({
            items: [], problem: "access denied: the profile may not run `aws ec2 " +
                "describe-instances`",
        });
        expect(kind(live, "s3").problem)
            .toBe("access denied: the profile may not run `aws s3api list-buckets`");
        expect(kind(live, "rds-clusters").problem).toBe("Could not connect to the endpoint URL");
        expect(kind(live, "lambda").problem).toBe(`AWS did not answer in ${CALL_MS / 1000} s`);
        expect(kind(live, "rds-instances").items.map((item) => item.name)).toEqual(["shop-db"]);
        expect(kind(live, "cloudfront").items).toHaveLength(1);
        expect(kind(live, "route53").items).toHaveLength(1);
        expect(live.kinds.filter((entry) => entry.problem !== "").map((entry) => entry.id))
            .toEqual(["ec2", "rds-clusters", "lambda", "s3"]);
    });

    it("says that a list was cut when the CLI says so", async () => {
        const answer: Asked = { ok: true, json: { Buckets: [{ Name: "a" }], NextToken: "t" } };
        const s3 = KINDS.find((entry) => entry.id === "s3");
        if (s3 === undefined) {
            throw new Error("the table has no kind s3");
        }
        expect(await list_kind(s3, () => Promise.resolve(answer))).toEqual({
            ok: true, more: true, items: [{ id: "a", name: "a", state: "", detail: "" }],
        });
    });
});

describe("the two time bounds", () => {
    it("answers the kept read for 30 s, and a refresh reads again at most once in 10 s",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "full" });
            vi.useFakeTimers({ toFake: ["Date"] });
            const first = await read("acme");
            const count = reads().length;
            // A second ask, and a refresh within 10 s: the kept answer, and no call.
            vi.setSystemTime(Date.now() + 5_000);
            expect(await read("acme")).toEqual(first);
            expect(await read("acme", true)).toEqual(first);
            expect(reads().length).toBe(count);
            // Past 10 s a refresh reads again; a plain ask still answers what is kept.
            vi.setSystemTime(Date.now() + 6_000);
            const second = await read("acme", true);
            expect(second.time > first.time).toBe(true);
            expect(reads().length).toBe(2 * count);
            expect(await read("acme")).toEqual(second);
            expect(reads().length).toBe(2 * count);
            // Past 30 s a plain ask reads again.
            vi.setSystemTime(Date.now() + 31_000);
            expect((await read("acme")).time > second.time).toBe(true);
            expect(reads().length).toBe(3 * count);
        });

    it("answers the kept read after a restart, from the store", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "full" });
        const first = await read("acme");
        const count = reads().length;
        await bed.restart();
        base = await bed.serve();
        expect(await read("acme")).toEqual(first);
        expect(reads().length).toBe(count);
    });
});

describe("the account check before any list", () => {
    it("refuses a profile that answers another account, with both ids, and reads nothing",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "full" });
            const work = two_accounts()["work"];
            aws.change("personal", { ...work, sso_session: "me" });
            const before = aws.calls().length;
            const live = await read("acme");
            expect(live.sign_in).toEqual({
                state: "mismatch", found: WORK_ACCOUNT,
                detail: `The profile personal is now in account ${WORK_ACCOUNT}. This ` +
                    `project was bound to ${PERSONAL_ACCOUNT}.`,
            });
            expect([live.time, live.environments, live.kinds]).toEqual(["", [], []]);
            const after = aws.calls().slice(before).map(({ args }) => args.slice(0, 2).join(" "));
            expect(after).toEqual(["sts get-caller-identity"]);
        });

    it("says that the sign-in ended, with its kind, and reads nothing", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "full" });
        aws.change("personal", { ...two_accounts()["personal"], state: "expired" });
        const before = aws.calls().length;
        const live = await read("acme", true);
        expect(live).toMatchObject({
            kind: "sso", sign_in: { state: "expired" }, time: "", kinds: [], environments: [],
        });
        expect(aws.calls().slice(before).map(({ args }) => args.slice(0, 2).join(" ")))
            .toEqual(["sts get-caller-identity"]);
        // Live again: the next ask reads, with no wait for a bound.
        aws.change("personal", { ...two_accounts()["personal"] });
        expect((await read("acme")).kinds).toHaveLength(KINDS.length);
    });

    it("drops what was read when the project is bound again", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "full" });
        await read("acme");
        await bind("acme");
        const count = reads().length;
        await read("acme");
        expect(reads().length).toBeGreaterThan(count);
    });
});

describe("a project that is not bound, and the plugin switched off", () => {
    it("answers that it is not bound, and runs no command", async () => {
        await serve();
        expect(await call("GET", "/projects/atlas/aws/live")).toEqual([200, { bound: false }]);
        expect(await call("POST", "/projects/atlas/aws/live/refresh"))
            .toEqual([200, { bound: false }]);
        expect(aws.calls()).toEqual([]);
    });

    it("has no route while the plugin is off", async () => {
        await serve(false);
        expect((await call("GET", "/projects/acme/aws/live"))[0]).toBe(404);
        expect((await call("POST", "/projects/acme/aws/live/refresh"))[0]).toBe(404);
        expect(aws.calls()).toEqual([]);
    });
});

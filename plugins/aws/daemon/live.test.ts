// Goal: the live read of a bound project's account asks AWS only for what the group shows.
// The default read answers the project's own cloud stacks and the pinned things, with one
// call per environment and one per kind that holds a pin; a stack's resources are read
// only when the stack changed or is not settled well. The whole account is read only when
// it is asked for; a resource of an own stack shows once; one kind that fails is its own
// line and the others still show. A pin is kept per project in the store, at most 24, and
// only of a thing the whole account's last read listed. The account is checked before any
// list is read; an answer is kept for 30 s and a refresh reads again at most once in 10 s;
// and no password, secret or tag value is in an answer or in the store.
// Method: the plugin on a real daemon (`plugin_bed`) with the stand-in `aws`, through HTTP
// and the store's file. The stand-in records every call, so each test also asserts what
// ran: `--profile` and `--region` on every read, nothing that changes (the guard's own
// rule for an agent's shell must let every recorded call run), at most four at once. The
// clock of the two time bounds is the test's own. No test calls AWS.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginJson } from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import {
    LIVE_HIDDEN, PINS_MAX, live_of, type AwsLive, type AwsLiveKind,
} from "../protocol/live.js";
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
    method: "GET" | "POST" | "DELETE",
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

/** The route's answer for a bound project: the default read, or the whole account's. */
async function read(
    project: string,
    how: "default" | "all" | "refresh" | "refresh-all" = "default",
): Promise<AwsLive> {
    const at = `/projects/${project}/aws/live`;
    const [status, body] = how === "default" ? await call("GET", at)
        : how === "all" ? await call("GET", `${at}/all`)
        : await call("POST", `${at}/refresh`, { all: how === "refresh-all" });
    expect(status).toBe(200);
    const live = live_of(body);
    if (live === null) {
        throw new Error(`not a live answer: ${JSON.stringify(body)}`);
    }
    return live;
}

function kind(live: AwsLive, id: string): AwsLiveKind {
    const found = live.all?.kinds.find((entry) => entry.id === id);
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

/** The reads after the first `count`, each as its service and its operation. */
function reads_since(count: number): string[] {
    return reads().slice(count).map(({ args }) => args.slice(0, 2).join(" "));
}

function option(entry: StandInCall, name: string): string | undefined {
    const index = entry.args.indexOf(name);
    return index === -1 ? undefined : entry.args[index + 1];
}

function pin(project: string, kind_id: string, id: string): Promise<[number, PluginJson]> {
    return call("POST", `/projects/${project}/aws/pins`, { kind: kind_id, id });
}

function unpin(project: string, kind_id: string, id: string): Promise<[number, PluginJson]> {
    return call("DELETE",
        `/projects/${project}/aws/pins/${kind_id}/${encodeURIComponent(id)}`);
}

/** Moves the test's clock past the 30 s an answer is kept. */
function past_kept(): void {
    vi.setSystemTime(Date.now() + 31_000);
}

const WEB = "i-0a1b2c3d4e5f60001";
const WORKER = "i-0a1b2c3d4e5f60002";
const DISTRIBUTION = "E1ABCDEF234567";
const STACK = ["cloudformation describe-stacks"];
const RESOURCES = "cloudformation list-stack-resources";

describe("the default read", () => {
    it("asks for the environment's stack alone when nothing is pinned and no stack exists",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "every" });
            const live = await read("acme");
            expect(live).toMatchObject({
                profile: "personal", account: PERSONAL_ACCOUNT, region: "us-east-1",
                kind: "sso", sign_in: { state: "live" }, pinned: [], all: null,
            });
            expect(Date.parse(live.time)).toBeGreaterThan(Date.now() - 60_000);
            expect(live.environments).toEqual([{
                name: "prod", protected: true, stack: "acme-prod", state: "none", status: "",
                changed: "", resources: [], more: false, problem: "",
            }]);
            // One call: the account's instances, buckets and functions are not asked for.
            expect(reads_since(0)).toEqual(STACK);
            expect(option(reads()[0] ?? { args: [], aws_env: {} }, "--stack-name"))
                .toBe("acme-prod");
        });

    it("reads a stack's resources once, and again only when the stack changed", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "every", stacks: OWN });
        vi.useFakeTimers({ toFake: ["Date"] });
        const first = await read("acme");
        expect(first.environments).toEqual([{
            name: "prod", protected: true, stack: "acme-prod", state: "ok",
            status: "UPDATE_COMPLETE", changed: "2026-11-02T09:00:00Z", more: false,
            problem: "",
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
        expect(reads_since(0)).toEqual([...STACK, RESOURCES]);
        // The stack is as it was: one call, and the resources of the read before.
        past_kept();
        const second = await read("acme");
        expect(second.environments).toEqual(first.environments);
        expect(second.time > first.time).toBe(true);
        expect(reads_since(2)).toEqual(STACK);
        // The stack was updated since: its resources are read again.
        const stack = OWN["acme-prod"];
        aws.live({
            account: "every",
            stacks: { "acme-prod": { ...stack, changed: "2026-12-07T08:00:00Z", resources: [] } },
        });
        past_kept();
        const third = await read("acme");
        expect(third.environments[0]).toMatchObject({
            changed: "2026-12-07T08:00:00Z", resources: [],
        });
        expect(reads_since(3)).toEqual([...STACK, RESOURCES]);
    });

    it("reads the resources of a stack that is not settled well at every read", async () => {
        await serve();
        await bind("acme");
        const failed = {
            logical: "Db", type: "AWS::RDS::DBInstance", physical: "acme-prod-db",
            status: "UPDATE_FAILED",
        };
        aws.live({
            account: "full",
            stacks: { "acme-prod": { status: "UPDATE_ROLLBACK_FAILED", resources: [failed] } },
        });
        vi.useFakeTimers({ toFake: ["Date"] });
        expect((await read("acme")).environments[0]).toMatchObject({
            state: "failed", status: "UPDATE_ROLLBACK_FAILED",
            resources: [{ id: "Db", status: "UPDATE_FAILED" }],
        });
        past_kept();
        await read("acme");
        expect(reads_since(0)).toEqual([...STACK, RESOURCES, ...STACK, RESOURCES]);
    });

    it("asks one call per kind that holds a pin, for the pinned ids where the command can",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "every", stacks: OWN });
            vi.useFakeTimers({ toFake: ["Date"] });
            await read("acme", "all");
            for (const [kind_id, id] of [["ec2", WEB], ["cloudfront", DISTRIBUTION],
                ["ec2", WORKER]]) {
                expect((await pin("acme", kind_id ?? "", id ?? ""))[0]).toBe(200);
            }
            // The pins show at once, from what the whole account's read said of them.
            const count = reads().length;
            expect((await read("acme")).pinned.map((row) => [row.name, row.state]))
                .toEqual([["web-1", "running"], ["d111111abcdef8.cloudfront.net", "Deployed"],
                    ["worker-1", "stopped"]]);
            expect(reads().length).toBe(count);
            past_kept();
            const live = await read("acme");
            expect(live.all).toBeNull();
            expect(live.pinned).toEqual([
                {
                    kind: "ec2", id: WEB, name: "web-1", word: "server", found: true,
                    state: "running", detail: "t3.small · 203.0.113.10", problem: "",
                },
                {
                    kind: "cloudfront", id: DISTRIBUTION, word: "distribution", found: true,
                    name: "d111111abcdef8.cloudfront.net", state: "Deployed",
                    detail: "www.example.com, example.com", problem: "",
                },
                {
                    kind: "ec2", id: WORKER, name: "worker-1", word: "server", found: true,
                    state: "stopped", detail: "t3.micro", problem: "",
                },
            ]);
            // Three pins of two kinds: the stack, and one call for each of the two kinds.
            const ran = reads().slice(count);
            expect(ran.map(({ args }) => args.slice(0, 2).join(" ")).sort()).toEqual([
                "cloudformation describe-stacks", "cloudfront list-distributions",
                "ec2 describe-instances",
            ]);
            const instances = ran.find(({ args }) => args[0] === "ec2");
            expect(option(instances ?? { args: [], aws_env: {} }, "--filters"))
                .toBe(`Name=instance-id,Values=${WEB},${WORKER}`);
        });

    it("says of a pinned thing that is gone that it was not found, until it is unpinned",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "full" });
            vi.useFakeTimers({ toFake: ["Date"] });
            await read("acme", "all");
            expect((await pin("acme", "rds-instances", "shop-db"))[0]).toBe(200);
            aws.live({ account: "full", gone: ["shop-db"] });
            past_kept();
            const count = reads().length;
            expect((await read("acme")).pinned).toEqual([{
                kind: "rds-instances", id: "shop-db", name: "shop-db", word: "database",
                found: false, state: "", detail: "", problem: "",
            }]);
            const database = reads().slice(count).find(({ args }) => args[0] === "rds");
            expect(option(database ?? { args: [], aws_env: {} }, "--filters"))
                .toBe("Name=db-instance-id,Values=shop-db");
            const [status, body] = await unpin("acme", "rds-instances", "shop-db");
            expect([status, live_of(body)?.pinned]).toEqual([200, []]);
            past_kept();
            const before = reads().length;
            expect((await read("acme")).pinned).toEqual([]);
            expect(reads_since(before)).toEqual(STACK);
        });

    it("says why a pinned thing's kind could not be read, and still shows the others",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "full" });
            vi.useFakeTimers({ toFake: ["Date"] });
            await read("acme", "all");
            await pin("acme", "ec2", WEB);
            await pin("acme", "s3", "shop-assets");
            aws.live({ account: "full", denied: ["ec2 describe-instances"] });
            past_kept();
            expect((await read("acme")).pinned.map((row) => [row.name, row.found, row.problem]))
                .toEqual([
                    ["web-1", false, "access denied: the profile may not run `aws ec2 " +
                        "describe-instances`"],
                    ["shop-assets", true, ""],
                ]);
        });
});

describe("the read of the whole account", () => {
    it("runs only when it is asked for, and answers each kind's rows", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "every", stacks: OWN, delay_ms: 60 });
        vi.useFakeTimers({ toFake: ["Date"] });
        await read("acme");
        vi.setSystemTime(Date.now() + 11_000);
        await read("acme", "refresh");
        past_kept();
        await read("acme");
        // Three default reads: the stack each time, its resources once, and no kind.
        expect(reads_since(0)).toEqual([...STACK, RESOURCES, ...STACK, ...STACK]);
        const count = reads().length;
        const live = await read("acme", "all");
        // The stack, one per kind, and ECS's two more.
        expect(reads().length - count).toBe(1 + KINDS.length + 2);
        expect(live.environments[0]?.resources).toHaveLength(4);
        expect(live.all?.time).toBe(live.time);
        const rows = Object.fromEntries(
            (live.all?.kinds ?? []).map((entry) => [entry.id, entry.items]),
        );
        const arn = `arn:aws:ecs:us-east-1:${PERSONAL_ACCOUNT}:service/shop`;
        expect(rows).toEqual({
            // The own stack is under its environment, not here.
            cloudformation: [{
                id: "legacy-network", name: "legacy-network",
                state: "UPDATE_ROLLBACK_COMPLETE", detail: "",
            }],
            ec2: [
                {
                    id: WEB, name: "web-1", state: "running", detail: "t3.small · 203.0.113.10",
                },
                { id: WORKER, name: "worker-1", state: "stopped", detail: "t3.micro" },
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
                id: DISTRIBUTION, name: "d111111abcdef8.cloudfront.net",
                state: "Deployed", detail: "www.example.com, example.com",
            }],
            route53: [{
                id: "Z0123456789ABCDEFGHIJ", name: "example.com.", state: "",
                detail: "12 records",
            }],
        });
        const kinds = live.all?.kinds ?? [];
        expect(kinds.filter((entry) => entry.global).map((entry) => entry.id))
            .toEqual(["s3", "cloudfront", "route53"]);
        expect(kinds.every((entry) => entry.problem === "" && !entry.more)).toBe(true);
        // A default ask after it answers no kind, and a refresh without `all` reads none.
        const after = reads().length;
        expect((await read("acme")).all).toBeNull();
        vi.setSystemTime(Date.now() + 11_000);
        expect((await read("acme", "refresh")).all).toBeNull();
        expect(reads_since(after)).toEqual(STACK);
        // His `Refresh` while it is open reads the whole account again.
        vi.setSystemTime(Date.now() + 11_000);
        expect((await read("acme", "refresh-all")).all?.kinds).toHaveLength(KINDS.length);
        expect(reads().length - after).toBe(1 + 1 + KINDS.length + 2);
    });

    it("names the profile and the region on every read, changes nothing, and runs at most "
        + "four calls at once", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "every", stacks: OWN, delay_ms: 150 });
        await read("acme", "all");
        await pin("acme", "ec2", WEB);
        await pin("acme", "rds-instances", "shop-db");
        await pin("acme", "rds-clusters", "shop-aurora");
        await pin("acme", "elasticbeanstalk", "shop-env");
        vi.useFakeTimers({ toFake: ["Date"] });
        past_kept();
        await read("acme");
        const ran = reads();
        // The whole account: two for the one environment, one per kind and ECS's two
        // more. The default read with four pinned kinds: the stack, and one per kind.
        expect(ran.length).toBe(2 + KINDS.length + 2 + 1 + 4);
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
        // Every list is bounded; the three that are not are a named stack, twice, and ten
        // services.
        expect(ran.length - bounded.length).toBe(3);
        const narrowed = ran.filter(({ args }) => args.includes("--filters") ||
            args.includes("--environment-names")).map(({ args }) => args.slice(0, 2).join(" "));
        expect(narrowed.sort()).toEqual([
            "ec2 describe-instances", "elasticbeanstalk describe-environments",
            "rds describe-db-clusters", "rds describe-db-instances",
        ]);
        expect(aws.most_at_once()).toBeGreaterThan(1);
        expect(aws.most_at_once()).toBeLessThanOrEqual(4);
    });

    it("keeps no password, no secret and no tag's value, in the answer or in the store",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "every", stacks: OWN });
            const first = await read("acme", "all");
            await pin("acme", "rds-instances", "shop-db");
            const answered = JSON.stringify([first, await read("acme", "all")]);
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
                pins: Record<string, PluginJson>;
            };
            expect(document.version).toBe(2);
            // The store keeps the default answer and the pins, and never the whole account.
            expect(live_of(document.live["acme"])).toMatchObject({
                account: PERSONAL_ACCOUNT, all: null,
            });
            expect(document.pins).toEqual({
                acme: [{ kind: "rds-instances", id: "shop-db", name: "shop-db" }],
            });
            expect(stored).not.toContain("resize-images");
        });

    it("answers every kind with no row and no problem for an account with nothing",
        async () => {
            await serve();
            await bind("acme");
            const live = await read("acme", "all");
            const kinds = live.all?.kinds ?? [];
            expect(kinds.map((entry) => entry.id)).toEqual(KINDS.map((entry) => entry.id));
            expect(kinds.every((entry) => entry.items.length === 0 && entry.problem === ""))
                .toBe(true);
            expect(live.environments.map((entry) => entry.state)).toEqual(["none"]);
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
        const live = await read("acme", "all");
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
        expect((live.all?.kinds ?? []).filter((entry) => entry.problem !== "")
            .map((entry) => entry.id)).toEqual(["ec2", "rds-clusters", "lambda", "s3"]);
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

describe("a pin", () => {
    /** Ten cloud stacks made outside Spinner, so that the account lists more than 24 things. */
    const ARCHIVES: NonNullable<LiveScenario["stacks"]> = Object.fromEntries(
        Array.from({ length: 10 }, (_, index) => [
            `shop-archive-${index + 1}`, { status: "CREATE_COMPLETE", resources: [] },
        ]),
    );

    it("is refused for a made-up id, for a thing of a Spinner stack and before the account "
        + "was read, and is kept once when asked twice", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "every", stacks: OWN });
        expect(await pin("acme", "rds-instances", "shop-db")).toEqual([409, {
            error: "The account was not read since the daemon started. Open `Everything " +
                "else in this account` and press `Refresh`, then pin.",
        }]);
        await read("acme", "all");
        const count = aws.calls().length;
        const none = "The last read of the account lists no such thing. Only a thing under " +
            "`Everything else in this account` can be pinned.";
        expect(await pin("acme", "rds-instances", "made-up-db")).toEqual([409, { error: none }]);
        expect(await pin("acme", "made-up-kind", "shop-db")).toEqual([409, { error: none }]);
        expect(await pin("acme", "rds-instances", "acme-prod-db")).toEqual([409, {
            error: "acme-prod-db is of the cloud stack acme-prod, which Spinner made for " +
                "acme. It shows under the environment prod and takes no pin.",
        }]);
        expect((await pin("acme", "cloudformation", "acme-prod"))[0]).toBe(409);
        expect((await call("POST", "/projects/acme/aws/pins", { kind: "ec2" }))[0]).toBe(400);
        expect((await pin("acme", "rds-instances", "shop-db"))[0]).toBe(200);
        const [status, body] = await pin("acme", "rds-instances", "shop-db");
        expect([status, live_of(body)?.pinned.map((row) => row.id)]).toEqual([200, ["shop-db"]]);
        // An id with a colon and slashes is unpinned by its path.
        const service = `arn:aws:ecs:us-east-1:${PERSONAL_ACCOUNT}:service/shop/api`;
        expect(live_of((await pin("acme", "ecs", service))[1])?.pinned.map((row) => row.name))
            .toEqual(["shop-db", "api"]);
        expect(live_of((await unpin("acme", "ecs", service))[1])?.pinned.map((row) => row.name))
            .toEqual(["shop-db"]);
        // Unpinning what is not pinned changes nothing, and no pin asked AWS anything.
        expect((await unpin("acme", "ecs", service))[0]).toBe(200);
        expect(aws.calls().length).toBe(count);
        expect(await pin("atlas", "rds-instances", "shop-db")).toEqual([409, {
            error: "atlas is not bound to an AWS profile yet.",
        }]);
    });

    it(`is refused past ${PINS_MAX} of a project`, async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "every", stacks: ARCHIVES });
        const live = await read("acme", "all");
        const things = (live.all?.kinds ?? []).flatMap((entry) =>
            entry.items.map((item) => ({ kind: entry.id, id: item.id })));
        expect(things.length).toBeGreaterThan(PINS_MAX);
        for (const thing of things.slice(0, PINS_MAX)) {
            expect((await pin("acme", thing.kind, thing.id))[0]).toBe(200);
        }
        const last = things[PINS_MAX] ?? { kind: "", id: "" };
        expect(await pin("acme", last.kind, last.id)).toEqual([409, {
            error: `acme has ${PINS_MAX} pinned things, which is the most. Unpin one first.`,
        }]);
        expect((await read("acme")).pinned).toHaveLength(PINS_MAX);
    });

    it("is read back from the store after a restart, and leaves with the account", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "full" });
        await read("acme", "all");
        await pin("acme", "cloudfront", DISTRIBUTION);
        await bed.restart();
        base = await bed.serve();
        expect((await read("acme")).pinned.map((row) => [row.id, row.state]))
            .toEqual([[DISTRIBUTION, "Deployed"]]);
        // Bound again to the same account, the pin stays; without a binding it is gone.
        await bind("acme");
        expect((await read("acme")).pinned).toHaveLength(1);
        expect((await call("DELETE", "/projects/acme/aws/binding"))[0]).toBe(200);
        await bind("acme");
        expect((await read("acme")).pinned).toEqual([]);
    });

    it("is absent from a store of version 2 that was written before the pins", async () => {
        await serve();
        await bind("acme");
        const file = join(bed.home.root, "plugins", "aws", "state.json");
        // SAFETY: the base wrote the plugin's document as JSON.
        const stored = JSON.parse(readFileSync(file, "utf8")) as {
            version: number; bindings: Record<string, PluginJson>;
        };
        await bed.restart();
        writeFileSync(file, JSON.stringify({ version: 2, bindings: stored.bindings }));
        base = await bed.serve();
        aws.live({ account: "full" });
        expect((await read("acme", "all")).pinned).toEqual([]);
        expect((await pin("acme", "s3", "shop-logs"))[0]).toBe(200);
        // SAFETY: as above.
        const after = JSON.parse(readFileSync(file, "utf8")) as {
            version: number; pins: Record<string, PluginJson>;
        };
        expect([after.version, after.pins]).toEqual([2, {
            acme: [{ kind: "s3", id: "shop-logs", name: "shop-logs" }],
        }]);
    });
});

describe("the two time bounds", () => {
    it("answers the kept read for 30 s, and a refresh reads again at most once in 10 s",
        async () => {
            await serve();
            await bind("acme");
            aws.live({ account: "full" });
            vi.useFakeTimers({ toFake: ["Date"] });
            const first = await read("acme", "all");
            const count = reads().length;
            // A second ask, and a refresh within 10 s: the kept answer, and no call.
            vi.setSystemTime(Date.now() + 5_000);
            expect(await read("acme", "all")).toEqual(first);
            expect(await read("acme", "refresh-all")).toEqual(first);
            expect(await read("acme")).toEqual({ ...first, all: null });
            expect(reads().length).toBe(count);
            // Past 10 s a refresh reads again; a plain ask still answers what is kept.
            vi.setSystemTime(Date.now() + 6_000);
            const second = await read("acme", "refresh-all");
            expect(second.time > first.time).toBe(true);
            expect(reads().length).toBe(2 * count);
            expect(await read("acme", "all")).toEqual(second);
            expect(reads().length).toBe(2 * count);
            // Past 30 s a plain ask reads again.
            past_kept();
            expect((await read("acme", "all")).time > second.time).toBe(true);
            expect(reads().length).toBe(3 * count);
        });

    it("answers the kept default read after a restart, from the store", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "full", stacks: OWN });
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
            const live = await read("acme", "all");
            expect(live.sign_in).toEqual({
                state: "mismatch", found: WORK_ACCOUNT,
                detail: `The profile personal is now in account ${WORK_ACCOUNT}. This ` +
                    `project was bound to ${PERSONAL_ACCOUNT}.`,
            });
            expect([live.time, live.environments, live.pinned, live.all])
                .toEqual(["", [], [], null]);
            const after = aws.calls().slice(before).map(({ args }) => args.slice(0, 2).join(" "));
            expect(after).toEqual(["sts get-caller-identity"]);
        });

    it("says that the sign-in ended, with its kind, and reads nothing", async () => {
        await serve();
        await bind("acme");
        aws.live({ account: "full" });
        aws.change("personal", { ...two_accounts()["personal"], state: "expired" });
        const before = aws.calls().length;
        const live = await read("acme", "refresh");
        expect(live).toMatchObject({
            kind: "sso", sign_in: { state: "expired" }, time: "", pinned: [], all: null,
            environments: [],
        });
        expect(aws.calls().slice(before).map(({ args }) => args.slice(0, 2).join(" ")))
            .toEqual(["sts get-caller-identity"]);
        // Live again: the next ask reads, with no wait for a bound.
        aws.change("personal", { ...two_accounts()["personal"] });
        expect((await read("acme")).environments).toHaveLength(1);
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
        expect(await call("GET", "/projects/atlas/aws/live/all"))
            .toEqual([200, { bound: false }]);
        expect(await call("POST", "/projects/atlas/aws/live/refresh"))
            .toEqual([200, { bound: false }]);
        expect(await unpin("atlas", "ec2", WEB)).toEqual([200, { bound: false }]);
        expect(aws.calls()).toEqual([]);
    });

    it("has no route while the plugin is off", async () => {
        await serve(false);
        expect((await call("GET", "/projects/acme/aws/live"))[0]).toBe(404);
        expect((await call("GET", "/projects/acme/aws/live/all"))[0]).toBe(404);
        expect((await call("POST", "/projects/acme/aws/live/refresh"))[0]).toBe(404);
        expect((await pin("acme", "ec2", WEB))[0]).toBe(404);
        expect((await unpin("acme", "ec2", WEB))[0]).toBe(404);
        expect(aws.calls()).toEqual([]);
    });
});

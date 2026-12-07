// Goal: what the `AWS` group of the Services panel says for each state of the live read:
// what it shows by default (what needs a look, one row per environment, the pinned
// things, each thing once), the words and the mark of each state, the rows of a Spinner
// stack and of a kind, the fold at 8 rows, the kinds with nothing, a kind that could not
// be read, the head's age, and what stands in place of the lists when the account check
// did not pass.
// Method: the pure functions of `live.ts` on answers as the daemon half sends them.
import { describe, expect, it } from "vitest";

import { SIGN_IN_HELP } from "../protocol/aws.ts";
import {
    live_of, type AwsLive, type AwsLiveEnvironment, type AwsLiveKind, type AwsLivePinned,
} from "../protocol/live.ts";
import { plugin } from "./index.ts";
import {
    ROWS_FOLDED, ageWords, checkLine, emptyHead, environmentRow, everythingHead, folded,
    groupParts, isPinned, itemRow, kindHead, kindParts, pinLabel, pinnedRow, problemLine,
    resourceRow, stateLine, typeWords, whereLine,
} from "./live.ts";

function kind(change: Partial<AwsLiveKind>): AwsLiveKind {
    return {
        id: "ec2", label: "EC2 instances", global: false, items: [], more: false, problem: "",
        ...change,
    };
}

const WEB = { id: "i-0a1b2c3d4e5f60001", name: "web-1", state: "running", detail: "t3.small" };
const LIVE: AwsLive = {
    profile: "personal", account: "111122223333", region: "us-east-1", kind: "login",
    sign_in: { state: "live", arn: "arn:aws:iam::111122223333:user/sam" },
    time: "2026-12-07T10:00:00.000Z", environments: [], pinned: [],
    all: { time: "2026-12-07T10:00:00.000Z", kinds: [kind({ items: [WEB] })] },
};

function environment(change: Partial<AwsLiveEnvironment>): AwsLiveEnvironment {
    return {
        name: "prod", protected: true, stack: "acme-prod", state: "ok",
        status: "UPDATE_COMPLETE", changed: "2026-11-02T09:00:00Z", more: false, problem: "",
        resources: [
            {
                id: "Db", type: "AWS::RDS::DBInstance", physical: "acme-prod-db",
                status: "CREATE_COMPLETE",
            },
            {
                id: "Assets", type: "AWS::S3::Bucket", physical: "acme-prod-assets",
                status: "UPDATE_COMPLETE",
            },
        ],
        ...change,
    };
}

const NO_STACK = environment({
    name: "staging", protected: false, stack: "acme-staging", state: "none", status: "",
    changed: "", resources: [],
});

function pinned(change: Partial<AwsLivePinned>): AwsLivePinned {
    return {
        kind: "rds-instances", id: "shop-db", name: "shop-db", word: "database", found: true,
        state: "available", detail: "postgres 16.4 · db.t4g.micro", problem: "", ...change,
    };
}

const SITE = pinned({
    kind: "cloudfront", id: "E1ABCDEF234567", name: "d111111abcdef8.cloudfront.net",
    word: "distribution", state: "Deployed", detail: "www.example.com",
});

/** The names of each list of the default view, in the order the group draws them. */
function lists(live: Pick<AwsLive, "environments" | "pinned">): Record<string, string[]> {
    const parts = groupParts(live);
    return {
        needs: [...parts.needs.environments, ...parts.needs.pinned].map((row) => row.name),
        environments: parts.environments.map((row) => row.name),
        pinned: parts.pinned.map((row) => row.name),
    };
}

describe("what the group shows by default", () => {
    it("is one quiet row per environment when nothing is pinned and no stack exists", () => {
        const live = { environments: [NO_STACK, { ...NO_STACK, name: "prod" }], pinned: [] };
        expect(lists(live)).toEqual({ needs: [], environments: ["staging", "prod"], pinned: [] });
        expect(environmentRow(NO_STACK)).toEqual({
            name: "staging", protected: false, stack: "acme-staging", none: true,
            state: { mark: null, words: "", raw: "" }, detail: "no cloud stack yet",
            resources: [],
        });
    });

    it("is one row for an environment with a stack: its state and the count of its resources",
        () => {
            const row = environmentRow(environment({}));
            expect(row).toMatchObject({
                name: "prod", protected: true, none: false, detail: "2 resources",
                state: { mark: null, words: "ok", raw: "UPDATE_COMPLETE" },
            });
            expect(row.resources.map((resource) => resource.name)).toEqual(["database", "bucket"]);
            expect(environmentRow(environment({ resources: [], more: false })).detail)
                .toBe("0 resources");
            const one = environment({}).resources.slice(0, 1);
            expect(environmentRow(environment({ resources: one, more: true })).detail)
                .toBe("1 resource or more");
            expect(lists({ environments: [NO_STACK, environment({})], pinned: [SITE] })).toEqual({
                needs: [], environments: ["staging", "prod"],
                pinned: ["d111111abcdef8.cloudfront.net"],
            });
        });

    it("words a pinned thing as its name, its kind in one word, its state and one detail",
        () => {
            expect(pinnedRow(pinned({}))).toEqual({
                key: "rds-instances shop-db", pin: { kind: "rds-instances", id: "shop-db" },
                name: "shop-db", word: "database", nameTitle: "shop-db",
                state: { mark: null, words: "available", raw: "" },
                detail: "postgres 16.4 · db.t4g.micro",
            });
            expect(pinnedRow(SITE)).toMatchObject({
                nameTitle: "d111111abcdef8.cloudfront.net (E1ABCDEF234567)",
                word: "distribution", state: { mark: null, words: "deployed" },
            });
        });

    it("keeps a pinned thing that is gone with the pins, as `not found`", () => {
        const gone = pinned({ found: false, state: "", detail: "" });
        expect(pinnedRow(gone)).toMatchObject({
            name: "shop-db", detail: "", state: { mark: "plain", words: "not found", raw: "" },
        });
        expect(lists({ environments: [], pinned: [gone] }))
            .toEqual({ needs: [], environments: [], pinned: ["shop-db"] });
    });

    it("names the pin's control for a screen reader, and knows what is pinned", () => {
        expect(pinLabel("shop-db", false)).toBe("Pin shop-db");
        expect(pinLabel("shop-db", true)).toBe("Unpin shop-db");
        expect(isPinned([SITE], "cloudfront", "E1ABCDEF234567")).toBe(true);
        expect(isPinned([SITE], "s3", "E1ABCDEF234567")).toBe(false);
    });

    it("counts the whole account only once it was read", () => {
        expect(everythingHead(null)).toBe("Everything else in this account");
        expect(everythingHead(LIVE.all)).toBe("Everything else in this account · 1");
        const more = { time: "", kinds: [kind({ items: [WEB, WEB], more: true }), kind({})] };
        expect(everythingHead(more)).toBe("Everything else in this account · 2 or more");
    });
});

describe("what needs a look", () => {
    it("is each environment whose stack is not settled well, with the state's mark", () => {
        const cases: [Partial<AwsLiveEnvironment>, string, string, string][] = [
            [{ state: "failed", status: "UPDATE_ROLLBACK_FAILED" }, "failed", "failed",
                "2 resources"],
            [{ state: "in-progress", status: "UPDATE_IN_PROGRESS" }, "working", "in progress",
                "2 resources"],
            [{ state: "unknown", status: "", resources: [], problem: "access denied" }, "seen",
                "could not read", "access denied"],
            [{ resources: [], problem: "AWS did not answer in 15 s" }, "", "ok",
                "could not read its resources: AWS did not answer in 15 s"],
        ];
        for (const [change, mark, words, detail] of cases) {
            const entry = environment(change);
            const row = environmentRow(entry);
            expect([row.state.mark ?? "", row.state.words, row.detail])
                .toEqual([mark, words, detail]);
            expect(lists({ environments: [entry, NO_STACK], pinned: [] }))
                .toEqual({ needs: ["prod"], environments: ["staging"], pinned: [] });
        }
    });

    it("counts the resources of a stack that are not ok", () => {
        const failed = {
            id: "Queue", type: "AWS::SQS::Queue", physical: "", status: "CREATE_FAILED",
        };
        const entry = environment({
            state: "failed", status: "ROLLBACK_COMPLETE",
            resources: [...environment({}).resources, failed],
        });
        expect(environmentRow(entry).detail).toBe("3 resources · 1 not ok");
    });

    it("is each pinned thing whose state is not the good one, with the state's mark", () => {
        const cases: [Partial<AwsLivePinned>, string, string][] = [
            [{ state: "stopped" }, "plain", "stopped"],
            [{ state: "failed" }, "failed", "failed"],
            [{ state: "not all running" }, "seen", "not all running"],
            [{ state: "InProgress" }, "working", "deploying"],
            [{ state: "modifying" }, "working", "modifying"],
            [{ state: "maintenance" }, "seen", "maintenance"],
            [{ found: false, state: "", detail: "", problem: "access denied" }, "seen",
                "could not read"],
        ];
        for (const [change, mark, words] of cases) {
            const entry = pinned(change);
            const { state } = pinnedRow(entry);
            expect([state.mark, state.words]).toEqual([mark, words]);
            expect(lists({ environments: [environment({})], pinned: [entry, SITE] })).toEqual({
                needs: ["shop-db"], environments: ["prod"],
                pinned: ["d111111abcdef8.cloudfront.net"],
            });
        }
        expect(pinnedRow(pinned({ problem: "access denied" })).detail).toBe("access denied");
    });

    it("lists a thing once: in what needs a look, or in its own list, never in both", () => {
        const live = {
            environments: [
                environment({ state: "failed", status: "UPDATE_FAILED" }), NO_STACK,
                environment({ name: "demo", stack: "acme-demo" }),
            ],
            pinned: [pinned({ state: "stopped" }), SITE, pinned({ id: "old-db", found: false })],
        };
        const parts = groupParts(live);
        const keys = [
            ...parts.needs.environments, ...parts.environments,
        ].map((row) => row.name).concat(
            [...parts.needs.pinned, ...parts.pinned].map((row) => row.key),
        );
        expect(keys).toHaveLength(6);
        expect(new Set(keys).size).toBe(6);
        expect(parts.needs.environments.map((row) => row.name)).toEqual(["prod"]);
        expect(parts.needs.pinned.map((row) => row.key)).toEqual(["rds-instances shop-db"]);
        // A thing without a state, as a bucket, has no state to look at.
        const bucket = pinned({ kind: "s3", id: "shop-assets", name: "shop-assets", state: "" });
        expect(lists({ environments: [], pinned: [bucket] }).needs).toEqual([]);
    });
});

describe("a state in plain words", () => {
    it("has no mark when it is the good one", () => {
        for (const state of ["running", "available", "ACTIVE", "Deployed", "Ready", "RUNNING"]) {
            expect([state, stateLine(state).mark]).toEqual([state, null]);
        }
        expect(stateLine("ACTIVE")).toEqual({ mark: null, words: "active", raw: "" });
        expect(stateLine("")).toEqual({ mark: null, words: "", raw: "" });
    });

    it("has the mark without a colour when the thing is at rest", () => {
        expect(stateLine("stopped")).toEqual({ mark: "plain", words: "stopped", raw: "" });
        expect(stateLine("Disabled").mark).toBe("plain");
        expect(stateLine("terminated").mark).toBe("plain");
    });

    it("has the mark that turns while AWS works on the thing", () => {
        expect(stateLine("pending")).toEqual({ mark: "working", words: "pending", raw: "" });
        expect(stateLine("backing-up").words).toBe("backing up");
        expect(stateLine("OPERATION_IN_PROGRESS")).toEqual({
            mark: "working", words: "in progress", raw: "OPERATION_IN_PROGRESS",
        });
        expect(stateLine("InProgress")).toEqual({ mark: "working", words: "deploying", raw: "" });
        expect(stateLine("Launching").mark).toBe("working");
    });

    it("says failed, with the failure's mark", () => {
        expect(stateLine("failed")).toEqual({ mark: "failed", words: "failed", raw: "" });
        expect(stateLine("CREATE_FAILED").words).toBe("failed");
        expect(stateLine("incompatible-parameters"))
            .toEqual({ mark: "failed", words: "failed: incompatible parameters", raw: "" });
    });

    it("shows a word it does not know as it is, with the mark of a state to look at", () => {
        expect(stateLine("maintenance")).toEqual({ mark: "seen", words: "maintenance", raw: "" });
    });

    it("words a status of CloudFormation, with the status beside it", () => {
        expect(stateLine("UPDATE_COMPLETE"))
            .toEqual({ mark: null, words: "ok", raw: "UPDATE_COMPLETE" });
        expect(stateLine("UPDATE_ROLLBACK_COMPLETE"))
            .toEqual({ mark: "failed", words: "failed", raw: "UPDATE_ROLLBACK_COMPLETE" });
        expect(stateLine("DELETE_IN_PROGRESS").words).toBe("in progress");
        expect(stateLine("DELETE_COMPLETE"))
            .toEqual({ mark: "plain", words: "deleted", raw: "DELETE_COMPLETE" });
    });
});

describe("the rows", () => {
    it("word a resource's type where the plugin knows it, and keep its own name otherwise",
        () => {
            expect(typeWords("AWS::RDS::DBInstance")).toBe("database");
            expect(typeWords("AWS::EC2::SecurityGroup")).toBe("security group");
            expect(typeWords("AWS::EC2::VPC")).toBe("network");
            expect(typeWords("AWS::SQS::Queue")).toBe("AWS::SQS::Queue");
            expect(resourceRow({
                id: "Db", type: "AWS::RDS::DBInstance", physical: "acme-prod-db",
                status: "CREATE_COMPLETE",
            })).toEqual({
                key: "Db", name: "database", nameTitle: "AWS::RDS::DBInstance",
                state: { mark: null, words: "ok", raw: "CREATE_COMPLETE" },
                detail: "Db · acme-prod-db",
            });
        });

    it("show a kind's entry as its name, its state and one detail, with the id in the title",
        () => {
            expect(itemRow(WEB)).toEqual({
                key: WEB.id, name: "web-1", nameTitle: "web-1 (i-0a1b2c3d4e5f60001)",
                state: { mark: null, words: "running", raw: "" }, detail: "t3.small",
            });
            expect(itemRow({ id: "shop-db", name: "shop-db", state: "", detail: "" }).nameTitle)
                .toBe("shop-db");
        });

    it("fold at 8, and say how many more there are", () => {
        const rows = Array.from({ length: 11 }, (_, index) => index);
        expect(folded(rows, false)).toEqual({ shown: rows.slice(0, ROWS_FOLDED), more: 3 });
        expect(folded(rows, true)).toEqual({ shown: rows, more: 0 });
        expect(folded(rows.slice(0, 8), false)).toEqual({ shown: rows.slice(0, 8), more: 0 });
    });
});

describe("the whole account", () => {
    it("show the kinds with something and the ones that failed, and fold the empty ones",
        () => {
            const kinds = [
                kind({ items: [WEB] }),
                kind({ id: "lambda", label: "Lambda functions" }),
                kind({ id: "s3", label: "S3 buckets", problem: "access denied" }),
                kind({ id: "amplify", label: "Amplify apps" }),
            ];
            const parts = kindParts(kinds);
            expect(parts.shown.map((entry) => entry.id)).toEqual(["ec2", "s3"]);
            expect(parts.empty).toEqual(["Lambda functions", "Amplify apps"]);
            expect(emptyHead(parts.empty)).toBe("nothing in: 2 kinds");
            expect(emptyHead(["Amplify apps"])).toBe("nothing in: 1 kind");
        });

    it("head a kind with its count, and say once why one could not be read", () => {
        expect(kindHead(kind({ items: [WEB, WEB] }))).toBe("EC2 instances · 2");
        expect(kindHead(kind({ items: [WEB], more: true }))).toBe("EC2 instances · 1 or more");
        expect(kindHead(kind({ problem: "access denied" }))).toBe("EC2 instances");
        expect(problemLine("AWS did not answer in 15 s"))
            .toBe("could not read: AWS did not answer in 15 s");
    });
});

describe("the head", () => {
    it("says where the kinds of the whole account were read, and which have no region", () => {
        expect(whereLine("us-east-1"))
            .toBe("in us-east-1; S3, CloudFront and Route 53 are global");
    });

    it("says how long ago AWS was read", () => {
        const read = Date.parse(LIVE.time);
        expect(ageWords(LIVE.time, read + 3_000)).toBe("read just now");
        expect(ageWords(LIVE.time, read + 47_000)).toBe("read 40 s ago");
        expect(ageWords(LIVE.time, read + 125_000)).toBe("read 2 min ago");
        expect(ageWords(LIVE.time, read + 3 * 3_600_000)).toBe("read 3 h ago");
        expect(ageWords("", read)).toBe("");
    });
});

describe("the account check", () => {
    it("lets the lists show when the sign-in is live", () => {
        expect(checkLine(LIVE)).toBeNull();
    });

    it("says the one sentence of an ended sign-in, with the button of the project's page",
        () => {
            const ended = { ...LIVE, sign_in: { state: "expired", detail: "expired" } as const };
            expect(checkLine(ended)).toEqual({
                mark: "seen", words: "The sign-in of personal has ended.", detail: "",
                repair: { kind: "button", label: "Sign in again" },
            });
            expect(checkLine({ ...ended, kind: "other" })?.repair)
                .toEqual({ kind: "help", text: SIGN_IN_HELP });
        });

    it("refuses another account with both ids, and says that nothing was read", () => {
        const detail = "The profile personal is now in account 444455556666. This project " +
            "was bound to 111122223333.";
        const other = {
            ...LIVE, sign_in: { state: "mismatch", found: "444455556666", detail } as const,
        };
        expect(checkLine(other)).toEqual({
            mark: "failed", detail: "", repair: null,
            words: `${detail} Nothing was read. Bind the project again on its page.`,
        });
    });

    it("says that AWS did not say who the profile is", () => {
        const unknown = { ...LIVE, sign_in: { state: "unknown", detail: "no network" } as const };
        expect(checkLine(unknown)?.words).toBe(
            "AWS did not say who the profile personal is (no network). Nothing was read.",
        );
    });
});

describe("the route's answer", () => {
    it("is read as it was sent, and a project that is not bound reads as none", () => {
        expect(live_of(LIVE)).toEqual(LIVE);
        expect(live_of({ bound: false })).toBeNull();
        expect(live_of("no")).toBeNull();
    });

    it("is drawn by the slot of the Services panel", () => {
        expect(plugin.ServicesSection).toBeDefined();
    });
});

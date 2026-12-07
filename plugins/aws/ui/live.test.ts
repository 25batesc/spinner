// Goal: what the `AWS` group of the Services panel says for each state of the live read:
// the words and the mark of each state, the rows of a Spinner stack and of a kind, the
// fold at 8 rows, the kinds with nothing, a kind that could not be read, the head's age,
// and what stands in place of the lists when the account check did not pass.
// Method: the pure functions of `live.ts` on answers as the daemon half sends them.
import { describe, expect, it } from "vitest";

import { SIGN_IN_HELP } from "../protocol/aws.ts";
import { live_of, type AwsLive, type AwsLiveKind } from "../protocol/live.ts";
import { plugin } from "./index.ts";
import {
    ROWS_FOLDED, ageWords, checkLine, emptyHead, environmentLine, folded, itemRow, kindHead,
    kindParts, problemLine, resourceRow, stateLine, typeWords, whereLine,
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
    time: "2026-12-07T10:00:00.000Z", environments: [], kinds: [kind({ items: [WEB] })],
};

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

describe("the two parts", () => {
    it("say an environment's stack state, or that it has none yet", () => {
        const base = { name: "prod", stack: "acme-prod", resources: [], more: false };
        expect(environmentLine({ ...base, state: "none", status: "", problem: "" }).none)
            .toBe(true);
        expect(environmentLine({
            ...base, state: "ok", status: "UPDATE_COMPLETE", problem: "",
        })).toEqual({
            none: false, problem: "",
            state: { mark: null, words: "ok", raw: "UPDATE_COMPLETE" },
        });
        expect(environmentLine({
            ...base, state: "unknown", status: "", problem: "access denied",
        })).toEqual({
            none: false, problem: "access denied",
            state: { mark: "seen", words: "could not read", raw: "" },
        });
    });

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
    it("says where the kinds were read, and which have no region", () => {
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

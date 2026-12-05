// Goal: what the AWS section says in each of its states, and what the settings list.
// Method: the pure functions of `aws.ts` on the statuses the daemon half answers.
import { describe, expect, it } from "vitest";
import type { ProjectView } from "@spinner/protocol";

import { status_of, type AwsBinding, type AwsStatus } from "../protocol/aws.ts";
import { plan_of, type AwsPlan, type AwsStackRead } from "../protocol/plans.ts";
import {
    activeLine, agentsConfirmLabel, agentsSentence, applyLine, boundProjects, confirmLabel,
    endedWords, planLabel, repairOf, sectionKind, signInLine, stackLine,
} from "./aws.ts";
import { plugin } from "./index.ts";

const PERSONAL: AwsBinding = {
    profile: "personal", account: "111122223333", sso: true, region: "us-east-1",
    arn: "arn:aws:sts::111122223333:assumed-role/admin/sam", bound: "2026-12-04T21:00:00.000Z",
};
const READ = {
    profile: "personal-read", account: "111122223333", sso: true,
    arn: "arn:aws:sts::111122223333:assumed-role/read/sam",
};
const CLI = "aws-cli/2.31.0";

describe("the section's three faces", () => {
    it("says the CLI is missing, that the project is not bound, or shows the binding", () => {
        expect(sectionKind({ cli: null, binding: null })).toBe("no-cli");
        expect(sectionKind({ cli: CLI, binding: null })).toBe("unbound");
        expect(sectionKind({ cli: CLI, binding: PERSONAL })).toBe("bound");
        // A bound project whose CLI went away still shows what it is bound to.
        expect(sectionKind({ cli: null, binding: PERSONAL })).toBe("bound");
    });

    it("reads the route's JSON, and takes a broken binding as none", () => {
        const sent: AwsStatus = {
            cli: CLI, binding: { ...PERSONAL, agents: READ }, sign_in: { state: "live", arn: "a" },
            agents_sign_in: { state: "expired", detail: "Token has expired" },
        };
        expect(status_of(sent)).toEqual(sent);
        expect(status_of({ cli: CLI, binding: { profile: "personal" } }))
            .toEqual({ cli: CLI, binding: null });
        expect(status_of("no")).toBeNull();
    });
});

describe("the buttons that act", () => {
    it("name the account, and the project or the profile", () => {
        expect(confirmLabel("111122223333", "acme")).toBe("Use account 111122223333 for acme");
        expect(agentsConfirmLabel("personal-read", "111122223333"))
            .toBe("Agents use personal-read in account 111122223333");
    });
});

describe("which profile agents use", () => {
    it("says the same profile, with what that means, or the read-only one", () => {
        expect(agentsSentence(PERSONAL)).toBe(
            "Agents use the same profile as Spinner: what they may change is what this " +
                "profile may change.",
        );
        expect(agentsSentence({ ...PERSONAL, agents: READ }))
            .toBe("Agents use personal-read (read-only).");
    });
});

describe("the state of a sign-in", () => {
    it("is plain words, with a mark only where something is wrong", () => {
        expect(signInLine({ state: "live", arn: PERSONAL.arn }))
            .toEqual({ mark: null, words: "Signed in", detail: PERSONAL.arn });
        expect(signInLine({ state: "expired", detail: "Token has expired" }).mark).toBe("seen");
        expect(signInLine({ state: "unknown", detail: "no network" }).words)
            .toBe("Could not check");
        const mismatch = "The profile personal is now in account 444455556666. This project " +
            "was bound to 111122223333.";
        expect(signInLine({ state: "mismatch", found: "444455556666", detail: mismatch }))
            .toEqual({ mark: "failed", words: "Another account", detail: mismatch });
        expect(signInLine(undefined).words).toBe("Not checked yet");
    });

    it("is repaired by `aws sso login` as a fix for an Identity Center profile", () => {
        const ended = { state: "expired" as const, detail: "Token has expired" };
        expect(repairOf(PERSONAL, ended, false)).toEqual({
            kind: "fix", command: "aws sso login --profile personal", line: "aws.sign-in",
        });
        expect(repairOf(READ, ended, true)).toEqual({
            kind: "fix", command: "aws sso login --profile personal-read",
            line: "aws.agents-sign-in",
        });
        expect(repairOf({ ...PERSONAL, sso: false }, ended, false)?.kind).toBe("help");
        expect(repairOf(PERSONAL, { state: "live", arn: PERSONAL.arn }, false)).toBeNull();
    });
});

describe("the settings list", () => {
    it("names each bound project with its profile and account", () => {
        const project = (name: string, plugins?: ProjectView["plugins"]): ProjectView => ({
            name, path: `/home/fixture/${name}/spinner.yaml`, source: "home", repos: [],
            services: [], repo_bases: [], ...(plugins === undefined ? {} : { plugins }),
        });
        const projects = [
            project("webshop", { aws: {
                profile: "work", account: "444455556666", region: "eu-west-1",
                agents_profile: "work-read",
            } }),
            project("arena"),
            project("acme", { aws: {
                profile: "personal", account: "111122223333", region: "us-east-1",
            } }),
        ];
        expect(boundProjects(projects)).toEqual([
            { name: "acme", profile: "personal", account: "111122223333", agentsProfile: null },
            {
                name: "webshop", profile: "work", account: "444455556666",
                agentsProfile: "work-read",
            },
        ]);
    });
});

describe("the plugin", () => {
    it("fills the project section and the settings section, under the daemon half's id", () => {
        expect(plugin.id).toBe("aws");
        expect(plugin.ProjectSection).toBeDefined();
        expect(plugin.SettingsSection).toBeDefined();
    });
});

describe("an environment in the section", () => {
    const plan = (change: Partial<AwsPlan> = {}): AwsPlan => {
        const stored = plan_of({
            id: "p-3", project: "arena", environment: "staging", profile: "personal",
            account: "111122223333", region: "us-east-1", state: "waiting", approval: "a-2",
            commit: "4f2a9c1d0b7e", time: "2026-12-04T14:00:00Z",
            items: [{ id: "Db", type: "AWS::RDS::DBInstance", action: "add" }],
        });
        if (stored === null) {
            throw new Error("the plan of the test does not read");
        }
        return { ...stored, ...change };
    };

    it("words the cloud stack's state, with a mark only where something moves or is wrong",
        () => {
            const read = (state: AwsStackRead["state"], status = "", detail = ""): AwsStackRead => (
                { state, status, detail, outputs: [], time: "2026-12-04T14:00:00Z" }
            );
            expect(stackLine(undefined)).toEqual({ mark: null, words: "not read yet", detail: "" });
            expect(stackLine(read("none"))).toEqual({ mark: null, words: "none yet", detail: "" });
            expect(stackLine(read("in-progress", "CREATE_IN_PROGRESS")))
                .toEqual({ mark: "working", words: "in progress", detail: "CREATE_IN_PROGRESS" });
            expect(stackLine(read("ok", "UPDATE_COMPLETE")))
                .toEqual({ mark: null, words: "ok", detail: "UPDATE_COMPLETE" });
            expect(stackLine(read("failed", "ROLLBACK_COMPLETE")).mark).toBe("failed");
            expect(stackLine(read("unknown", "", "aws did not answer in time")))
                .toEqual({ mark: "seen", words: "could not read",
                    detail: "aws did not answer in time" });
        });

    it("names the profile and the account on the button that plans", () => {
        expect(planLabel("staging", { profile: "personal", account: "111122223333" }))
            .toBe("Plan staging with personal (111122223333)");
    });

    it("says what a plan that holds the environment does, and offers Review while it waits",
        () => {
            expect(activeLine(plan())).toEqual({
                mark: "needs", review: "a-2", events: [],
                words: "Plan p-3 waits for you: 1 add, no change, no replacement, no removal.",
            });
            expect(activeLine(plan({ replaces: "p-2" })).words).toBe("Plan p-3 waits for " +
                "you: 1 add, no change, no replacement, no removal. It replaced p-2.");
            expect(activeLine(plan({ state: "planning" })))
                .toMatchObject({ mark: "working", review: "",
                    words: "Planning p-3 with personal (111122223333)…" });
            const applying = plan({ state: "applying", events: ["Db CREATE_IN_PROGRESS"] });
            expect(activeLine(applying)).toEqual({
                mark: "working", review: "", events: ["Db CREATE_IN_PROGRESS"],
                words: "Applying p-3 with personal (111122223333)…",
            });
        });

    it("says the last apply in one line: when, the commit, who asked", () => {
        const applied = plan({ state: "applied", finished: "2026-12-04T14:05:00" });
        expect(applyLine(applied)).toBe("p-3 · 4 Dec 14:05 · commit 4f2a9c1 · asked by you");
        const asked: AwsPlan = {
            ...applied, source: "worktree",
            asked_by: { kind: "agent", session: "s17-db", agent: "lead" },
        };
        expect(applyLine(asked)).toBe(
            "p-3 · 4 Dec 14:05 · a session's worktree at 4f2a9c1 · asked by lead of s17-db",
        );
    });

    it("words how a plan ended without an apply", () => {
        expect((["no-changes", "refused", "declined", "expired"] as const)
            .map((state) => endedWords(plan({ state })))).toEqual([
            "no changes", "refused by Spinner", "refused by you", "not answered in time",
        ]);
        expect(endedWords(plan({ state: "replaced", replaced_by: "p-4" })))
            .toBe("replaced by p-4");
    });
});

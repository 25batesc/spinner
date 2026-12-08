// Goal: what the AWS section says in each of its states, and what the settings list.
// Method: the pure functions of `aws.ts` on the statuses the daemon half answers.
import { describe, expect, it } from "vitest";
import type { ProjectView } from "@spinner/protocol";

import {
    SIGN_IN_HELP, ended_of, status_of, type AwsBinding, type AwsIdentity, type AwsStatus,
} from "../protocol/aws.ts";
import { plan_of, type AwsPlan, type AwsStackRead } from "../protocol/plans.ts";
import {
    accessSentence, activeLine, agentsBeforeSentence, agentsConfirmLabel, applyLine,
    boundProjects, buttonNames, confirmLabel, endedLine, endedWords, fixLine, identityWords,
    onlySentence, planLabel, rootSentence, sectionKind, signInLine, stackLine, stepTitle,
} from "./aws.ts";
import { plugin } from "./index.ts";

const PERSONAL: AwsBinding = {
    profile: "personal", account: "111122223333", kind: "sso", region: "us-east-1",
    arn: "arn:aws:sts::111122223333:assumed-role/admin/sam", bound: "2026-12-04T21:00:00.000Z",
};
const READ: AwsIdentity = {
    profile: "personal-read", account: "111122223333", kind: "sso",
    arn: "arn:aws:sts::111122223333:assumed-role/read/sam",
};
const ROOT = "arn:aws:iam::111122223333:root";
/** The two profiles of IAM Identity Center a project is bound to: one changes, one reads. */
const TEAM: AwsBinding = {
    ...PERSONAL, profile: "team",
    arn: "arn:aws:sts::111122223333:assumed-role/" +
        "AWSReservedSSO_PowerUserAccess_0123456789abcdef/sam",
};
const TEAM_READ: AwsIdentity = {
    profile: "team-read", account: "111122223333", kind: "sso",
    arn: "arn:aws:sts::111122223333:assumed-role/" +
        "AWSReservedSSO_ReadOnlyAccess_fedcba9876543210/sam",
};
/** The sentence the operator's own CLI printed for an ended `aws login` session. */
const CLI_ENDED = "aws: [ERROR]: Your session has expired. Please reauthenticate using " +
    "'aws login'.";
const BUTTON = { kind: "button", label: "Sign in again" };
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

describe("who a profile is, in plain words", () => {
    it("says the permission set and the user of an IAM Identity Center role, without the "
        + "account and the role's id", () => {
        expect(identityWords(TEAM.arn)).toBe("PowerUserAccess as sam");
        expect(identityWords(TEAM_READ.arn)).toBe("ReadOnlyAccess as sam");
        // A permission set's name may hold `_`, and so does what AWS puts after it.
        expect(identityWords("arn:aws:sts::111122223333:assumed-role/" +
            "AWSReservedSSO_Data_Readers_0123456789abcdef/sam@example.com"))
            .toBe("Data_Readers as sam@example.com");
    });

    it("says the root user, an IAM user and another assumed role", () => {
        expect(identityWords(ROOT)).toBe("root user");
        expect(identityWords("arn:aws:iam::111122223333:user/sam")).toBe("IAM user sam");
        expect(identityWords(PERSONAL.arn)).toBe("role admin");
        expect(identityWords("arn:aws-us-gov:sts::111122223333:assumed-role/deploy/ci"))
            .toBe("role deploy");
    });

    it("shows anything else as it is", () => {
        const federated = "arn:aws:sts::111122223333:federated-user/sam";
        expect(identityWords(federated)).toBe(federated);
        expect(identityWords("")).toBe("");
    });
});

describe("the choose step and the confirm step", () => {
    it("have one name each for the two profiles", () => {
        expect(stepTitle("project", "acme")).toBe("Choose the profile Spinner uses for acme");
        expect(stepTitle("agents", "acme"))
            .toBe("Choose the read-only profile for agents of acme");
    });

    it("confirm with a button that names the account, or the agents' role", () => {
        expect(confirmLabel("111122223333", "acme")).toBe("Use account 111122223333 for acme");
        expect(agentsConfirmLabel("team-read", TEAM_READ.arn))
            .toBe("Agents read with team-read (ReadOnlyAccess as sam)");
    });
});

describe("what each side may do", () => {
    it("is one sentence, true with an agents' profile and without one", () => {
        expect(accessSentence({ ...TEAM, agents: TEAM_READ })).toBe("Spinner changes AWS " +
            "only through a plan you approve. Agents read with team-read, which you added " +
            "as read-only: what it may do is set in AWS.");
        expect(accessSentence(TEAM)).toBe("Spinner changes AWS only through a plan you " +
            "approve. Agents use the same profile: only Spinner's guard keeps them to reading.");
    });

    it("says that no other profile is used, and names the project", () => {
        expect(onlySentence("acme")).toBe("No other profile of this Mac is used for acme.");
    });
});

describe("the buttons of a bound project", () => {
    it("say to a screen reader what each acts on", () => {
        expect(buttonNames("acme", { ...TEAM, agents: TEAM_READ })).toEqual({
            changeRegion: "Change region of acme, now us-east-1",
            changeProfile: "Change profile Spinner uses for acme, now team",
            unbind: "Unbind acme from team (111122223333)",
            addAgents: "Add a read-only profile for agents of acme",
            changeAgents: "Change the read-only profile for agents of acme, now team-read",
            removeAgents: "Remove the read-only profile team-read from agents of acme",
            signIn: "Sign in again: team",
            agentsSignIn: "Sign in again: team-read",
        });
    });
});

describe("the choose step, for a profile whose sign-in ended", () => {
    it("says one sentence and has one button for a profile of `aws login` or of Identity "
        + "Center, without the CLI's own line", () => {
        const asked = ended_of({ profile: "personal", kind: "login", ended: CLI_ENDED });
        expect(asked).toEqual({ profile: "personal", kind: "login", ended: CLI_ENDED });
        expect(endedLine("personal", "login", CLI_ENDED)).toEqual({
            words: "The sign-in of personal has ended.", detail: "", repair: BUTTON,
        });
        expect(endedLine("work", "sso", "Token has expired")).toEqual({
            words: "The sign-in of work has ended.", detail: "", repair: BUTTON,
        });
    });

    it("has the CLI's line and a help sentence that guesses nothing, and no button, for "
        + "another kind", () => {
        expect(endedLine("keys", "other", "ExpiredToken")).toEqual({
            words: "The sign-in of keys has ended.", detail: "ExpiredToken",
            repair: { kind: "help", text: SIGN_IN_HELP },
        });
        expect(SIGN_IN_HELP).toBe("Spinner has no button for this profile: it is not one " +
            "of IAM Identity Center and not one of `aws login`. Renew its credentials the " +
            "way you made them, then check again.");
    });

    it("reads an answer that is a live identity, or anything else, as no ended sign-in", () => {
        expect(ended_of({ ...READ, region: "" })).toBeNull();
        expect(ended_of({ profile: "personal", kind: "keys", ended: "x" })).toBeNull();
    });
});

describe("the state of a bound profile's sign-in", () => {
    it("is plain words, with a mark only where something is wrong", () => {
        expect(signInLine({ state: "live", arn: PERSONAL.arn }, PERSONAL))
            .toEqual({ mark: null, words: "Signed in", detail: PERSONAL.arn, repair: null });
        expect(signInLine({ state: "unknown", detail: "no network" }, PERSONAL)).toEqual({
            mark: "seen", words: "Could not check", detail: "no network", repair: null,
        });
        const mismatch = "The profile personal is now in account 444455556666. This project " +
            "was bound to 111122223333.";
        expect(signInLine({ state: "mismatch", found: "444455556666", detail: mismatch }, PERSONAL))
            .toEqual({ mark: "failed", words: "Another account", detail: mismatch, repair: null });
        expect(signInLine(undefined, PERSONAL).words).toBe("Not checked yet");
    });

    it("ended: the same sentence and button as the choose step, for both kinds and for "
        + "the agents' profile", () => {
        const ended = { state: "expired" as const, detail: CLI_ENDED };
        const line = { mark: "seen", detail: "", repair: BUTTON };
        expect(signInLine(ended, PERSONAL))
            .toEqual({ ...line, words: "The sign-in of personal has ended." });
        expect(signInLine(ended, { ...PERSONAL, kind: "login" }))
            .toEqual({ ...line, words: "The sign-in of personal has ended." });
        expect(signInLine(ended, READ))
            .toEqual({ ...line, words: "The sign-in of personal-read has ended." });
        // The button starts the fix of the profile's own check line.
        expect([fixLine(false), fixLine(true)]).toEqual(["aws.sign-in", "aws.agents-sign-in"]);
        expect(signInLine(ended, { ...PERSONAL, kind: "other" })).toEqual({
            mark: "seen", words: "The sign-in of personal has ended.", detail: CLI_ENDED,
            repair: { kind: "help", text: SIGN_IN_HELP },
        });
    });
});

describe("the root user", () => {
    it("is said in one sentence, which names the agents only while they have no profile "
        + "of their own", () => {
        expect(rootSentence(ROOT, false)).toBe("This is the account's root user. It can do " +
            "everything in the account, and so can an agent of this project unless you add " +
            "a read-only profile for agents.");
        expect(rootSentence(ROOT, true))
            .toBe("This is the account's root user. It can do everything in the account.");
    });

    it("is not said for an IAM user, an assumed role, or a user named root", () => {
        expect(rootSentence("arn:aws:iam::111122223333:user/sam", false)).toBeNull();
        expect(rootSentence(PERSONAL.arn, false)).toBeNull();
        expect(rootSentence("arn:aws:iam::111122223333:user/root", false)).toBeNull();
    });
});

describe("agents that started before the binding's last change", () => {
    it("are counted by the status, which leaves the count out when it is none", () => {
        expect(status_of({ cli: CLI, binding: PERSONAL, agents_before: 3 })?.agents_before)
            .toBe(3);
        for (const none of [0, true, -1, 1.5]) {
            expect(status_of({ cli: CLI, binding: PERSONAL, agents_before: none }))
                .not.toHaveProperty("agents_before");
        }
        expect(status_of({ cli: CLI, binding: PERSONAL })).not.toHaveProperty("agents_before");
    });

    it("have one line with their count and what follows, and none without them", () => {
        expect(agentsBeforeSentence(0)).toBeNull();
        expect(agentsBeforeSentence(1)).toBe("1 agent of this project started before this " +
            "change. It keeps the old profile until the daemon restarts.");
        expect(agentsBeforeSentence(3)).toBe("3 agents of this project started before this " +
            "change. They keep the old profile until the daemon restarts.");
    });
});

describe("the settings list", () => {
    it("names each bound project with its profile, its account and who each profile is",
        () => {
            const project = (name: string, plugins?: ProjectView["plugins"]): ProjectView => ({
                name, path: `/home/fixture/${name}/spinner.yaml`, source: "home", repos: [],
                services: [], repo_bases: [], ...(plugins === undefined ? {} : { plugins }),
            });
            const projects = [
                project("webshop", { aws: {
                    profile: "team", account: "111122223333", arn: TEAM.arn,
                    region: "eu-west-1", agents_profile: "team-read", agents_arn: TEAM_READ.arn,
                } }),
                project("arena"),
                project("acme", { aws: {
                    profile: "personal", account: "111122223333", arn: ROOT,
                    region: "us-east-1",
                } }),
            ];
            expect(boundProjects(projects)).toEqual([
                {
                    name: "acme", profile: "personal", account: "111122223333",
                    identity: "root user", agents: null,
                },
                {
                    name: "webshop", profile: "team", account: "111122223333",
                    identity: "PowerUserAccess as sam",
                    agents: { profile: "team-read", identity: "ReadOnlyAccess as sam" },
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

// Goal: the plugin's part of the UI's fixture server answers as its daemon half does, in
// each scenario the pictures need. Method: the fixture part's own functions, with the
// request shapes the fixture server hands it.
import { describe, expect, it } from "vitest";
import type { PluginBlock, PluginJson } from "@spinner/protocol";

import { plugin } from "../fixture/index.ts";
import { status_of } from "../protocol/aws.ts";
import { live_of } from "../protocol/live.ts";
import { environments_of } from "../protocol/plans.ts";
import { activeLine, sectionKind, signInLine, stackLine } from "./aws.ts";
import { checkLine, groupParts, kindParts } from "./live.ts";

function call(method: string, project: string, rest: string, body: PluginBlock = {}): PluginJson {
    return plugin.projectRoute?.({ method, project, rest, body }).body ?? null;
}

function scenario(name: string): void {
    call("POST", "webshop", "fixture/scenario", { scenario: name });
}

/** The identity a sign-in line is worded for while the project has no binding. */
const NOBODY = { profile: "", kind: "other" } as const;

describe("the fixture's machine", () => {
    it("shows each face of the section as its scenario is switched", () => {
        const face = (project: string) => {
            const status = status_of(call("GET", project, "binding"));
            return status === null
                ? null
                : [sectionKind(status), signInLine(status.sign_in, status.binding ?? NOBODY).words];
        };
        expect(face("webshop")).toEqual(["bound", "Signed in"]);
        expect(face("atlas")).toEqual(["unbound", "Not checked yet"]);
        scenario("expired");
        expect(face("webshop")).toEqual(["bound", "The sign-in of work has ended."]);
        expect(plugin.checks?.("webshop").find((line) => line.id === "sign-in")?.fix)
            .toEqual({ label: "Run: aws sso login --profile work" });
        // The fix signs the fixture's machine in again.
        plugin.fix?.("webshop", "sign-in");
        expect(face("webshop")).toEqual(["bound", "Signed in"]);
        scenario("mismatch");
        expect(face("webshop")).toEqual(["bound", "Another account"]);
        scenario("no-cli");
        expect(face("atlas")).toEqual(["no-cli", "Not checked yet"]);
        scenario("ready");
    });

    it("binds only the account the request confirms, and an agents' profile of the same", () => {
        const wrong = { profile: "personal", account: "444455556666", region: "us-east-1" };
        expect(call("POST", "arcade", "binding", wrong)).toMatchObject({
            error: expect.stringContaining("not in 444455556666"),
        });
        const right = { profile: "personal", account: "111122223333", region: "us-east-1" };
        expect(status_of(call("POST", "arcade", "binding", right))?.binding?.profile)
            .toBe("personal");
        const other = { profile: "work-read", account: "444455556666" };
        expect(call("POST", "arcade", "agents-profile", other)).toMatchObject({
            error: expect.stringContaining("must be in the same account"),
        });
        const same = { profile: "personal-read", account: "111122223333" };
        expect(status_of(call("POST", "arcade", "agents-profile", same))?.binding?.agents?.profile)
            .toBe("personal-read");
        expect(status_of(call("DELETE", "arcade", "binding"))?.binding).toBeNull();
    });
});

describe("the fixture's account, for the group of the Services panel", () => {
    it("answers what the group shows by default, and the account only when it is asked", () => {
        scenario("ready");
        const live = live_of(call("GET", "webshop", "live"));
        expect(live).toMatchObject({
            profile: "work", account: "444455556666", pinned: [], all: null,
        });
        expect(live?.environments.map((entry) => [entry.name, entry.protected, entry.state]))
            .toEqual([["staging", false, "none"], ["prod", true, "ok"]]);
        const parts = kindParts(live_of(call("GET", "webshop", "live/all"))?.all?.kinds ?? []);
        expect(parts.shown.map((entry) => entry.id))
            .toEqual(["ec2", "rds-instances", "lambda", "s3", "cloudfront"]);
        expect(parts.empty).toEqual(["Amplify apps", "App Runner services"]);
        expect(live_of(call("POST", "webshop", "live/refresh", { all: true }))?.all?.kinds)
            .toHaveLength(7);
        expect(call("GET", "atlas", "live")).toEqual({ bound: false });
    });

    it("keeps a pin of a thing of its account, and shows it where its state puts it", () => {
        scenario("ready");
        expect(call("POST", "webshop", "pins", { kind: "s3", id: "made-up" }))
            .toMatchObject({ error: expect.stringContaining("lists no such thing") });
        call("POST", "webshop", "pins", { kind: "cloudfront", id: "E1ABCDEF234567" });
        const pinned = live_of(call("POST", "webshop", "pins", {
            kind: "rds-instances", id: "shop-db",
        }));
        const parts = groupParts(pinned ?? { environments: [], pinned: [] });
        expect(parts.pinned.map((row) => [row.name, row.word]))
            .toEqual([["d111111abcdef8.cloudfront.net", "distribution"]]);
        expect(parts.needs.pinned.map((row) => [row.name, row.state.words]))
            .toEqual([["shop-db", "modifying"]]);
        call("DELETE", "webshop", "pins/cloudfront/E1ABCDEF234567");
        expect(live_of(call("DELETE", "webshop", "pins/rds-instances/shop-db"))?.pinned)
            .toEqual([]);
    });

    it("has no list while the sign-in has ended, as the daemon half", () => {
        scenario("expired");
        const live = live_of(call("POST", "webshop", "live/refresh"));
        expect([live?.environments, live?.pinned, live?.all]).toEqual([[], [], null]);
        expect(live === null ? null : checkLine(live)?.words)
            .toBe("The sign-in of work has ended.");
        scenario("ready");
    });
});

describe("the fixture's cloud", () => {
    const staging = () => environments_of(call("GET", "webshop", "environments"))
        ?.environments.find((entry) => entry.name === "staging");
    const cloud = (name: string): void => {
        call("POST", "webshop", "fixture/cloud", { cloud: name });
    };

    it("shows each state of an environment as the control switches it", () => {
        cloud("none");
        expect(stackLine(staging()?.read).words).toBe("none yet");
        cloud("applying");
        expect(stackLine(staging()?.read).words).toBe("in progress");
        expect(staging()?.active?.events.at(-1)).toBe("Db CREATE_IN_PROGRESS");
        cloud("ok");
        expect(staging()?.read?.outputs.map((output) => [output.key, output.hidden])).toEqual([
            ["DbHost", false], ["DbPort", false], ["DbPassword", true],
        ]);
        cloud("failed");
        expect(staging()?.last_apply?.reasons).toHaveLength(1);
        cloud("refused");
        expect(staging()?.last_plan?.detail).toContain("would replace Db");
        cloud("none");
    });

    it("makes a plan that waits with its approval, and applies it when he approves", () => {
        cloud("none");
        expect(call("POST", "webshop", "plan", { environment: "staging" }))
            .toMatchObject({ job: "j-1" });
        const active = staging()?.active;
        expect(active === undefined ? null : activeLine(active).review).not.toBe("");
        const waiting = plugin.approvals?.().find((approval) => approval.state === "waiting");
        expect(waiting).toMatchObject({
            project: "webshop", act: "Apply",
            title: `Apply plan ${active?.id} to webshop staging with profile work, account ` +
                "444455556666",
        });
        expect(waiting?.phrase).toBeUndefined();
        plugin.answerApproval?.(waiting?.id ?? "", "approved");
        expect(staging()?.active).toBeUndefined();
        expect(staging()?.last_apply?.state).toBe("applied");
        // A protected environment's approval asks for its name typed.
        cloud("waiting-prod");
        expect(plugin.approvals?.().find((approval) => approval.state === "waiting")?.phrase)
            .toBe("prod");
        cloud("none");
    });
});

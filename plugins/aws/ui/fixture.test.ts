// Goal: the plugin's part of the UI's fixture server answers as its daemon half does, in
// each scenario the pictures need. Method: the fixture part's own functions, with the
// request shapes the fixture server hands it.
import { describe, expect, it } from "vitest";
import type { PluginBlock, PluginJson } from "@spinner/protocol";

import { plugin } from "../fixture/index.ts";
import { status_of } from "../protocol/aws.ts";
import { sectionKind, signInLine } from "./aws.ts";

function call(method: string, project: string, rest: string, body: PluginBlock = {}): PluginJson {
    return plugin.projectRoute?.({ method, project, rest, body }).body ?? null;
}

function scenario(name: string): void {
    call("POST", "webshop", "fixture/scenario", { scenario: name });
}

describe("the fixture's machine", () => {
    it("shows each face of the section as its scenario is switched", () => {
        const face = (project: string) => {
            const status = status_of(call("GET", project, "binding"));
            return status === null
                ? null
                : [sectionKind(status), signInLine(status.sign_in).words];
        };
        expect(face("webshop")).toEqual(["bound", "Signed in"]);
        expect(face("atlas")).toEqual(["unbound", "Not checked yet"]);
        scenario("expired");
        expect(face("webshop")).toEqual(["bound", "The sign-in has ended"]);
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

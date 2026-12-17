// Goal: one place decides when a preview asks for a sign-in, which address it loads, what
// line it says for each end, and what the account form sends. Method: the pure helpers.
import type { ServiceView } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import {
    accountRequest, accountRoute, asksSignIn, firstAddress, holdsLogin, isSecretField, loginRoute,
    autoSignIn, isSignInAddress, nextPath, projectAddress, signInLine, withAutoSignIn, type SignIn,
} from "./preview-login.ts";
import { initialState, reduce } from "./state.ts";

const URL_WEB = "http://web.s001.localhost";

function service(login?: ServiceView["login"]): ServiceView {
    return {
        name: "web", where: "container", status: "healthy", host: "web.s001.localhost",
        url: URL_WEB, process: null, preview: "frame",
        ...(login === undefined ? {} : { login }),
    };
}

const entered = { account: "dev", label: "Your acme dev account", entered: true };
const missing = { ...entered, entered: false };
const AT = "2026-12-03T12:00:00.000Z";
const LATER = "2026-12-03T12:00:05.000Z";

describe("when a preview asks for a sign-in", () => {
    it("waits for settings and keeps each project's choice independent", () => {
        const original = { theme: "dark", default_model: "a/b" };
        expect(autoSignIn(null, "shop")).toBe(false);
        expect(autoSignIn(original, "shop")).toBe(true);
        const manual = withAutoSignIn(original, "shop", false);
        expect(autoSignIn(manual, "shop")).toBe(false);
        expect(autoSignIn(manual, "store")).toBe(true);
        expect(withAutoSignIn(manual, "shop", false)).toEqual(manual);
        const both = withAutoSignIn(manual, "store", false);
        expect(withAutoSignIn(both, "store", true)).toEqual(manual);
        expect(withAutoSignIn(manual, "shop", true)).toEqual(original);
        expect(autoSignIn(original, "shop")).toBe(true);
    });

    it("asks once per window, for a shown preview whose account is entered", () => {
        const seen = new Set<string>();
        expect(asksSignIn(service(entered), "s001/web", seen, true, false)).toBe(true);
        expect(asksSignIn(service(entered), "s001/web", seen, false, false)).toBe(false);
        expect(asksSignIn(service(missing), "s001/web", seen, true, false)).toBe(false);
        expect(asksSignIn(service(), "s001/web", seen, true, false)).toBe(false);
        seen.add("s001/web");
        expect(asksSignIn(service(entered), "s001/web", seen, true, false)).toBe(false);
        expect(asksSignIn(service(entered), "s002/web", seen, true, false)).toBe(true);
    });

    it("does not sign in inside a frame an app that needs a top-level page", () => {
        const top: ServiceView = { ...service(entered), preview: "top-level" };
        expect(holdsLogin(top, false)).toBe(false);
        expect(asksSignIn(top, "s001/web", new Set(), true, false)).toBe(false);
        // The desktop app's view is a top-level page.
        expect(asksSignIn(top, "s001/web", new Set(), true, true)).toBe(true);
    });

    it("sends the path the preview is at, and / from another host", () => {
        expect(nextPath(URL_WEB, URL_WEB)).toBe("/");
        expect(nextPath(`${URL_WEB}/orders?tab=open#top`, URL_WEB)).toBe("/orders?tab=open#top");
        expect(nextPath("https://sso.acme.example/login", URL_WEB)).toBe("/");
        expect(nextPath("not an address", URL_WEB)).toBe("/");
        expect(loginRoute("s001 a", "web")).toBe("/sessions/s001%20a/services/web/login");
    });

    it("never sends a failed one-use sign-in address as the next destination", () => {
        const failed = `${URL_WEB}/__spinner/login/expired?next=%2F`;
        expect(isSignInAddress(failed, URL_WEB)).toBe(true);
        expect(isSignInAddress(failed, "http://admin.s001.localhost")).toBe(false);
        expect(isSignInAddress(`${URL_WEB}/login`, URL_WEB)).toBe(false);
        expect(nextPath(failed, URL_WEB)).toBe("/");
        expect(nextPath(`${URL_WEB}/login?next=%2Forders`, URL_WEB)).toBe("/login?next=%2Forders");
    });

    it("loads the sign-in address once, then the preview's own", () => {
        const signIn = { url: `${URL_WEB}/__spinner/login/t?next=%2F`, seq: 3 };
        expect(firstAddress(URL_WEB, undefined, 0)).toBe(URL_WEB);
        expect(firstAddress(URL_WEB, signIn, 0)).toBe(signIn.url);
        expect(firstAddress(URL_WEB, signIn, 3)).toBe(URL_WEB);
    });
});

describe("the line a preview says", () => {
    const asked: SignIn = { phase: "used", at: AT };

    it("says nothing for a service without a login, or a sign-in that worked or runs", () => {
        expect(signInLine(service(), "acme", undefined, undefined)).toBeNull();
        expect(signInLine(service(entered), "acme", undefined, undefined)).toBeNull();
        expect(signInLine(service(entered), "acme", { phase: "asking", at: AT }, undefined))
            .toBeNull();
        for (const result of ["signed-in", "already"] as const) {
            expect(signInLine(service(entered), "acme", asked, { result, ts: LATER })).toBeNull();
        }
    });

    it("asks for the account with a link to the project's page", () => {
        expect(signInLine(service(missing), "acme", undefined, undefined)).toEqual({
            text: "Enter Your acme dev account on the project's page to be signed in here.",
            href: "#/projects/acme",
        });
        expect(projectAddress("my project")).toBe("#/projects/my%20project");
    });

    it("says the daemon's sentence when it refused", () => {
        const why = "The stack of s001 is not up; start it, then sign in.";
        expect(signInLine(service(entered), "acme", { phase: "refused", at: AT, why }, undefined))
            .toEqual({ text: `Spinner did not sign in to web. ${why}` });
    });

    it("says why a sign-in was left to the person, in plain words", () => {
        const line = (reason: "no-form" | "stayed" | "unreadable") =>
            signInLine(service(entered), "acme", asked, { result: "by-hand", reason, ts: LATER });
        expect(line("no-form")?.text).toBe(
            "Spinner did not find the login form of web. Sign in on the app's own page.",
        );
        expect(line("stayed")?.text).toBe(
            "web stayed on its login pages with the account dev (a wrong password, or a second " +
                "step). Sign in on the app's own page, or change the account on the project's " +
                "page.",
        );
        expect(line("unreadable")?.text).toBe(
            "Spinner could not read the login page of web (a single sign-on, or a page that " +
                "refuses a frame). Sign in on the app's own page.",
        );
    });

    it("does not say the end of an earlier try for a later one", () => {
        const end = { result: "by-hand" as const, reason: "stayed" as const, ts: AT };
        expect(signInLine(service(entered), "acme", { phase: "used", at: LATER }, end)).toBeNull();
    });

    it("says the end of a sign-in in a tab, which the pane did not ask for", () => {
        const end = { result: "by-hand" as const, reason: "stayed" as const, ts: AT };
        expect(signInLine(service(entered), "acme", undefined, end)?.text).toContain(
            "web stayed on its login pages with the account dev",
        );
    });

    it("keeps the end of a sign-in by preview, from the event", () => {
        const state = reduce(initialState, {
            kind: "event",
            event: {
                type: "preview.login", ts: LATER, session: "s001-shop", service: "web",
                result: "by-hand", reason: "no-form",
            },
        });
        expect(state.previewLogins).toEqual({
            "s001-shop/web": { result: "by-hand", reason: "no-form", ts: LATER },
        });
    });
});

describe("the account form", () => {
    it("sends every field, and nothing while one is empty", () => {
        const fields = ["email", "password"];
        expect(accountRequest(fields, { email: "dev@acme.example" })).toBeNull();
        expect(accountRequest(fields, { email: "dev@acme.example", password: "" })).toBeNull();
        expect(accountRequest(fields, { email: "dev@acme.example", password: "p", old: "x" }))
            .toEqual({ values: { email: "dev@acme.example", password: "p" } });
        expect(accountRoute("acme", "dev")).toBe("/projects/acme/accounts/dev");
    });

    it("masks a field named password and no other", () => {
        expect(isSecretField("password")).toBe(true);
        expect(isSecretField("email")).toBe(false);
    });
});

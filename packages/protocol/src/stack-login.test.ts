// Goal: `accounts` and `services.<name>.login` are optional, bounded and checked with a
// sentence that names the place, and a spec written before them has no problem. Method: the
// pure functions on small specs and on the specs this repo ships.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import {
    ACCOUNTS_MAX,
    ACCOUNT_FIELDS_MAX,
    ACCOUNT_LABEL_CHARS_MAX,
    LOGIN_SELECTOR_CHARS_MAX,
    SITE_PATH_CHARS_MAX,
    is_site_path,
    login_problems,
    service_login,
    spec_accounts,
} from "./stack-login.js";
import { spec_commands } from "./stack-share.js";
import type { StackSpec } from "./stack-spec.js";

const repo_root = resolve(import.meta.dirname, "..", "..", "..");

function base(): StackSpec {
    return {
        name: "acme",
        base: "main",
        repos: { web: { path: "~/code/web" } },
        accounts: { dev: { label: "Your acme dev account", fields: ["email", "password"] } },
        services: {
            web: {
                image: "acme/web",
                port: 3000,
                host: "web",
                login: {
                    account: "dev",
                    page: "/auth/signIn",
                    fill: [
                        { field: "email", into: 'input[type="email"]' },
                        { field: "password", into: 'input[type="password"]' },
                    ],
                    submit: "button.sign-in",
                    left: "/auth",
                },
            },
            api: { image: "acme/api" },
        },
    };
}

function messages(spec: unknown): string[] {
    return login_problems(spec).map((problem) => problem.message);
}

/** The base spec with one change, as a parsed file would hold it. */
function changed(change: (spec: StackSpec) => void): StackSpec {
    const spec = base();
    change(spec);
    return spec;
}

describe("login_problems", () => {
    it("finds nothing in a spec that uses the keys well, or not at all", () => {
        expect(messages(base())).toEqual([]);
        for (const file of ["examples/sample-stack/spinner.yaml"]) {
            const parsed: unknown = parse(readFileSync(resolve(repo_root, file), "utf8"));
            expect(messages(parsed)).toEqual([]);
        }
        expect(messages({ name: "old", base: "main", repos: {}, services: { a: {} } })).toEqual([]);
        expect(messages(null)).toEqual([]);
    });

    it("names an account the spec lacks, with the place", () => {
        const spec = changed((draft) => {
            draft.accounts = {};
        });
        expect(login_problems(spec)).toEqual([
            {
                path: ["services", "web", "login", "account"],
                message: 'services.web.login.account "dev" is not under accounts.',
            },
        ]);
    });

    it("names a field the account lacks", () => {
        const spec = changed((draft) => {
            draft.services["web"]?.login?.fill.push({ field: "otp", into: "#otp" });
        });
        expect(login_problems(spec)).toEqual([
            {
                path: ["services", "web", "login", "fill", 2, "field"],
                message:
                    'services.web.login.fill[2].field "otp" is not a field of the account; ' +
                    "it has email, password.",
            },
        ]);
    });

    it("wants page and left to be absolute paths on the host", () => {
        const sentence = (key: string) =>
            `services.web.login.${key} must be an absolute path on the service's host, ` +
            "such as /auth/signIn.";
        for (const bad of ["auth/signIn", "https://acme.example/login", "//acme.example", ""]) {
            const page = changed((draft) => {
                Object.assign(draft.services["web"]?.login ?? {}, { page: bad });
            });
            expect(messages(page)).toEqual([sentence("page")]);
            const left = changed((draft) => {
                Object.assign(draft.services["web"]?.login ?? {}, { left: bad });
            });
            expect(messages(left)).toEqual([sentence("left")]);
        }
        const none = changed((draft) => {
            delete draft.services["web"]?.login?.left;
        });
        expect(messages(none)).toEqual([]);
    });

    it("refuses an empty selector and one past the bound", () => {
        const empty = changed((draft) => {
            Object.assign(draft.services["web"]?.login ?? {}, { submit: " " });
            Object.assign(draft.services["web"]?.login?.fill[0] ?? {}, { into: "" });
        });
        expect(messages(empty)).toEqual([
            "services.web.login.submit must be a CSS selector; it is empty.",
            "services.web.login.fill[0].into must be a CSS selector; it is empty.",
        ]);
        const at_bound = "a".repeat(LOGIN_SELECTOR_CHARS_MAX);
        const long = changed((draft) => {
            Object.assign(draft.services["web"]?.login ?? {}, { submit: `${at_bound}a` });
            Object.assign(draft.services["web"]?.login?.fill[0] ?? {}, { into: at_bound });
        });
        expect(messages(long)).toEqual([
            `services.web.login.submit has ${LOGIN_SELECTOR_CHARS_MAX + 1} characters; ` +
                `at most ${LOGIN_SELECTOR_CHARS_MAX}.`,
        ]);
    });

    it("bounds the fill list and refuses a login on a service without a host", () => {
        const none = changed((draft) => {
            Object.assign(draft.services["web"]?.login ?? {}, { fill: [] });
        });
        expect(messages(none)).toEqual([
            `services.web.login.fill must be a list of 1 to ${ACCOUNT_FIELDS_MAX} entries.`,
        ]);
        const internal = changed((draft) => {
            const login = draft.services["web"]?.login;
            if (login !== undefined) {
                Object.assign(draft.services["api"] ?? {}, { login });
            }
        });
        expect(messages(internal)).toEqual([
            "services.api.login: a service without a `host` has no preview to sign in to.",
        ]);
        expect(messages(changed((draft) => {
            Object.assign(draft.services["web"] ?? {}, { login: "dev" });
        }))).toEqual(["services.web.login must be a mapping."]);
    });

    it("bounds the accounts, their fields and their labels", () => {
        const many: StackSpec = base();
        many.accounts = {};
        for (let index = 0; index <= ACCOUNTS_MAX; index += 1) {
            many.accounts[`a${index}`] = { label: "A", fields: ["email"] };
        }
        delete many.services["web"]?.login;
        expect(messages(many)).toEqual([
            `accounts has ${ACCOUNTS_MAX + 1} entries; at most ${ACCOUNTS_MAX}.`,
        ]);
        const account = (value: unknown) => {
            const spec: unknown = { ...base(), accounts: { dev: value }, services: {} };
            return messages(spec);
        };
        expect(account({ label: "Dev", fields: [] })).toEqual([
            `accounts.dev.fields must be a list of 1 to ${ACCOUNT_FIELDS_MAX} names.`,
        ]);
        expect(account({ label: "Dev", fields: ["a", "b", "c", "d", "e", "f", "g"] })).toEqual([
            `accounts.dev.fields must be a list of 1 to ${ACCOUNT_FIELDS_MAX} names.`,
        ]);
        expect(account({ fields: ["email"] })).toEqual([
            "accounts.dev needs a `label` of one line.",
        ]);
        expect(account({ label: "two\nlines", fields: ["email"] })).toEqual([
            "accounts.dev needs a `label` of one line.",
        ]);
        expect(account({ label: "x".repeat(ACCOUNT_LABEL_CHARS_MAX + 1), fields: ["email"] }))
            .toEqual([
                `accounts.dev.label has ${ACCOUNT_LABEL_CHARS_MAX + 1} characters; ` +
                    `at most ${ACCOUNT_LABEL_CHARS_MAX}.`,
            ]);
        expect(account({ label: "Dev", fields: ["email", "email", "E mail"] })).toEqual([
            'accounts.dev.fields names "email" twice.',
            "accounts.dev.fields[2] must be a name of lower-case letters, digits, `-` and `_`.",
        ]);
        expect(messages({ ...base(), accounts: ["dev"], services: {} })).toEqual([
            "accounts must be a mapping of name to account.",
        ]);
    });
});

describe("the helpers a daemon and a page share", () => {
    it("lists a spec's accounts with the services that use them", () => {
        expect(spec_accounts(base())).toEqual([
            {
                name: "dev",
                label: "Your acme dev account",
                fields: ["email", "password"],
                services: ["web"],
            },
        ]);
        expect(spec_accounts({ name: "old", base: "main", repos: {}, services: {} })).toEqual([]);
        expect(service_login(base(), "web")?.account.fields).toEqual(["email", "password"]);
        expect(service_login(base(), "api")).toBeNull();
    });

    it("does not count a selector as a command a file can run", () => {
        expect(spec_commands(base())).toEqual([]);
    });

    it("knows a path on a host from an address of another", () => {
        for (const path of ["/", "/orders?tab=open#top", "/auth/signIn"]) {
            expect(is_site_path(path)).toBe(true);
        }
        const not_paths = ["", "orders", "//evil.example", "https://evil.example/", "/a b",
            "/a\\b", "/a\nb", 7, null, undefined, `/${"a".repeat(SITE_PATH_CHARS_MAX)}`];
        for (const value of not_paths) {
            expect(is_site_path(value)).toBe(false);
        }
    });
});

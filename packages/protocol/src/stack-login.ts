// The `accounts` and `services.<name>.login` keys of a `spinner.yaml`: their bounds and what
// is wrong with them, one sentence per problem. Pure, so the daemon refuses a file with it
// and the UI can use the same bounds. The values of an account are never in a spec.
import type { ServiceLogin, StackAccount, StackSpec } from "./stack-spec.js";
import type { SpecPath, SpecProblem } from "./stack-share.js";

/** Entries under `accounts`. */
export const ACCOUNTS_MAX = 8;

/** Fields of one account, and entries of one `fill`. */
export const ACCOUNT_FIELDS_MAX = 6;

/** Characters of an account's `label`. */
export const ACCOUNT_LABEL_CHARS_MAX = 120;

/** Characters of one value a person enters for a field. */
export const ACCOUNT_VALUE_CHARS_MAX = 512;

/** Characters of a CSS selector (`fill[].into`, `submit`). */
export const LOGIN_SELECTOR_CHARS_MAX = 300;

/** Characters of a path on a service's host (`page`, `left`, the `next` of a sign-in). */
export const SITE_PATH_CHARS_MAX = 2000;

/** The field that is masked where it is typed and never shown back. */
export const PASSWORD_FIELD = "password";

/** How a sign-in ended, as the page reports it. */
export type PreviewLoginResult = "signed-in" | "already" | "by-hand";

/**
 * Why a sign-in was left to the person: the form was never found, the app stayed on its
 * login pages after the submit, or the login page could not be read.
 */
export type PreviewLoginReason = "no-form" | "stayed" | "unreadable";

export const PREVIEW_LOGIN_RESULTS: readonly PreviewLoginResult[] = [
    "signed-in",
    "already",
    "by-hand",
];

export const PREVIEW_LOGIN_REASONS: readonly PreviewLoginReason[] = [
    "no-form",
    "stayed",
    "unreadable",
];

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

type Mapping = Record<string, unknown>;

/**
 * True for a path on a host: it starts with one `/`, so it cannot name another host, and
 * holds no backslash, whitespace or control character.
 */
export function is_site_path(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.length <= SITE_PATH_CHARS_MAX &&
        /^\/(?!\/)[^\\\s\p{Cc}]*$/u.test(value)
    );
}

/** An account of a spec with the services whose `login` names it. */
export interface SpecAccount {
    name: string;
    label: string;
    fields: string[];
    services: string[];
}

/** The accounts of a loaded spec, in the file's order, each with the services that use it. */
export function spec_accounts(spec: StackSpec): SpecAccount[] {
    return Object.entries(spec.accounts ?? {}).map(([name, account]) => ({
        name,
        label: account.label,
        fields: [...account.fields],
        services: Object.entries(spec.services)
            .filter(([, service]) => service.login?.account === name)
            .map(([service]) => service),
    }));
}

/**
 * What is wrong with `accounts` and each `services.<name>.login` of a parsed file whose
 * `services` is a mapping. Empty for a file that uses neither.
 */
export function login_problems(value: unknown): SpecProblem[] {
    const record = mapping(value);
    const accounts = record["accounts"];
    const problems = accounts_problems(accounts);
    const known = accounts_shape_ok(accounts) ? mapping(accounts) : {};
    for (const [name, service] of Object.entries(mapping(record["services"]))) {
        const login = mapping(service)["login"];
        if (login !== undefined) {
            problems.push(...service_login_problems(name, mapping(service), login, known));
        }
    }
    return problems;
}

function accounts_shape_ok(accounts: unknown): boolean {
    return typeof accounts === "object" && accounts !== null && !Array.isArray(accounts);
}

function accounts_problems(accounts: unknown): SpecProblem[] {
    if (accounts === undefined) {
        return [];
    }
    if (!accounts_shape_ok(accounts)) {
        return [{ path: ["accounts"], message: "accounts must be a mapping of name to account." }];
    }
    const entries = Object.entries(mapping(accounts));
    if (entries.length > ACCOUNTS_MAX) {
        const message = `accounts has ${entries.length} entries; at most ${ACCOUNTS_MAX}.`;
        return [{ path: ["accounts"], message }];
    }
    return entries.flatMap(([name, account]) => account_problems(name, account));
}

function account_problems(name: string, value: unknown): SpecProblem[] {
    const at = `accounts.${name}`;
    const path: SpecPath = ["accounts", name];
    if (!NAME.test(name)) {
        const message = `${at}: a name is lower-case letters, digits, \`-\` and \`_\`.`;
        return [{ path, message }];
    }
    const account = mapping(value);
    const problems: SpecProblem[] = [];
    const label = account["label"];
    if (!filled(label) || label.includes("\n")) {
        problems.push({ path, message: `${at} needs a \`label\` of one line.` });
    } else if (label.length > ACCOUNT_LABEL_CHARS_MAX) {
        problems.push({
            path: [...path, "label"],
            message:
                `${at}.label has ${label.length} characters; ` +
                `at most ${ACCOUNT_LABEL_CHARS_MAX}.`,
        });
    }
    const fields = account["fields"];
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > ACCOUNT_FIELDS_MAX) {
        const message = `${at}.fields must be a list of 1 to ${ACCOUNT_FIELDS_MAX} names.`;
        return [...problems, { path: [...path, "fields"], message }];
    }
    const seen = new Set<string>();
    fields.forEach((field: unknown, index) => {
        if (typeof field !== "string" || !NAME.test(field)) {
            const message =
                `${at}.fields[${index}] must be a name of lower-case letters, digits, ` +
                "`-` and `_`.";
            problems.push({ path: [...path, "fields", index], message });
        } else if (seen.has(field)) {
            const message = `${at}.fields names "${field}" twice.`;
            problems.push({ path: [...path, "fields", index], message });
        } else {
            seen.add(field);
        }
    });
    return problems;
}

function service_login_problems(
    name: string,
    service: Mapping,
    value: unknown,
    accounts: Mapping,
): SpecProblem[] {
    const at = `services.${name}.login`;
    const path: SpecPath = ["services", name, "login"];
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return [{ path, message: `${at} must be a mapping.` }];
    }
    const login = mapping(value);
    const problems: SpecProblem[] = [];
    if (!filled(service["host"])) {
        const message = `${at}: a service without a \`host\` has no preview to sign in to.`;
        problems.push({ path, message });
    }
    const account_name = login["account"];
    const account = typeof account_name === "string" ? accounts[account_name] : undefined;
    if (account === undefined) {
        const message = `${at}.account "${String(account_name)}" is not under accounts.`;
        problems.push({ path: [...path, "account"], message });
    }
    for (const key of ["page", "left"]) {
        const site_path = login[key];
        if ((key === "page" || site_path !== undefined) && !is_site_path(site_path)) {
            const message =
                `${at}.${key} must be an absolute path on the service's host, ` +
                "such as /auth/signIn.";
            problems.push({ path: [...path, key], message });
        }
    }
    const submit = selector_problem(login["submit"]);
    if (submit !== null) {
        problems.push({ path: [...path, "submit"], message: `${at}.submit ${submit}` });
    }
    const raw: unknown = mapping(account)["fields"];
    const fields: unknown[] | null = Array.isArray(raw) ? raw : null;
    return [...problems, ...fill_problems(at, path, login["fill"], fields)];
}

function fill_problems(
    at: string,
    path: SpecPath,
    fill: unknown,
    fields: unknown[] | null,
): SpecProblem[] {
    if (!Array.isArray(fill) || fill.length < 1 || fill.length > ACCOUNT_FIELDS_MAX) {
        const message = `${at}.fill must be a list of 1 to ${ACCOUNT_FIELDS_MAX} entries.`;
        return [{ path: [...path, "fill"], message }];
    }
    const problems: SpecProblem[] = [];
    fill.forEach((entry: unknown, index) => {
        const item = mapping(entry);
        const field = item["field"];
        if (typeof field !== "string" || field === "") {
            const message = `${at}.fill[${index}] needs a \`field\`.`;
            problems.push({ path: [...path, "fill", index], message });
        } else if (fields !== null && !fields.includes(field)) {
            const message =
                `${at}.fill[${index}].field "${field}" is not a field of the account; ` +
                `it has ${fields.map(String).join(", ")}.`;
            problems.push({ path: [...path, "fill", index, "field"], message });
        }
        const into = selector_problem(item["into"]);
        if (into !== null) {
            const message = `${at}.fill[${index}].into ${into}`;
            problems.push({ path: [...path, "fill", index, "into"], message });
        }
    });
    return problems;
}

/** Why a value is not a usable CSS selector, as the end of a sentence, or null. */
function selector_problem(value: unknown): string | null {
    if (!filled(value)) {
        return "must be a CSS selector; it is empty.";
    }
    if (value.length > LOGIN_SELECTOR_CHARS_MAX) {
        return `has ${value.length} characters; at most ${LOGIN_SELECTOR_CHARS_MAX}.`;
    }
    return null;
}

/** The login of a service with its account, for a spec that passed `login_problems`. */
export function service_login(
    spec: StackSpec,
    service: string,
): { login: ServiceLogin; account: StackAccount } | null {
    const login = spec.services[service]?.login;
    const account = login === undefined ? undefined : spec.accounts?.[login.account];
    if (login === undefined || account === undefined) {
        return null;
    }
    return { login, account };
}

/** The value as a mapping; an empty one for anything else. */
function mapping(value: unknown): Mapping {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return {};
    }
    // SAFETY: the checks above leave a non-null, non-array object, whose keys are strings.
    return value as Mapping;
}

function filled(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

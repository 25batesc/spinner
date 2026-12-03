// The values of a project's accounts on this machine: `<home>/accounts/<project>.json`, in a
// directory only this user can enter (700) and a file only this user can read (600). This is
// the one module that reads or writes them. A value leaves it in one place only: the sign-in
// page of a preview (`preview-login/`), which is served on the app's own origin. No function
// here puts a value in an error, and no caller logs what `account_values` returns.
import { randomBytes } from "node:crypto";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ACCOUNT_VALUE_CHARS_MAX, spec_accounts } from "@spinner/protocol";
import type { ProjectAccountView, StackAccount, StackSpec } from "@spinner/protocol";
import type { SpinnerHome } from "./home.js";

const ACCOUNTS_DIR_MODE = 0o700;
const ACCOUNTS_FILE_MODE = 0o600;

/** A project's name as the loader accepts it; anything else names no file. */
const PROJECT_NAME = /^[a-z0-9-]+$/;

type Values = Record<string, string>;

/** The whole file: account name to its field values. */
type Stored = Record<string, Values>;

export function accounts_dir(home: SpinnerHome): string {
    return join(home.root, "accounts");
}

export function accounts_path(home: SpinnerHome, project: string): string {
    if (!PROJECT_NAME.test(project)) {
        throw new Error(`"${project}" is not a project name`);
    }
    return join(accounts_dir(home), `${project}.json`);
}

/**
 * The stored accounts of a project. A file that is missing or is not a mapping of mappings
 * of text reads as none: a hand edit must not stop a preview from opening.
 */
function read_stored(home: SpinnerHome, project: string): Stored {
    const path = accounts_path(home, project);
    if (!existsSync(path)) {
        return {};
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return {};
    }
    const stored: Stored = {};
    for (const [account, fields] of Object.entries(record_of(parsed))) {
        const values: Values = {};
        for (const [field, value] of Object.entries(record_of(fields))) {
            if (typeof value === "string") {
                values[field] = value;
            }
        }
        stored[account] = values;
    }
    return stored;
}

function record_of(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return {};
    }
    // SAFETY: a non-null, non-array object parsed from JSON has string keys.
    return value as Record<string, unknown>;
}

/** Writes the file whole, by a temporary file and a rename, so a crash leaves the old one. */
function write_stored(home: SpinnerHome, project: string, stored: Stored): void {
    const dir = accounts_dir(home);
    mkdirSync(dir, { recursive: true, mode: ACCOUNTS_DIR_MODE });
    chmodSync(dir, ACCOUNTS_DIR_MODE);
    const path = accounts_path(home, project);
    const temp = join(dir, `.${project}.${randomBytes(4).toString("hex")}.tmp`);
    writeFileSync(temp, `${JSON.stringify(stored, null, 2)}\n`, { mode: ACCOUNTS_FILE_MODE });
    chmodSync(temp, ACCOUNTS_FILE_MODE);
    renameSync(temp, path);
}

/** The values of one account when every field of it has one, else null. */
export function account_values(
    home: SpinnerHome,
    project: string,
    name: string,
    account: StackAccount,
): Values | null {
    const stored = read_stored(home, project)[name] ?? {};
    const values: Values = {};
    for (const field of account.fields) {
        const value = stored[field];
        if (value === undefined || value === "") {
            return null;
        }
        values[field] = value;
    }
    return values;
}

/**
 * What a `PUT` body must be: `{values: {<field>: text}}` with every field of the account and
 * no other. Returns the values, or one sentence that names the field and never its value.
 */
export function parse_account_values(account: StackAccount, input: unknown): Values | string {
    const given = record_of(record_of(input)["values"]);
    const values: Values = {};
    for (const field of account.fields) {
        const value = given[field];
        if (typeof value !== "string" || value === "") {
            return `\`values.${field}\` is required: the account has ${account.fields.join(", ")}`;
        }
        if (value.length > ACCOUNT_VALUE_CHARS_MAX) {
            return `\`values.${field}\` is longer than ${ACCOUNT_VALUE_CHARS_MAX} characters`;
        }
        values[field] = value;
    }
    const extra = Object.keys(given).find((field) => !account.fields.includes(field));
    if (extra !== undefined) {
        return `the account has no field "${extra.slice(0, 64)}"`;
    }
    return values;
}

export function write_account(
    home: SpinnerHome,
    project: string,
    name: string,
    values: Values,
): void {
    write_stored(home, project, { ...read_stored(home, project), [name]: values });
}

/** Removes one account's values; the file goes with the last of them. */
export function delete_account(home: SpinnerHome, project: string, name: string): void {
    const stored = read_stored(home, project);
    delete stored[name];
    if (Object.keys(stored).length > 0) {
        write_stored(home, project, stored);
        return;
    }
    rmSync(accounts_path(home, project), { force: true });
}

/** `GET /projects/:name/accounts`: what the spec asks for and whether it is entered. */
export function account_views(home: SpinnerHome, spec: StackSpec): ProjectAccountView[] {
    return spec_accounts(spec).map((account) => ({
        ...account,
        entered: account_values(home, spec.name, account.name, account) !== null,
    }));
}

// What makes a `spinner.yaml` a file one person can send to another: the bounds of the
// `requires` and `files` keys, the `${REPO_<KEY>}` variable, and the list of commands a file
// can run. Pure, so the daemon checks a file with it and the UI can show the same facts.
import type { StackSpec } from "./stack-spec.js";

/** Lines under `requires`. A check list longer than this is not read by a person. */
export const REQUIRES_MAX = 32;

/** Characters of one `requires` command (`check` or `fix`). */
export const REQUIRE_COMMAND_CHARS_MAX = 2000;

/** Entries under `files`. */
export const SPEC_FILES_MAX = 16;

/** Bytes of one `files` entry, as UTF-8. */
export const SPEC_FILE_BYTES_MAX = 64 * 1024;

/** Bytes of a project file sent to the daemon: 16 files of 64 KB fit, with the spec. */
export const SPEC_TEXT_BYTES_MAX = 512 * 1024;

/** Where a value sits in the file: `["requires", 2, "check"]`. */
export type SpecPath = (string | number)[];

/** One thing wrong with a file. `message` is a sentence that names the place. */
export interface SpecProblem {
    path: SpecPath;
    message: string;
}

/** A command a project file can run on the machine, and the key it comes from. */
export interface SpecCommand {
    /** For example `requires[2].check`, `database.seed.migrate`, `services.web.install`. */
    source: string;
    command: string;
}

type Mapping = Record<string, unknown>;

/** One string of the file that may hold `${REPO_<KEY>}`. */
export interface SpecString {
    path: SpecPath;
    text: string;
    /** False for an `env` value: it is not run. */
    command: boolean;
}

interface Slot extends SpecString {
    holder: Mapping;
    key: string;
}

const SERVICE_COMMAND_KEYS = ["wrapper", "install", "preflight", "command"] as const;
const SEED_COMMAND_KEYS = ["migrate", "fixtures"] as const;
const REQUIRE_COMMAND_KEYS = ["check", "fix"] as const;
const REPO_VARIABLE = /\$\{(REPO_[A-Z0-9_]+)\}/g;

/** `${REPO_<KEY>}` of a repo: the key in upper case, with `-` as `_`. */
export function repo_variable(key: string): string {
    return `REPO_${key.toUpperCase().replaceAll("-", "_")}`;
}

/** `["requires", 2, "check"]` as `requires[2].check`. */
export function spec_path_text(path: SpecPath): string {
    return path
        .map((part, index) => {
            if (typeof part === "number") {
                return `[${part}]`;
            }
            return index === 0 ? part : `.${part}`;
        })
        .join("");
}

/**
 * Every command the file can run on a machine, in the file's order of keys: the `requires`
 * checks and fixes, the seed commands, and each service's wrapper, install, preflight and
 * command. A person reads this list before trusting a file.
 */
export function spec_commands(spec: StackSpec): SpecCommand[] {
    return slots_of(spec)
        .filter((slot) => slot.command)
        .map((slot) => ({ source: spec_path_text(slot.path), command: slot.text }));
}

/**
 * The strings of a parsed file that expand `${REPO_<KEY>}`, in a fixed order: the `requires`
 * and seed commands, then each service's commands and `env` values.
 */
export function spec_strings(spec: unknown): SpecString[] {
    return slots_of(spec).map(({ path, text, command }) => ({ path, text, command }));
}

/**
 * Replaces `${REPO_<KEY>}` by `paths[<key>]` in place, wherever a spec expands a variable and
 * in every command. A name that is no repo's stays as written; `share_problems` reports it.
 */
export function expand_repo_variables(spec: StackSpec, paths: Record<string, string>): void {
    const by_variable = new Map(
        Object.entries(paths).map(([key, path]) => [repo_variable(key), path]),
    );
    for (const slot of slots_of(spec)) {
        slot.holder[slot.key] = slot.text.replace(
            REPO_VARIABLE,
            (whole, name: string) => by_variable.get(name) ?? whole,
        );
    }
}

/**
 * What is wrong with the four sharing keys of a parsed file whose `repos` and `services`
 * are mappings: `repos.<key>.url`, `requires`, `files` and `${REPO_<KEY>}`. Empty for a
 * file that uses none of them.
 */
export function share_problems(value: unknown): SpecProblem[] {
    const record = mapping(value);
    const repos = mapping(record["repos"]);
    return [
        ...repo_problems(repos),
        ...requires_problems(record["requires"], repos),
        ...files_problems(record["files"]),
        ...variable_problems(record, repos),
    ];
}

function repo_problems(repos: Mapping): SpecProblem[] {
    const problems: SpecProblem[] = [];
    const seen = new Map<string, string>();
    for (const [key, repo] of Object.entries(repos)) {
        const url = mapping(repo)["url"];
        if (url !== undefined && !filled_string(url)) {
            problems.push({
                path: ["repos", key, "url"],
                message: `repos.${key}.url must be a git URL as text.`,
            });
        }
        const variable = repo_variable(key);
        const other = seen.get(variable);
        if (other !== undefined) {
            problems.push({
                path: ["repos", key],
                message: `repos.${key} and repos.${other} are both \${${variable}}; rename one.`,
            });
        }
        seen.set(variable, key);
    }
    return problems;
}

function requires_problems(requires: unknown, repos: Mapping): SpecProblem[] {
    if (requires === undefined) {
        return [];
    }
    if (!Array.isArray(requires)) {
        return [{ path: ["requires"], message: "requires must be a list." }];
    }
    if (requires.length > REQUIRES_MAX) {
        const message = `requires has ${requires.length} lines; at most ${REQUIRES_MAX}.`;
        return [{ path: ["requires"], message }];
    }
    return requires.flatMap((line: unknown, index) => require_problems(line, index, repos));
}

function require_problems(line: unknown, index: number, repos: Mapping): SpecProblem[] {
    const at = `requires[${index}]`;
    const record = mapping(line);
    const problems: SpecProblem[] = [];
    for (const key of ["name", "check"]) {
        if (!filled_string(record[key])) {
            problems.push({ path: ["requires", index], message: `${at} needs a \`${key}\`.` });
        }
    }
    for (const key of ["fix", "help"]) {
        if (record[key] !== undefined && !filled_string(record[key])) {
            const message = `${at}.${key} must be text.`;
            problems.push({ path: ["requires", index, key], message });
        }
    }
    for (const key of REQUIRE_COMMAND_KEYS) {
        const command = record[key];
        if (typeof command === "string" && command.length > REQUIRE_COMMAND_CHARS_MAX) {
            problems.push({
                path: ["requires", index, key],
                message:
                    `${at}.${key} has ${command.length} characters; ` +
                    `at most ${REQUIRE_COMMAND_CHARS_MAX}.`,
            });
        }
    }
    const repo = record["repo"];
    if (repo !== undefined && !(typeof repo === "string" && repo in repos)) {
        problems.push({
            path: ["requires", index, "repo"],
            message: `${at}.repo "${String(repo)}" is not under repos.`,
        });
    }
    return problems;
}

function files_problems(files: unknown): SpecProblem[] {
    if (files === undefined) {
        return [];
    }
    if (typeof files !== "object" || files === null || Array.isArray(files)) {
        return [{ path: ["files"], message: "files must be a mapping of path to text." }];
    }
    const entries = Object.entries(files);
    if (entries.length > SPEC_FILES_MAX) {
        const message = `files has ${entries.length} entries; at most ${SPEC_FILES_MAX}.`;
        return [{ path: ["files"], message }];
    }
    const problems: SpecProblem[] = [];
    for (const [path, text] of entries) {
        const reason = file_path_problem(path);
        if (reason !== null) {
            problems.push({ path: ["files", path], message: `files "${path}": ${reason}.` });
        }
        if (typeof text !== "string") {
            problems.push({ path: ["files", path], message: `files "${path}" must be text.` });
        } else if (utf8_bytes(text) > SPEC_FILE_BYTES_MAX) {
            problems.push({
                path: ["files", path],
                message:
                    `files "${path}" has ${utf8_bytes(text)} bytes; ` +
                    `at most ${SPEC_FILE_BYTES_MAX}.`,
            });
        }
    }
    return problems;
}

/**
 * Why a `files` path is refused, or null: it must stay inside the project directory and
 * must not be the spec itself.
 */
export function file_path_problem(path: string): string | null {
    if (path.startsWith("/") || path.startsWith("~") || path.includes("\\")) {
        return "the path must be relative to the project directory";
    }
    const parts = path.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) {
        return "the path must not hold `..`, `.` or an empty part";
    }
    if (path === "spinner.yaml") {
        return "the spec cannot carry itself";
    }
    return null;
}

function variable_problems(record: Mapping, repos: Mapping): SpecProblem[] {
    const known = new Set(Object.keys(repos).map(repo_variable));
    // A `pass_env` name is a host variable that compose fills, whatever it is called.
    const pass_env = Array.isArray(record["pass_env"]) ? record["pass_env"] : [];
    const passed = new Set(pass_env.map(String));
    const names = [...known].map((name) => `\${${name}}`).join(", ");
    const problems: SpecProblem[] = [];
    for (const slot of slots_of(record)) {
        for (const match of slot.text.matchAll(REPO_VARIABLE)) {
            const name = match[1] ?? "";
            if (!known.has(name) && !passed.has(name)) {
                problems.push({
                    path: slot.path,
                    message:
                        `${spec_path_text(slot.path)} uses \${${name}}, which names no repo; ` +
                        `this file has ${names.length > 0 ? names : "no repos"}.`,
                });
            }
        }
    }
    return problems;
}

/** The strings that expand `${REPO_<KEY>}`, in a fixed order. Other value types are skipped. */
function slots_of(spec: unknown): Slot[] {
    const record = mapping(spec);
    const slots: Slot[] = [];
    const take = (path: SpecPath, holder: Mapping, key: string, command: boolean): void => {
        const text = holder[key];
        if (typeof text === "string") {
            slots.push({ path: [...path, key], holder, key, text, command });
        }
    };
    const requires = Array.isArray(record["requires"]) ? record["requires"] : [];
    requires.slice(0, REQUIRES_MAX).forEach((line: unknown, index) => {
        for (const key of REQUIRE_COMMAND_KEYS) {
            take(["requires", index], mapping(line), key, true);
        }
    });
    const seed = mapping(mapping(record["database"])["seed"]);
    for (const key of SEED_COMMAND_KEYS) {
        take(["database", "seed"], seed, key, true);
    }
    for (const [name, value] of Object.entries(mapping(record["services"]))) {
        const service = mapping(value);
        for (const key of SERVICE_COMMAND_KEYS) {
            take(["services", name], service, key, true);
        }
        const env = mapping(service["env"]);
        for (const key of Object.keys(env)) {
            take(["services", name, "env"], env, key, false);
        }
    }
    return slots;
}

/** The value as a mapping; an empty one for anything else, so a bad file yields no slots. */
function mapping(value: unknown): Mapping {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return {};
    }
    return value as Mapping;
}

function filled_string(value: unknown): boolean {
    return typeof value === "string" && value.trim().length > 0;
}

function utf8_bytes(text: string): number {
    return new TextEncoder().encode(text).length;
}

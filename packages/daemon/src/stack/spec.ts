// Finds, reads and checks `spinner.yaml` (docs/STACK_SPEC.md). `spinner new --project`
// resolves a name or a path to a file here; the loaded spec has every path made absolute, so
// a copy of it inside the session directory stays valid after the session moves.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LineCounter, isNode, parse, parseDocument, type Document } from "yaml";
import {
    expand_repo_variables, library_problems, login_problems, share_problems,
} from "@spinner/protocol";
import type {
    PluginBlock, PluginJson, ProjectBlockProblem, SpecPath, SpecProblem, StackSpec,
} from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";

export const SPEC_FILE = "spinner.yaml";

export interface LoadedSpec {
    /** Absolute path of the file the spec was read from. */
    path: string;
    spec: StackSpec;
}

/** The Spinner checkout this code runs from, for `local/<name>/spinner.yaml`. */
function spinner_checkout_root(): string {
    // This file lives at packages/daemon/{src,dist}/stack/spec.{ts,js}; four levels up is the
    // checkout root, whether the code runs from the sources or from the build.
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
}

/**
 * Resolves `--project`: a path to a spec file or to a directory holding one, else a project
 * name looked up under `local/<name>/` in the Spinner checkout and `<home>/projects/<name>/`.
 * Without a project, the current directory must hold a `spinner.yaml`.
 */
export function find_spec(project: string | undefined, home: SpinnerHome, cwd: string): string {
    if (project === undefined) {
        const here = join(cwd, SPEC_FILE);
        if (existsSync(here)) {
            return here;
        }
        throw new Error(`no ${SPEC_FILE} in ${cwd}; pass --project <name|path>`);
    }
    assert.ok(project.length > 0, "project must not be empty");
    const as_path = resolve(cwd, expand_home(project));
    if (existsSync(as_path)) {
        const path = statSync(as_path).isDirectory() ? join(as_path, SPEC_FILE) : as_path;
        if (existsSync(path)) {
            return path;
        }
        throw new Error(`${as_path} has no ${SPEC_FILE}`);
    }
    const candidates = [
        join(spinner_checkout_root(), "local", project, SPEC_FILE),
        join(home.root, "projects", project, SPEC_FILE),
    ];
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found === undefined) {
        throw new Error(`project "${project}" not found; looked in ${candidates.join(", ")}`);
    }
    return found;
}

/** One spec file as it was read: the spec, or why it did not load. */
export type SpecRead = { ok: true; spec: StackSpec } | { ok: false; error: string };

/** Upper bound on the directories under `examples/` that are read for a project's name. */
const EXAMPLES_MAX = 32;

/**
 * The spec under `examples/` whose `name` is `project`. An example's directory has its own
 * name (`sample-stack` holds the project `sample`), so `find_spec` cannot find it by name.
 */
function example_spec_path(project: string): string | null {
    const dir = join(spinner_checkout_root(), "examples");
    let entries: string[];
    try {
        entries = readdirSync(dir).sort().slice(0, EXAMPLES_MAX);
    } catch {
        return null;
    }
    for (const entry of entries) {
        const path = join(dir, entry, SPEC_FILE);
        if (existsSync(path)) {
            const read = read_spec_file(path);
            if (read.ok && read.spec.name === project) {
                return path;
            }
        }
    }
    return null;
}

/**
 * The file of the spec `project` names as it is now: what `find_spec` finds, else the
 * example of that name, else null. This is the one way a session's project is resolved to
 * its current spec: the plugins read a project's policy through it, and a preview's sign-in
 * reads `accounts` and `login`.
 */
export function project_spec_path(
    project: string | undefined,
    home: SpinnerHome,
    cwd: string,
): string | null {
    try {
        return find_spec(project, home, cwd);
    } catch {
        return project === undefined ? null : example_spec_path(project);
    }
}

/** One spec file, loaded and checked; a file that does not load is an answer, not a throw. */
export function read_spec_file(path: string): SpecRead {
    try {
        return { ok: true, spec: load_spec(path).spec };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * Reads and checks a spec file. Repo paths and the seed dump become absolute, and
 * `${REPO_<KEY>}` becomes the repo's path, so nothing after the loader knows the variable.
 */
export function load_spec(path: string): LoadedSpec {
    assert.ok(isAbsolute(path), `spec path must be absolute: ${path}`);
    const text = readFileSync(path, "utf8");
    const parsed: unknown = parse(text);
    const problem = check_spec_shape(parsed);
    if (problem !== null) {
        // The same problem, with its line when it is one of the sharing keys.
        throw new Error(`${path}: ${spec_text_problems(text)[0] ?? problem}`);
    }
    const spec = structuredClone(parsed as StackSpec);
    const dir = dirname(path);
    for (const repo of Object.values(spec.repos)) {
        repo.path = resolve(dir, expand_home(repo.path));
    }
    const dump = spec.database?.seed?.dump;
    if (dump !== undefined && spec.database?.seed !== undefined) {
        spec.database.seed.dump = resolve(dir, expand_home(dump));
    }
    for (const service of Object.values(spec.services)) {
        if (service.dockerfile !== undefined) {
            service.dockerfile = resolve(dir, expand_home(service.dockerfile));
        }
    }
    const paths = Object.entries(spec.repos).map(([key, repo]) => [key, repo.path]);
    expand_repo_variables(spec, Object.fromEntries(paths));
    return { path, spec };
}

/**
 * Everything wrong with a spec text, one sentence each: the YAML errors, else the first
 * problem of the shape, else every problem of the sharing keys and of the sign-in keys with
 * its line. Empty for a text that loads.
 */
export function spec_text_problems(text: string): string[] {
    const lines = new LineCounter();
    const document = parseDocument(text, { lineCounter: lines });
    if (document.errors.length > 0) {
        // The first line of a YAML error names the line and column; the rest draws the place.
        return document.errors.map(
            (error) => `The file is not YAML: ${error.message.split("\n")[0] ?? ""}`,
        );
    }
    const parsed: unknown = document.toJS();
    const shape = check_basic_shape(parsed);
    if (shape !== null) {
        return [shape];
    }
    return key_problems(parsed).map((problem) => {
        const line = line_of(document, lines, problem.path);
        return line === null ? problem.message : `line ${line}: ${problem.message}`;
    });
}

/** The line of the deepest node on `path` that the file has. */
function line_of(document: Document, lines: LineCounter, path: SpecPath): number | null {
    for (let length = path.length; length > 0; length -= 1) {
        const node = document.getIn(path.slice(0, length), true);
        if (isNode(node) && node.range !== undefined && node.range !== null) {
            return lines.linePos(node.range[0]).line;
        }
    }
    return null;
}

/**
 * A structural check that is cheap and dependency-free, plus the references the renderer
 * relies on. The JSON schema in the protocol package is the full definition.
 */
export function check_spec_shape(value: unknown): string | null {
    return check_basic_shape(value) ?? key_problems(value)[0]?.message ?? null;
}

/**
 * The check of the top-level keys the base does not own: each is the block of a plugin
 * (docs/PLUGINS.md, "The data rule"). The daemon's plugin host sets it. While none is set,
 * as in the CLI and in a Spinner without plugins, such a key is carried and not checked.
 * A problem it answers never fails the load: `spec_block_problems` answers it as a warning.
 */
export type BlockCheck = (spec: PluginBlock) => { plugin: string; problem: SpecProblem }[];

let block_check: BlockCheck | null = null;

export function set_block_check(check: BlockCheck | null): void {
    block_check = check;
}

/**
 * What the plugins that are on find wrong with their blocks of a spec text, each with its
 * line. Empty for a text that is not a YAML mapping: the loader says that.
 */
export function spec_block_problems(text: string): ProjectBlockProblem[] {
    if (block_check === null) {
        return [];
    }
    const lines = new LineCounter();
    const document = parseDocument(text, { lineCounter: lines });
    const parsed: unknown = document.errors.length > 0 ? null : document.toJS();
    if (typeof parsed !== "object" || parsed === null) {
        return [];
    }
    // SAFETY: the value came out of the YAML parser and is a mapping, so it is a JSON object.
    return block_check(parsed as PluginBlock).map(({ plugin, problem }) => {
        const line = line_of(document, lines, problem.path);
        return {
            plugin,
            message: line === null ? problem.message : `line ${line}: ${problem.message}`,
        };
    });
}

/**
 * The top-level key `key` of a loaded spec as parsed: a plugin's block, which the base
 * carries and does not read. Undefined when the file has none.
 */
export function spec_block(spec: StackSpec, key: string): PluginJson | undefined {
    const found: unknown = Object.entries(spec).find(([name]) => name === key)?.[1];
    // SAFETY: the spec came out of the YAML parser with every key of the file, so a key
    // the type does not name is there as JSON.
    return found as PluginJson | undefined;
}

/**
 * The problems of the sharing keys, then of `accounts` and each service's `login`, then
 * of `library`.
 */
function key_problems(value: unknown): SpecProblem[] {
    return [...share_problems(value), ...login_problems(value), ...library_problems(value)];
}

/** The shape every spec has had; the later keys are checked by `key_problems`. */
function check_basic_shape(value: unknown): string | null {
    if (typeof value !== "object" || value === null) {
        return "not a YAML mapping";
    }
    const record = value as Record<string, unknown>;
    for (const key of ["name", "base"]) {
        if (typeof record[key] !== "string" || (record[key] as string).length === 0) {
            return `missing string \`${key}\``;
        }
    }
    if (!/^[a-z0-9-]+$/.test(record["name"] as string)) {
        return "`name` must be lower-case letters, digits and dashes";
    }
    for (const key of ["repos", "services"]) {
        if (typeof record[key] !== "object" || record[key] === null) {
            return `missing mapping \`${key}\``;
        }
    }
    const repos = record["repos"] as Record<string, unknown>;
    const services = record["services"] as Record<string, Record<string, unknown>>;
    for (const [name, repo] of Object.entries(repos)) {
        if (typeof (repo as Record<string, unknown>)["path"] !== "string") {
            return `repos.${name} needs a \`path\``;
        }
    }
    for (const [name, service] of Object.entries(services)) {
        const problem = check_service_shape(name, service, repos, services);
        if (problem !== null) {
            return problem;
        }
    }
    const database = record["database"] as Record<string, unknown> | undefined;
    if (database !== undefined && database["server"] === "external" && !database["external"]) {
        return "database.server is external but `database.external` is missing";
    }
    return null;
}

function check_service_shape(
    name: string,
    service: Record<string, unknown>,
    repos: Record<string, unknown>,
    services: Record<string, unknown>,
): string | null {
    if (!/^[a-z0-9-]+$/.test(name)) {
        return `services.${name}: names are lower-case letters, digits and dashes`;
    }
    const on_host = service["runtime"] === "host";
    if (!on_host && typeof service["image"] !== "string") {
        return `services.${name} needs an \`image\``;
    }
    const repo = service["repo"];
    if (repo !== undefined && !(typeof repo === "string" && repo in repos)) {
        return `services.${name}.repo "${String(repo)}" is not under repos`;
    }
    // A host service runs in its repo's worktree. A spec without repos is a session's own
    // stack spec, whose services run from the session's files.
    const lacks_repo = repo === undefined && Object.keys(repos).length > 0;
    if (on_host && (lacks_repo || typeof service["command"] !== "string")) {
        return `services.${name}: runtime host needs a repo and a command`;
    }
    if (!on_host && service["host"] !== undefined && typeof service["port"] !== "number") {
        return `services.${name} has a host but no port`;
    }
    const depends_on = service["depends_on"];
    if (depends_on !== undefined) {
        if (!Array.isArray(depends_on)) {
            return `services.${name}.depends_on must be a list`;
        }
        const missing = depends_on.find((other) => !(other in services));
        if (missing !== undefined) {
            return `services.${name}.depends_on "${String(missing)}" is not a service`;
        }
    }
    return null;
}

/** `~/x` becomes `<home>/x`. Other paths are returned unchanged. */
export function expand_home(path: string): string {
    if (path === "~") {
        return homedir();
    }
    if (path.startsWith("~/")) {
        return join(homedir(), path.slice(2));
    }
    return path;
}

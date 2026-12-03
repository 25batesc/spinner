// Import: a project file from another machine becomes an ordinary project under
// `<home>/projects/<name>/`. Two calls, so a person reads before the machine acts.
// `inspect_import` runs nothing and writes nothing: it says what the file holds, which
// clones of its repos this machine has, and every command the file can run. `plan_import`
// refuses what can be refused at once; `run_import` is the job: each repo is verified or
// cloned, the file is written with this machine's paths (to a directory beside the
// project's, renamed into place, so a failure leaves nothing half-written), and the check
// of the machine is its last step. A project file is code; nothing of it runs before that.
import assert from "node:assert/strict";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parseDocument, type Document } from "yaml";
import { SPEC_TEXT_BYTES_MAX, spec_accounts, spec_commands } from "@spinner/protocol";
import type {
    ProjectCheckLine,
    ProjectImportRepo,
    ProjectImportRequest,
    ProjectInspectExisting,
    ProjectInspectRepo,
    ProjectInspectResponse,
    StackService,
    StackSpec,
} from "@spinner/protocol";
import {
    CLONE_SEARCH_BOUNDS,
    checkout_origin,
    find_clones,
    repo_url_key,
    same_repo_url,
    type CloneSearchBounds,
} from "./git/clones.js";
import type { SpinnerHome } from "./home.js";
import { ProjectRefusal, REPLACED_MARK, list_projects } from "./projects.js";
import { run } from "./stack/shell.js";
import { SPEC_FILE, load_spec, spec_text_problems } from "./stack/spec.js";

/** One `git clone` may run this long; a large repository on a slow line needs it. */
const CLONE_TIMEOUT_MS = 30 * 60_000;

/**
 * Bytes of an import call's body: the text bound, doubled for JSON's escapes, and the repo
 * choices.
 */
export const IMPORT_BODY_MAX = 2 * SPEC_TEXT_BYTES_MAX + 64 * 1024;

/** Repo choices one import request may carry; a project has a handful of repos. */
const IMPORT_REPOS_MAX = 64;

type Log = (line: string) => void;

/** What import needs of the machine. `user_home` is the person's home directory. */
export interface ImportDeps {
    home: SpinnerHome;
    user_home: string;
    log: Log;
    now: () => Date;
    /** The check of the imported project: the job's last step. */
    check: (name: string) => Promise<ProjectCheckLine[]>;
}

/** An import that passed every refusal that needs no work. */
export interface ImportPlan {
    name: string;
    document: Document;
    spec: StackSpec;
    repos: Record<string, ProjectImportRepo>;
    /** `<home>/projects/<name>`. */
    dir: string;
}

/** Why the text is no project file, one sentence each; empty for one that loads. */
function text_problems(text: string): string[] {
    if (Buffer.byteLength(text) > SPEC_TEXT_BYTES_MAX) {
        return [`The file is larger than ${SPEC_TEXT_BYTES_MAX} bytes.`];
    }
    return spec_text_problems(text);
}

export function inspect_import(
    home: SpinnerHome,
    text: string,
    user_home: string,
    bounds: CloneSearchBounds = CLONE_SEARCH_BOUNDS,
): ProjectInspectResponse {
    const problems = text_problems(text);
    if (problems.length > 0) {
        return {
            problems,
            name: null,
            existing: null,
            repos: [],
            services: [],
            files: [],
            commands: [],
            accounts: [],
        };
    }
    const spec = parseDocument(text).toJS() as StackSpec;
    return {
        problems,
        name: spec.name,
        existing: existing_project(home, spec.name),
        repos: inspect_repos(spec, user_home, bounds),
        services: Object.entries(spec.services).map(([name, service]) => ({
            name,
            line: service_line(service),
        })),
        files: Object.entries(spec.files ?? {}).map(([path, content]) => ({
            path,
            bytes: Buffer.byteLength(content),
        })),
        commands: spec_commands(spec),
        accounts: spec_accounts(spec),
    };
}

function existing_project(home: SpinnerHome, name: string): ProjectInspectExisting | null {
    const taken = list_projects(home, () => {}).find((project) => project.name === name);
    if (taken === undefined) {
        return null;
    }
    const link = taken.source === "home" && lstatSync(dirname(taken.path)).isSymbolicLink();
    return {
        path: taken.path,
        source: taken.source,
        linked: taken.source === "local" || link,
        replaceable: taken.source === "home" && !link,
    };
}

/** Each repo with the clones of its URL: the hinted path first, then the home directory's. */
function inspect_repos(
    spec: StackSpec,
    user_home: string,
    bounds: CloneSearchBounds,
): ProjectInspectRepo[] {
    const urls = Object.values(spec.repos).flatMap((repo) => (repo.url ? [repo.url] : []));
    const found =
        urls.length === 0 ? new Map<string, string[]>() : find_clones(user_home, urls, bounds);
    return Object.entries(spec.repos).map(([key, repo]) => {
        const hinted = in_home(repo.path, user_home);
        const clones: string[] = [];
        if (isAbsolute(hinted) && clone_matches(hinted, repo.url)) {
            clones.push(hinted);
        }
        const searched = repo.url === undefined ? [] : (found.get(repo_url_key(repo.url)) ?? []);
        clones.push(...searched.filter((path) => path !== hinted));
        return {
            key,
            url: repo.url ?? null,
            hint: repo.path,
            clones,
            clone_into: join(user_home, "spinner-projects", spec.name, key),
        };
    });
}

/** True for a git checkout at `path` whose origin is `url`; any checkout when no url. */
function clone_matches(path: string, url: string | undefined): boolean {
    if (!existsSync(join(path, ".git"))) {
        return false;
    }
    const origin = checkout_origin(path);
    return url === undefined || (origin !== null && same_repo_url(origin, url));
}

/** `~/x` under the person's home directory; other paths as they are. */
function in_home(path: string, user_home: string): string {
    if (path === "~") {
        return user_home;
    }
    return path.startsWith("~/") ? join(user_home, path.slice(2)) : path;
}

function service_line(service: StackService): string {
    const where = service.runtime === "host" ? "on the host" : `in ${service.image ?? "an image"}`;
    const parts = [where];
    if (service.repo !== undefined) {
        parts.push(`repo ${service.repo}`);
    }
    if (service.command !== undefined) {
        parts.push(`runs ${service.command}`);
    }
    if (service.host !== undefined) {
        parts.push(`preview ${service.host}`);
    }
    return parts.join(", ");
}

/** The body of `POST /projects/import` as a request, or a 400 that says what it lacks. */
export function import_request_of(input: unknown): ProjectImportRequest {
    const body = (typeof input === "object" && input !== null ? input : {}) as Record<
        string,
        unknown
    >;
    const { text, repos, replace } = body;
    if (typeof text !== "string") {
        throw new ProjectRefusal("`text` is required: the project file as text", 400);
    }
    const choices = Object.entries(
        typeof repos === "object" && repos !== null ? (repos as Record<string, unknown>) : {},
    );
    if (choices.length > IMPORT_REPOS_MAX) {
        throw new ProjectRefusal(`\`repos\` holds more than ${IMPORT_REPOS_MAX} choices`, 400);
    }
    const chosen: Record<string, ProjectImportRepo> = {};
    for (const [key, value] of choices) {
        const choice = (typeof value === "object" && value !== null ? value : {}) as Record<
            string,
            unknown
        >;
        if (typeof choice["path"] === "string") {
            chosen[key] = { path: choice["path"] };
        } else if (typeof choice["clone_into"] === "string") {
            chosen[key] = { clone_into: choice["clone_into"] };
        } else {
            throw new ProjectRefusal(
                `repos.${key} must be {"path": "…"} or {"clone_into": "…"}`,
                400,
            );
        }
    }
    return { text, repos: chosen, replace: replace === true };
}

/**
 * Checks an import request without doing anything: the file loads, the name is free (or
 * may be replaced), and every repo has a usable choice. Throws a `ProjectRefusal`.
 */
export function plan_import(deps: ImportDeps, request: ProjectImportRequest): ImportPlan {
    const problems = text_problems(request.text);
    if (problems.length > 0) {
        throw new ProjectRefusal(`the file does not load: ${problems.join(" ")}`, 400);
    }
    const document = parseDocument(request.text);
    const spec = document.toJS() as StackSpec;
    const dir = join(deps.home.root, "projects", spec.name);
    refuse_taken_name(deps.home, spec.name, dir, request.replace === true);
    const repos: Record<string, ProjectImportRepo> = {};
    for (const [key, repo] of Object.entries(spec.repos)) {
        const choice = request.repos[key];
        if (choice === undefined) {
            throw new ProjectRefusal(
                `repos.${key} needs a choice: {"path": …} for a clone, or {"clone_into": …}`,
                400,
            );
        }
        const given = "path" in choice ? choice.path : choice.clone_into;
        const path = in_home(given, deps.user_home);
        if (!isAbsolute(path)) {
            const how = "must be absolute or start with ~";
            throw new ProjectRefusal(`repos.${key}: ${given} ${how}`, 400);
        }
        if ("clone_into" in choice && repo.url === undefined) {
            throw new ProjectRefusal(`repos.${key} has no url in the file; give a path`, 400);
        }
        repos[key] = "path" in choice ? { path } : { clone_into: path };
    }
    return { name: spec.name, document, spec, repos, dir };
}

/** A name in use is refused unless it is the home's own directory and `replace` is set. */
function refuse_taken_name(home: SpinnerHome, name: string, dir: string, replace: boolean): void {
    const existing = existing_project(home, name);
    if (existing !== null && !existing.replaceable) {
        const what = existing.source === "examples" ? "the example" : "a linked project";
        throw new ProjectRefusal(
            `a project "${name}" exists at ${existing.path}: ${what} is never written over; ` +
                "change `name:` in the file",
            409,
        );
    }
    if (existing !== null && !replace) {
        throw new ProjectRefusal(
            `a project "${name}" exists at ${existing.path}; pass replace: true to keep it ` +
                `as ${name}${REPLACED_MARK}<time> and write the new one`,
            409,
        );
    }
    if (existing === null && existsSync(dir)) {
        throw new ProjectRefusal(`${dir} exists and holds no project; move it away first`, 409);
    }
}

/** The import job. Logs `step n of m` as the `setup` job does; returns the check's lines. */
export async function run_import(
    deps: ImportDeps,
    plan: ImportPlan,
    log: Log,
): Promise<ProjectCheckLine[]> {
    const keys = Object.keys(plan.spec.repos);
    const total = keys.length + 2;
    const paths: Record<string, string> = {};
    for (const [index, key] of keys.entries()) {
        const choice = plan.repos[key];
        const repo = plan.spec.repos[key];
        assert.ok(choice !== undefined && repo !== undefined, `plan has no choice for ${key}`);
        if ("path" in choice) {
            log(`step ${index + 1} of ${total}: repo ${key}: using the clone at ${choice.path}`);
            verify_clone(key, choice.path, repo.url);
            paths[key] = choice.path;
        } else {
            assert.ok(repo.url !== undefined, `plan clones ${key} without a url`);
            const into = choice.clone_into;
            if (clone_matches(into, repo.url)) {
                // An import that failed at a later repo already cloned this one: the same
                // request, sent again, goes on from there.
                log(`step ${index + 1} of ${total}: repo ${key}: using the clone at ${into}`);
            } else {
                log(`step ${index + 1} of ${total}: repo ${key}: git clone ${repo.url} ${into}`);
                await clone_repo(repo.url, into);
            }
            paths[key] = into;
        }
    }
    log(`step ${total - 1} of ${total}: writing ${join(plan.dir, SPEC_FILE)}`);
    const kept = write_project(deps, plan, paths);
    if (kept !== null) {
        log(`the project that was there is kept at ${kept}`);
    }
    deps.log(`projects: imported ${plan.name} at ${join(plan.dir, SPEC_FILE)}`);
    log(`step ${total} of ${total}: checking this machine`);
    const lines = await deps.check(plan.name);
    for (const line of lines) {
        log(`  ${line.state.padEnd(7)}  ${line.name}`);
    }
    return lines;
}

function verify_clone(key: string, path: string, url: string | undefined): void {
    if (!existsSync(join(path, ".git"))) {
        throw new Error(`repos.${key}: ${path} is not a git clone`);
    }
    if (url === undefined) {
        return;
    }
    const origin = checkout_origin(path);
    if (origin === null) {
        throw new Error(`repos.${key}: ${path} has no origin; the file names ${url}`);
    }
    if (!same_repo_url(origin, url)) {
        throw new Error(
            `repos.${key}: ${path} is a clone of ${origin}; the file names ${url}`,
        );
    }
}

/** `git clone <url> <dir>` with the person's own credentials; the error is git's sentence. */
async function clone_repo(url: string, dir: string): Promise<void> {
    if (existsSync(dir) && readdirSync(dir).length > 0) {
        throw new Error(`${dir} exists and is not empty; pick an empty folder or use it as a path`);
    }
    mkdirSync(dirname(dir), { recursive: true });
    // The daemon has no terminal: a clone that would ask for a password fails instead.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const result = await run("git", ["clone", url, dir], { env, timeout_ms: CLONE_TIMEOUT_MS });
    if (result.code !== 0) {
        const said = result.stderr.trim().split("\n").at(-1) ?? "";
        const why = result.killed ? "it ran too long and was stopped" : said;
        throw new Error(`git clone ${url} failed: ${why}`);
    }
}

/**
 * Writes the spec with this machine's repo paths, and the `files:` entries, into a
 * directory beside the project's, then renames it into place. A project that was there
 * moves to `<name>.replaced-<time>` first and is returned; it is never deleted.
 */
function write_project(
    deps: ImportDeps,
    plan: ImportPlan,
    paths: Record<string, string>,
): string | null {
    const stamp = deps.now().toISOString().replace(/[-:.]/g, "");
    const projects = dirname(plan.dir);
    const temp = join(projects, `.${plan.name}.importing-${stamp}`);
    mkdirSync(temp, { recursive: true });
    try {
        for (const [key, path] of Object.entries(paths)) {
            plan.document.setIn(["repos", key, "path"], path);
        }
        const spec_path = join(temp, SPEC_FILE);
        writeFileSync(spec_path, plan.document.toString({ lineWidth: 0 }));
        for (const [path, content] of Object.entries(plan.spec.files ?? {})) {
            const target = resolve(temp, path);
            assert.ok(target.startsWith(`${temp}${sep}`), `files path leaves the project: ${path}`);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, content);
        }
        load_spec(spec_path);
        return move_into_place(temp, plan.dir, `${plan.dir}${REPLACED_MARK}${stamp}`);
    } catch (error) {
        rmSync(temp, { recursive: true, force: true });
        throw error;
    }
}

function move_into_place(temp: string, dir: string, kept: string): string | null {
    const replaced = existsSync(dir);
    if (replaced) {
        renameSync(dir, kept);
    }
    try {
        renameSync(temp, dir);
    } catch (error) {
        if (replaced) {
            renameSync(kept, dir);
        }
        throw error;
    }
    return replaced ? kept : null;
}

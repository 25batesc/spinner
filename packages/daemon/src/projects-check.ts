// `GET /projects/:name/check`: what this machine lacks for a project, one line per fact.
// The built-in lines come from the spec with no work by its author, in a fixed order: the
// repos, the files a worktree copies from them, the `pass_env` names, the accounts a
// service signs in with, Docker, the proxy's port, the database and its template, the
// images. The author's `requires` lines follow, and then the lines of the plugins that are
// on, each under the id `<plugin>.<id>`. A project whose stack spec writes its addresses
// with the session's id has one more line, a note with an offer: that state is supported,
// so the line is never `missing`.
// A built-in line only reads; a `requires` check is the author's command. A line that has a
// fix says so, and `fix` runs it as a job.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import type {
    PluginCheck,
    PluginProject,
    ProjectCheckLine,
    ProjectCheckState,
    StackDatabase,
    StackRequirement,
    StackSpec,
} from "@spinner/protocol";
import {
    ID_ADDRESS_TEXT, SESSION_HOST_TEXT, id_address_count, project_label, spec_accounts,
} from "@spinner/protocol";
import { account_views } from "./accounts.js";
import { checkout_origin, same_repo_url } from "./git/clones.js";
import type { SpinnerHome } from "./home.js";
import { ProjectRefusal, REPLACED_MARK, find_project } from "./projects.js";
import { PROXY_CONTAINER, build_image, find_dev_dockerfile } from "./stack/docker.js";
import { DatabaseServer, server_address } from "./stack/postgres.js";
import { PROXY_PORT_DEFAULT, seed_rebuild, template_name } from "./stack/runner.js";
import { run } from "./stack/shell.js";
import { SPEC_FILE, load_spec, type LoadedSpec } from "./stack/spec.js";
import { list_sessions } from "./store/session-store.js";

/** One `requires` check may run this long; then the line is `unknown: timed out`. */
export const REQUIRE_CHECK_MS = 20_000;

/** One fix may run this long: an install or a login can be slow. */
const REQUIRE_FIX_MS = 30 * 60_000;

/** Characters of a failed check's output kept as the line's `detail`. */
export const CHECK_DETAIL_CHARS_MAX = 4096;

/** One `docker` question's bound; `docker info` on a sleeping Docker Desktop is slow. */
const DOCKER_PROBE_MS = 15_000;

/** How long the proxy port may take to accept a connection before it counts as free. */
const PORT_PROBE_MS = 1_000;

type Log = (line: string) => void;

/** What the database probe found: one question to the server answers two lines. */
export type DatabaseFound = { answers: true; template: boolean } | { answers: false; why: string };

/**
 * The machine as the check sees it. The daemon's own (`machine_probes`) asks Docker through
 * the `docker` client and Postgres through `DatabaseServer`, as the stack runner does; a
 * test passes its own, so no test needs Docker or a database.
 */
export interface MachineProbes {
    /** Where `pass_env` names are looked up, and what a check command inherits. */
    env: NodeJS.ProcessEnv;
    docker(): Promise<{ answers: boolean; detail: string }>;
    /** `own`: Spinner's proxy runs. Else whether anything listens on the port. */
    proxy_port(port: number): Promise<"own" | "free" | "taken">;
    image_exists(image: string): Promise<boolean>;
    database(database: StackDatabase, template: string): Promise<DatabaseFound>;
    seed_rebuild(loaded: LoadedSpec, log: Log): Promise<void>;
    build_image(image: string, dockerfile: string, log: Log): Promise<void>;
    /** The bound of one `requires` check; `REQUIRE_CHECK_MS` when absent. Tests shorten it. */
    check_ms?: number;
}

export function machine_probes(home: SpinnerHome, env: NodeJS.ProcessEnv): MachineProbes {
    const docker = (args: string[]) => run("docker", args, { env, timeout_ms: DOCKER_PROBE_MS });
    return {
        env,
        docker: async () => {
            const result = await docker(["info", "--format", "{{.ServerVersion}}"]);
            if (result.code === 0) {
                return { answers: true, detail: `Docker ${String(result.stdout).trim()}` };
            }
            const why = result.code === 127 ? "docker is not on PATH" : last_line(result.stderr);
            return { answers: false, detail: why };
        },
        proxy_port: async (port) => {
            const running = "{{.State.Running}}";
            const state = await docker(["inspect", "--format", running, PROXY_CONTAINER]);
            if (state.code === 0 && String(state.stdout).trim() === "true") {
                return "own";
            }
            return (await port_answers(port)) ? "taken" : "free";
        },
        image_exists: async (image) => {
            const result = await docker(["image", "inspect", image, "--format", "{{.Id}}"]);
            return result.code === 0;
        },
        database: async (database, template) => {
            try {
                const server = new DatabaseServer(server_address(database));
                return { answers: true, template: await server.database_exists(template) };
            } catch (error) {
                return { answers: false, why: describe(error) };
            }
        },
        seed_rebuild: (loaded, log) => seed_rebuild(home, loaded, {}, log),
        build_image,
    };
}

/** True when something accepts a connection on the loopback port. Nothing is bound. */
function port_answers(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = connect({ host: "127.0.0.1", port, timeout: PORT_PROBE_MS });
        const done = (answers: boolean): void => {
            socket.destroy();
            resolve(answers);
        };
        socket.once("connect", () => done(true));
        socket.once("timeout", () => done(false));
        socket.once("error", () => done(false));
    });
}

interface Found {
    state: ProjectCheckState;
    detail: string;
}

/** One line before it is looked at: what it is, how to look, and its fix when it has one. */
interface CheckItem {
    id: string;
    name: string;
    help?: string;
    look: () => Promise<Found>;
    fix?: { label: string; run: (log: Log) => Promise<void> };
    /**
     * True for a note: the line is `ok` and its fix is a choice the person may never make,
     * so its `help` and its `fix` show on the `ok` line.
     */
    offer?: true;
}

/** Runs checks and fixes. One check runs at a time, whoever asks. */
export class ProjectChecker {
    private tail: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly home: SpinnerHome,
        private readonly probes: MachineProbes,
        private readonly log: Log,
        /** The plugins' lines of a project (`plugins/host.ts`); none when not given. */
        private readonly plugin_checks?: (project: PluginProject) => PluginCheck[],
    ) {}

    /** The lines of the project, each looked at in order. 404 for an unknown project. */
    check(name: string): Promise<ProjectCheckLine[]> {
        const items = this.items(name);
        const lines = this.tail.then(() => look_at(items));
        this.tail = lines.catch(() => undefined);
        return lines;
    }

    /**
     * The work of the fix of line `id`, for a job. 404 for an unknown project or line, 409
     * for a line without a fix. Nothing runs before the returned function is called.
     */
    fix(name: string, id: string): (log: Log) => Promise<void> {
        const item = this.items(name).find((entry) => entry.id === id);
        if (item === undefined) {
            throw new ProjectRefusal(`the check of ${name} has no line "${id}"`, 404);
        }
        const fix = item.fix;
        if (fix === undefined) {
            throw new ProjectRefusal(`the line "${item.name}" has no fix; do it by hand`, 409);
        }
        return async (log) => {
            this.log(`projects: fix ${id} of ${name} (${fix.label})`);
            await fix.run(log);
        };
    }

    private items(name: string): CheckItem[] {
        const project = find_project(this.home, name, this.log);
        const loaded = load_spec(project.path);
        const plugin_checks = this.plugin_checks?.({ name: project.name, path: project.path });
        // One answer from Docker serves the Docker line and every image line of this run.
        let docker: ReturnType<MachineProbes["docker"]> | null = null;
        const docker_once = (): ReturnType<MachineProbes["docker"]> => {
            docker ??= this.probes.docker();
            return docker;
        };
        return [
            ...repo_items(loaded.spec),
            ...seed_path_items(loaded.spec),
            ...pass_env_items(loaded.spec, this.probes.env),
            ...account_items(loaded.spec, this.home),
            docker_item(docker_once),
            proxy_item(loaded.spec, this.probes),
            ...database_items(loaded, this.probes),
            ...image_items(loaded.spec, this.probes, docker_once),
            ...address_items(loaded, this.home),
            ...require_items(loaded, this.probes),
            ...(plugin_checks ?? []).map(plugin_item),
        ];
    }
}

async function look_at(items: readonly CheckItem[]): Promise<ProjectCheckLine[]> {
    const lines: ProjectCheckLine[] = [];
    for (const item of items) {
        const found = await item.look();
        const offer = item.offer === true;
        const helps = offer || found.state !== "ok";
        const fixes = offer || found.state === "missing";
        lines.push({
            id: item.id,
            name: item.name,
            state: found.state,
            detail: found.detail,
            ...(helps && item.help !== undefined ? { help: item.help } : {}),
            ...(fixes && item.fix !== undefined ? { fix: { label: item.fix.label } } : {}),
        });
    }
    return lines;
}

function repo_items(spec: StackSpec): CheckItem[] {
    return Object.entries(spec.repos).map(([key, repo]) => ({
        id: `repo.${key}`,
        name: `repo ${key}`,
        help: `Clone it there, or write where it is as repos.${key}.path in the project file.`,
        look: async () => {
            if (!existsSync(join(repo.path, ".git"))) {
                return missing(`${repo.path} is not a git clone`);
            }
            const origin = checkout_origin(repo.path);
            if (repo.url === undefined) {
                return ok(`${repo.path} (the file names no url to compare)`);
            }
            if (origin === null || !same_repo_url(origin, repo.url)) {
                const has = origin === null ? "has no origin" : `has the origin ${origin}`;
                return missing(`${repo.path} ${has}; the file names ${repo.url}`);
            }
            return ok(`${repo.path}, origin ${origin}`);
        },
    }));
}

/** The untracked files and directories a new worktree takes from the primary checkout. */
function seed_path_items(spec: StackSpec): CheckItem[] {
    const items: CheckItem[] = [];
    for (const [key, repo] of Object.entries(spec.repos)) {
        const paths = [...(repo.seed_files ?? []), ...(repo.seed_links ?? [])];
        paths.forEach((path, index) => {
            items.push({
                id: `seed.${key}.${index}`,
                name: `${key}: ${path}`,
                help:
                    `A new worktree of ${key} takes ${path} from ${repo.path}; ` +
                    "make it there once (an install, or a copy from a teammate).",
                look: async () =>
                    existsSync(join(repo.path, path))
                        ? ok(join(repo.path, path))
                        : missing(`${join(repo.path, path)} does not exist`),
            });
        });
    }
    return items;
}

function pass_env_items(spec: StackSpec, env: NodeJS.ProcessEnv): CheckItem[] {
    return (spec.pass_env ?? []).map((name) => ({
        id: `env.${name}`,
        name: `environment ${name}`,
        help: `Set ${name} where the daemon starts (<home>/env for the app), then restart it.`,
        // The value is never shown: it is a secret more often than not.
        look: async () =>
            (env[name] ?? "") === "" ? missing("the daemon has no value") : ok("has a value"),
    }));
}

/** One line per account a service's `login` names. An account no service uses asks nothing. */
function account_items(spec: StackSpec, home: SpinnerHome): CheckItem[] {
    return spec_accounts(spec)
        .filter((account) => account.services.length > 0)
        .map((account) => ({
            id: `account.${account.name}`,
            name: `account ${account.name}`,
            help: "Enter it under Accounts on the project's page.",
            // Whether it is entered, read when the line is looked at; never a value.
            look: async () => {
                const views = account_views(home, spec);
                const entered = views.find((view) => view.name === account.name)?.entered;
                const used = `signs in to ${account.services.join(", ")}`;
                return entered === true ? ok(`entered; ${used}`) : missing(`not entered; ${used}`);
            },
        }));
}

function docker_item(docker: () => ReturnType<MachineProbes["docker"]>): CheckItem {
    return {
        id: "docker",
        name: "Docker answers",
        help: "Start Docker Desktop or OrbStack.",
        look: async () => {
            const found = await docker();
            return found.answers ? ok(found.detail) : missing(found.detail);
        },
    };
}

function proxy_item(spec: StackSpec, probes: MachineProbes): CheckItem {
    const port = spec.proxy?.http_port ?? PROXY_PORT_DEFAULT;
    return {
        id: "proxy-port",
        name: `port ${port} for the proxy`,
        help: `Stop what listens on port ${port}, or set proxy.http_port in the project file.`,
        look: async () => {
            const found = await probes.proxy_port(port);
            if (found === "taken") {
                return missing(`another program listens on port ${port}`);
            }
            return ok(found === "own" ? `${PROXY_CONTAINER} runs` : `port ${port} is free`);
        },
    };
}

/** An external server gets a line of its own; the template line follows for a template. */
function database_items(loaded: LoadedSpec, probes: MachineProbes): CheckItem[] {
    const database = loaded.spec.database;
    if (database === undefined) {
        return [];
    }
    const template = template_name(loaded.spec);
    const address = server_address(database);
    const where = `${address.host}:${address.port}`;
    let found: Promise<DatabaseFound> | null = null;
    const once = (): Promise<DatabaseFound> => {
        found ??= probes.database(database, template);
        return found;
    };
    const items: CheckItem[] = [];
    if (database.server === "external") {
        items.push({
            id: "database",
            name: `database server ${where}`,
            help: "Start that server; Spinner does not manage an external database.",
            look: async () => {
                const answer = await once();
                return answer.answers ? ok("answers") : missing(answer.why);
            },
        });
    }
    if (database.mode !== "template") {
        return items;
    }
    const item: CheckItem = {
        id: "template",
        name: `template database ${template}`,
        help: "Sessions clone it; build it once with the seed rebuild.",
        look: async () => {
            const answer = await once();
            if (!answer.answers) {
                return missing(`postgres at ${where} does not answer: ${answer.why}`);
            }
            return answer.template ? ok(`on ${where}`) : missing(`not on ${where}`);
        },
    };
    if (database.seed !== undefined) {
        item.fix = {
            label: "Rebuild the template",
            run: (log) => probes.seed_rebuild(loaded, log),
        };
    }
    return [...items, item];
}

/** One line per image Spinner builds: the spec's `dockerfile`, else the repo's dev one. */
function image_items(
    spec: StackSpec,
    probes: MachineProbes,
    docker: () => ReturnType<MachineProbes["docker"]>,
): CheckItem[] {
    const items = new Map<string, CheckItem>();
    for (const [name, service] of Object.entries(spec.services)) {
        const image = service.image;
        const repo = service.repo === undefined ? undefined : spec.repos[service.repo];
        const dockerfile =
            service.dockerfile ??
            (repo === undefined ? null : find_dev_dockerfile(repo.path, service.workdir));
        if (image === undefined || dockerfile === null || items.has(image)) {
            continue;
        }
        items.set(image, {
            id: `image.${name}`,
            name: `image ${image}`,
            help: `It is built from ${dockerfile}; the first up builds it too.`,
            look: async () => {
                if (!existsSync(dockerfile)) {
                    return missing(`${dockerfile} does not exist`);
                }
                if (!(await docker()).answers) {
                    return unknown("Docker does not answer");
                }
                return (await probes.image_exists(image)) ? ok("built") : missing("not built");
            },
            fix: {
                label: "Build the image",
                run: (log) => probes.build_image(image, dockerfile, log),
            },
        });
    }
    return [...items.values()];
}

/** The label of the offer on the addresses line: a choice, not a repair. */
export const READABLE_ADDRESSES_FIX = "use readable addresses";

/** How a session comes to the rewritten file: nothing changes under a running stack. */
const TAKES_IT =
    "A new session has it from the start; a session that exists takes it when its project " +
    "is attached again (its lead's `project` `attach`), at its next spin up.";

/**
 * The note of a project whose stack spec writes its own services' addresses with the id
 * (`${SESSION_ID}.localhost` in an `env`): its sessions show the address with the id, which
 * works as it always has. The offer rewrites that text to `${SESSION_HOST}` in the
 * project's file and keeps the file as it was, the way a replaced project is kept.
 */
function address_items(loaded: LoadedSpec, home: SpinnerHome): CheckItem[] {
    const places = id_address_count(loaded.spec);
    if (places === 0) {
        return [];
    }
    const name = loaded.spec.name;
    const hosted = Object.values(loaded.spec.services).find((entry) => entry.host !== undefined);
    const label = hosted?.host ?? "<service>";
    const live = list_sessions(home).sessions.find((entry) => entry.session.project === name);
    const id = live?.session.id ?? "<session id>";
    const where = places === 1 ? "1 place" : `${places} places`;
    const kept_dir = join(home.root, "projects", `${name}${REPLACED_MARK}`);
    const readable = project_label(name) === null
        ? `${label}.<short name>.localhost`
        : `${label}.<short name>.${name}.localhost`;
    return [{
        id: "addresses",
        name: "addresses use the session's id",
        offer: true,
        help:
            `That works as it is. For readable ones (${readable}), ` +
            `\`${READABLE_ADDRESSES_FIX}\` writes ${SESSION_HOST_TEXT} in place of ` +
            `${ID_ADDRESS_TEXT} in ${where} of ${loaded.path} and keeps the file as it was ` +
            `under ${kept_dir}<time>/. ${TAKES_IT}`,
        look: async () =>
            ok(`${label}.${id}.localhost: the stack spec writes ${ID_ADDRESS_TEXT} in ${where}`),
        fix: {
            label: READABLE_ADDRESSES_FIX,
            run: async (log) => use_session_host(loaded.path, `${kept_dir}${stamp()}`, log),
        },
    }];
}

function stamp(): string {
    return new Date().toISOString().replace(/[-:.]/g, "");
}

/**
 * Rewrites exactly `${SESSION_ID}.localhost` to `${SESSION_HOST}` in the project's file.
 * The file as it was is written to `kept_dir` first; the new text arrives by a rename.
 */
function use_session_host(path: string, kept_dir: string, log: Log): void {
    const text = readFileSync(path, "utf8");
    const places = text.split(ID_ADDRESS_TEXT).length - 1;
    mkdirSync(kept_dir, { recursive: true });
    writeFileSync(join(kept_dir, SPEC_FILE), text);
    log(`kept the file as it was: ${join(kept_dir, SPEC_FILE)}`);
    const next = `${path}.rewriting`;
    writeFileSync(next, text.replaceAll(ID_ADDRESS_TEXT, SESSION_HOST_TEXT));
    renameSync(next, path);
    log(`wrote ${SESSION_HOST_TEXT} in place of ${ID_ADDRESS_TEXT} in ${places} places of ${path}`);
    log(TAKES_IT);
}

function require_items(loaded: LoadedSpec, probes: MachineProbes): CheckItem[] {
    const command_env = without_spinner(probes.env);
    const check_ms = probes.check_ms ?? REQUIRE_CHECK_MS;
    return (loaded.spec.requires ?? []).map((line, index) => {
        const cwd = require_cwd(loaded, line);
        const item: CheckItem = {
            id: `requires.${index}`,
            name: line.name,
            look: () => run_require_check(line.check, cwd, command_env, check_ms),
        };
        if (line.help !== undefined) {
            item.help = line.help;
        }
        const fix = line.fix;
        if (fix !== undefined) {
            item.fix = {
                label: `Run: ${fix}`,
                run: (log) => run_require_fix(fix, cwd, command_env, log),
            };
        }
        return item;
    });
}

/** A plugin's line: a look that throws is a line that could not be checked. */
function plugin_item(check: PluginCheck): CheckItem {
    return {
        ...check,
        look: async () => {
            try {
                const found = await check.look();
                return { state: found.state, detail: found.detail.slice(-CHECK_DETAIL_CHARS_MAX) };
            } catch (error) {
                return unknown(describe(error));
            }
        },
    };
}

function require_cwd(loaded: LoadedSpec, line: StackRequirement): string {
    const repo = line.repo === undefined ? undefined : loaded.spec.repos[line.repo];
    return repo === undefined ? dirname(loaded.path) : repo.path;
}

/** The daemon's environment without what it sets for its own agents and children. */
function without_spinner(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const names = Object.keys(env).filter(
        (name) => !name.startsWith("PI_") && !name.startsWith("SPINNER_"),
    );
    return Object.fromEntries(names.map((name) => [name, env[name]]));
}

async function run_require_check(
    command: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    timeout_ms: number,
): Promise<Found> {
    if (!existsSync(cwd)) {
        return unknown(`${cwd} does not exist, so the check could not run there`);
    }
    const result = await run("sh", ["-c", command], { cwd, env, timeout_ms });
    if (result.killed) {
        return unknown("timed out");
    }
    if (result.code === 0) {
        return ok("");
    }
    const output = `${String(result.stdout)}${result.stderr}`.trim();
    const detail = output.length > 0 ? output : `exit code ${result.code}`;
    return missing(detail.slice(-CHECK_DETAIL_CHARS_MAX));
}

/** Runs the author's fix in the job: its output is the job's log, never the daemon's. */
async function run_require_fix(
    command: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    log: Log,
): Promise<void> {
    if (!existsSync(cwd)) {
        throw new Error(`${cwd} does not exist, so the fix cannot run there`);
    }
    log(`running ${command} (in ${cwd})`);
    const result = await run("sh", ["-c", command], { cwd, env, timeout_ms: REQUIRE_FIX_MS });
    const output = `${String(result.stdout)}${result.stderr}`.trim();
    if (output.length > 0) {
        log(output);
    }
    if (result.code !== 0) {
        const why = result.killed ? "ran too long and was stopped" : `exit code ${result.code}`;
        throw new Error(`the fix failed: ${why}`);
    }
}

function ok(detail: string): Found {
    return { state: "ok", detail };
}

function missing(detail: string): Found {
    return { state: "missing", detail };
}

function unknown(detail: string): Found {
    return { state: "unknown", detail };
}

function last_line(text: string): string {
    return text.trim().split("\n").at(-1) ?? "";
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

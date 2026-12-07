// The fixture's side of sharing a project: export, the two import calls, the check and its
// fixes, as the daemon answers them, so every state of the import page, the check list and
// the export panel shows without a daemon. A file is read line by line (the fixture has no
// YAML parser): `name`, the keys under `repos` and `services`, the `requires` items and the
// `files` entries. What the machine "has" is fixed data: two clones of a repo `web`, one of
// `api`, none of any other; a `requires` line is missing until its fix ran.
import type { ServerResponse } from "node:http";

import type {
    Job,
    JobAction,
    ProjectCheckLine,
    ProjectExportResponse,
    ProjectImportRepo,
    ProjectInspectExisting,
    ProjectInspectResponse,
    ProjectServiceSummary,
    ProjectView,
    SpecCommand,
} from "@spinner/protocol";

import { ID_ADDRESS_PROJECT, fixtureProject, type FixtureProject } from "./data.ts";

/** The part of the fixture daemon these routes use. */
export interface ShareHost {
    projects: Map<string, FixtureProject>;
    start(
        action: JobAction,
        dir: string | null,
        work: (log: (line: string) => void) => Promise<string | null>,
    ): Job;
    /** True once after `POST /fixture/fail-next`: the next job fails. */
    takeFailure(): boolean;
    /** The `account.<name>` lines of a project's check (`login.ts`). */
    login: { checkLines(project: string): ProjectCheckLine[] };
    /** The lines of the plugins that are on, after every line of the base. */
    pluginChecks(project: string): ProjectCheckLine[];
    /** The log of the fix of a plugin's line; null when no plugin has the line. */
    pluginFix(project: string, line: string): string[] | null;
}

const HOME = "/home/fixture";

/** The clones the fixture's machine has, by repo key. Any other repo has none. */
const CLONES: Record<string, string[]> = {
    web: [`${HOME}/code/web`, `${HOME}/work/web-second`],
    api: [`${HOME}/code/api`],
};

/** A call the fixture refuses at once, as the daemon does: its sentence and the status. */
interface Refusal {
    refused: string;
    status: number;
}

/** One entry of the file: a repo or a service by its key, or a `requires` item. */
interface Entry {
    /** The repo's or the service's key; "" for a `requires` item. */
    key: string;
    /** The entry's own keys: `path`, `url`, `command`, `check`, `fix`, … */
    fields: Record<string, string>;
    /** The line the entry starts on, from 1. */
    line: number;
}

interface ReadFile {
    name: string | null;
    repos: Entry[];
    services: Entry[];
    requires: Entry[];
    files: { path: string; bytes: number }[];
    seed: SpecCommand[];
}

/**
 * A project file a person can try the import with: four repos (two clones found, one, none,
 * and one without a URL), more commands than the block shows at once, and `requires` lines
 * of each kind. `GET /fixture/acme.spinner.yaml` serves it.
 */
export const ACME_FILE = [
    "# The acme shop: a web app, its API and a worker.",
    "name: acme",
    "base: main",
    "",
    "repos:",
    "  web:",
    "    path: ~/code/web",
    "    url: git@github.com:acme/web.git",
    "  api:",
    "    path: ~/code/api",
    "    url: git@github.com:acme/api.git",
    "  worker:",
    "    path: ~/code/worker",
    "    url: git@github.com:acme/worker.git",
    "  docs:",
    "    path: ~/code/docs",
    "",
    "database:",
    "  mode: template",
    "  seed:",
    "    migrate: ${REPO_API}/bin/migrate",
    "    fixtures: ${REPO_API}/bin/load-fixtures --small",
    "",
    "services:",
    "  web:",
    "    repo: web",
    "    runtime: host",
    "    install: pnpm install --frozen-lockfile",
    "    command: pnpm dev --port ${PORT}",
    "    host: web",
    "  api:",
    "    repo: api",
    "    runtime: host",
    "    wrapper: ${REPO_API}/bin/doppler-run.sh acme",
    "    install: uv sync",
    "    preflight: uv run python -m app.check",
    "    command: uv run uvicorn app:app --port ${PORT}",
    "    host: api",
    "  worker:",
    "    repo: worker",
    "    runtime: container",
    "    image: acme/worker-dev",
    "    command: python -m worker",
    "",
    "requires:",
    "  - name: doppler login",
    "    check: doppler me",
    "    fix: doppler login",
    "    help: Each person logs in to Doppler with their own account.",
    "  - name: api dependencies",
    "    check: test -d .venv",
    "    fix: uv sync",
    "    repo: api",
    "  - name: node 20",
    "    check: node --version | grep -q '^v20'",
    "    help: Install Node 20, for example with fnm install 20.",
    "  - name: local certificates",
    "    check: mkcert -check",
    "",
    "files:",
    "  docker/worker.Dockerfile: |",
    "    FROM python:3.12-slim",
    "    WORKDIR /app",
    "    CMD [\"python\", \"-m\", \"worker\"]",
    "",
].join("\n");

const SERVICE_COMMANDS = ["wrapper", "install", "preflight", "command"];

/** What a failing check of the fixture printed, by its program. */
const REQUIRE_OUTPUT: Record<string, string> = {
    node: "v18.20.8\nthe check wants v20\nexit code 1",
    doppler: "Doppler Error: you must provide a token",
};

/** Where the fixture's own projects keep a tool: a path no other machine has. */
const LOCAL_BIN = "/opt/acme/bin";

/** The file as the fixture reads it: by indentation, one key per line. */
export function readFile(text: string): ReadFile {
    const read: ReadFile = {
        name: null, repos: [], services: [], requires: [], files: [], seed: [],
    };
    let section = "";
    let fields: Record<string, string> | undefined;
    let file: { path: string; bytes: number } | undefined;
    for (const [index, line] of text.split("\n").entries()) {
        const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
        if (top !== null) {
            section = top[1] ?? "";
            fields = undefined;
            if (section === "name" && top[2] !== "") {
                read.name = top[2] ?? null;
            }
            continue;
        }
        const entry = /^ {2}([\w./-]+):\s*(.*)$/.exec(line);
        const item = /^ {2}- (\w+):\s*(.*)$/.exec(line);
        const field = /^ {4}(\w+):\s*(.*)$/.exec(line);
        if (section === "files") {
            if (entry !== null) {
                file = { path: entry[1] ?? "", bytes: 0 };
                read.files.push(file);
            } else if (file !== undefined && line.startsWith("    ")) {
                file.bytes += Buffer.byteLength(line.slice(4)) + 1;
            }
        } else if ((section === "repos" || section === "services") && entry !== null) {
            fields = {};
            read[section].push({ key: entry[1] ?? "", fields, line: index + 1 });
        } else if (section === "requires" && item !== null) {
            fields = { [item[1] ?? ""]: item[2] ?? "" };
            read.requires.push({ key: "", fields, line: index + 1 });
        } else if (section === "database" && field !== null) {
            if (field[1] === "migrate" || field[1] === "fixtures") {
                read.seed.push({ source: `database.seed.${field[1]}`, command: field[2] ?? "" });
            }
        } else if (field !== null && fields !== undefined) {
            fields[field[1] ?? ""] = field[2] ?? "";
        }
    }
    return read;
}

/** Why the fixture cannot import the text, as the daemon's sentences read. */
export function fileProblems(text: string, read: ReadFile): string[] {
    const problems: string[] = [];
    if (text.trim() !== "" && !/^[\w-]+:/m.test(text)) {
        return ["line 1: the file is not a YAML mapping."];
    }
    if (read.name === null) {
        problems.push("`name` is missing: the project's name, as text.");
    }
    if (read.repos.length === 0 && !/^repos:/m.test(text)) {
        problems.push("`repos` is missing: a mapping of repo key to its path.");
    }
    for (const [index, item] of read.requires.entries()) {
        if ((item.fields["check"] ?? "") === "") {
            problems.push(`line ${item.line}: requires[${index}] needs a \`check\`.`);
        }
    }
    return problems;
}

function commandsOf(read: ReadFile): SpecCommand[] {
    const commands: SpecCommand[] = [];
    for (const [index, item] of read.requires.entries()) {
        for (const key of ["check", "fix"]) {
            const command = item.fields[key];
            if (command !== undefined) {
                commands.push({ source: `requires[${index}].${key}`, command });
            }
        }
    }
    commands.push(...read.seed);
    for (const service of read.services) {
        for (const key of SERVICE_COMMANDS) {
            const command = service.fields[key];
            if (command !== undefined) {
                commands.push({ source: `services.${service.key}.${key}`, command });
            }
        }
    }
    return commands;
}

function serviceLine(fields: Record<string, string>): string {
    const where = fields["runtime"] === "host"
        ? "on the host"
        : `in ${fields["image"] ?? "an image"}`;
    const parts = [where];
    if (fields["repo"] !== undefined) {
        parts.push(`repo ${fields["repo"]}`);
    }
    if (fields["command"] !== undefined) {
        parts.push(`runs ${fields["command"]}`);
    }
    if (fields["host"] !== undefined) {
        parts.push(`preview ${fields["host"]}`);
    }
    return parts.join(", ");
}

function absolute(path: string): string {
    return path === "~" || path.startsWith("~/") ? `${HOME}${path.slice(1)}` : path;
}

function serviceSummary(service: Entry): ProjectServiceSummary {
    const { fields } = service;
    return {
        name: service.key,
        runtime: fields["runtime"] === "host" ? "host" : "container",
        repo: fields["repo"] ?? null,
        command: fields["command"] ?? null,
        image: fields["image"] ?? null,
        host: fields["host"] ?? null,
        port: null,
        healthcheck: null,
        preview: "frame",
        depends_on: [],
    };
}

/** The note of a project whose stack spec writes its addresses with the id, as the daemon's. */
function addressLine(name: string, path: string): ProjectCheckLine {
    return {
        id: "addresses",
        name: "addresses use the session's id",
        state: "ok",
        detail: "web.s001.localhost: the stack spec writes ${SESSION_ID}.localhost in 14 places",
        help:
            `That works as it is. For readable ones (web.<short name>.${name}.localhost), `
            + "`use readable addresses` writes ${SESSION_HOST} in place of "
            + `\${SESSION_ID}.localhost in 14 places of ${path} and keeps the file as it was `
            + `under ${HOME}/.spinner/projects/${name}.replaced-<time>/. A new session has it `
            + "from the start; a session that exists takes it when its project is attached "
            + "again (its lead's `project` `attach`), at its next spin up.",
        fix: { label: "use readable addresses" },
    };
}

export class ShareFixture {
    /**
     * The `requires` lines of a project, by its name. A project without them has none;
     * `webshop` has those of `ACME_FILE`, so its page shows a check with every kind of line.
     */
    private readonly requires = new Map([["webshop", readFile(ACME_FILE).requires]]);
    /** `<project>/<line id>` of each line a fix turned ok. */
    private readonly fixed = new Set<string>();
    /** The projects whose stack spec writes `${SESSION_ID}.localhost`, until the offer runs. */
    private readonly idAddresses = new Set([ID_ADDRESS_PROJECT]);
    /** The file an imported project came from, which is what its export answers. */
    private readonly texts = new Map<string, string>();

    /** How long one step of a job takes, so a browser sees the steps. A test shortens it. */
    stepMs = 500;

    constructor(private readonly host: ShareHost) {}

    /** Answers one of the five routes; false for any other path. */
    handle(
        method: string,
        path: string,
        body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const send = (answer: unknown, status = 200): true => {
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(answer));
            return true;
        };
        if (method === "GET" && path === "/fixture/acme.spinner.yaml") {
            response.writeHead(200, { "content-type": "application/yaml" });
            response.end(ACME_FILE);
            return true;
        }
        if (method === "POST" && path === "/projects/import/inspect") {
            return typeof body["text"] === "string"
                ? send(this.inspect(body["text"]))
                : send({ error: "`text` is required: the project file as text" }, 400);
        }
        if (method === "POST" && path === "/projects/import") {
            const started = this.import(body);
            return "refused" in started
                ? send({ error: started.refused }, started.status)
                : send({ job: started }, 202);
        }
        const match = /^\/projects\/([^/]+)\/(export|check)(?:\/([^/]+)\/fix)?$/.exec(path);
        if (match === null) {
            return false;
        }
        const name = decodeURIComponent(match[1] ?? "");
        const project = this.host.projects.get(name);
        if (project === undefined) {
            return send({ error: `no project "${name}"` }, 404);
        }
        if (match[2] === "export" && method === "GET") {
            return send(this.export(project));
        }
        if (match[2] === "check" && match[3] === undefined && method === "GET") {
            return send({ lines: this.check(project) });
        }
        if (match[2] === "check" && match[3] !== undefined && method === "POST") {
            const started = this.fix(project, decodeURIComponent(match[3]));
            return "refused" in started
                ? send({ error: started.refused }, started.status)
                : send({ job: started }, 202);
        }
        return false;
    }

    private existing(name: string): ProjectInspectExisting | null {
        const found = this.host.projects.get(name);
        if (found === undefined) {
            return null;
        }
        const { source, path } = found.project;
        const linked = found.linked || source === "local";
        return { path, source, linked, replaceable: source === "home" && !linked };
    }

    inspect(text: string): ProjectInspectResponse {
        const read = readFile(text);
        const problems = fileProblems(text, read);
        if (problems.length > 0 || read.name === null) {
            return {
                problems, name: null, existing: null, repos: [], services: [], files: [],
                commands: [], accounts: [],
            };
        }
        const name = read.name;
        return {
            problems,
            name,
            existing: this.existing(name),
            repos: read.repos.map((repo) => ({
                key: repo.key,
                url: repo.fields["url"] ?? null,
                hint: repo.fields["path"] ?? "",
                clones: repo.fields["url"] === undefined ? [] : CLONES[repo.key] ?? [],
                clone_into: `${HOME}/spinner-projects/${name}/${repo.key}`,
            })),
            services: read.services.map((service) => ({
                name: service.key, line: serviceLine(service.fields),
            })),
            files: read.files,
            commands: commandsOf(read),
            accounts: [],
        };
    }

    /** `POST /projects/import`: the refusals the daemon makes at once, else the job. */
    private import(body: Record<string, unknown>): Job | Refusal {
        const text = typeof body["text"] === "string" ? body["text"] : "";
        const read = readFile(text);
        const problems = fileProblems(text, read);
        const name = read.name;
        if (problems.length > 0 || name === null) {
            return { refused: `the file does not load: ${problems.join(" ")}`, status: 400 };
        }
        const existing = this.existing(name);
        if (existing !== null && !existing.replaceable) {
            const what = existing.source === "examples" ? "the example" : "a linked project";
            const error = `a project "${name}" exists at ${existing.path}: ${what} is never `
                + "written over; change `name:` in the file";
            return { refused: error, status: 409 };
        }
        if (existing !== null && body["replace"] !== true) {
            const error = `a project "${name}" exists at ${existing.path}; pass replace: true `
                + `to keep it as ${name}.replaced-<time> and write the new one`;
            return { refused: error, status: 409 };
        }
        // SAFETY: the page sends `ProjectImportRequest`; a repo without a choice is refused.
        const choices = (body["repos"] ?? {}) as Record<string, ProjectImportRepo>;
        for (const repo of read.repos) {
            const choice = choices[repo.key];
            if (choice === undefined) {
                return { refused: `repos.${repo.key} needs a choice`, status: 400 };
            }
            if ("clone_into" in choice && repo.fields["url"] === undefined) {
                const error = `repos.${repo.key} has no url in the file; give a path`;
                return { refused: error, status: 400 };
            }
        }
        const fail = this.host.takeFailure();
        return this.host.start("import", null, async (log) => {
            const total = read.repos.length + 2;
            const paths: Record<string, string> = {};
            for (const [index, repo] of read.repos.entries()) {
                const choice = choices[repo.key];
                const step = `step ${index + 1} of ${total}: repo ${repo.key}:`;
                const url = repo.fields["url"];
                if (choice !== undefined && "clone_into" in choice) {
                    const into = absolute(choice.clone_into);
                    log(`${step} git clone ${url} ${into}`);
                    await sleep(this.stepMs * 2);
                    if (fail) {
                        throw new Error(
                            `git clone ${url} failed: fatal: Could not read from remote `
                                + "repository.",
                        );
                    }
                    paths[repo.key] = into;
                } else {
                    paths[repo.key] = absolute(choice?.path ?? "");
                    log(`${step} using the clone at ${paths[repo.key]}`);
                    await sleep(this.stepMs);
                }
            }
            const path = `${HOME}/.spinner/projects/${name}/spinner.yaml`;
            log(`step ${total - 1} of ${total}: writing ${path}`);
            await sleep(this.stepMs);
            if (existing !== null) {
                const kept = `${HOME}/.spinner/projects/${name}.replaced-20261203T101500000Z`;
                log(`the project that was there is kept at ${kept}`);
            }
            const made = this.written(name, path, text, read, paths);
            log(`step ${total} of ${total}: checking this machine`);
            await sleep(this.stepMs);
            for (const line of this.check(made)) {
                log(`  ${line.state.padEnd(7)}  ${line.name}`);
            }
            return null;
        });
    }

    /** The imported file as a project of the fixture, with the repo paths that were chosen. */
    private written(
        name: string,
        path: string,
        text: string,
        read: ReadFile,
        paths: Record<string, string>,
    ): FixtureProject {
        const view: ProjectView = {
            name, path, source: "home",
            repos: read.repos.map((repo) => repo.key),
            services: read.services.map((service) => service.key),
            repo_bases: read.repos.map((repo) => ({ key: repo.key, base: "main" })),
            preview_services: read.services
                .filter((service) => service.fields["host"] !== undefined)
                .map((service) => service.key),
        };
        const plain = fixtureProject(view, text);
        const made: FixtureProject = {
            ...plain,
            summary: {
                ...plain.summary,
                repos: read.repos.map((repo) => ({
                    key: repo.key, path: paths[repo.key] ?? "", absolute: paths[repo.key] ?? "",
                    base: "main", git: true,
                })),
                services: read.services.map(serviceSummary),
            },
        };
        this.host.projects.set(name, made);
        this.requires.set(name, read.requires);
        this.texts.set(name, text);
        for (const key of [...this.fixed]) {
            if (key.startsWith(`${name}/`)) {
                this.fixed.delete(key);
            }
        }
        return made;
    }

    /** The built-in lines the fixture can know (the repos, Docker, the port), then `requires`. */
    check(project: FixtureProject): ProjectCheckLine[] {
        const name = project.project.name;
        const lines: ProjectCheckLine[] = project.summary.repos.map((repo) => (repo.git
            ? { id: `repo.${repo.key}`, name: `repo ${repo.key}`, state: "ok",
                detail: repo.absolute }
            : {
                id: `repo.${repo.key}`, name: `repo ${repo.key}`, state: "missing",
                detail: `${repo.absolute} is not a git clone`,
                help: "Clone it there, or write where it is as "
                    + `repos.${repo.key}.path in the project file.`,
            }));
        lines.push(
            ...this.host.login.checkLines(name),
            { id: "docker", name: "Docker answers", state: "ok", detail: "Docker 28.1.1" },
            { id: "proxy-port", name: "port 80 for the proxy", state: "ok",
              detail: "port 80 is free" },
        );
        if (this.idAddresses.has(name)) {
            lines.push(addressLine(name, project.project.path));
        }
        for (const [index, item] of (this.requires.get(name) ?? []).entries()) {
            lines.push(this.requireLine(name, index, item.fields));
        }
        lines.push(...this.host.pluginChecks(name));
        return lines;
    }

    /** True while the project's stack spec writes its addresses with the session's id. */
    writesIdAddresses(name: string): boolean {
        return this.idAddresses.has(name);
    }

    private requireLine(
        project: string,
        index: number,
        fields: Record<string, string>,
    ): ProjectCheckLine {
        const id = `requires.${index}`;
        const name = fields["name"] ?? id;
        const check = fields["check"] ?? "";
        if (this.fixed.has(`${project}/${id}`)) {
            return { id, name, state: "ok", detail: "" };
        }
        if (check.startsWith("mkcert")) {
            return { id, name, state: "unknown", detail: "timed out" };
        }
        const line: ProjectCheckLine = {
            id, name, state: "missing", detail: REQUIRE_OUTPUT[check.split(" ")[0] ?? ""]
                ?? "exit code 1",
        };
        if (fields["help"] !== undefined) {
            line.help = fields["help"];
        }
        if (fields["fix"] !== undefined) {
            line.fix = { label: `Run: ${fields["fix"]}` };
        }
        return line;
    }

    /** The fix of a `requires` line. One that needs a person at a terminal (a login) fails. */
    private fix(project: FixtureProject, id: string): Job | Refusal {
        const name = project.project.name;
        const line = this.check(project).find((entry) => entry.id === id);
        if (line === undefined) {
            return { refused: `the check of ${name} has no line "${id}"`, status: 404 };
        }
        const plugin_log = this.host.pluginFix(name, id);
        if (plugin_log !== null) {
            return this.host.start("fix", null, async (log) => {
                plugin_log.forEach(log);
                return null;
            });
        }
        if (id === "addresses") {
            return this.host.start("fix", null, async (log) => {
                const kept = `${HOME}/.spinner/projects/${name}.replaced-20261206T101500000Z`;
                log(`kept the file as it was: ${kept}/spinner.yaml`);
                await sleep(this.stepMs);
                this.idAddresses.delete(name);
                log(
                    "wrote ${SESSION_HOST} in place of ${SESSION_ID}.localhost in 14 places "
                        + `of ${project.project.path}`,
                );
                return null;
            });
        }
        const index = Number(id.replace(/^requires\./, ""));
        const fix = this.requires.get(name)?.[index]?.fields["fix"];
        if (fix === undefined) {
            return { refused: `the line "${line.name}" has no fix; do it by hand`, status: 409 };
        }
        return this.host.start("fix", null, async (log) => {
            log(`running ${fix} (in ${HOME}/.spinner/projects/${name})`);
            await sleep(this.stepMs * 3);
            if (fix.startsWith("doppler")) {
                log("Doppler Error: a login needs a terminal and a browser");
                throw new Error("the fix failed: exit code 1");
            }
            log("Resolved 42 packages in 1.2s");
            this.fixed.add(`${name}/${id}`);
            return null;
        });
    }

    /** The project as one file: an imported one as it came, else written from its summary. */
    export(project: FixtureProject): ProjectExportResponse {
        const name = project.project.name;
        const file_name = `${name}.spinner.yaml`;
        const imported = this.texts.get(name);
        if (imported !== undefined) {
            return { file_name, text: imported, warnings: [] };
        }
        const warnings: string[] = [];
        const lines = [`name: ${name}`, `base: ${project.summary.base}`, "", "repos:"];
        for (const repo of project.summary.repos) {
            lines.push(`  ${repo.key}:`, `    path: ${repo.path}`);
            if (repo.git) {
                lines.push(`    url: git@github.com:acme/${repo.key}.git`);
            } else {
                warnings.push(
                    `repos.${repo.key}: ${repo.absolute} has no origin, so the file has no url `
                        + "for it; import can neither find nor clone that repo.",
                );
            }
        }
        lines.push("", "services:");
        for (const service of project.summary.services) {
            lines.push(`  ${service.name}:`, `    runtime: ${service.runtime}`);
            if (service.repo !== null) {
                lines.push(`    repo: ${service.repo}`);
            }
            if (service.image !== null) {
                lines.push(`    image: ${service.image}`);
            }
            if (service.command !== null) {
                lines.push(`    command: ${service.command}`);
            }
        }
        const requires = this.requires.get(name) ?? [];
        if (requires.length > 0) {
            lines.push("", "requires:");
        }
        for (const [index, item] of requires.entries()) {
            const { fields } = item;
            // The first check names its tool by a path of this machine, so the panel has a
            // warning of the kind that names a line.
            const check = index === 0 ? `${LOCAL_BIN}/${fields["check"]}` : fields["check"];
            lines.push(`  - name: ${fields["name"]}`, `    check: ${check}`);
            if (index === 0) {
                warnings.push(
                    `line ${lines.length}: requires[0].check names ${LOCAL_BIN}/doppler, a `
                        + "path of this machine; the other machine needs the same path, or "
                        + "an edit.",
                );
            }
            if (fields["fix"] !== undefined) {
                lines.push(`    fix: ${fields["fix"]}`);
            }
        }
        return { file_name, text: `${lines.join("\n")}\n`, warnings };
    }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

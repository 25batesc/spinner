// A project as one file: export, import in two calls, and the check of the machine, through
// the HTTP routes. Method: a daemon on a temp home whose "person's home directory" is a temp
// directory too; each repo is a clone of a bare repository made beside it, so `origin` is
// real and a clone is a real `git clone` from a path. Docker and Postgres are the probes a
// test passes, so nothing here asks the machine's own.
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    Job,
    JobResponse,
    ProjectCheckResponse,
    ProjectExportResponse,
    ProjectInspectResponse,
    ProjectsResponse,
} from "@spinner/protocol";
import { SPEC_FILES_MAX, SPEC_TEXT_BYTES_MAX } from "@spinner/protocol";
import { find_clones, same_repo_url } from "./git/clones.js";
import { resolve_home, type SpinnerHome } from "./home.js";
import type { DatabaseFound, MachineProbes } from "./projects-check.js";
import { start_daemon, type Daemon } from "./server.js";
import { render_compose } from "./stack/compose.js";
import { load_spec } from "./stack/spec.js";

interface Machine {
    root: string;
    home: SpinnerHome;
    /** The person's home directory on this machine. */
    user_home: string;
    daemon: Daemon;
    base: string;
    logged: string[];
    /** What the fake Docker and Postgres answer; a test changes it. */
    facts: {
        docker: boolean;
        proxy: "own" | "free" | "taken";
        images: Set<string>;
        database: DatabaseFound;
        env: NodeJS.ProcessEnv;
    };
}

// A test starts one or two daemons and runs several `git clone`s; beside the whole suite
// on a busy machine that has taken longer than the default five seconds.
vi.setConfig({ testTimeout: 30_000 });

const machines: Machine[] = [];
let root: string;

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** A bare repository with one commit on `main`; returns its path, which is a clone URL. */
function bare_repo(name: string): string {
    const work = join(root, "seed", name);
    mkdirSync(work, { recursive: true });
    git(work, "init", "--quiet", "--initial-branch=main");
    writeFileSync(join(work, "README.md"), `${name}\n`);
    git(work, "add", ".");
    git(work, "-c", "user.name=t", "-c", "user.email=t@acme.example", "commit", "-qm", "first");
    const bare = join(root, "origins", `${name}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    git(root, "clone", "--quiet", "--bare", work, bare);
    return bare;
}

function clone(origin: string, into: string): string {
    mkdirSync(dirname(into), { recursive: true });
    git(root, "clone", "--quiet", origin, into);
    return into;
}

async function machine(name: string): Promise<Machine> {
    const dir = join(root, name);
    const home = resolve_home({ SPINNER_HOME: join(dir, "spinner"), SPINNER_SESSION_IDS: "home" });
    const user_home = join(dir, "person");
    mkdirSync(home.root, { recursive: true });
    mkdirSync(user_home, { recursive: true });
    const logged: string[] = [];
    const facts: Machine["facts"] = {
        docker: true,
        proxy: "free",
        images: new Set(),
        database: { answers: true, template: false },
        env: { PATH: process.env["PATH"], ACME_TOKEN: "t0ken", SPINNER_HOME: "x", PI_MODEL: "m" },
    };
    const probes: MachineProbes = {
        env: facts.env,
        check_ms: 400,
        docker: async () => ({ answers: facts.docker, detail: facts.docker ? "Docker 1" : "down" }),
        proxy_port: async () => facts.proxy,
        image_exists: async (image) => facts.images.has(image),
        database: async () => facts.database,
        seed_rebuild: async (_loaded, log) => {
            log("rebuilt");
            facts.database = { answers: true, template: true };
        },
        build_image: async (image) => {
            facts.images.add(image);
        },
    };
    const daemon = await start_daemon({
        home,
        port: 0,
        log: (line) => logged.push(line),
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => {},
        ui_dir: null,
        observe_interval_ms: 60_000,
        user_home,
        probes,
    });
    const made = { root: dir, home, user_home, daemon, base: `http://127.0.0.1:${daemon.port}`, logged, facts };
    machines.push(made);
    return made;
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "spinner-share-")));
});

afterEach(async () => {
    for (const made of machines.splice(0)) {
        await made.daemon.close();
    }
    rmSync(root, { recursive: true, force: true });
});

function send(on: Machine, method: string, path: string, body?: object): Promise<Response> {
    return fetch(`${on.base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function json<T>(response: Response, status = 200): Promise<T> {
    const body = (await response.json()) as T;
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body;
}

async function refusal(response: Response): Promise<[number, string]> {
    return [response.status, ((await response.json()) as { error: string }).error];
}

/** Waits for the job a 202 started; a job here ends in well under the bound. */
async function finished(on: Machine, response: Response): Promise<Job> {
    const started = await json<JobResponse>(response, 202);
    for (let attempt = 0; attempt < 400; attempt += 1) {
        const { job } = await json<JobResponse>(await send(on, "GET", `/jobs/${started.job.id}`));
        if (job.state !== "running") {
            return job;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`job ${started.job.id} did not finish`);
}

async function inspect(on: Machine, text: string): Promise<ProjectInspectResponse> {
    return json(await send(on, "POST", "/projects/import/inspect", { text }));
}

async function export_of(on: Machine, name: string): Promise<ProjectExportResponse> {
    return json(await send(on, "GET", `/projects/${name}/export`));
}

async function check(on: Machine, name: string): Promise<ProjectCheckResponse["lines"]> {
    const response = await send(on, "GET", `/projects/${name}/check`);
    return (await json<ProjectCheckResponse>(response)).lines;
}

/** Every file under `dir`, with its text: what "nothing was written" compares. */
function tree(dir: string): Record<string, string> {
    const found: Record<string, string> = {};
    const walk = (at: string): void => {
        for (const entry of readdirSync(at, { withFileTypes: true })) {
            const path = join(at, entry.name);
            if (entry.isDirectory() && entry.name !== ".git") {
                walk(path);
            } else if (entry.isFile()) {
                found[path] = readFileSync(path, "utf8");
            }
        }
    };
    walk(dir);
    return found;
}

interface Acme {
    web: string;
    api: string;
    web_origin: string;
    api_origin: string;
    /** `<home>/projects/acme`. */
    dir: string;
}

/**
 * The acme project on a machine, as its author wrote it: two repos under the home
 * directory, absolute paths in commands, a Dockerfile beside the spec, a comment.
 */
function acme_on(on: Machine): Acme {
    const web_origin = bare_repo("acme-web");
    const api_origin = bare_repo("acme-api");
    const web = clone(web_origin, join(on.user_home, "code", "acme-web"));
    const api = clone(api_origin, join(on.user_home, "code", "acme-api"));
    writeFileSync(join(web, ".env.local"), "A=1\n");
    const dir = join(on.home.root, "projects", "acme");
    mkdirSync(join(dir, "docker"), { recursive: true });
    writeFileSync(join(dir, "docker", "web.Dockerfile"), "FROM node:22\nWORKDIR /app\n");
    writeFileSync(join(dir, "spinner.yaml"), acme_spec(on, web, api));
    return { web, api, web_origin, api_origin, dir };
}

function acme_spec(on: Machine, web: string, api: string): string {
    return [
        "# The acme stack: a web app in a container and an API on the host.",
        "name: acme",
        "base: main",
        "repos:",
        "  web:",
        `    path: ${web}   # where the author keeps it`,
        "    seed_files: [.env.local]",
        "  api:",
        `    path: ${api}`,
        "services:",
        "  web:",
        "    repo: web",
        "    image: acme/web-dev",
        "    dockerfile: docker/web.Dockerfile",
        "    command: npm run dev -- --data /data/cache",
        "    port: 3000",
        "    host: web",
        "    env:",
        `      API_DIR: ${api}`,
        "  api:",
        "    repo: api",
        "    runtime: host",
        `    wrapper: ${on.user_home}/.tools/bin/secrets acme`,
        `    command: ${api}/bin/serve --port \${PORT} --cache /opt/acme/cache`,
        "    host: api",
        "pass_env: [ACME_TOKEN]",
        "database:",
        "  mode: template",
        "  server: external",
        "  external: { host: 127.0.0.1, port: 54322, user: postgres }",
        "  template: acme_seed",
        "  seed:",
        `    migrate: cd ${api} && make migrate`,
        "requires:",
        "  - name: the api marker",
        "    check: test -f marker",
        "    fix: touch marker",
        "    help: The API needs its marker file.",
        "    repo: api",
        "",
    ].join("\n");
}

describe("GET /projects/:name/export", () => {
    it("writes urls, ${REPO_}, $HOME and files, keeps comments, warns, writes none", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const before = tree(a.root);
        const exported = await export_of(a, "acme");
        expect(tree(a.root)).toEqual(before);
        expect(exported.file_name).toBe("acme.spinner.yaml");
        const text = exported.text;
        expect(text).toContain("# The acme stack: a web app in a container");
        expect(text).toContain("path: ~/code/acme-web # where the author keeps it");
        expect(text).toContain(`url: ${acme.web_origin}`);
        expect(text).toContain(`url: ${acme.api_origin}`);
        expect(text).toContain("API_DIR: ${REPO_API}");
        expect(text).toContain("wrapper: $HOME/.tools/bin/secrets acme");
        expect(text).toContain(
            "command: ${REPO_API}/bin/serve --port ${PORT} --cache /opt/acme/cache",
        );
        expect(text).toContain("migrate: cd ${REPO_API} && make migrate");
        expect(text).toContain(
            "files:\n  docker/web.Dockerfile: |\n    FROM node:22\n    WORKDIR /app\n",
        );
        // The only text of this machine left is the repos' own URLs: local paths here.
        const without_urls = text.replaceAll(acme.web_origin, "").replaceAll(acme.api_origin, "");
        expect(without_urls).not.toContain(root);
        const line = text.split("\n").findIndex((row) => row.includes("/opt/acme/cache")) + 1;
        expect(exported.warnings).toContain(
            `line ${line}: services.api.command names /opt/acme/cache, a path of this machine; ` +
                "the other machine needs the same path, or an edit.",
        );
        // A container's own path is not this machine's.
        expect(exported.warnings.join("\n")).not.toContain("/data/cache");
        expect(exported.warnings.filter((warning) => warning.includes("repos.")).length).toBe(2);
        const said = a.logged.filter((entry) => entry.startsWith("projects: exported acme"));
        expect(said).toHaveLength(1);
        // The file is a spec: it has no problem on the machine that made it.
        expect((await inspect(a, text)).problems).toEqual([]);
    });

    it("leaves out the url of a repo without an origin, and says so", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        git(acme.api, "remote", "remove", "origin");
        const exported = await export_of(a, "acme");
        expect(exported.text).not.toContain(acme.api_origin);
        expect(exported.warnings.join("\n")).toMatch(/repos\.api: .* has no origin/);
    });

    it("exports the example project, a linked project, and answers 404 for none", async () => {
        const a = await machine("a");
        const sample = await export_of(a, "sample");
        expect(sample.text).toContain("# The sample stack: one API, one web page");
        expect(sample.text).toContain("seed.sql: |");
        const acme = acme_on(a);
        const elsewhere = join(a.root, "elsewhere");
        mkdirSync(elsewhere);
        const text = acme_spec(a, acme.web, acme.api).replace("name: acme", "name: linked");
        writeFileSync(join(elsewhere, "spinner.yaml"), text);
        symlinkSync(elsewhere, join(a.home.root, "projects", "linked"));
        expect((await export_of(a, "linked")).text).toContain("API_DIR: ${REPO_API}");
        expect(await refusal(await send(a, "GET", "/projects/nope/export"))).toEqual([
            404,
            'no project "nope"',
        ]);
    });

    it("carries at most the bound of files and names what it left out", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const services = Array.from({ length: SPEC_FILES_MAX + 1 }, (_item, index) => {
            writeFileSync(join(acme.dir, `D${index}`), "FROM node\n");
            return `  s${index}: { image: i${index}, dockerfile: D${index} }`;
        });
        const spec = ["name: acme", "base: main", "repos: {}", "services:", ...services, ""];
        writeFileSync(join(acme.dir, "spinner.yaml"), spec.join("\n"));
        const exported = await export_of(a, "acme");
        expect((await inspect(a, exported.text)).files).toHaveLength(SPEC_FILES_MAX);
        expect(exported.warnings).toEqual([
            `services.s${SPEC_FILES_MAX}.dockerfile: D${SPEC_FILES_MAX} would be file ` +
                `${SPEC_FILES_MAX + 1}, and the file carries at most ${SPEC_FILES_MAX}; ` +
                "the file does not carry it.",
        ]);
    });
});

describe("POST /projects/import/inspect", () => {
    it("finds a clone at the hinted path first, then by the search, in each URL form", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const text = (await export_of(a, "acme")).text;
        const b = await machine("b");
        const none = await inspect(b, text);
        expect(none.repos.map((repo) => repo.clones)).toEqual([[], []]);
        expect(none.repos[0]).toMatchObject({
            key: "web",
            url: acme.web_origin,
            hint: "~/code/acme-web",
            clone_into: join(b.user_home, "spinner-projects", "acme", "web"),
        });
        const hinted = clone(acme.web_origin, join(b.user_home, "code", "acme-web"));
        const other = clone(acme.web_origin, join(b.user_home, "a", "b", "web-two"));
        const api = clone(acme.api_origin, join(b.user_home, "work", "api"));
        const found = await inspect(b, text);
        expect(found.repos.map((repo) => repo.clones)).toEqual([[hinted, other], [api]]);

        const forms = [
            "git@github.com:acme/acme-web.git",
            "https://github.com/acme/acme-web",
            "https://GitHub.com/acme/acme-web.git/",
            "ssh://git@github.com/acme/acme-web.git",
            "ssh://git@github.com:22/acme/acme-web",
        ];
        for (const origin of forms) {
            git(other, "remote", "set-url", "origin", origin);
            for (const url of forms) {
                const asked = await inspect(b, text.replace(acme.web_origin, url));
                expect(asked.repos[0]?.clones, `${origin} as ${url}`).toEqual([other]);
            }
        }
        const web_url = "git@github.com:acme/web.git";
        expect(same_repo_url(web_url, "git@github.com:acme/api.git")).toBe(false);
        expect(same_repo_url(web_url, "https://gitlab.com/acme/web")).toBe(false);
    });

    it("searches three levels, skips Library, node_modules and dot directories", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const text = (await export_of(a, "acme")).text;
        const b = await machine("b");
        const at_three = clone(acme.api_origin, join(b.user_home, "one", "two", "three"));
        clone(acme.api_origin, join(b.user_home, "one", "two", "three-b", "four"));
        clone(acme.api_origin, join(b.user_home, "Library", "api"));
        clone(acme.api_origin, join(b.user_home, "x", "node_modules", "api"));
        clone(acme.api_origin, join(b.user_home, ".cache", "api"));
        // A clone is not entered: a clone inside a clone is not offered.
        clone(acme.api_origin, join(at_three, "nested"));
        const found = await inspect(b, text);
        expect(found.repos[1]?.clones).toEqual([at_three]);
    });

    it("stops the search at the directory bound and at the time bound", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        for (const name of ["a", "b", "c", "d"]) {
            mkdirSync(join(a.root, "tree", name), { recursive: true });
        }
        const late = clone(acme.api_origin, join(a.root, "tree", "e"));
        const tree_root = join(a.root, "tree");
        const urls = [acme.api_origin];
        const all = { depth_max: 3, dirs_max: 4000, ms_max: 2000 };
        expect([...find_clones(tree_root, urls, all).values()]).toEqual([[late]]);
        // The root and a, b, c, d are five directories; `e` would be the sixth.
        expect([...find_clones(tree_root, urls, { ...all, dirs_max: 5 }).values()]).toEqual([[]]);
        let clock = 0;
        const slow = (): number => (clock += 1000);
        expect([...find_clones(tree_root, urls, all, slow).values()]).toEqual([[]]);
    });

    it("runs nothing and writes nothing, and lists every command with its source", async () => {
        const b = await machine("b");
        const proof = join(b.root, "ran");
        const text = [
            "name: acme",
            "base: main",
            "repos:",
            "  api: { path: ~/code/api, url: git@github.com:acme/api.git }",
            "services:",
            "  api:",
            "    repo: api",
            "    runtime: host",
            `    wrapper: touch ${proof} &&`,
            `    install: touch ${proof}`,
            `    preflight: touch ${proof}`,
            `    command: touch ${proof}`,
            "    host: api",
            "  db: { image: postgres:16, command: postgres -c fsync=off }",
            "database:",
            "  mode: template",
            `  seed: { migrate: touch ${proof}, fixtures: touch ${proof} }`,
            "requires:",
            `  - { name: one, check: touch ${proof} }`,
            `  - { name: two, check: touch ${proof}, fix: touch ${proof}, repo: api }`,
            "files:",
            "  docker/Dockerfile: |",
            "    FROM node:22",
            "",
        ].join("\n");
        const before = tree(b.root);
        const found = await inspect(b, text);
        expect(existsSync(proof)).toBe(false);
        expect(tree(b.root)).toEqual(before);
        expect(found.problems).toEqual([]);
        expect(found.name).toBe("acme");
        expect(found.existing).toBeNull();
        expect(found.commands.map((command) => command.source)).toEqual([
            "requires[0].check",
            "requires[1].check",
            "requires[1].fix",
            "database.seed.migrate",
            "database.seed.fixtures",
            "services.api.wrapper",
            "services.api.install",
            "services.api.preflight",
            "services.api.command",
            "services.db.command",
        ]);
        expect(found.commands[0]?.command).toBe(`touch ${proof}`);
        expect(found.services).toEqual([
            { name: "api", line: `on the host, repo api, runs touch ${proof}, preview api` },
            { name: "db", line: "in postgres:16, runs postgres -c fsync=off" },
        ]);
        expect(found.files).toEqual([{ path: "docker/Dockerfile", bytes: 13 }]);
    });

    it("answers the problems of a file as sentences with lines, not a 500", async () => {
        const b = await machine("b");
        const broken = await inspect(b, "name: acme\nrepos: [\n");
        expect(broken.problems[0]).toMatch(/^The file is not YAML: .* at line \d+, column \d+/);
        expect(broken.name).toBeNull();
        const shape = await inspect(b, "name: Acme Inc\nbase: main\nrepos: {}\nservices: {}\n");
        expect(shape.problems).toEqual(["`name` must be lower-case letters, digits and dashes"]);
        const text = [
            "name: acme",
            "base: main",
            "repos: { api: { path: ~/api } }",
            "services:",
            "  api: { repo: api, runtime: host, command: '${REPO_WEB}/serve' }",
            "requires:",
            "  - { name: one, check: 'true' }",
            "  - { name: two }",
            "files:",
            "  ../outside: x",
            "",
        ].join("\n");
        expect((await inspect(b, text)).problems).toEqual([
            "line 8: requires[1] needs a `check`.",
            'line 10: files "../outside": the path must not hold `..`, `.` or an empty part.',
            "line 5: services.api.command uses ${REPO_WEB}, which names no repo; " +
                "this file has ${REPO_API}.",
        ]);
        const large = await inspect(b, `# ${"x".repeat(SPEC_TEXT_BYTES_MAX)}\n`);
        expect(large.problems).toEqual([`The file is larger than ${SPEC_TEXT_BYTES_MAX} bytes.`]);
        expect((await refusal(await send(b, "POST", "/projects/import/inspect", {})))[0]).toBe(400);
        const huge = { text: "x".repeat(3 * SPEC_TEXT_BYTES_MAX) };
        const too_large = await send(b, "POST", "/projects/import/inspect", huge);
        expect((await refusal(too_large))[0]).toBe(400);
    });

    it("says which project of that name exists, and of which kind", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const own = await inspect(a, (await export_of(a, "acme")).text);
        expect(own.existing).toEqual({
            path: join(acme.dir, "spinner.yaml"),
            source: "home",
            linked: false,
            replaceable: true,
        });
        const example = await inspect(a, (await export_of(a, "sample")).text);
        expect(example.existing).toMatchObject({ source: "examples", replaceable: false });
    });
});

describe("POST /projects/import", () => {
    async function exported_acme(): Promise<{ text: string; acme: Acme }> {
        const a = await machine("a");
        const acme = acme_on(a);
        return { text: (await export_of(a, "acme")).text, acme };
    }

    it("imports with a found path and with clone_into, and ends with the check", async () => {
        const { text, acme } = await exported_acme();
        const b = await machine("b");
        const web = clone(acme.web_origin, join(b.user_home, "src", "web"));
        const api = join(b.user_home, "spinner-projects", "acme", "api");
        const job = await finished(b, await send(b, "POST", "/projects/import", {
            text,
            repos: { web: { path: web }, api: { clone_into: "~/spinner-projects/acme/api" } },
        }));
        expect(job).toMatchObject({ action: "import", session: null, state: "ok", error: null });
        const dir = join(b.home.root, "projects", "acme");
        expect(job.log.filter((line) => line.startsWith("step "))).toEqual([
            `step 1 of 4: repo web: using the clone at ${web}`,
            `step 2 of 4: repo api: git clone ${acme.api_origin} ${api}`,
            `step 3 of 4: writing ${join(dir, "spinner.yaml")}`,
            "step 4 of 4: checking this machine",
        ]);
        expect(job.log).toContain("  ok       repo api");
        expect(job.log).toContain("  missing  the api marker");
        expect(readFileSync(join(api, "README.md"), "utf8")).toBe("acme-api\n");
        const written = readFileSync(join(dir, "spinner.yaml"), "utf8");
        expect(written).toContain("# The acme stack: a web app in a container");
        expect(written).toContain(`path: ${web} # where the author keeps it`);
        expect(written).toContain(`path: ${api}`);
        expect(readFileSync(join(dir, "docker", "web.Dockerfile"), "utf8")).toBe(
            "FROM node:22\nWORKDIR /app\n",
        );
        expect(readdirSync(join(b.home.root, "projects"))).toEqual(["acme"]);
        const { spec } = load_spec(join(dir, "spinner.yaml"));
        expect(spec.services["api"]?.command).toBe(
            `${api}/bin/serve --port \${PORT} --cache /opt/acme/cache`,
        );
        expect(spec.services["web"]?.dockerfile).toBe(join(dir, "docker", "web.Dockerfile"));
        const said = b.logged.filter((entry) => entry.startsWith("projects: imported acme"));
        expect(said).toHaveLength(1);
        const listed = await json<ProjectsResponse>(await send(b, "GET", "/projects"));
        expect(listed.projects.filter((project) => project.name === "acme")).toHaveLength(1);
    });

    it("refuses a clone whose origin is another repository, naming both URLs", async () => {
        const { text, acme } = await exported_acme();
        const b = await machine("b");
        const web = clone(acme.web_origin, join(b.user_home, "src", "web"));
        const job = await finished(b, await send(b, "POST", "/projects/import", {
            text,
            repos: { web: { path: web }, api: { path: web } },
        }));
        expect(job.state).toBe("failed");
        expect(job.error).toBe(
            `repos.api: ${web} is a clone of ${acme.web_origin}; the file names ${acme.api_origin}`,
        );
        expect(existsSync(join(b.home.root, "projects"))).toBe(false);
        const plain = join(b.user_home, "plain");
        mkdirSync(plain);
        const not_git = await finished(b, await send(b, "POST", "/projects/import", {
            text,
            repos: { web: { path: plain }, api: { path: web } },
        }));
        expect(not_git.error).toBe(`repos.web: ${plain} is not a git clone`);
    });

    it("a failed clone keeps git's sentence and leaves no project", async () => {
        const { text, acme } = await exported_acme();
        const b = await machine("b");
        const web = clone(acme.web_origin, join(b.user_home, "src", "web"));
        const gone = text.replace(acme.api_origin, join(root, "origins", "gone.git"));
        const job = await finished(b, await send(b, "POST", "/projects/import", {
            text: gone,
            repos: { web: { path: web }, api: { clone_into: join(b.user_home, "api") } },
        }));
        expect(job.state).toBe("failed");
        expect(job.error).toMatch(/^git clone .*gone\.git failed: fatal: .*gone\.git/);
        expect(existsSync(join(b.home.root, "projects"))).toBe(false);
        expect(existsSync(join(b.user_home, "api"))).toBe(false);
        // A folder that holds something is never cloned into.
        const full = await finished(b, await send(b, "POST", "/projects/import", {
            text,
            repos: { web: { path: web }, api: { clone_into: web } },
        }));
        expect(full.error).toMatch(/exists and is not empty/);
        expect(readFileSync(join(web, "README.md"), "utf8")).toBe("acme-web\n");
    });

    it("the same request again uses the clone its first try made", async () => {
        const { text, acme } = await exported_acme();
        const b = await machine("b");
        const repos = {
            web: { clone_into: join(b.user_home, "made", "web") },
            api: { clone_into: join(b.user_home, "made", "api") },
        };
        const gone = text.replace(acme.api_origin, join(root, "origins", "gone.git"));
        const first = await finished(
            b, await send(b, "POST", "/projects/import", { text: gone, repos }),
        );
        expect(first.state).toBe("failed");
        expect(existsSync(join(repos.web.clone_into, ".git"))).toBe(true);
        const again = await finished(b, await send(b, "POST", "/projects/import", { text, repos }));
        expect(again.state).toBe("ok");
        expect(again.log[0]).toBe(
            `step 1 of 4: repo web: using the clone at ${repos.web.clone_into}`,
        );
        expect(again.log[1]).toMatch(/^step 2 of 4: repo api: git clone /);
    });

    it("refuses a name that exists, and with replace keeps the old directory", async () => {
        const { text, acme } = await exported_acme();
        const b = await machine("b");
        const web = clone(acme.web_origin, join(b.user_home, "src", "web"));
        const api = clone(acme.api_origin, join(b.user_home, "src", "api"));
        const request = { text, repos: { web: { path: web }, api: { path: api } } };
        const first = await finished(b, await send(b, "POST", "/projects/import", request));
        expect(first.state).toBe("ok");
        const dir = join(b.home.root, "projects", "acme");
        writeFileSync(join(dir, "notes.txt"), "mine\n");
        const [status, error] = await refusal(await send(b, "POST", "/projects/import", request));
        expect(status).toBe(409);
        expect(error).toMatch(/a project "acme" exists at .*; pass replace: true/);
        expect(readdirSync(join(b.home.root, "projects"))).toEqual(["acme"]);
        const replaced = await finished(
            b,
            await send(b, "POST", "/projects/import", { ...request, replace: true }),
        );
        expect(replaced.state).toBe("ok");
        const dirs = readdirSync(join(b.home.root, "projects")).sort();
        expect(dirs).toHaveLength(2);
        expect(dirs[1]).toMatch(/^acme\.replaced-\d{8}T\d{9}Z$/);
        const kept = join(b.home.root, "projects", dirs[1] ?? "");
        expect(readFileSync(join(kept, "notes.txt"), "utf8")).toBe("mine\n");
        expect(existsSync(join(kept, "spinner.yaml"))).toBe(true);
        expect(existsSync(join(dir, "notes.txt"))).toBe(false);
        const listed = await json<ProjectsResponse>(await send(b, "GET", "/projects"));
        expect(listed.projects.filter((project) => project.name === "acme")).toHaveLength(1);
    });

    it("never writes over the example or a linked project, with replace or without", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const sample = (await export_of(a, "sample")).text;
        const over_example = await send(a, "POST", "/projects/import", {
            text: sample,
            repos: { app: { path: acme.web } },
            replace: true,
        });
        expect(await refusal(over_example)).toEqual([
            409,
            expect.stringMatching(/the example is never written over; change `name:`/),
        ]);
        const elsewhere = join(a.root, "elsewhere");
        mkdirSync(elsewhere);
        const linked = acme_spec(a, acme.web, acme.api).replace("name: acme", "name: linked");
        writeFileSync(join(elsewhere, "spinner.yaml"), linked);
        symlinkSync(elsewhere, join(a.home.root, "projects", "linked"));
        const over_link = await send(a, "POST", "/projects/import", {
            text: (await export_of(a, "linked")).text,
            repos: { web: { path: acme.web }, api: { path: acme.api } },
            replace: true,
        });
        expect((await refusal(over_link))[1]).toMatch(/a linked project is never written over/);
        expect(readFileSync(join(elsewhere, "spinner.yaml"), "utf8")).toBe(linked);
    });

    it("refuses a files path that leaves the project, a missing choice, a bad body", async () => {
        const { text, acme } = await exported_acme();
        const b = await machine("b");
        const web = clone(acme.web_origin, join(b.user_home, "src", "web"));
        const api = clone(acme.api_origin, join(b.user_home, "src", "api"));
        const repos = { web: { path: web }, api: { path: api } };
        for (const path of ["../escaped", "/tmp/spinner-escaped", "a/../../escaped"]) {
            const escaping = text.replace("docker/web.Dockerfile: |", `${path}: |`);
            const [status, error] = await refusal(
                await send(b, "POST", "/projects/import", { text: escaping, repos }),
            );
            expect([status, error]).toEqual([400, expect.stringContaining(`files "${path}"`)]);
        }
        expect(existsSync(join(b.home.root, "projects"))).toBe(false);
        expect(existsSync(join(b.home.root, "escaped"))).toBe(false);
        const one = { text, repos: { web: repos.web } };
        const partial = await refusal(await send(b, "POST", "/projects/import", one));
        expect(partial).toEqual([400, expect.stringMatching(/repos\.api needs a choice/)]);
        const relative = { ...repos, api: { clone_into: "relative/dir" } };
        const not_absolute = await send(b, "POST", "/projects/import", { text, repos: relative });
        expect((await refusal(not_absolute))[1]).toMatch(/must be absolute or start with ~/);
        expect((await refusal(await send(b, "POST", "/projects/import", { repos })))[0]).toBe(400);
        const shapeless = { text, repos: { web: "here" } };
        expect((await refusal(await send(b, "POST", "/projects/import", shapeless)))[0]).toBe(400);
    });

    it("round trip: the imported project renders the same compose text but for paths", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const text = (await export_of(a, "acme")).text;
        const b = await machine("b");
        const web = clone(acme.web_origin, join(b.user_home, "elsewhere", "web"));
        const api = clone(acme.api_origin, join(b.user_home, "elsewhere", "api"));
        const found = await inspect(b, text);
        const repos = Object.fromEntries(
            found.repos.map((repo) => [repo.key, { path: repo.clones[0] ?? "" }]),
        );
        expect(repos).toEqual({ web: { path: web }, api: { path: api } });
        const job = await finished(b, await send(b, "POST", "/projects/import", { text, repos }));
        expect(job.state).toBe("ok");
        const render = (on: Machine, paths: Record<string, string>): string => {
            const { spec } = load_spec(join(on.home.root, "projects", "acme", "spinner.yaml"));
            const rendered = render_compose({
                spec,
                session: {
                    id: "s17",
                    branch: "feat/x",
                    dir: "/sessions/s17",
                    db: "spinner_s17",
                    hosts: ["s17.localhost"],
                },
                worktrees: { web: "/sessions/s17/worktrees/web", api: "/sessions/s17/api" },
                deps: {},
            });
            let compose = rendered.compose;
            for (const [key, path] of Object.entries(paths)) {
                compose = compose.replaceAll(path, `<${key}>`);
            }
            return compose;
        };
        const from_a = render(a, { web: acme.web, api: acme.api });
        expect(from_a).toContain("API_DIR: <api>");
        expect(render(b, { web, api })).toBe(from_a);
        // And the file exports again from the second machine as it came.
        const again = (await export_of(b, "acme")).text;
        expect(again).toBe(text.replaceAll("~/code/acme-", "~/elsewhere/"));
    });
});

describe("GET /projects/:name/check and its fixes", () => {
    it("answers the built-in lines in order, then requires; each is ok or missing", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        // With the url the file names, as an exported or imported project has it.
        const spec_path = join(acme.dir, "spinner.yaml");
        const with_url = `    path: ${acme.api}\n    url: ${acme.api_origin}`;
        writeFileSync(
            spec_path,
            readFileSync(spec_path, "utf8").replace(`    path: ${acme.api}`, with_url),
        );
        writeFileSync(join(acme.api, "marker"), "");
        a.facts.images.add("acme/web-dev");
        a.facts.database = { answers: true, template: true };
        const lines = await check(a, "acme");
        expect(lines.map((line) => [line.id, line.state])).toEqual([
            ["repo.web", "ok"],
            ["repo.api", "ok"],
            ["seed.web.0", "ok"],
            ["env.ACME_TOKEN", "ok"],
            ["docker", "ok"],
            ["proxy-port", "ok"],
            ["database", "ok"],
            ["template", "ok"],
            ["image.web", "ok"],
            ["requires.0", "ok"],
        ]);
        expect(lines.every((line) => line.help === undefined && line.fix === undefined)).toBe(true);
        expect(JSON.stringify(lines)).not.toContain("t0ken");

        rmSync(join(acme.web, ".env.local"));
        rmSync(join(acme.api, "marker"));
        git(acme.api, "remote", "set-url", "origin", "git@github.com:acme/other.git");
        delete a.facts.env["ACME_TOKEN"];
        a.facts.docker = false;
        a.facts.proxy = "taken";
        a.facts.database = { answers: false, why: "connect ECONNREFUSED 127.0.0.1:54322" };
        const bad = await check(a, "acme");
        expect(bad.map((line) => [line.id, line.state])).toEqual([
            ["repo.web", "ok"],
            ["repo.api", "missing"],
            ["seed.web.0", "missing"],
            ["env.ACME_TOKEN", "missing"],
            ["docker", "missing"],
            ["proxy-port", "missing"],
            ["database", "missing"],
            ["template", "missing"],
            ["image.web", "unknown"],
            ["requires.0", "missing"],
        ]);
        const by_id = Object.fromEntries(bad.map((line) => [line.id, line]));
        expect(by_id["repo.api"]?.detail).toBe(
            `${acme.api} has the origin git@github.com:acme/other.git; ` +
                `the file names ${acme.api_origin}`,
        );
        expect(by_id["database"]?.detail).toBe("connect ECONNREFUSED 127.0.0.1:54322");
        expect(by_id["template"]?.fix).toEqual({ label: "Rebuild the template" });
        expect(by_id["image.web"]?.detail).toBe("Docker does not answer");
        expect(by_id["requires.0"]).toMatchObject({
            name: "the api marker",
            help: "The API needs its marker file.",
            fix: { label: "Run: touch marker" },
        });
        expect(bad.filter((line) => line.state !== "ok").every((line) => line.help !== undefined))
            .toBe(true);

        a.facts.docker = true;
        a.facts.images.clear();
        rmSync(acme.web, { recursive: true });
        const later = Object.fromEntries((await check(a, "acme")).map((line) => [line.id, line]));
        expect(later["repo.web"]).toMatchObject({
            state: "missing",
            detail: `${acme.web} is not a git clone`,
        });
        expect(later["image.web"]).toMatchObject({
            state: "missing",
            fix: { label: "Build the image" },
        });
        expect((await refusal(await send(a, "GET", "/projects/nope/check")))[0]).toBe(404);
    });

    it("runs a requires check in its repo, bounded, without the daemon's variables", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const spec = [
            "name: acme",
            "base: main",
            `repos: { api: { path: ${acme.api} } }`,
            "services: {}",
            "requires:",
            "  - { name: in the repo, check: test -f README.md && test -d .git, repo: api }",
            "  - { name: in the project, check: test -f spinner.yaml }",
            "  - { name: says why, check: 'echo no doppler login >&2; echo second line; exit 3' }",
            "  - { name: slow, check: exec sleep 5 }",
            "  - name: clean env",
            '    check: test -z "$SPINNER_HOME$PI_MODEL" && test -n "$ACME_TOKEN"',
            "  - { name: expands, check: 'test ${REPO_API} = \"$PWD\"', repo: api }",
            "  - { name: silent, check: 'false' }",
            "",
        ];
        writeFileSync(join(acme.dir, "spinner.yaml"), spec.join("\n"));
        const started = Date.now();
        const lines = (await check(a, "acme")).filter((line) => line.id.startsWith("requires."));
        expect(Date.now() - started).toBeLessThan(4000);
        expect(lines.map((line) => [line.name, line.state, line.detail])).toEqual([
            ["in the repo", "ok", ""],
            ["in the project", "ok", ""],
            ["says why", "missing", "second line\nno doppler login"],
            ["slow", "unknown", "timed out"],
            ["clean env", "ok", ""],
            ["expands", "ok", ""],
            ["silent", "missing", "exit code 1"],
        ]);
        expect(a.logged.join("\n")).not.toContain("no doppler login");
    });

    it("a fix job turns a missing line ok: a requires fix, the template, an image", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const states = async (): Promise<Record<string, string>> =>
            Object.fromEntries((await check(a, "acme")).map((line) => [line.id, line.state]));
        expect(await states()).toMatchObject({
            "requires.0": "missing",
            template: "missing",
            "image.web": "missing",
        });
        for (const id of ["requires.0", "template", "image.web"]) {
            const job = await finished(a, await send(a, "POST", `/projects/acme/check/${id}/fix`));
            expect(job).toMatchObject({ action: "fix", session: null, state: "ok" });
        }
        expect(existsSync(join(acme.api, "marker"))).toBe(true);
        expect(await states()).toMatchObject({
            "requires.0": "ok",
            template: "ok",
            "image.web": "ok",
        });
        expect(a.logged.filter((entry) => entry.startsWith("projects: fix "))).toEqual([
            "projects: fix requires.0 of acme (Run: touch marker)",
            "projects: fix template of acme (Rebuild the template)",
            "projects: fix image.web of acme (Build the image)",
        ]);
        const fix = (id: string): Promise<Response> =>
            send(a, "POST", `/projects/acme/check/${id}/fix`);
        expect(await refusal(await fix("requires.9"))).toEqual([
            404,
            'the check of acme has no line "requires.9"',
        ]);
        expect((await refusal(await fix("docker")))[0]).toBe(409);
        const no_project = await send(a, "POST", "/projects/nope/check/docker/fix");
        expect((await refusal(no_project))[0]).toBe(404);
    });

    it("a fix that fails ends its job failed and keeps its output in the job", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const spec = readFileSync(join(acme.dir, "spinner.yaml"), "utf8");
        writeFileSync(
            join(acme.dir, "spinner.yaml"),
            spec.replace("fix: touch marker", "fix: printf 'cannot %s' install; exit 2"),
        );
        const job = await finished(a, await send(a, "POST", "/projects/acme/check/requires.0/fix"));
        expect(job).toMatchObject({ state: "failed", error: "the fix failed: exit code 2" });
        expect(job.log).toContain("cannot install");
        expect(a.logged.join("\n")).not.toContain("cannot install");
    });
});

describe("a project whose stack spec writes its addresses with the id", () => {
    const WRITES_ID = [
        "      API_URL: http://api.${SESSION_ID}.localhost   # the API of this session",
        "      WEB_URL: http://web.${SESSION_ID}.localhost/app",
        "      SESSION: ${SESSION_ID}",
    ].join("\n");

    it("has a note that is never missing, with an offer that rewrites the file", async () => {
        const a = await machine("a");
        const acme = acme_on(a);
        const spec_path = join(acme.dir, "spinner.yaml");
        const before = readFileSync(spec_path, "utf8")
            .replace(`      API_DIR: ${acme.api}`, `      API_DIR: ${acme.api}\n${WRITES_ID}`);
        writeFileSync(spec_path, before);
        const lines = await check(a, "acme");
        const line = lines.find((entry) => entry.id === "addresses");
        const kept_dir = join(a.home.root, "projects", "acme.replaced-");
        expect(line).toEqual({
            id: "addresses",
            name: "addresses use the session's id",
            state: "ok",
            detail:
                "web.<session id>.localhost: the stack spec writes ${SESSION_ID}.localhost " +
                "in 2 places",
            help:
                "That works as it is. For readable ones (web.<short name>.acme.localhost), " +
                "`use readable addresses` writes ${SESSION_HOST} in place of " +
                `\${SESSION_ID}.localhost in 2 places of ${spec_path} and keeps the file as it ` +
                `was under ${kept_dir}<time>/. A new session has it from the start; a session ` +
                "that exists takes it when its project is attached again (its lead's " +
                "`project` `attach`), at its next spin up.",
            fix: { label: "use readable addresses" },
        });

        const job = await finished(a, await send(a, "POST", "/projects/acme/check/addresses/fix"));
        expect(job.state).toBe("ok");
        const after = readFileSync(spec_path, "utf8");
        expect(after).toBe(before.replaceAll("${SESSION_ID}.localhost", "${SESSION_HOST}"));
        // Every other character is as it was: the comments, and `${SESSION_ID}` alone.
        expect(after).toContain("API_URL: http://api.${SESSION_HOST}   # the API of this session");
        expect(after).toContain("      SESSION: ${SESSION_ID}\n");
        const kept = readdirSync(join(a.home.root, "projects"))
            .filter((name) => name.startsWith("acme.replaced-"));
        expect(kept).toHaveLength(1);
        expect(readFileSync(join(a.home.root, "projects", kept[0] ?? "", "spinner.yaml"), "utf8"))
            .toBe(before);
        // The kept file is not a project, and the line is gone: the next check has no offer.
        const projects = await json<{ projects: { name: string }[] }>(
            await send(a, "GET", "/projects"),
        );
        expect(projects.projects.filter((project) => project.name === "acme")).toHaveLength(1);
        expect((await check(a, "acme")).some((entry) => entry.id === "addresses")).toBe(false);
    });

    it("has no such line when the stack spec does not write that text", async () => {
        const a = await machine("a");
        acme_on(a);
        expect((await check(a, "acme")).some((entry) => entry.id === "addresses")).toBe(false);
    });
});

describe("the gate on the new routes", () => {
    it("refuses a cross-site call before anything is read or run", async () => {
        const a = await machine("a");
        acme_on(a);
        const calls: [string, string][] = [
            ["GET", "/projects/acme/export"],
            ["GET", "/projects/acme/check"],
            ["POST", "/projects/acme/check/requires.0/fix"],
            ["POST", "/projects/import/inspect"],
            ["POST", "/projects/import"],
        ];
        for (const [method, path] of calls) {
            for (const headers of [{ origin: "http://evil.example" }, { "sec-fetch-site": "cross-site" }]) {
                const response = await fetch(`${a.base}${path}`, {
                    method,
                    headers,
                    ...(method === "POST" ? { body: "{}" } : {}),
                });
                expect(response.status, `${method} ${path}`).toBe(403);
            }
        }
        const jobs = await json<{ jobs: Job[] }>(await send(a, "GET", "/jobs"));
        expect(jobs.jobs).toEqual([]);
    });
});

// Starts the real fixture server and drives the five routes of sharing a project with
// fetch, so the test fails if the fixture stops answering them as the daemon does and as
// the import page, the check list and the export panel read them.
import type { AddressInfo } from "node:net";

import type {
    Job,
    JobResponse,
    ProjectCheckResponse,
    ProjectDetailResponse,
    ProjectExportResponse,
    ProjectInspectResponse,
    ProjectsResponse,
} from "@spinner/protocol";
import { afterEach, expect, it } from "vitest";

import type { FixturePlugin } from "./plugins.ts";
import { startFixture } from "./server.ts";
import { ACME_FILE, fileProblems, readFile } from "./share.ts";

const servers: ReturnType<typeof startFixture>[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        server.closeAllConnections();
    }
});

async function start(plugins: readonly FixturePlugin[] = []): Promise<string> {
    const server = startFixture(0, plugins.map((plugin) => ({ plugin, default_enabled: true })));
    server.daemon.share.stepMs = 5;
    servers.push(server);
    const port = await new Promise<number>((resolve) => {
        server.on("listening", () => resolve((server.address() as AddressInfo).port));
    });
    return `http://127.0.0.1:${port}`;
}

function post(url: string, body: object = {}): Promise<Response> {
    return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

async function inspect(base: string, text: string): Promise<ProjectInspectResponse> {
    const response = await post(`${base}/projects/import/inspect`, { text });
    expect(response.status).toBe(200);
    return (await response.json()) as ProjectInspectResponse;
}

async function check(base: string, name: string): Promise<ProjectCheckResponse["lines"]> {
    const response = await fetch(`${base}/projects/${name}/check`);
    return ((await response.json()) as ProjectCheckResponse).lines;
}

/** The job once it ended, read from `GET /jobs/:id`. */
async function finished(base: string, response: Response): Promise<Job> {
    expect(response.status).toBe(202);
    let job = ((await response.json()) as JobResponse).job;
    for (let tries = 0; tries < 200 && job.state === "running"; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        job = ((await (await fetch(`${base}/jobs/${job.id}`)).json()) as JobResponse).job;
    }
    return job;
}

const ACME_REPOS = {
    web: { path: "/home/fixture/code/web" },
    api: { path: "/home/fixture/code/api" },
    worker: { clone_into: "~/spinner-projects/acme/worker" },
    docs: { path: "~/code/docs" },
};

it("inspects a file: repos with zero, one and two clones, one without a url", async () => {
    const base = await start();
    const answer = await inspect(base, ACME_FILE);
    expect(answer.problems).toEqual([]);
    expect(answer.name).toBe("acme");
    expect(answer.existing).toBeNull();
    expect(answer.repos.map((repo) => [repo.key, repo.url !== null, repo.clones.length]))
        .toEqual([["web", true, 2], ["api", true, 1], ["worker", true, 0], ["docs", false, 0]]);
    expect(answer.repos[2]?.clone_into).toBe("/home/fixture/spinner-projects/acme/worker");
    expect(answer.services.map((service) => service.name)).toEqual(["web", "api", "worker"]);
    expect(answer.files).toEqual([{ path: "docker/worker.Dockerfile", bytes: 66 }]);
    expect(answer.commands.length).toBeGreaterThan(12);
    expect(answer.commands.slice(0, 3)).toEqual([
        { source: "requires[0].check", command: "doppler me" },
        { source: "requires[0].fix", command: "doppler login" },
        { source: "requires[1].check", command: "test -d .venv" },
    ]);
    expect(answer.commands.map((entry) => entry.source)).toContain("database.seed.migrate");
    expect(answer.commands.at(-1))
        .toEqual({ source: "services.worker.command", command: "python -m worker" });
});

it("answers a file that does not load with sentences and their lines", async () => {
    const base = await start();
    const broken = "base: main\nrequires:\n  - name: doppler login\n    fix: doppler login\n";
    const answer = await inspect(base, broken);
    expect(answer.name).toBeNull();
    expect(answer.repos).toEqual([]);
    expect(answer.problems).toEqual([
        "`name` is missing: the project's name, as text.",
        "`repos` is missing: a mapping of repo key to its path.",
        "line 3: requires[0] needs a `check`.",
    ]);
    expect((await inspect(base, "just some words")).problems)
        .toEqual(["line 1: the file is not a YAML mapping."]);
    expect((await post(`${base}/projects/import/inspect`, {})).status).toBe(400);
    expect(fileProblems(ACME_FILE, readFile(ACME_FILE))).toEqual([]);
});

it("says which project of the file's name exists, and whether import may replace it", async () => {
    const base = await start();
    const named = (name: string) => ACME_FILE.replace("name: acme", `name: ${name}`);
    expect((await inspect(base, named("arcade"))).existing).toEqual({
        path: "/home/fixture/.spinner/projects/arcade/spinner.yaml", source: "home",
        linked: false, replaceable: true,
    });
    expect((await inspect(base, named("sample-stack"))).existing)
        .toMatchObject({ source: "examples", replaceable: false });
    expect((await inspect(base, named("webshop"))).existing)
        .toMatchObject({ source: "home", linked: true, replaceable: false });
});

it("imports in steps, lists the project, and ends with the check", async () => {
    const base = await start();
    const job = await finished(base, await post(`${base}/projects/import`, {
        text: ACME_FILE, repos: ACME_REPOS,
    }));
    expect(job).toMatchObject({ action: "import", session: null, state: "ok" });
    expect(job.log.slice(0, 6)).toEqual([
        "step 1 of 6: repo web: using the clone at /home/fixture/code/web",
        "step 2 of 6: repo api: using the clone at /home/fixture/code/api",
        "step 3 of 6: repo worker: git clone git@github.com:acme/worker.git "
            + "/home/fixture/spinner-projects/acme/worker",
        "step 4 of 6: repo docs: using the clone at /home/fixture/code/docs",
        "step 5 of 6: writing /home/fixture/.spinner/projects/acme/spinner.yaml",
        "step 6 of 6: checking this machine",
    ]);
    expect(job.log[6]).toBe("  ok       repo web");
    const list = (await (await fetch(`${base}/projects`)).json()) as ProjectsResponse;
    expect(list.projects.map((project) => project.name)).toContain("acme");
    const detail = (await (await fetch(`${base}/projects/acme`)).json()) as ProjectDetailResponse;
    expect(detail.summary.repos.map((repo) => repo.absolute)).toEqual([
        "/home/fixture/code/web", "/home/fixture/code/api",
        "/home/fixture/spinner-projects/acme/worker", "/home/fixture/code/docs",
    ]);
    const exported = (await (await fetch(`${base}/projects/acme/export`)).json()) as
        ProjectExportResponse;
    expect(exported).toEqual({ file_name: "acme.spinner.yaml", text: ACME_FILE, warnings: [] });
});

it("fails the import at the clone after fail-next, and writes no project", async () => {
    const base = await start();
    await post(`${base}/fixture/fail-next`);
    const body = { text: ACME_FILE, repos: ACME_REPOS };
    const failed = await finished(base, await post(`${base}/projects/import`, body));
    expect(failed.state).toBe("failed");
    expect(failed.error).toBe(
        "git clone git@github.com:acme/worker.git failed: fatal: Could not read from remote "
            + "repository.",
    );
    expect(failed.log.at(-1)).toMatch(/^step 3 of 6: repo worker: git clone /);
    expect((await fetch(`${base}/projects/acme`)).status).toBe(404);
    const again = await finished(base, await post(`${base}/projects/import`, body));
    expect(again.state).toBe("ok");
});

it("refuses an import at once: a bad file, a missing choice, a name that exists", async () => {
    const base = await start();
    const send = async (body: object): Promise<[number, string]> => {
        const response = await post(`${base}/projects/import`, body);
        return [response.status, ((await response.json()) as { error: string }).error];
    };
    expect(await send({ text: "base: main\n", repos: {} })).toEqual([
        400,
        "the file does not load: `name` is missing: the project's name, as text. "
            + "`repos` is missing: a mapping of repo key to its path.",
    ]);
    const withoutDocs = { web: ACME_REPOS.web, api: ACME_REPOS.api, worker: ACME_REPOS.worker };
    expect(await send({ text: ACME_FILE, repos: withoutDocs }))
        .toEqual([400, "repos.docs needs a choice"]);
    const cloned = { ...ACME_REPOS, docs: { clone_into: "~/docs" } };
    expect(await send({ text: ACME_FILE, repos: cloned }))
        .toEqual([400, "repos.docs has no url in the file; give a path"]);
    const named = (name: string) => ACME_FILE.replace("name: acme", `name: ${name}`);
    const [taken, why] = await send({ text: named("arcade"), repos: ACME_REPOS });
    expect(taken).toBe(409);
    expect(why).toMatch(/a project "arcade" exists at .*; pass replace: true/);
    const [example, never] = await send({
        text: named("sample-stack"), repos: ACME_REPOS, replace: true,
    });
    expect(example).toBe(409);
    expect(never).toMatch(/the example is never written over/);
    const replaced = await finished(base, await post(`${base}/projects/import`, {
        text: named("arcade"), repos: ACME_REPOS, replace: true,
    }));
    expect(replaced.state).toBe("ok");
    expect(replaced.log).toContain(
        "the project that was there is kept at "
            + "/home/fixture/.spinner/projects/arcade.replaced-20261203T101500000Z",
    );
});

it("checks a project: ok, missing with and without a fix, and unknown, in order", async () => {
    const base = await start();
    const lines = await check(base, "webshop");
    expect(lines.map((line) => [line.id, line.state, line.fix?.label ?? null])).toEqual([
        ["repo.web", "ok", null],
        ["repo.api", "missing", null],
        ["account.dev", "ok", null],
        ["docker", "ok", null],
        ["proxy-port", "ok", null],
        ["requires.0", "missing", "Run: doppler login"],
        ["requires.1", "missing", "Run: uv sync"],
        ["requires.2", "missing", null],
        ["requires.3", "unknown", null],
    ]);
    expect(lines[5]?.help).toBe("Each person logs in to Doppler with their own account.");
    expect(lines[7]?.detail.split("\n")).toHaveLength(3);
    expect(lines[0]?.help).toBeUndefined();
    const quiet = await check(base, "notes");
    expect(quiet.every((line) => line.state === "ok")).toBe(true);
    expect((await fetch(`${base}/projects/nobody/check`)).status).toBe(404);
});

it("a fix job turns its line ok, and a fix that needs a person fails with its output", async () => {
    const base = await start();
    const fix = (id: string) => post(`${base}/projects/webshop/check/${id}/fix`);
    const done = await finished(base, await fix("requires.1"));
    expect(done).toMatchObject({ action: "fix", session: null, state: "ok" });
    expect(done.log[0]).toBe("running uv sync (in /home/fixture/.spinner/projects/webshop)");
    const after = await check(base, "webshop");
    expect(after.find((line) => line.id === "requires.1"))
        .toEqual({ id: "requires.1", name: "api dependencies", state: "ok", detail: "" });
    const failed = await finished(base, await fix("requires.0"));
    expect(failed.state).toBe("failed");
    expect(failed.error).toBe("the fix failed: exit code 1");
    expect(failed.log.at(-1)).toBe("Doppler Error: a login needs a terminal and a browser");
    expect((await check(base, "webshop")).find((line) => line.id === "requires.0")?.state)
        .toBe("missing");
    expect((await fix("requires.2")).status).toBe(409);
    expect((await fix("repo.api")).status).toBe(409);
    expect((await fix("requires.9")).status).toBe(404);
});

it("exports a project with warnings, and the example and a linked one without", async () => {
    const base = await start();
    const read = async (name: string) => (
        (await (await fetch(`${base}/projects/${name}/export`)).json()) as ProjectExportResponse
    );
    const webshop = await read("webshop");
    expect(webshop.file_name).toBe("webshop.spinner.yaml");
    expect(webshop.text.startsWith("name: webshop\nbase: main\n\nrepos:\n  web:\n")).toBe(true);
    expect(webshop.text).toContain("    url: git@github.com:acme/web.git\n");
    expect(webshop.warnings).toHaveLength(2);
    expect(webshop.warnings[0]).toMatch(/^repos\.api: .* has no origin/);
    const warned = /^line (\d+): requires\[0\]\.check names/.exec(webshop.warnings[1] ?? "");
    const line = Number(warned?.[1]);
    expect(webshop.text.split("\n")[line - 1]).toBe("    check: /opt/acme/bin/doppler me");
    const example = await read("sample-stack");
    expect(example.warnings).toEqual([]);
    expect(example.text).toContain("name: sample-stack\n");
    expect((await read("relay")).warnings).toEqual([]);
    expect((await fetch(`${base}/projects/nobody/export`)).status).toBe(404);
});

it("serves the file to try the import with", async () => {
    const base = await start();
    const response = await fetch(`${base}/fixture/acme.spinner.yaml`);
    expect(await response.text()).toBe(ACME_FILE);
});

it("serves a plugin's project route, its check line under its id, and its fix", async () => {
    let ready = false;
    const tracker: FixturePlugin = {
        id: "tracker",
        label: "Tracker",
        sessions: {},
        projects: {},
        specs: {},
        status: () => ({ state: "on", detail: "fine" }),
        route: () => ({ status: 404, body: {} }),
        projectRoute: (request) => (
            { status: 200, body: { project: request.project, asked: request.rest } }
        ),
        checks: () => [ready
            ? { id: "ready", name: "tracker", state: "ok", detail: "" }
            : { id: "ready", name: "tracker", state: "missing", detail: "",
                fix: { label: "Make it ready" } }],
        fix: () => {
            ready = true;
            return ["made ready"];
        },
        agents: () => ({ bash_guard: true }),
    };
    const base = await start([tracker]);
    const facts = await fetch(`${base}/projects/webshop/tracker/facts`);
    expect(await facts.json()).toEqual({ project: "webshop", asked: "facts" });
    expect((await fetch(`${base}/projects/nobody/tracker/facts`)).status).toBe(404);
    expect((await check(base, "webshop")).at(-1)).toMatchObject({
        id: "tracker.ready", state: "missing", fix: { label: "Make it ready" },
    });
    const fix = await post(`${base}/projects/webshop/check/tracker.ready/fix`);
    const done = await finished(base, fix);
    expect(done).toMatchObject({ action: "fix", state: "ok", log: ["made ready"] });
    expect((await check(base, "webshop")).at(-1)?.state).toBe("ok");
    const rows = (await (await fetch(`${base}/integrations`)).json()) as {
        integrations: { id: string; agents?: object }[];
    };
    expect(rows.integrations).toMatchObject([{ id: "tracker", agents: { bash_guard: true } }]);
});

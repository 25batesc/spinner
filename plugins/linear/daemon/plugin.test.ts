// Goal: the plugin on a real daemon behaves as Linear did inside the base, and a daemon
// without the plugin keeps every Linear block it finds. With the plugin: a poll round makes
// the ticket of an open pull request, the switch in Settings stops every call and hides the
// tickets, the routes refuse in a sentence, and the settings round-trip the switch. Without
// it: a `session.yaml`, a `settings.yaml` and a `spinner.yaml` in the shape of the operator's
// own files load, and each write the base makes leaves the Linear blocks as they were.
// Method: `poll_once` and `start_daemon` of `@spinner/daemon` on a temporary home, a fake
// `gh` that serves the daemon's scrubbed fixture, an in-memory Linear; never the real one.
import { execFileSync } from "node:child_process";
import {
    existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    IntegrationsResponse, PluginBlock, Session, SessionResponse, SessionsResponse,
    SettingsResponse,
} from "@spinner/protocol";
import {
    PluginHost, adopt_prs, build_session_view, create_session, poll_once, read_session,
    resolve_home, start_daemon, write_session, type Daemon, type SpinnerHome,
} from "@spinner/daemon";
import type { SessionLinear } from "../protocol/linear.js";
import { linear_plugin } from "./index.js";
import type { LinearApi } from "./sync.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures =
    resolve(here, "..", "..", "..", "packages", "daemon", "test", "fixtures", "github");
const PR_URL = "https://github.com/acme/backend/pull/4812";

const SPEC = [
    "name: acme",
    "base: develop",
    "repos:",
    "  backend: { path: ../code/backend }",
    "services: {}",
    "pipeline:",
    "  github:",
    "    bot_logins: [\"devin-ai-integration[bot]\", \"sonarqubecloud[bot]\"]",
    '    approval_check: "Independent Approval"',
    "    approval_policy: { human_author: [peer], bot_author: [peer, owner] }",
    "    merge_queue: github",
    "",
].join("\n");

let root: string;
let home: SpinnerHome;
let project: string;
let daemon: Daemon | null;

const notify = async (): Promise<void> => undefined;

/** A fake `gh`: answers `api user`, an empty `pr list`, and the one fixture pull request. */
const gh = async (args: string[]): Promise<string> => {
    if (args[0] === "api" && args[1] === "user") {
        return "owner-1\n";
    }
    if (args[0] === "pr" && args[1] === "list") {
        return "[]";
    }
    return readFileSync(resolve(fixtures, "pr-approving.json"), "utf8");
};

function git(cwd: string, ...args: string[]): void {
    execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

/** A bare origin with `develop` and the fixture's branch, cloned to the spec's repo path. */
function make_backend(): void {
    const seed = join(root, "seed");
    execFileSync("git", ["init", "--quiet", "--initial-branch", "develop", seed]);
    git(seed, "config", "user.email", "t@example.com");
    git(seed, "config", "user.name", "t");
    writeFileSync(join(seed, "README.md"), "hi\n");
    git(seed, "add", "README.md");
    git(seed, "commit", "--quiet", "-m", "init");
    git(seed, "branch", "devin/example-feature", "develop");
    const origin = join(root, "origin.git");
    execFileSync("git", ["clone", "--quiet", "--bare", seed, origin]);
    execFileSync("git", ["clone", "--quiet", origin, join(root, "code", "backend")]);
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spinner-linear-plugin-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
    mkdirSync(home.root, { recursive: true });
    project = join(root, "acme");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "spinner.yaml"), SPEC);
    daemon = null;
});

afterEach(async () => {
    await daemon?.close();
    rmSync(root, { recursive: true, force: true });
});

/** `session.yaml` as the file holds it: the base's fields and the plugin's block. */
function read_yaml(dir: string): Session & { linear?: SessionLinear } {
    return parse(readFileSync(join(home.sessions, dir, "session.yaml"), "utf8")) as
        Session & { linear?: SessionLinear };
}

async function adopt(): Promise<string> {
    make_backend();
    const summary = await adopt_prs(home, { urls: [PR_URL], project, cwd: root, gh });
    return summary.dir;
}

/** The plugin with `api` as its Linear, started on the test home as the daemon starts it. */
function host_with(api: LinearApi): PluginHost {
    const deps = { home, cwd: root, log: () => undefined, env: {} };
    return new PluginHost(deps, [linear_plugin({ api })]);
}

/** Names the project's Linear team, in the project's spec and in the session's copy. */
function name_team(dir: string): void {
    const spec = `${SPEC}  linear:\n    team: GKA\n`;
    writeFileSync(join(project, "spinner.yaml"), spec);
    const snapshot = join(home.sessions, dir, "stack", "spinner.yaml");
    if (existsSync(snapshot)) {
        writeFileSync(snapshot, spec);
    }
}

/** A Linear that makes `GKA-1` and records the name of every call. */
function fake_linear(calls: string[]): LinearApi {
    const said = <Value>(name: string, value: Value): Promise<Value> => {
        calls.push(name);
        return Promise.resolve(value);
    };
    return {
        team: () => said("team", {
            id: "team-1", viewer_id: "user-1", labels: [],
            states: [{ id: "s-review", name: "In Review", type: "started" }],
        }),
        issue_for_url: () => said("issue_for_url", null),
        issue: () => said("issue", null),
        create_issue: (input) => said("create_issue", {
            id: "i1", identifier: "GKA-1", url: "https://linear.app/x/GKA-1",
            title: input.title, state: { name: "In Review", type: "started" }, parent: null,
        }),
        update_issue: () => said("update_issue", undefined),
        link_pr: () => said("link_pr", undefined),
        create_label: () => said("create_label", "l1"),
    };
}

describe("the poll round with the plugin", () => {
    it("makes the Linear ticket of an open pull request, only for a project with a team",
        async () => {
            const dir = await adopt();
            const calls: string[] = [];
            const made = (): string[] => calls.filter((call) => call === "create_issue");
            const options = { gh, notify, cwd: root, plugins: host_with(fake_linear(calls)) };
            // The project names no Linear team: the poll writes no ticket.
            await poll_once(home, options);
            expect(made()).toEqual([]);
            expect(read_yaml(dir).linear).toBeUndefined();
            // The session's snapshot of the spec is what the poll reads.
            name_team(dir);
            const report = await poll_once(home, options);
            expect(report.errors).toEqual([]);
            expect(made()).toHaveLength(1);
            expect(read_yaml(dir).linear?.prs[PR_URL]).toMatchObject({
                identifier: "GKA-1", state: "In Review",
            });
            // The next round has nothing to send.
            await poll_once(home, options);
            expect(made()).toHaveLength(1);
        });

    it("does not call Linear while the switch is off, and resumes when it is on", async () => {
        const dir = await adopt();
        const calls: string[] = [];
        const plugins = host_with(fake_linear(calls));
        name_team(dir);
        const settings = join(home.root, "settings.yaml");
        const off = "theme: system\nintegrations:\n  linear:\n    enabled: false\n";
        writeFileSync(settings, off);
        const options = { gh, notify, cwd: root, plugins };
        await poll_once(home, options);
        expect(calls).toEqual([]);
        const view = () => {
            const read = read_session(home, dir);
            if (!read.ok) {
                throw new Error(read.error);
            }
            return build_session_view({
                home, cwd: root, observation: () => null, agents_running: () => [],
                now: () => new Date(), log: () => undefined,
                plugins: (summary) => plugins.session_slices(summary),
            }, read.summary);
        };
        expect(view().plugins).toBeUndefined();

        writeFileSync(settings, "theme: system\n");
        await poll_once(home, options);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls).toContain("create_issue");
        expect(read_yaml(dir).linear?.prs).toBeDefined();
        expect(view().plugins?.["linear"]).toEqual(read_yaml(dir).linear);
        // Off again: the view hides the tickets, and the file keeps them.
        writeFileSync(settings, off);
        expect(view().plugins).toBeUndefined();
        expect(read_yaml(dir).linear).toBeDefined();
    });
});

async function serve(with_plugin: boolean): Promise<string> {
    daemon = await start_daemon({
        home, port: 0, log: () => undefined, poll_seconds: 0, gh, notify, ui_dir: null,
        observe_interval_ms: 60_000, usage_interval_ms: 60_000, pi: "/bin/false", cwd: root,
        plugins: { plugins: with_plugin ? [linear_plugin()] : [], failures: [] },
    });
    return `http://127.0.0.1:${daemon.port}`;
}

function call(url: string, method: string, body?: unknown): Promise<Response> {
    return fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

describe("a daemon with the plugin", () => {
    it("refuses a Linear link when the daemon has no key, and an unlink of a pull request ticket",
        async () => {
            const base = await serve(true);
            const dir = create_session(home, { title: "Routes" }).dir;
            const post = (path: string, body: unknown) => call(`${base}${path}`, "POST", body);
            const link = await post(`/sessions/${dir}/linear/link`, { ticket: "GKA-2688" });
            expect(link.status).toBe(409);
            expect(((await link.json()) as { error: string }).error).toContain("LINEAR_API_KEY");
            const junk = await post(`/sessions/${dir}/linear/link`, { ticket: "hello" });
            // No key is checked before the id, so the sentence is the same.
            expect(junk.status).toBe(409);
            const gone = await fetch(`${base}/sessions/${dir}/linear/link/GKA-9`, {
                method: "DELETE",
            });
            expect(gone.status).toBe(409);
            expect(((await gone.json()) as { error: string }).error).toContain("not a linked");
        },
    );

    it("round-trips the new session defaults and the Linear switch", async () => {
        const base = await serve(true);
        const written = await call(`${base}/settings`, "PUT", {
            theme: "system",
            default_model: "openai/gpt-y",
            default_thinking: "high",
            default_project: "/tmp/acme/spinner.yaml",
            integrations: { linear: { enabled: false } },
        });
        expect(written.status).toBe(200);
        const body = (await written.json()) as SettingsResponse;
        expect(body.settings).toEqual({
            theme: "system",
            default_model: "openai/gpt-y",
            default_thinking: "high",
            default_project: "/tmp/acme/spinner.yaml",
            integrations: { linear: { enabled: false } },
        });
        const absent = await call(`${base}/settings`, "PUT", { theme: "system" });
        expect(((await absent.json()) as SettingsResponse).settings).toEqual({ theme: "system" });
        const bad = await call(`${base}/settings`, "PUT", {
            theme: "system", integrations: { linear: { enabled: "yes" } },
        });
        expect(bad.status).toBe(400);
        const typo = await call(`${base}/settings`, "PUT", {
            theme: "system", integrations: { linear: { enable: true } },
        });
        expect(((await typo.json()) as { error: string }).error)
            .toBe('unknown key "integrations.linear.enable" (known: enabled)');
    });

    it("says its state in one row, and what a project's block names", async () => {
        const base = await serve(true);
        const rows = async () =>
            ((await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse)
                .integrations;
        expect(await rows()).toEqual([{
            id: "linear", name: "Linear", enabled: true, state: "no-key",
            detail: "no API key: put LINEAR_API_KEY in ~/.spinner/env",
        }]);
        await call(`${base}/settings`, "PUT", {
            theme: "system", integrations: { linear: { enabled: false } },
        });
        expect((await rows())[0]).toMatchObject({ enabled: false, state: "off", detail: "off" });
    });
});

/** The `linear` block of one of the operator's sessions, with a linked and a skipped id. */
const REAL_BLOCK: SessionLinear = {
    prs: {
        "https://github.com/acme/backend/pull/6220": {
            id: "c8a8b51f-bba5-407b-9855-410bb4822b96",
            identifier: "GKA-3508",
            url: "https://linear.app/acme/issue/GKA-3508/feasibility-evals-review-backend",
            title: "fix(feasibility): the Evals report reads the price plan's switch-on",
            state: "In Review",
            parent: "GKA-3509",
            synced: '["fix(feasibility): the Evals report","In Review","Pull request: ' +
                'https://github.com/acme/backend/pull/6220\\n\\nSpinner session s069","GKA-3509"]',
        },
    },
    parents: {
        c1: {
            id: "d0bbb73b-714c-41b1-a63c-3a699fe0b468",
            identifier: "GKA-3509",
            url: "https://linear.app/acme/issue/GKA-3509/feasibility-evals-review",
            title: "Feasibility evals review after DIY/vendor price split",
            state: "In Review",
            parent: null,
            synced: '["Feasibility evals review","In Review","Spinner session s069",null]',
        },
    },
    linked: [{
        id: "lin-2688", identifier: "GKA-2688", url: "https://linear.app/acme/issue/GKA-2688",
        title: "Weighting schemes", state: "In Progress", state_type: "started",
        assignee: "Sam", linked_by: "found", found_in: "title", at: "2026-12-01T00:00:00Z",
    }],
    skipped: [{ identifier: "GKA-404", why: "missing" }],
};

/** The operator's `settings.yaml`, as it is on his machine. */
const REAL_SETTINGS = {
    theme: "dark",
    default_model: "openrouter/anthropic/claude-x",
    default_thinking: "high",
    integrations: { linear: { enabled: true } },
    agents: { github: "full" },
};

describe("a daemon without the plugin", () => {
    function file_of(dir: string): string {
        return join(home.sessions, dir, "session.yaml");
    }

    function yaml_of(path: string): PluginBlock {
        return parse(readFileSync(path, "utf8")) as PluginBlock;
    }

    function session_with_tickets(): string {
        const created = create_session(home, { title: "Feasibility evals review" });
        const file = file_of(created.dir);
        writeFileSync(file, stringify({ ...yaml_of(file), linear: REAL_BLOCK }));
        return created.dir;
    }

    it("loads a session that holds tickets, writes it, and leaves the block as it was",
        async () => {
            const dir = session_with_tickets();
            const base = await serve(false);
            const listed = (await (await fetch(`${base}/sessions`)).json()) as SessionsResponse;
            expect(listed.sessions.map((view) => view.summary.dir)).toEqual([dir]);
            // The base does not read the block: nothing of it reaches the view.
            expect(JSON.stringify(listed)).not.toContain("GKA-3508");
            const renamed = await call(`${base}/sessions/${dir}/title`, "PUT", { title: "Evals" });
            expect(renamed.status).toBe(200);
            expect(((await renamed.json()) as SessionResponse).session.summary.session.title)
                .toBe("Evals");
            const limited = await call(`${base}/sessions/${dir}/spend-limit`, "POST", {
                limit_usd: 40,
            });
            expect(limited.status).toBe(200);
            // A whole write from a session read before, as a job that held it would make.
            const read = read_session(home, dir);
            if (!read.ok) {
                throw new Error(read.error);
            }
            read.summary.session.needs_human = "look";
            write_session(read.summary);
            const after = yaml_of(file_of(dir));
            expect(after).toMatchObject({
                title: "Evals", spend_limit_usd: 40, needs_human: "look",
            });
            expect(after["linear"]).toEqual(REAL_BLOCK);
        });

    it("has no Linear route and no integration row", async () => {
        const dir = session_with_tickets();
        const base = await serve(false);
        const link = await call(`${base}/sessions/${dir}/linear/link`, "POST", {
            ticket: "GKA-1",
        });
        expect(link.status).toBe(404);
        const rows = (await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse;
        expect(rows.integrations).toEqual([]);
        expect(yaml_of(file_of(dir))["linear"]).toEqual(REAL_BLOCK);
    });

    it("loads the settings without the switch, writes them, and leaves the switch in the file",
        async () => {
            const path = join(home.root, "settings.yaml");
            writeFileSync(path, stringify(REAL_SETTINGS));
            const base = await serve(false);
            const loaded = (await (await fetch(`${base}/settings`)).json()) as SettingsResponse;
            const { integrations, ...own } = REAL_SETTINGS;
            expect(loaded.settings).toEqual(own);
            const written = await call(`${base}/settings`, "PUT", { ...own, theme: "light" });
            expect(written.status).toBe(200);
            expect(yaml_of(path)).toEqual({ ...own, theme: "light", integrations });
        });

    it("lists a project whose spec names a team, and says nothing of the block", async () => {
        const dir = join(home.root, "projects", "knit");
        mkdirSync(dir, { recursive: true });
        const text = [
            "name: knit", "base: develop", "repos: {}", "services: {}", "pipeline:",
            "  # Linear tickets for the pull requests.",
            "  linear:",
            "    team: GKA",
            "    labels: { backend: backend, web: frontend, admin: admin }",
            "",
        ].join("\n");
        writeFileSync(join(dir, "spinner.yaml"), text);
        const base = await serve(false);
        const page = await (await fetch(`${base}/projects/knit`)).json() as {
            project: PluginBlock; summary: PluginBlock; spec: string;
        };
        expect(page.spec).toBe(text);
        expect(page.project["plugins"]).toBeUndefined();
        expect(page.summary["plugins"]).toBeUndefined();
        const saved = await call(`${base}/projects/knit/spec`, "PUT", { spec: text });
        expect(saved.status).toBe(200);
        expect(readFileSync(join(dir, "spinner.yaml"), "utf8")).toBe(text);
    });
});

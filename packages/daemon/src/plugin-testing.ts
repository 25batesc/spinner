// The test kit of the plugin seam (docs/PLUGINS.md, "Testing a plugin"): what a plugin's
// own tests have of the daemon. A bed is a temporary home with a given list of plugins. It
// starts a real daemon on that home, runs a poll round against a fake GitHub that serves
// one pull request, and reads and edits a session as the base would. A plugin's tests
// import this file as `@spinner/daemon/plugin-testing` and nothing else of the daemon, so
// the daemon's internals can change under them. Nothing here reaches the operator's home,
// the network, or a variable of the machine's environment that the test did not pass.
import { execFileSync } from "node:child_process";
import {
    existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type {
    DaemonPlugin,
    JobResponse,
    LoadedPlugin,
    PluginBlock,
    PluginContext,
    PluginJson,
    Session,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "./home.js";
import { adopt_prs } from "./pipeline/adopt.js";
import { poll_once, type PollReport } from "./pipeline/poller.js";
import { PluginHost } from "./plugins/host.js";
import { start_daemon, type Daemon } from "./server.js";
import { create_session, read_session, write_session } from "./store/session-store.js";

export type { SpinnerHome } from "./home.js";
export type { PollReport } from "./pipeline/poller.js";
// The base's own rules for shaping a session, so that the session a test builds is one the
// base could have written.
export { start_change } from "./pipeline/changes.js";
export { assign_group, hold_group } from "./pipeline/groups.js";

/** `packages/daemon/test/fixtures`, from `packages/daemon/{src,dist}/plugin-testing.{ts,js}`. */
const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures");
/** A pi that speaks the RPC protocol and calls no model. */
const FAKE_PI = join(FIXTURES, "fake-pi.ts");

/** The pull request the fake GitHub serves: open, green, in the repository `backend`. */
export const FAKE_PR_URL = "https://github.com/acme/backend/pull/4812";
const FAKE_PR_BRANCH = "devin/example-feature";

const PROJECT_SPEC = [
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

export interface PluginBedOptions {
    /** The plugins of the daemon, each with the default its manifest would state. */
    plugins: readonly LoadedPlugin[];
    /** The environment the plugins see; empty when absent. A plugin gets what it declared. */
    env?: Readonly<Record<string, string>>;
    /** What a plugin has for one round, in milliseconds; the daemon's own when absent. */
    round_budget_ms?: number;
    /**
     * The test's own answers of `gh`, asked before the bed's fake GitHub. Null leaves the
     * call to the fake. A plugin's round calls `gh` through this too.
     */
    gh?: (args: string[]) => Promise<string | null>;
    /**
     * Prefixes of variable names. Each agent the daemon starts reports the variables of
     * its own process whose names start with one; `agent_starts` reads the reports.
     */
    report_env?: readonly string[];
}

/** What one agent reported when it started: the fake pi's own process wrote it. */
export interface AgentStart {
    agent: string;
    session_dir: string;
    /** The variables whose names start with a prefix of `report_env`. */
    env: Record<string, string>;
}

/** How long a lead may take to start, as looks 50 ms apart. */
const LEAD_START_TRIES_MAX = 200;

/** A session made from the fake pull request. */
export interface AdoptedSession {
    dir: string;
    /** The project's `spinner.yaml`; a test adds its `pipeline.<id>` block to it. */
    spec_path: string;
    /** The session's own copy of that spec, which a poll round reads. */
    session_spec_path: string;
}

export interface PluginBed {
    /** The temporary directory; the home is `<root>/home`. `close` removes it. */
    root: string;
    home: SpinnerHome;
    /** Every line the daemon and the plugins logged. */
    logged: string[];
    /** A new session; answers its directory name. */
    create_session(title: string): string;
    /** A project, a repository and a session that follows `FAKE_PR_URL`. */
    adopt_pull_request(): Promise<AdoptedSession>;
    /** A project the daemon lists, without a repo or a service; answers its `spinner.yaml`. */
    create_project(name: string): string;
    /**
     * A session with a running lead, started through `POST /sessions` as the UI starts
     * one, in `project` when given. It serves the daemon first. Answers the directory.
     */
    start_lead(title: string, project?: string): Promise<string>;
    /** What every agent started since `serve` reported, oldest first (`report_env`). */
    agent_starts(): AgentStart[];
    /** Changes the base's fields of `session.yaml` through the base's own write. */
    edit_session(dir: string, change: (session: Session) => Session | void): void;
    /** `session.yaml` as the file holds it: the base's fields and every plugin's block. */
    session_file(dir: string): PluginBlock;
    /** `SessionView.plugins` of the session: what each plugin that is on says of it. */
    slices(dir: string): Record<string, PluginJson> | undefined;
    /** The context the daemon hands `plugin`, for a test of a part that takes one. */
    context(plugin: DaemonPlugin): PluginContext;
    /** One poll round: the fake GitHub is read, then each plugin's `after_pr_sync` runs. */
    poll(): Promise<PollReport>;
    /**
     * Moves a session to the archive, as closing it does once its stack is down. The
     * session is then no live session, and its directory is kept.
     */
    archive_session(dir: string): void;
    /**
     * The daemon stopped and started again on the same home: each plugin's `start` is
     * called anew, so a plugin keeps only what it stored in a file.
     */
    restart(): Promise<void>;
    /** Starts the daemon once, without a poller; answers its address, as `http://…`. */
    serve(): Promise<string>;
    /** Stops the daemon and removes the directory. */
    close(): Promise<void>;
}

/** The fake `gh`: one login, no other pull request, and the one fixture pull request. */
async function fake_gh(args: string[]): Promise<string> {
    if (args[0] === "api" && args[1] === "user") {
        return "owner-1\n";
    }
    if (args[0] === "pr" && args[1] === "list") {
        return "[]";
    }
    return readFileSync(join(FIXTURES, "github", "pr-approving.json"), "utf8");
}

function git(cwd: string, ...args: string[]): void {
    execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

/** A bare origin with `develop` and the pull request's branch, cloned where the spec says. */
function make_backend(root: string): void {
    const seed = join(root, "seed");
    execFileSync("git", ["init", "--quiet", "--initial-branch", "develop", seed]);
    git(seed, "config", "user.email", "t@example.com");
    git(seed, "config", "user.name", "t");
    writeFileSync(join(seed, "README.md"), "hi\n");
    git(seed, "add", "README.md");
    git(seed, "commit", "--quiet", "-m", "init");
    git(seed, "branch", FAKE_PR_BRANCH, "develop");
    const origin = join(root, "origin.git");
    execFileSync("git", ["clone", "--quiet", "--bare", seed, origin]);
    execFileSync("git", ["clone", "--quiet", origin, join(root, "code", "backend")]);
}

function summary_of(home: SpinnerHome, dir: string) {
    const read = read_session(home, dir);
    if (!read.ok) {
        throw new Error(read.error);
    }
    return read.summary;
}

/** A temporary home with the plugins given. The caller closes it after each test. */
export function plugin_bed(options: PluginBedOptions): PluginBed {
    const root = mkdtempSync(join(tmpdir(), "spinner-plugin-bed-"));
    const home = resolve_home({
        SPINNER_HOME: join(root, "home"),
        SPINNER_PROXY_DIR: join(root, "proxy"),
        SPINNER_SESSION_IDS: "home",
    });
    mkdirSync(home.root, { recursive: true });
    const logged: string[] = [];
    const log = (line: string): void => {
        logged.push(line);
    };
    const env = options.env ?? {};
    const { round_budget_ms } = options;
    const budget = round_budget_ms === undefined ? {} : { round_budget_ms };
    const start_host = (): PluginHost =>
        new PluginHost({ home, cwd: root, log, env, ...budget }, options.plugins);
    let host = start_host();
    const gh = async (args: string[]): Promise<string> =>
        (await options.gh?.(args)) ?? fake_gh(args);
    const notify = async (): Promise<void> => undefined;
    let daemon: Daemon | null = null;
    const starts_file = join(root, "agent-starts.jsonl");
    // The fake pi inherits the test's own environment, so the file is named there.
    const report = (on: boolean): void => {
        if (on && options.report_env !== undefined) {
            process.env["FAKE_PI_ENV_FILE"] = starts_file;
            process.env["FAKE_PI_ENV_PREFIXES"] = options.report_env.join(",");
        } else {
            delete process.env["FAKE_PI_ENV_FILE"];
            delete process.env["FAKE_PI_ENV_PREFIXES"];
        }
    };
    const serve = async (): Promise<string> => {
        report(true);
        daemon ??= await start_daemon({
            home, port: 0, log, cwd: root, gh, notify, pi: FAKE_PI,
            poll_seconds: 0, sync_seconds: 0, ui_dir: null,
            observe_interval_ms: 60_000, usage_interval_ms: 60_000,
            plugins: { plugins: [...options.plugins], failures: [] },
            plugin_env: env,
        });
        return `http://127.0.0.1:${daemon.port}`;
    };
    return {
        root,
        home,
        logged,
        create_session: (title) => create_session(home, { title }).dir,
        adopt_pull_request: async () => {
            const project = join(root, "acme");
            mkdirSync(project, { recursive: true });
            writeFileSync(join(project, "spinner.yaml"), PROJECT_SPEC);
            make_backend(root);
            const input = { urls: [FAKE_PR_URL], project, cwd: root, gh: fake_gh };
            const { dir, path } = await adopt_prs(home, input);
            return {
                dir,
                spec_path: join(project, "spinner.yaml"),
                session_spec_path: join(path, "stack", "spinner.yaml"),
            };
        },
        create_project: (name) => {
            const dir = join(home.root, "projects", name);
            mkdirSync(dir, { recursive: true });
            const path = join(dir, "spinner.yaml");
            writeFileSync(path, `name: ${name}\nbase: main\nrepos: {}\nservices: {}\n`);
            return path;
        },
        start_lead: async (title, project) => {
            const base = await serve();
            const started = await fetch(`${base}/sessions`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ title, text: title, ...(project ? { project } : {}) }),
            });
            // SAFETY: `POST /sessions` answers the job that makes the session.
            let { job } = (await started.json()) as JobResponse;
            for (let tries = 0; job.state === "running" && tries < LEAD_START_TRIES_MAX; tries++) {
                await new Promise((resolve) => setTimeout(resolve, 50));
                // SAFETY: `GET /jobs/:id` answers the job.
                ({ job } = (await (await fetch(`${base}/jobs/${job.id}`)).json()) as JobResponse);
            }
            if (job.state !== "ok" || job.session === null) {
                throw new Error(`the lead of "${title}" did not start: ${job.error ?? job.state}`);
            }
            return job.session;
        },
        agent_starts: () => {
            if (!existsSync(starts_file)) {
                return [];
            }
            // SAFETY: the fake pi wrote each line as one `AgentStart`.
            return readFileSync(starts_file, "utf8").split("\n").filter((line) => line !== "")
                .map((line) => JSON.parse(line) as AgentStart);
        },
        edit_session: (dir, change) => {
            const summary = summary_of(home, dir);
            write_session({ ...summary, session: change(summary.session) ?? summary.session });
        },
        session_file: (dir) => {
            // SAFETY: the base wrote the file, and a `session.yaml` is a mapping.
            return parse(readFileSync(join(home.sessions, dir, "session.yaml"), "utf8")) as
                PluginBlock;
        },
        slices: (dir) => host.session_slices(summary_of(home, dir)),
        context: (plugin) => host.context(plugin),
        poll: () => poll_once(home, { gh, notify, cwd: root, log, plugins: host }),
        archive_session: (dir) => {
            mkdirSync(home.archive, { recursive: true });
            renameSync(join(home.sessions, dir), join(home.archive, dir));
        },
        restart: async () => {
            await daemon?.close();
            daemon = null;
            host = start_host();
        },
        serve,
        close: async () => {
            report(false);
            await daemon?.close();
            daemon = null;
            rmSync(root, { recursive: true, force: true });
        },
    };
}

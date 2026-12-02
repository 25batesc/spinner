// Goal: the seam holds whatever a plugin does (docs/PLUGINS.md). A plugin's hooks are called
// where the document says, with its own block and its declared variables only; the switch is
// the base's, and a plugin that is off is asked for nothing; one that throws, takes too long
// or cannot be started never stops a round, a request or another plugin. Method: a small
// plugin named `tracker`, written here, on a real daemon over a temporary home.
import {
    existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    DaemonPlugin,
    IntegrationsResponse,
    LoadedPlugin,
    PluginBlock,
    PluginContext,
    PluginHooks,
    ProjectsResponse,
    SessionResponse,
    SessionsResponse,
    SettingsResponse,
} from "@spinner/protocol";
import { PLUGIN_STORE_BYTES_MAX } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { poll_once } from "../pipeline/poller.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, write_session } from "../store/session-store.js";
import { PluginHost } from "./host.js";
import { plugin_store_dir } from "./store.js";

let root: string;
let home: SpinnerHome;
let logged: string[];
let daemon: Daemon | null;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spinner-plugins-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
    mkdirSync(home.root, { recursive: true });
    logged = [];
    daemon = null;
});

afterEach(async () => {
    await daemon?.close();
    rmSync(root, { recursive: true, force: true });
});

interface Tracker {
    plugin: DaemonPlugin;
    /** The directories of each `after_pr_sync` call. */
    rounds: (readonly string[])[];
    ctx: () => PluginContext;
}

/** A plugin that counts its tickets in its block, with one setting of its own, `team`. */
function tracker(id = "tracker", change: Partial<PluginHooks> = {}): Tracker {
    const rounds: (readonly string[])[] = [];
    let context: PluginContext | undefined;
    const plugin: DaemonPlugin = {
        id,
        label: "Tracker",
        env: ["TRACKER_KEY"],
        check_settings: (block) =>
            typeof block["team"] === "string" || block["team"] === undefined
                ? block
                : `\`integrations.${id}.team\` must be a string`,
        start: (ctx) => {
            context = ctx;
            return {
                after_pr_sync: async (round) => {
                    rounds.push(round.dirs);
                },
                routes: [{
                    method: "POST",
                    path: `/sessions/:dir/${id}/count`,
                    handle: async (request) => {
                        const dir = request.params["dir"] ?? "";
                        if (ctx.session(dir) === null) {
                            return { status: 404, error: `no session ${dir}` };
                        }
                        ctx.write_block(dir, { count: 1, sent: request.body ?? null });
                        return { status: 200, session: dir };
                    },
                }],
                integration_status: () => ({ state: "on", detail: "fine" }),
                session_view: (session) => session.block,
                project_summary: (block) => block,
                ...change,
            };
        },
    };
    return {
        plugin,
        rounds,
        ctx: () => {
            if (context === undefined) {
                throw new Error("the plugin was not started");
            }
            return context;
        },
    };
}

/** The plugins as discovery hands them, each on by its manifest unless `default_off`. */
function loaded(plugins: DaemonPlugin[], default_off: readonly string[] = []): LoadedPlugin[] {
    return plugins.map((plugin) => ({ plugin, default_enabled: !default_off.includes(plugin.id) }));
}

function host_of(plugins: LoadedPlugin[], round_budget_ms?: number): PluginHost {
    const env = { TRACKER_KEY: "k", OTHER_SECRET: "s", EMPTY: "" };
    return new PluginHost({
        home, cwd: root, log: (line) => logged.push(line), env,
        ...(round_budget_ms === undefined ? {} : { round_budget_ms }),
    }, plugins);
}

async function serve(plugins: LoadedPlugin[]): Promise<string> {
    daemon = await start_daemon({
        home, port: 0, log: (line) => logged.push(line), poll_seconds: 0,
        notify: async () => undefined, ui_dir: null, observe_interval_ms: 60_000,
        pi: "/bin/false", cwd: root, plugins: { plugins, failures: [] },
    });
    return `http://127.0.0.1:${daemon.port}`;
}

async function rows_of(base: string): Promise<IntegrationsResponse["integrations"]> {
    // SAFETY: `GET /integrations` answers an `IntegrationsResponse`.
    return ((await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse)
        .integrations;
}

function send(url: string, method: string, body?: PluginBlock): Promise<Response> {
    return fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/** A round over one session, with a `gh` that no plugin of these tests calls. */
const ROUND = { dirs: ["s1"], gh: () => Promise.reject(new Error("no gh in this test")) };

function set_switch(id: string, enabled: boolean): void {
    writeFileSync(
        join(home.root, "settings.yaml"),
        `theme: system\nintegrations:\n  ${id}:\n    enabled: ${enabled}\n`,
    );
}

describe("the context", () => {
    it("hands a plugin its declared variables, its own block, and its project's block", () => {
        const one = tracker();
        host_of(loaded([one.plugin]));
        expect(one.ctx().env).toEqual({ TRACKER_KEY: "k" });
        const created = create_session(home, { title: "With a block" });
        expect(one.ctx().session(created.dir)?.block).toBeUndefined();
        one.ctx().write_block(created.dir, { count: 2 });
        const read = one.ctx().session(created.dir);
        expect(read?.block).toEqual({ count: 2 });
        expect(read?.summary.session.title).toBe("With a block");
        expect(read?.changes.map((change) => change.id)).toEqual(["c1"]);
        expect(one.ctx().sessions().map((session) => session.summary.dir)).toEqual([created.dir]);
        expect(one.ctx().session("no-such")).toBeNull();
        expect(one.ctx().session("../etc")).toBeNull();
        // The session's own copy of the spec is what its block is read from.
        mkdirSync(join(created.path, "stack"), { recursive: true });
        writeFileSync(join(created.path, "stack", "spinner.yaml"), [
            "name: acme", "base: main", "repos: {}", "services: {}",
            "pipeline:", "  tracker: { team: GKA }", "  other: { team: X }", "",
        ].join("\n"));
        expect(read === null ? null : one.ctx().spec_block(read)).toEqual({ team: "GKA" });
        one.ctx().write_block(created.dir, undefined);
        expect(one.ctx().session(created.dir)?.block).toBeUndefined();
    });

    it("hands a plugin its own settings, without the base's switch", () => {
        const one = tracker();
        host_of(loaded([one.plugin]));
        expect(one.ctx().settings()).toEqual({});
        writeFileSync(
            join(home.root, "settings.yaml"),
            "theme: system\nintegrations:\n  tracker: { enabled: true, team: GKA }\n",
        );
        expect(one.ctx().settings()).toEqual({ team: "GKA" });
        writeFileSync(join(home.root, "settings.yaml"), "theme: [not, a, theme]\n");
        expect(one.ctx().settings()).toEqual({});
        expect(logged.join("\n")).toContain("plugin tracker: the settings did not load");
    });
});

/** A project in the home, whose spec gives the plugin `tracker` the block `{ team }`. */
function write_project(name: string, team: string): string {
    const file = join(home.root, "projects", name, "spinner.yaml");
    mkdirSync(join(home.root, "projects", name), { recursive: true });
    writeFileSync(file, [
        "name: acme", "base: main", "repos: {}", "services: {}",
        "pipeline:", `  tracker: { team: ${team} }`, "",
    ].join("\n"));
    return file;
}

/** A session of `project`, with its own copy of a spec whose block is `{ team: COPY }`. */
function session_of(project: string, title: string): string {
    const created = create_session(home, { title });
    write_session({ ...created, session: { ...created.session, project } });
    mkdirSync(join(created.path, "stack"), { recursive: true });
    writeFileSync(join(created.path, "stack", "spinner.yaml"), [
        "name: acme", "base: main", "repos: {}", "services: {}",
        "pipeline:", "  tracker: { team: COPY }", "",
    ].join("\n"));
    return created.dir;
}

describe("a plugin's block of a project", () => {
    function block_of(one: Tracker, dir: string): PluginBlock | undefined {
        const session = one.ctx().session(dir);
        // SAFETY: the specs of these tests give the plugin a mapping.
        return session === null ? undefined : one.ctx().spec_block(session) as PluginBlock;
    }

    it("is read from the project's spec as it is now, not from the session's copy", () => {
        const one = tracker();
        host_of(loaded([one.plugin]));
        const file = write_project("acme", "GKA");
        const dir = session_of("acme", "Made before the change");
        expect(block_of(one, dir)).toEqual({ team: "GKA" });
        // The project's file changes after the session was made: the session follows.
        write_project("acme", "WEB");
        expect(block_of(one, dir)).toEqual({ team: "WEB" });
        expect(logged).toEqual([]);
        // The file is gone, then does not parse: the copy is read, and it is said once.
        rmSync(file);
        expect(block_of(one, dir)).toEqual({ team: "COPY" });
        writeFileSync(file, "name: [not, a, spec\n");
        expect(block_of(one, dir)).toEqual({ team: "COPY" });
        expect(block_of(one, dir)).toEqual({ team: "COPY" });
        expect(logged).toEqual([
            `${dir}: the spec of project "acme" did not load (it was not found); the ` +
                "plugins read the session's own copy of it",
        ]);
        // The file is back: the project's spec is read again.
        write_project("acme", "GKA");
        expect(block_of(one, dir)).toEqual({ team: "GKA" });
    });

    it("reads a project's spec once in a poll round, for every session of the project",
        async () => {
            const seen: (PluginBlock | undefined)[] = [];
            const one = tracker("tracker", {
                after_pr_sync: async (round) => {
                    for (const dir of round.dirs) {
                        seen.push(block_of(one, dir));
                        // The file changes in the middle of the round.
                        write_project("acme", "LATER");
                    }
                },
            });
            const plugins = host_of(loaded([one.plugin]));
            write_project("acme", "GKA");
            session_of("acme", "First");
            session_of("acme", "Second");
            const options = {
                gh: () => Promise.reject(new Error("no gh in this test")),
                notify: async () => undefined, cwd: "/", plugins,
            };
            await poll_once(home, options);
            // Both sessions got the spec the round read first.
            expect(seen).toEqual([{ team: "GKA" }, { team: "GKA" }]);
            write_project("acme", "NEXT");
            await poll_once(home, options);
            expect(seen.slice(2)).toEqual([{ team: "NEXT" }, { team: "NEXT" }]);
        });
});

describe("a plugin's store", () => {
    it("keeps one document across a daemon restart, in a directory of the operator's alone",
        () => {
            const first = tracker();
            host_of(loaded([first.plugin]));
            const dir = plugin_store_dir(home, "tracker");
            // A read makes nothing: a plugin that stores nothing leaves no directory.
            expect(first.ctx().store.read()).toEqual({});
            expect(existsSync(join(home.root, "plugins"))).toBe(false);
            first.ctx().store.write({ waiting: [{ ticket: "T-1" }], seen: 2 });
            expect(statSync(dir).mode & 0o777).toBe(0o700);
            expect(readdirSync(dir)).toEqual(["state.json"]);
            // The daemon starts again: another host, the plugin started anew.
            const second = tracker();
            const other = tracker("other");
            host_of(loaded([second.plugin, other.plugin]));
            expect(second.ctx().store.read()).toEqual({ waiting: [{ ticket: "T-1" }], seen: 2 });
            // Each plugin has its own document.
            expect(other.ctx().store.read()).toEqual({});
        });

    it("is left as it was by a daemon without the plugin", async () => {
        const one = tracker();
        host_of(loaded([one.plugin]));
        one.ctx().store.write({ seen: 1 });
        const file = join(plugin_store_dir(home, "tracker"), "state.json");
        const before = readFileSync(file, "utf8");
        const stranger = tracker("stranger");
        create_session(home, { title: "Polled" });
        const plugins = host_of(loaded([stranger.plugin]));
        await poll_once(home, {
            gh: () => Promise.reject(new Error("no gh in this test")),
            notify: async () => undefined, cwd: "/", plugins,
        });
        expect(stranger.rounds).toHaveLength(1);
        expect(readFileSync(file, "utf8")).toBe(before);
        expect(readdirSync(join(home.root, "plugins"))).toEqual(["tracker"]);
    });

    it("moves a file that does not parse aside, says so once, and starts empty", () => {
        const one = tracker();
        host_of(loaded([one.plugin]));
        const dir = plugin_store_dir(home, "tracker");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "state.json"), "{ not json");
        expect(one.ctx().store.read()).toEqual({});
        expect(one.ctx().store.read()).toEqual({});
        const said = logged.filter((line) => line.includes("its store did not load"));
        expect(said).toHaveLength(1);
        const kept = readdirSync(dir);
        expect(kept).toHaveLength(1);
        expect(kept[0]).toMatch(/^state\.bad-\d+\.json$/);
        expect(readFileSync(join(dir, kept[0] ?? ""), "utf8")).toBe("{ not json");
        // A list is no document either.
        writeFileSync(join(dir, "state.json"), "[1]");
        expect(one.ctx().store.read()).toEqual({});
        one.ctx().store.write({ seen: 3 });
        expect(one.ctx().store.read()).toEqual({ seen: 3 });
    });

    it("refuses a document over its bound and keeps the one it has", () => {
        const one = tracker();
        host_of(loaded([one.plugin]));
        one.ctx().store.write({ seen: 1 });
        const large = { text: "x".repeat(PLUGIN_STORE_BYTES_MAX) };
        expect(() => one.ctx().store.write(large)).toThrow(/over 1048576/);
        expect(one.ctx().store.read()).toEqual({ seen: 1 });
        expect(readdirSync(plugin_store_dir(home, "tracker"))).toEqual(["state.json"]);
    });
});

describe("the switch", () => {
    it("is the settings' when they state it, else the manifest's default", async () => {
        const on = tracker("tracker");
        const off = tracker("muted");
        const plugins = host_of(loaded([on.plugin, off.plugin], ["muted"]));
        const round = async (): Promise<number[]> => {
            await plugins.after_pr_sync(ROUND);
            return [on.rounds.length, off.rounds.length];
        };
        // No settings file: each plugin is as its manifest says.
        expect(await round()).toEqual([1, 0]);
        writeFileSync(join(home.root, "settings.yaml"), [
            "theme: system", "integrations:",
            "  tracker: { enabled: false }", "  muted: { enabled: true }", "",
        ].join("\n"));
        expect(await round()).toEqual([1, 1]);
        // A file that does not load reads as one without the key.
        writeFileSync(join(home.root, "settings.yaml"), "theme: [not, a, theme]\n");
        expect(await round()).toEqual([2, 1]);
    });

    it("asks a plugin that is off for nothing, and its row says only that it is off",
        async () => {
            const calls: string[] = [];
            const said = <Value>(name: string, value: Value): Value => {
                calls.push(name);
                return value;
            };
            const one = tracker("tracker", {
                integration_status: () => said("status", { state: "on", detail: "fine" }),
                session_view: (session) => said("view", session.block),
                project_summary: (block) => said("project", block),
            });
            const base = await serve(loaded([one.plugin], ["tracker"]));
            const dir = create_session(home, { title: "Quiet" }).dir;
            one.ctx().write_block(dir, { count: 4 });
            const project = join(home.root, "projects", "acme");
            mkdirSync(project, { recursive: true });
            writeFileSync(join(project, "spinner.yaml"), [
                "name: acme", "base: main", "repos: {}", "services: {}",
                "pipeline:", "  tracker: { team: GKA }", "",
            ].join("\n"));
            const sessions = async (): Promise<SessionsResponse> =>
                // SAFETY: `GET /sessions` answers a `SessionsResponse`.
                (await (await fetch(`${base}/sessions`)).json()) as SessionsResponse;
            const projects = async (): Promise<ProjectsResponse> =>
                // SAFETY: `GET /projects` answers a `ProjectsResponse`.
                (await (await fetch(`${base}/projects`)).json()) as ProjectsResponse;
            expect(await rows_of(base)).toEqual([
                { id: "tracker", name: "Tracker", enabled: false, state: "off", detail: "" },
            ]);
            expect((await sessions()).sessions[0]?.plugins).toBeUndefined();
            expect((await projects()).projects.every((row) => row.plugins === undefined))
                .toBe(true);
            const refused = await send(`${base}/sessions/${dir}/tracker/count`, "POST", {});
            expect(refused.status).toBe(409);
            expect(await refused.json()).toEqual({
                error: "Tracker is off. Turn it on in Settings \u203a Integrations.",
            });
            expect(calls).toEqual([]);
            // On: the same daemon answers with the block the file kept.
            set_switch("tracker", true);
            expect((await rows_of(base))[0]).toMatchObject({ enabled: true, detail: "fine" });
            expect((await sessions()).sessions[0]?.plugins).toEqual({ tracker: { count: 4 } });
        });

    it("runs a plugin that states no hook at all", async () => {
        const bare: DaemonPlugin = { id: "bare", label: "Bare", env: [], start: () => ({}) };
        const base = await serve(loaded([bare]));
        expect(await rows_of(base)).toEqual([
            { id: "bare", name: "Bare", enabled: true, state: "on", detail: "" },
        ]);
        const dir = create_session(home, { title: "Bare" }).dir;
        expect((await fetch(`${base}/sessions/${dir}`)).status).toBe(200);
        // It has no key of its own: a request that names one is refused.
        const typo = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { bare: { enable: true } },
        });
        expect(await typo.json())
            .toEqual({ error: 'unknown key "integrations.bare.enable" (known: enabled)' });
    });
});

describe("a poll round", () => {
    const options = {
        gh: () => Promise.reject(new Error("no gh in this test")),
        notify: async () => undefined,
        cwd: "/",
    };

    it("calls each enabled plugin once with the round's sessions, and none that is off",
        async () => {
            const on = tracker("tracker");
            const off = tracker("muted");
            const dir = create_session(home, { title: "Polled" }).dir;
            set_switch("muted", false);
            const plugins = host_of(loaded([on.plugin, off.plugin]));
            await poll_once(home, { ...options, plugins });
            expect(on.rounds).toEqual([[dir]]);
            expect(off.rounds).toEqual([]);
        });

    it("hands a plugin the round's own `gh`, and goes on when that call fails", async () => {
        const asked: string[][] = [];
        const answers: string[] = [];
        const reader = tracker("reader", {
            after_pr_sync: async (round) => {
                answers.push(await round.gh(["api", "user"]));
                await round.gh(["api", "rate_limit"]);
            },
        });
        const fine = tracker("tracker");
        create_session(home, { title: "Polled" });
        const plugins = host_of(loaded([reader.plugin, fine.plugin]));
        const gh = (args: string[]): Promise<string> => {
            asked.push(args);
            return args[1] === "user"
                ? Promise.resolve("owner-1\n")
                : Promise.reject(new Error("API rate limit exceeded"));
        };
        const report = await poll_once(home, { ...options, gh, plugins });
        expect(answers).toEqual(["owner-1\n"]);
        expect(asked).toEqual([["api", "user"], ["api", "rate_limit"]]);
        // The failed call is the plugin's to handle; unhandled, it costs that plugin its
        // round and nothing else.
        expect(report.errors).toEqual([]);
        expect(logged).toContain("plugin reader: API rate limit exceeded");
        expect(fine.rounds).toHaveLength(1);
    });

    it("goes on past a plugin that throws, and says so in one line", async () => {
        const broken = tracker("broken", {
            after_pr_sync: () => Promise.reject(new Error("the service is down")),
        });
        const fine = tracker("tracker");
        create_session(home, { title: "Polled" });
        const plugins = host_of(loaded([broken.plugin, fine.plugin]));
        const report = await poll_once(home, { ...options, plugins });
        expect(report.errors).toEqual([]);
        expect(fine.rounds).toHaveLength(1);
        expect(logged).toContain("plugin broken: the service is down");
    });

    it("leaves a plugin that passes its budget, and skips it while it has not ended",
        async () => {
            let finish = (): void => undefined;
            let calls = 0;
            const slow = tracker("slow", {
                after_pr_sync: () => {
                    calls += 1;
                    return new Promise<void>((resolve) => {
                        finish = resolve;
                    });
                },
            });
            const fine = tracker("tracker");
            const plugins = host_of(loaded([slow.plugin, fine.plugin]), 20);
            await plugins.after_pr_sync(ROUND);
            expect(logged.join("\n")).toContain("plugin slow: its round passed");
            expect(fine.rounds).toEqual([["s1"]]);
            await plugins.after_pr_sync(ROUND);
            expect(calls).toBe(1);
            expect(logged)
                .toContain("plugin slow: its last round has not ended; skipped this round");
            finish();
            await new Promise((resolve) => setTimeout(resolve, 5));
            await plugins.after_pr_sync(ROUND);
            expect(calls).toBe(2);
            finish();
        });
});

// Each test boots a daemon. The 5 s default is the suite's scheduling delay on a loaded
// machine, not the work; 20 s is the same bound as the other daemon integration files.
describe("a daemon with plugins", { timeout: 20_000 }, () => {
    it("mounts a plugin's route, answers the session's view with the plugin's slice",
        async () => {
            const base = await serve(loaded([tracker().plugin]));
            const dir = create_session(home, { title: "Counted" }).dir;
            const counted = await send(`${base}/sessions/${dir}/tracker/count`, "POST", { n: 3 });
            expect(counted.status).toBe(200);
            const body = (await counted.json()) as SessionResponse;
            expect(body.session.plugins).toEqual({ tracker: { count: 1, sent: { n: 3 } } });
            const file = join(home.sessions, dir, "session.yaml");
            expect((parse(readFileSync(file, "utf8")) as PluginBlock)["tracker"])
                .toEqual({ count: 1, sent: { n: 3 } });
            const missing = await send(`${base}/sessions/no-such/tracker/count`, "POST");
            expect(missing.status).toBe(404);
            expect(await missing.json()).toEqual({ error: "no session no-such" });
            // Off: the block stays in the file and the view carries no slice.
            set_switch("tracker", false);
            const listed = (await (await fetch(`${base}/sessions`)).json()) as SessionsResponse;
            expect(listed.sessions[0]?.plugins).toBeUndefined();
            expect((parse(readFileSync(file, "utf8")) as PluginBlock)["tracker"]).toBeDefined();
        });

    it("lists a row per plugin, and a plugin that cannot start as failed", async () => {
        const stray = tracker("stray");
        const outside: DaemonPlugin = {
            ...stray.plugin,
            start: (ctx) => ({
                ...stray.plugin.start(ctx),
                routes: [{
                    method: "POST", path: "/sessions/:dir/land",
                    handle: () => Promise.resolve({ status: 200, session: "x" }),
                }],
            }),
        };
        const taken: DaemonPlugin = { ...tracker().plugin, id: "title" };
        const base = await serve(loaded([tracker().plugin, outside, taken]));
        expect(await rows_of(base)).toEqual([
            { id: "tracker", name: "Tracker", enabled: true, state: "on", detail: "fine" },
            {
                id: "stray", name: "stray", enabled: false, state: "failed",
                detail: "did not load: its route /sessions/:dir/land is not under " +
                    "/sessions/:dir/stray/",
            },
            {
                id: "title", name: "title", enabled: false, state: "failed",
                detail: 'did not load: "title" cannot be a plugin id',
            },
        ]);
        expect(logged.filter((line) => line.startsWith("plugin stray: did not load")))
            .toHaveLength(1);
        // The route the failed plugin wanted is still the base's own.
        const dir = create_session(home, { title: "Still lands" }).dir;
        expect((await send(`${base}/sessions/${dir}/land`, "POST", {})).status).toBe(202);
    });

    it("answers 500 in a sentence when a route throws, and serves the next request",
        async () => {
            const broken = tracker("tracker", {
                routes: [{
                    method: "POST", path: "/sessions/:dir/tracker/count",
                    handle: () => Promise.reject(new Error("no answer")),
                }],
            });
            const base = await serve(loaded([broken.plugin]));
            const failed = await send(`${base}/sessions/x/tracker/count`, "POST");
            expect(failed.status).toBe(500);
            expect(await failed.json()).toEqual({ error: "The tracker plugin failed: no answer" });
            expect((await fetch(`${base}/health`)).status).toBe(200);
        });

    it("checks the switch, and a plugin's own keys with the plugin", async () => {
        const base = await serve(loaded([tracker().plugin]));
        const bad = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { tracker: 3 },
        });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toEqual({ error: "`integrations.tracker` must be a mapping" });
        const stranger = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { godot: {} },
        });
        expect(((await stranger.json()) as { error: string }).error)
            .toBe('unknown key "integrations.godot" (known: tracker)');
        const yes = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { tracker: { enabled: "yes" } },
        });
        expect(await yes.json())
            .toEqual({ error: "`integrations.tracker.enabled` must be a boolean when given" });
        const team = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { tracker: { team: 3 } },
        });
        expect(await team.json())
            .toEqual({ error: "`integrations.tracker.team` must be a string" });
        const off = {
            theme: "system", integrations: { tracker: { team: "GKA", enabled: false } },
        };
        expect((await send(`${base}/settings`, "PUT", off)).status).toBe(200);
        // SAFETY: `GET /settings` answers a `SettingsResponse`.
        const read = (await (await fetch(`${base}/settings`)).json()) as SettingsResponse;
        expect(read.settings).toEqual(off);
    });

    it("puts what a plugin says of a project's block on the project's row", async () => {
        const base = await serve(loaded([tracker().plugin]));
        const dir = join(home.root, "projects", "acme");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "spinner.yaml"), [
            "name: acme", "base: main", "repos: {}", "services: {}",
            "pipeline:", "  tracker: { team: GKA }", "",
        ].join("\n"));
        const listed = (await (await fetch(`${base}/projects`)).json()) as ProjectsResponse;
        const acme = listed.projects.find((project) => project.name === "acme");
        expect(acme?.plugins).toEqual({ tracker: { team: "GKA" } });
        expect(listed.projects.filter((project) => project !== acme)
            .every((project) => project.plugins === undefined)).toBe(true);
    });
});

// The rename of a project. Method: a daemon on a temp home with the fake pi and one plugin
// of the test's own; projects, sessions, an archived session, accounts, settings and a
// waiting approval as real files; then the two routes. Each blocker is made for real: an
// agent in a turn, in a compaction and with a held message, a running job, a stack that is
// up, a plugin that says no. The undo is shown by the hashes of every file before and after
// a rename whose middle step fails.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    readlinkSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    ApprovalsResponse,
    DaemonPlugin,
    PluginContext,
    ProjectDetailResponse,
    ProjectRenameBlockersResponse,
    ProjectRenameRefusal,
    Session,
    SessionResponse,
    SessionSummary,
    SettingsResponse,
    SpinnerEvent,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "./home.js";
import { start_daemon, type Daemon } from "./server.js";
import { create_session, read_session_at, write_session } from "./store/session-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "test", "fixtures", "fake-pi.ts");

let root: string;
let home: SpinnerHome;
let repo: string;
let daemon: Daemon;
let base: string;
let events: SpinnerEvent[];
/** What the test's plugin does: a test sets these before it calls a route. */
let keeper: { ctx: PluginContext | null; blocker: string | null; fails: boolean };

/**
 * A plugin that keeps a note per project in its store, as a plugin with state by the
 * project's name does. It blocks and fails when the test says so.
 */
const KEEPER: DaemonPlugin = {
    id: "keeper",
    label: "Keeper",
    env: [],
    start: (ctx) => {
        keeper.ctx = ctx;
        return {
            rename_blocker: () => keeper.blocker,
            project_renamed: ({ from, to }) => {
                if (keeper.fails) {
                    throw new Error("its disk is full");
                }
                const notes = { ...ctx.store.read() };
                const note = notes[from];
                if (note !== undefined) {
                    delete notes[from];
                    ctx.store.write({ ...notes, [to]: note });
                }
            },
            project_routes: [{
                method: "POST",
                path: "/projects/:name/keeper/hold",
                handle: ({ project }) => {
                    const title = "Hold the door";
                    ctx.jobs.start({ project: project.name, title }, () => held.promise);
                    return Promise.resolve({ status: 200, body: {} });
                },
            }],
            approval_answered: () => undefined,
        };
    },
};

/** A job's work that ends when the test says: a job that runs for as long as a test looks. */
let held: { promise: Promise<void>; release: () => void };

function spec_for(name: string, extra: readonly string[] = []): string {
    return [
        "# The shop's stack.",
        `name: ${name}   # the project`,
        "base: main",
        "repos:",
        `  shop: { path: ${repo}, base: main }`,
        "services:",
        "  web:",
        "    repo: shop",
        "    runtime: host",
        "    command: python3 -m http.server ${PORT}",
        "    host: web",
        ...extra,
        "",
    ].join("\n");
}

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-rename-"));
    home = resolve_home({
        SPINNER_HOME: join(root, "home"),
        SPINNER_PROXY_DIR: join(root, "proxy"),
        SPINNER_SESSION_IDS: "home",
    });
    mkdirSync(home.root);
    repo = join(root, "shop");
    mkdirSync(repo);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: repo });
    keeper = { ctx: null, blocker: null, fails: false };
    let release = (): void => undefined;
    const promise = new Promise<void>((done) => {
        release = done;
    });
    held = { promise, release };
    events = [];
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        sync_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        usage_interval_ms: 60_000,
        pi: FAKE_PI,
        extension: null,
        cwd: root,
        plugins: { plugins: [{ plugin: KEEPER, default_enabled: true }], failures: [] },
        plugin_env: {},
        on_bus: (bus) => bus.subscribe((event) => events.push(event)),
    });
    base = `http://127.0.0.1:${daemon.port}`;
});

afterEach(async () => {
    held.release();
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

function send(method: string, path: string, body?: object): Promise<Response> {
    return fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
    for (let poll = 0; poll < 500; poll += 1) {
        if (await check()) {
            return;
        }
        await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error("condition not met in time");
}

async function make_project(name: string, extra: readonly string[] = []): Promise<string> {
    const made = await send("POST", "/projects", { spec: spec_for(name, extra) });
    expect(made.status).toBe(201);
    return join(home.root, "projects", name, "spinner.yaml");
}

/** A live session of `project` with a short name, a spec copy and its recorded address. */
function session_of(
    project: string,
    title: string,
    change: (session: Session) => void = () => undefined,
): SessionSummary {
    const summary = create_session(home, { title });
    const { session } = summary;
    session.project = project;
    session.short_name = session.slug;
    session.stack = {
        state: "down",
        hosts: { web: `web.${session.slug}.${project}.localhost` },
    };
    change(session);
    write_session(summary);
    mkdirSync(join(summary.path, "stack"), { recursive: true });
    writeFileSync(join(summary.path, "stack", "spinner.yaml"), spec_for(project));
    return summary;
}

function archive(summary: SessionSummary): SessionSummary {
    mkdirSync(home.archive, { recursive: true });
    const path = join(home.archive, summary.dir);
    renameSync(summary.path, path);
    return { ...summary, path };
}

function session_file(summary: SessionSummary): Session {
    const read = read_session_at(summary.dir, summary.path);
    if (!read.ok) {
        throw new Error(read.error);
    }
    return read.summary.session;
}

async function blockers(name: string): Promise<string[]> {
    const response = await send("GET", `/projects/${name}/rename`);
    expect(response.status).toBe(200);
    // SAFETY: the route answers a `ProjectRenameBlockersResponse`.
    return ((await response.json()) as ProjectRenameBlockersResponse).blockers;
}

async function refused(name: string, to: string): Promise<[number, string]> {
    const response = await send("POST", `/projects/${name}/rename`, { to });
    // SAFETY: a refusal of the route is an error body.
    return [response.status, ((await response.json()) as ProjectRenameRefusal).error];
}

async function rename(name: string, to: string): Promise<ProjectDetailResponse> {
    const response = await send("POST", `/projects/${name}/rename`, { to });
    const text = await response.text();
    expect(text, text).toContain(`"name":"${to}"`);
    expect(response.status).toBe(200);
    // SAFETY: the route answers the renamed project's page.
    return JSON.parse(text) as ProjectDetailResponse;
}

/** An agent `lead` of the session, started and at rest. */
async function start_lead(summary: SessionSummary): Promise<string> {
    mkdirSync(join(summary.path, "agents", "lead"), { recursive: true });
    writeFileSync(join(summary.path, "agents", "lead", "BRIEF.md"), "# lead\n");
    const added = await send("POST", `/sessions/${summary.dir}/agents`, {
        name: "lead", message: "hello",
    });
    expect(added.status).toBe(201);
    await until(() => events.some((event) =>
        event.type === "agent.settled" && event.session === summary.dir));
    return `/sessions/${summary.dir}/agents/lead`;
}

/** Every file below `dir` with the hash of its bytes, and every link with its target. */
function tree(dir: string, found: Record<string, string> = {}): Record<string, string> {
    for (const entry of readdirSync(dir).sort()) {
        const path = join(dir, entry);
        const stats = lstatSync(path);
        if (stats.isSymbolicLink()) {
            found[path] = `link to ${readlinkSync(path)}`;
        } else if (stats.isDirectory()) {
            found[path] = "directory";
            tree(path, found);
        } else {
            found[path] = createHash("sha256").update(readFileSync(path)).digest("hex");
        }
    }
    return found;
}

describe("GET /projects/:name/rename", () => {
    it("answers no blocker for a project at rest, and 404 for an unknown one", async () => {
        await make_project("webshop");
        session_of("webshop", "Checkout flow");
        expect(await blockers("webshop")).toEqual([]);
        expect((await send("GET", "/projects/nope/rename")).status).toBe(404);
    });

    it("blocks while an agent works, and not once its turn ended", async () => {
        await make_project("webshop");
        const route = await start_lead(session_of("webshop", "Checkout flow"));
        expect(await blockers("webshop")).toEqual([]);
        await send("POST", `${route}/prompt`, { text: "hold-bash sleep 30", source: "operator" });
        await until(async () => (await blockers("webshop")).length > 0);
        const working = 'The agent lead of "Checkout flow" is working; wait for its turn to ' +
            "end, or stop it.";
        expect(await blockers("webshop")).toEqual([working]);
        const [status, error] = await refused("webshop", "storefront");
        expect([status, error]).toEqual([409, working]);
        expect(existsSync(join(home.root, "projects", "webshop"))).toBe(true);

        await send("POST", `${route}/abort`);
        await until(async () => (await blockers("webshop")).length === 0);
        await rename("webshop", "storefront");
    });

    it("blocks while an agent compacts, and while it holds a message for after", async () => {
        await make_project("webshop");
        const route = await start_lead(session_of("webshop", "Checkout flow"));
        const compacted = send("POST", `${route}/compact`);
        await until(async () => (await blockers("webshop")).length > 0);
        expect(await blockers("webshop")).toEqual([
            'The agent lead of "Checkout flow" is compacting its context; wait for its turn ' +
                "to end, or stop it.",
        ]);
        const sent = await send("POST", `${route}/prompt`, { text: "next", source: "operator" });
        expect(await sent.json()).toMatchObject({ disposition: "held" });
        expect(await blockers("webshop")).toEqual([
            'The agent lead of "Checkout flow" holds a message that waits for its compaction ' +
                "to end; wait for its turn to end, or stop it.",
        ]);
        expect((await refused("webshop", "storefront"))[0]).toBe(409);
        await compacted;
        // The held message starts a turn; the rename waits for that one too.
        await until(async () => (await blockers("webshop")).length === 0);
    });

    it("does not block for an agent that waits on a wake", async () => {
        await make_project("webshop");
        const route = await start_lead(session_of("webshop", "Checkout flow"));
        const wake = await send("POST", `${route}/wake`, {
            command: "when", when: "at", in_minutes: 30, note: "look again",
        });
        expect(wake.status).toBe(200);
        const answer = await send("GET", `/sessions/${route.split("/")[2] ?? ""}`);
        // SAFETY: the route answers a `SessionResponse`.
        const view = ((await answer.json()) as SessionResponse).session;
        expect(view.activity?.["lead"]).toMatchObject({ kind: "waiting", wake_note: "look again" });
        expect(await blockers("webshop")).toEqual([]);
    });

    it("blocks while a job runs for a session of the project, or makes a session", async () => {
        await make_project("webshop");
        const summary = session_of("webshop", "Checkout flow");
        const other = create_session(home, { title: "Elsewhere" });
        daemon.jobs.start("down", summary.dir, () => held.promise);
        daemon.jobs.start("down", other.dir, () => held.promise);
        const down = `The job down (j-1) runs for "Checkout flow"; wait for it to end.`;
        expect(await blockers("webshop")).toEqual([down]);
        // A session that is being made records its project last.
        daemon.jobs.start("new", null, () => held.promise);
        expect(await blockers("webshop")).toEqual([
            down,
            "The job new (j-3) makes a session or a project, and it may be for webshop; " +
                "wait for it to end.",
        ]);
        expect((await refused("webshop", "storefront"))[0]).toBe(409);
        held.release();
        await until(async () => (await blockers("webshop")).length === 0);
    });

    it("blocks while a plugin's job runs for the project", async () => {
        await make_project("webshop");
        expect((await send("POST", "/projects/webshop/keeper/hold")).status).toBe(200);
        expect(await blockers("webshop")).toEqual([
            'The job "Hold the door" (j-1) runs for webshop; wait for it to end.',
        ]);
    });

    it("blocks while a stack of the project is up or spinning up", async () => {
        await make_project("webshop");
        session_of("webshop", "Checkout flow", (session) => {
            session.stack = { state: "up" };
        });
        session_of("webshop", "Cart badge", (session) => {
            session.stack = { state: "starting" };
        });
        session_of("webshop", "Search box");
        const carry = ", and its addresses, its proxy routes and its services carry the " +
            "project's name; spin it down first.";
        expect(await blockers("webshop")).toEqual([
            `The stack of "Checkout flow" is up${carry}`,
            `The stack of "Cart badge" is spinning up${carry}`,
        ]);
        const refusal = await send("POST", "/projects/webshop/rename", { to: "storefront" });
        expect(refusal.status).toBe(409);
        // SAFETY: a blocked rename answers a `ProjectRenameRefusal`.
        expect(((await refusal.json()) as ProjectRenameRefusal).blockers).toHaveLength(2);
    });

    it("blocks while a plugin says no, and while a plugin that keeps the name is off", async () => {
        await make_project("webshop");
        keeper.blocker = "Keeper is counting webshop; wait for the count.";
        expect(await blockers("webshop")).toEqual([keeper.blocker]);
        keeper.blocker = null;

        keeper.ctx?.store.write({ webshop: "a note" });
        const off = { theme: "system", integrations: { keeper: { enabled: false } } };
        expect((await send("PUT", "/settings", off)).status).toBe(200);
        expect(await blockers("webshop")).toEqual([
            "The Keeper plugin is switched off and its store names webshop. Switch it on in " +
                "Settings, Integrations, so that what it keeps for the project follows the " +
                "rename.",
        ]);
        expect((await refused("webshop", "storefront"))[0]).toBe(409);
        const on = { theme: "system", integrations: { keeper: { enabled: true } } };
        expect((await send("PUT", "/settings", on)).status).toBe(200);
        await rename("webshop", "storefront");
        expect(keeper.ctx?.store.read()).toEqual({ storefront: "a note" });
    });
});

describe("POST /projects/:name/rename refuses", () => {
    it("a name that cannot be one, a name that is taken, and its own name", async () => {
        await make_project("webshop");
        await make_project("atlas");
        expect((await send("POST", "/projects/webshop/rename", {})).status).toBe(400);
        expect(await refused("webshop", "Store Front")).toEqual([
            400,
            '"Store Front" cannot be a project\'s name. A project\'s name is lower-case ' +
                "letters, digits and dashes.",
        ]);
        expect((await refused("webshop", "-store"))[0]).toBe(400);
        expect((await refused("webshop", "s12"))[0]).toBe(400);
        expect((await refused("webshop", "a".repeat(64)))[0]).toBe(400);
        expect(await refused("webshop", "webshop"))
            .toEqual([409, 'the project is named "webshop" already']);
        const [status, taken] = await refused("webshop", "atlas");
        expect(status).toBe(409);
        expect(taken).toContain('a project "atlas" exists at');
        expect((await refused("nope", "storefront"))[0]).toBe(404);
    });

    it("the name of a project of examples/, and a rename of one", async () => {
        await make_project("webshop");
        const [status, taken] = await refused("webshop", "sample");
        expect(status).toBe(409);
        expect(taken).toContain(join("examples", "sample-stack", "spinner.yaml"));
        const [tracked, why] = await refused("sample", "storefront");
        expect(tracked).toBe(409);
        expect(why).toContain("is tracked by the repository");
    });

    it("a database block that a line cannot be added to, with the line to add", async () => {
        const path = await make_project("webshop", ["database: { mode: template }"]);
        const before = readFileSync(path, "utf8");
        const [status, why] = await refused("webshop", "storefront");
        expect(status).toBe(409);
        expect(why).toContain("Add `template: webshop_seed` to the block, then rename.");
        expect(readFileSync(path, "utf8")).toBe(before);
    });

    it("a repo inside the folder that would move", async () => {
        const dir = join(home.root, "projects", "webshop");
        mkdirSync(join(dir, "inner"), { recursive: true });
        execFileSync("git", ["init", "--quiet"], { cwd: join(dir, "inner") });
        writeFileSync(
            join(dir, "spinner.yaml"),
            "name: webshop\nbase: main\nrepos:\n  inner: { path: ./inner }\nservices: {}\n",
        );
        const [status, why] = await refused("webshop", "storefront");
        expect(status).toBe(409);
        expect(why).toContain("repos.inner.path");
        expect(why).toContain("A rename does not move a repo");
    });

    it("while a live session records a path through the folder", async () => {
        const kept = join(root, "kept");
        mkdirSync(kept);
        writeFileSync(join(kept, "spinner.yaml"), spec_for("webshop"));
        expect((await send("POST", "/projects/link", { path: kept })).status).toBe(201);
        // A spec's relative path is resolved through the link, and the session keeps it.
        const through = join(home.root, "projects", "webshop", "code");
        session_of("webshop", "Checkout flow", (session) => {
            session.repos = { shop: { path: through, changed: false, pr: null } };
        });
        const [status, why] = await refused("webshop", "storefront");
        expect(status).toBe(409);
        expect(why).toContain(`The session "Checkout flow" records ${through}`);
        expect(why).toContain("Close the session first, then rename.");
    });
});

describe("POST /projects/:name/rename", () => {
    it("changes the name line alone, moves the folder, and every session follows", async () => {
        const path = await make_project("webshop");
        const live = session_of("webshop", "Checkout flow");
        const second = session_of("webshop", "Cart badge");
        const archived = archive(session_of("webshop", "Old search"));
        const other = session_of("atlas", "Elsewhere");
        // A file of an older build: a key the base no longer writes, and a plugin's block.
        const old_file = join(second.path, "session.yaml");
        const old = { ...parse(readFileSync(old_file, "utf8")), kind: "plan", keeper: { n: 1 } };
        writeFileSync(old_file, stringify(old));

        const page = await rename("webshop", "storefront");
        const moved = join(home.root, "projects", "storefront", "spinner.yaml");
        expect(page.project).toMatchObject({ name: "storefront", path: moved, source: "home" });
        expect(page.sessions.map((session) => session.dir).sort())
            .toEqual([live.dir, second.dir].sort());
        expect(existsSync(dirname(path))).toBe(false);
        expect(readFileSync(moved, "utf8")).toBe(spec_for("storefront"));

        expect(session_file(live)).toMatchObject({
            project: "storefront",
            stack: { state: "down", hosts: { web: "web.checkout-flow.storefront.localhost" } },
        });
        expect(session_file(archived).project).toBe("storefront");
        expect(session_file(other).project).toBe("atlas");
        expect(session_file(second).project).toBe("storefront");
        expect(parse(readFileSync(old_file, "utf8"))).toMatchObject({ keeper: { n: 1 } });
        // The session's own copy of the spec is the project as the session took it.
        expect(readFileSync(join(live.path, "stack", "spinner.yaml"), "utf8"))
            .toBe(spec_for("webshop"));

        expect((await send("GET", "/projects/webshop")).status).toBe(404);
        const told = events.find((event) => event.type === "project.renamed");
        expect(told).toMatchObject({
            from: "webshop", to: "storefront", from_path: path, to_path: moved,
        });
        await until(() => events.some((event) => event.type === "session.updated" &&
            event.session === live.dir && event.data.summary.session.project === "storefront"));
    });

    it("renames a link as a link and writes the file through it", async () => {
        const kept = join(root, "kept");
        mkdirSync(kept);
        writeFileSync(join(kept, "spinner.yaml"), spec_for("webshop"));
        writeFileSync(join(kept, "notes.txt"), "the operator's own\n");
        const linked = await send("POST", "/projects/link", { path: kept });
        expect(linked.status).toBe(201);

        const page = await rename("webshop", "storefront");
        expect(page.linked).toBe(true);
        const link = join(home.root, "projects", "storefront");
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readlinkSync(link)).toBe(kept);
        expect(existsSync(join(home.root, "projects", "webshop"))).toBe(false);
        expect(readFileSync(join(kept, "spinner.yaml"), "utf8")).toBe(spec_for("storefront"));
        expect(readFileSync(join(kept, "notes.txt"), "utf8")).toBe("the operator's own\n");
    });

    it("writes the database template's default down, so the stack finds its template", async () => {
        const database = [
            "database:",
            "  # one database per session",
            "  mode: template",
        ];
        await make_project("webshop", database);
        const page = await rename("webshop", "storefront");
        expect(page.summary.database).toMatchObject({ template: "webshop_seed" });
        expect(page.spec).toBe(spec_for("storefront", [
            "database:",
            "  # one database per session",
            "  template: webshop_seed",
            "  mode: template",
        ]));

        // A template that is written stays as it is.
        await make_project("atlas", [...database, "  template: shared_seed"]);
        const kept = await rename("atlas", "arena");
        expect(kept.spec).toBe(spec_for("arena", [...database, "  template: shared_seed"]));
    });

    it("moves the accounts, the default project, the plugin's state and a waiting approval",
        async () => {
            const path = await make_project("webshop", [
                "accounts:",
                "  admin: { label: Admin, fields: [email, password] }",
            ]);
            const values = { values: { email: "op@example.com", password: "long-enough-1" } };
            const entered = await send("PUT", "/projects/webshop/accounts/admin", values);
            expect(entered.status).toBe(200);
            const accounts = readFileSync(join(home.root, "accounts", "webshop.json"), "utf8");
            const settings = { theme: "system", default_project: path };
            expect((await send("PUT", "/settings", settings)).status).toBe(200);
            const ctx = keeper.ctx;
            if (ctx === null) {
                throw new Error("the plugin did not start");
            }
            ctx.store.write({ webshop: "a note", atlas: "another" });
            const request = {
                key: "k", title: "Count the shop", summary: "", items: [], commands: [],
                act: "Count", expires_in_s: 600,
            };
            const waiting = ctx.approvals.ask({ ...request, project: "webshop" });
            const answered = ctx.approvals.ask({ ...request, project: "webshop" });
            await send("POST", `/approvals/${answered.id}/refuse`, {});

            await rename("webshop", "storefront");
            const moved = join(home.root, "projects", "storefront", "spinner.yaml");
            expect(existsSync(join(home.root, "accounts", "webshop.json"))).toBe(false);
            expect(readFileSync(join(home.root, "accounts", "storefront.json"), "utf8"))
                .toBe(accounts);
            // SAFETY: the route answers a `SettingsResponse`.
            const read = (await (await send("GET", "/settings")).json()) as SettingsResponse;
            expect(read.settings.default_project).toBe(moved);
            expect(events.some((event) => event.type === "settings" &&
                event.settings.default_project === moved)).toBe(true);
            expect(ctx.store.read()).toEqual({ atlas: "another", storefront: "a note" });
            // SAFETY: the route answers an `ApprovalsResponse`.
            const listed = (await (await send("GET", "/approvals")).json()) as ApprovalsResponse;
            const projects = Object.fromEntries(
                listed.approvals.map((approval) => [approval.id, approval.project]),
            );
            // The one that waits is read by its project; the answered one is a record.
            expect(projects).toEqual({ [waiting.id]: "storefront", [answered.id]: "webshop" });
        });

    it("follows a default project that the settings name by its name", async () => {
        await make_project("webshop");
        const settings = { theme: "system", default_project: "webshop" };
        expect((await send("PUT", "/settings", settings)).status).toBe(200);
        await rename("webshop", "storefront");
        // SAFETY: the route answers a `SettingsResponse`.
        const read = (await (await send("GET", "/settings")).json()) as SettingsResponse;
        expect(read.settings.default_project).toBe("storefront");
    });

    it("leaves every file as it was when a middle step fails", async () => {
        const path = await make_project("webshop", ["database:", "  mode: template"]);
        session_of("webshop", "Checkout flow");
        const archived = archive(session_of("webshop", "Old search"));
        const settings = { theme: "system", default_project: path };
        expect((await send("PUT", "/settings", settings)).status).toBe(200);
        keeper.ctx?.store.write({ webshop: "a note" });
        // The file of the archived session is written after the project's file, the
        // folder and the live session: it cannot be written, so the step fails there.
        const stuck = join(archived.path, "session.yaml");
        chmodSync(stuck, 0o444);
        const before = tree(home.root);

        const [status, why] = await refused("webshop", "storefront");
        expect(status).toBe(500);
        expect(why).toContain(`session.yaml of ${archived.dir} failed`);
        expect(why).toContain("Every change was undone.");
        expect(tree(home.root)).toEqual(before);
        expect(events.some((event) => event.type === "project.renamed")).toBe(false);

        chmodSync(stuck, 0o644);
        await rename("webshop", "storefront");
    });

    it("is undone when a plugin cannot move its state, and the refusal names it", async () => {
        const path = await make_project("webshop", [
            "accounts:",
            "  admin: { label: Admin, fields: [email, password] }",
        ]);
        const live = session_of("webshop", "Checkout flow");
        const brief = join(live.path, "agents", "worker", "BRIEF.md");
        mkdirSync(dirname(brief), { recursive: true });
        writeFileSync(brief, "- web: http://web.checkout-flow.webshop.localhost\n");
        archive(session_of("webshop", "Old search"));
        const values = { values: { email: "op@example.com", password: "long-enough-1" } };
        expect((await send("PUT", "/projects/webshop/accounts/admin", values)).status).toBe(200);
        const settings = { theme: "system", default_project: path };
        expect((await send("PUT", "/settings", settings)).status).toBe(200);
        keeper.ctx?.store.write({ webshop: "a note" });
        keeper.fails = true;
        const before = tree(home.root);

        const [status, why] = await refused("webshop", "storefront");
        expect(status).toBe(500);
        expect(why).toContain("the Keeper plugin could not move what it keeps for webshop");
        expect(why).toContain("its disk is full");
        expect(tree(home.root)).toEqual(before);
        expect(session_file(live).project).toBe("webshop");
    });

    it("gives the agents the new name: AGENTS.md, the view, and the next turn", async () => {
        await make_project("webshop");
        const summary = session_of("webshop", "Checkout flow");
        const route = await start_lead(summary);
        const agents_file = join(summary.path, "AGENTS.md");
        expect(readFileSync(agents_file, "utf8"))
            .toContain("- web: http://web.checkout-flow.webshop.localhost");
        // A brief lists the addresses of the moment it was written, and is in the prompt.
        const brief = join(summary.path, "agents", "worker", "BRIEF.md");
        mkdirSync(dirname(brief), { recursive: true });
        writeFileSync(brief, "# worker\n\n- web: http://web.checkout-flow.webshop.localhost\n");

        await rename("webshop", "storefront");
        const text = readFileSync(agents_file, "utf8");
        expect(text).toContain("- web: http://web.checkout-flow.storefront.localhost");
        expect(text).not.toContain("webshop");
        expect(readFileSync(brief, "utf8"))
            .toBe("# worker\n\n- web: http://web.checkout-flow.storefront.localhost\n");
        expect(readFileSync(join(summary.path, "agents", "lead", "BRIEF.md"), "utf8"))
            .toBe("# lead\n");
        // The extension builds the prompt's Hosts lines from this view at each turn.
        const answer = await send("GET", `/sessions/${summary.dir}`);
        // SAFETY: the route answers a `SessionResponse`.
        const view = ((await answer.json()) as SessionResponse).session;
        expect(view.stack.services.map((service) => service.url))
            .toEqual(["http://web.checkout-flow.storefront.localhost"]);

        events.length = 0;
        const sent = await send("POST", `${route}/prompt`, { text: "go on", source: "operator" });
        expect(sent.status).toBe(200);
        await until(() => events.some((event) => event.type === "agent.settled"));
        expect(session_file(summary).project).toBe("storefront");
    });

    it("gives a session made after it the new name in its address", async () => {
        await make_project("webshop");
        await rename("webshop", "storefront");
        const summary = session_of("storefront", "Cart badge");
        const named = await send("PUT", `/sessions/${summary.dir}/short-name`, {
            short_name: "badge",
        });
        expect(named.status).toBe(200);
        expect(session_file(summary).stack.hosts)
            .toEqual({ web: "web.badge.storefront.localhost" });
    });

    it(
        "moves a project's private library folder, undoes it on failure, and refuses a clash",
        async () => {
        await make_project("webshop", ["library: private"]);
        const old_lib = join(home.root, "library", "webshop");
        const new_lib = join(home.root, "library", "storefront");
        mkdirSync(old_lib, { recursive: true });
        writeFileSync(join(old_lib, "notes.md"), "# Private notes\n");

        // A failing later step undoes the move and puts the private folder back.
        keeper.ctx?.store.write({ webshop: "a note" });
        keeper.fails = true;
        const [status] = await refused("webshop", "storefront");
        expect(status).toBe(500);
        expect(existsSync(join(old_lib, "notes.md"))).toBe(true);
        expect(existsSync(new_lib)).toBe(false);
        keeper.fails = false;

        // A pre-existing private library under the target name refuses the rename.
        mkdirSync(new_lib, { recursive: true });
        const [clash, why] = await refused("webshop", "storefront");
        expect(clash).toBe(409);
        expect(why).toContain("private library");
        rmSync(new_lib, { recursive: true, force: true });

        await rename("webshop", "storefront");
        expect(existsSync(old_lib)).toBe(false);
        expect(readFileSync(join(new_lib, "notes.md"), "utf8")).toBe("# Private notes\n");
    });
});

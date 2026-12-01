// Goal: the base carries every key it does not own (docs/PLUGINS.md, "The data rule"). A
// `session.yaml`, a `settings.yaml` and a project's `spinner.yaml` that hold a block of a
// plugin this build does not have still load, the base reads nothing of the block, and every
// write the base makes leaves the block as it was. Method: files in the shape a plugin
// writes (tickets by pull request, parents, linked, skipped) under the key `tracker`, on a
// temporary home; each write path of the store, and the daemon's own routes; then the file
// is parsed and the block compared.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginBlock, SessionResponse, SettingsResponse } from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "./home.js";
import { start_daemon, type Daemon } from "./server.js";
import { read_settings, write_settings, type SettingsPlugin } from "./settings.js";
import { attach_project } from "./stack/runner.js";
import { load_spec } from "./stack/spec.js";
import {
    create_session,
    focus_summary,
    read_session,
    write_session,
    write_session_block,
    write_session_field,
} from "./store/session-store.js";

const PR = "https://github.com/acme/backend/pull/6220";

/** A plugin's block of `session.yaml`, in the shape the first plugin writes. */
const TRACKER: PluginBlock = {
    prs: {
        [PR]: {
            id: "c8a8b51f-bba5-407b-9855-410bb4822b96",
            identifier: "GKA-3508",
            url: "https://tracker.example/issue/GKA-3508/evals-review",
            title: "fix(feasibility): the report reads the plan's switch-on",
            state: "In Review",
            parent: "GKA-3509",
            synced: '["fix(feasibility): the report","In Review","Pull request: x\\n\\ns069",null]',
        },
    },
    parents: {
        c1: {
            id: "d0bbb73b", identifier: "GKA-3509", url: "https://tracker.example/GKA-3509",
            title: "Evals review", state: "In Review", parent: null, synced: "[]",
        },
    },
    linked: [{
        id: "lin-1", identifier: "GKA-2688", url: "https://tracker.example/GKA-2688",
        title: "Weighting schemes", state: "In Progress", state_type: "started",
        assignee: null, linked_by: "found", found_in: "title", at: "2026-12-01T00:00:00Z",
    }],
    skipped: [{ identifier: "GKA-404", why: "missing" }],
    refresh_from: 1,
};

let root: string;
let home: SpinnerHome;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spinner-carried-"));
    home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
    mkdirSync(home.root, { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function yaml_of(path: string): PluginBlock {
    return parse(readFileSync(path, "utf8")) as PluginBlock;
}

/** A session whose file holds `tracker` and a scalar of a build this one does not know. */
function session_with_block(): { dir: string; file: string } {
    const created = create_session(home, { title: "Evals review" });
    const file = join(created.path, "session.yaml");
    writeFileSync(file, stringify({ ...yaml_of(file), tracker: TRACKER, mood: "calm" }));
    return { dir: created.dir, file };
}

function read(dir: string) {
    const result = read_session(home, dir);
    if (!result.ok) {
        throw new Error(result.error);
    }
    return result;
}

describe("session.yaml", () => {
    it("loads, keeps the keys it does not own apart, and never puts them in the session", () => {
        const { dir } = session_with_block();
        const result = read(dir);
        expect(result.carried).toEqual({ tracker: TRACKER, mood: "calm" });
        expect(Object.keys(result.summary.session)).not.toContain("tracker");
        expect(Object.keys(result.summary.session)).not.toContain("mood");
        expect(result.summary.session.title).toBe("Evals review");
    });

    it("writes them back on a whole write, a focused write and a one-field write", () => {
        const { dir, file } = session_with_block();
        const whole = read(dir).summary;
        whole.session.title = "Renamed";
        write_session(whole);
        expect(yaml_of(file)).toMatchObject({ title: "Renamed", tracker: TRACKER, mood: "calm" });

        const focused = focus_summary(read(dir).summary, "c1");
        focused.session.needs_human = "look at this";
        write_session(focused);
        expect(yaml_of(file)).toMatchObject({ needs_human: "look at this", tracker: TRACKER });

        const field = read(dir).summary;
        field.session.spend_limit_usd = 25;
        write_session_field(field, "spend_limit_usd");
        expect(yaml_of(file)).toMatchObject({ spend_limit_usd: 25, tracker: TRACKER });
        expect(yaml_of(file)["mood"]).toBe("calm");
    });

    it("takes them from the file at the write, so a session held a while overwrites none", () => {
        const { dir, file } = session_with_block();
        const held = read(dir).summary;
        const newer = { ...TRACKER, refresh_from: 7 };
        write_session_block(home, dir, "tracker", newer);
        held.session.title = "Written late";
        write_session(held);
        expect(yaml_of(file)).toMatchObject({ title: "Written late", tracker: newer });
    });

    it("stores, replaces and removes a block, and refuses a key of the base", () => {
        const dir = create_session(home, { title: "Blocks" }).dir;
        const file = join(home.sessions, dir, "session.yaml");
        write_session_block(home, dir, "tracker", TRACKER);
        expect(read(dir).carried).toEqual({ tracker: TRACKER });
        write_session_block(home, dir, "tracker", { prs: {}, parents: {} });
        expect(yaml_of(file)["tracker"]).toEqual({ prs: {}, parents: {} });
        expect(yaml_of(file)["title"]).toBe("Blocks");
        write_session_block(home, dir, "tracker", undefined);
        expect(Object.keys(yaml_of(file))).not.toContain("tracker");
        expect(() => write_session_block(home, dir, "title", {})).toThrow(/key of the base/);
    });
});

describe("a daemon without the plugin", () => {
    let daemon: Daemon;
    let base: string;

    beforeEach(async () => {
        daemon = await start_daemon({
            home, port: 0, log: () => undefined, poll_seconds: 0, notify: async () => undefined,
            ui_dir: null, observe_interval_ms: 60_000, pi: "/bin/false", cwd: root,
        });
        base = `http://127.0.0.1:${daemon.port}`;
    });

    afterEach(async () => {
        await daemon.close();
    });

    function put(path: string, body: PluginBlock): Promise<Response> {
        return fetch(`${base}${path}`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    }

    it("renames a session and leaves the block in the file and out of the view", async () => {
        const { dir, file } = session_with_block();
        const renamed = await put(`/sessions/${dir}/title`, { title: "A new name" });
        expect(renamed.status).toBe(200);
        const body = (await renamed.json()) as SessionResponse;
        expect(body.session.summary.session.title).toBe("A new name");
        expect(JSON.stringify(body)).not.toContain("GKA-3508");
        expect(yaml_of(file)).toMatchObject({ title: "A new name", tracker: TRACKER });
    });

    it("writes the settings and leaves a stranger's keys in the file and out of the answer",
        async () => {
            const path = join(home.root, "settings.yaml");
            const stranger = {
                colour: "blue",
                operator: { enabled: true },
                integrations: { tracker: { enabled: true, team: "GKA" }, godot: { on: false } },
            };
            writeFileSync(path, stringify({ theme: "system", ...stranger }));
            const loaded = (await (await fetch(`${base}/settings`)).json()) as SettingsResponse;
            expect(loaded.settings).toEqual({ theme: "system" });
            const written = await put("/settings", { theme: "dark", default_model: "a/b" });
            expect(written.status).toBe(200);
            expect(((await written.json()) as SettingsResponse).settings).toEqual({
                theme: "dark", default_model: "a/b",
            });
            expect(yaml_of(path)).toEqual({ theme: "dark", default_model: "a/b", ...stranger });
            // A request cannot write a block no loaded plugin owns: the file's stays.
            const refused = await put("/settings", {
                theme: "dark", integrations: { tracker: { enabled: false } },
            });
            expect(refused.status).toBe(400);
            expect(yaml_of(path)).toMatchObject(stranger);
        });

    it("saves a project's spec as sent, and copies the whole spec into a session", async () => {
        const dir = join(home.root, "projects", "acme");
        mkdirSync(dir, { recursive: true });
        const text = [
            "name: acme", "base: main", "repos: {}", "services: {}",
            "pipeline:",
            "  tracker:   # the plugin's block",
            "    team: GKA",
            "    labels: { backend: backend, web: frontend }",
            "",
        ].join("\n");
        const path = join(dir, "spinner.yaml");
        writeFileSync(path, text);
        const block = { team: "GKA", labels: { backend: "backend", web: "frontend" } };
        expect(load_spec(path).spec.pipeline?.["tracker"]).toEqual(block);
        const edited = text.replace("base: main", "base: develop");
        const saved = await put("/projects/acme/spec", { spec: edited });
        expect(saved.status).toBe(200);
        expect(readFileSync(path, "utf8")).toBe(edited);
        const session = create_session(home, { title: "Uses acme" });
        await attach_project(session, load_spec(path), () => undefined);
        const copy = yaml_of(join(session.path, "stack", "spinner.yaml"));
        expect(copy["pipeline"]).toEqual({ tracker: block });
    });
});

describe("settings.yaml with a plugin that owns a block", () => {
    const tracker: SettingsPlugin = {
        id: "tracker",
        check_settings: (block) =>
            block !== null && typeof block === "object" && !Array.isArray(block)
                ? { enabled: block["enabled"] === true }
                : "`integrations.tracker` must be a mapping",
    };

    it("reads and replaces that block, and still carries the blocks of the others", () => {
        const path = join(home.root, "settings.yaml");
        writeFileSync(path, stringify({
            theme: "system",
            integrations: { tracker: { enabled: true }, godot: { on: false } },
        }));
        expect(read_settings(home, [tracker]).settings).toEqual({
            theme: "system", integrations: { tracker: { enabled: true } },
        });
        const off = { theme: "system", integrations: { tracker: { enabled: false } } };
        expect(write_settings(home, off, [tracker])).toMatchObject({ settings: off });
        expect(yaml_of(path)["integrations"]).toEqual({
            tracker: { enabled: false }, godot: { on: false },
        });
        // The owner's block is the request's: a request without it removes it.
        write_settings(home, { theme: "system" }, [tracker]);
        expect(yaml_of(path)["integrations"]).toEqual({ godot: { on: false } });
        expect(write_settings(home, { theme: "system", integrations: { tracker: 3 } }, [tracker]))
            .toBe("`integrations.tracker` must be a mapping");
    });
});

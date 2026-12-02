// Goal: the plugin on a real daemon behaves as Linear did inside the base, and a daemon
// without the plugin keeps every Linear block it finds. With the plugin: it ships switched
// off, so a home that does not state the switch has no Linear; switched on, a poll round
// makes the ticket of an open pull request; the switch stops every call and hides the
// tickets, the routes refuse in a sentence, and the settings round-trip the switch. Without
// it: a `session.yaml`, a `settings.yaml` and a `spinner.yaml` in the shape of the operator's
// own files load, and each write the base makes leaves the Linear blocks as they were.
// Method: the daemon's test kit (`@spinner/daemon/plugin-testing`): a bed on a temporary
// home, its fake GitHub with one pull request, an in-memory Linear; never the real one.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import type {
    IntegrationsResponse, LoadedPlugin, PluginBlock, SessionResponse, SessionsResponse,
    SettingsResponse,
} from "@spinner/protocol";
import { plugin_manifest } from "@spinner/protocol";
import {
    FAKE_PR_URL, plugin_bed, type AdoptedSession, type PluginBed,
} from "@spinner/daemon/plugin-testing";
import type { SessionLinear } from "../protocol/linear.js";
import { linear_plugin } from "./index.js";
import type { LinearApi } from "./sync.js";

let bed: PluginBed;

afterEach(async () => {
    await bed.close();
});

const SWITCH_ON = "theme: system\nintegrations:\n  linear:\n    enabled: true\n";
const SWITCH_OFF = "theme: system\nintegrations:\n  linear:\n    enabled: false\n";
const SWITCH_ABSENT = "theme: system\n";

/** The switch's default as the package ships it: `spinner.plugin` of its `package.json`. */
function shipped_default(): boolean {
    const file = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    // SAFETY: only the one key is read, and `plugin_manifest` checks what it holds.
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { spinner?: PluginBlock };
    const manifest = plugin_manifest("linear", parsed.spinner);
    if (manifest === null || typeof manifest === "string") {
        throw new Error(manifest ?? "the package has no plugin manifest");
    }
    return manifest.default_enabled;
}

/**
 * A bed with the plugin as the daemon loads it, with the default the package ships. The
 * settings are as `switched` says; a test of a fresh home writes none.
 */
function bed_with(api?: LinearApi, switched: string | null = SWITCH_ON): PluginBed {
    const loaded: LoadedPlugin = {
        plugin: linear_plugin(api === undefined ? {} : { api }),
        default_enabled: shipped_default(),
    };
    bed = plugin_bed({ plugins: [loaded] });
    if (switched !== null) {
        writeFileSync(join(bed.home.root, "settings.yaml"), switched);
    }
    return bed;
}

/** The session's `linear` block as the file holds it. */
function linear_of(dir: string): SessionLinear | undefined {
    // SAFETY: the plugin wrote the block, and its own reader checked it.
    return bed.session_file(dir)["linear"] as SessionLinear | undefined;
}

/**
 * Names the project's Linear team in the project's spec. The session's own copy of the
 * spec, taken when the session was made, stays without it.
 */
function name_team(adopted: AdoptedSession): void {
    const spec = `${readFileSync(adopted.spec_path, "utf8")}  linear:\n    team: GKA\n`;
    writeFileSync(adopted.spec_path, spec);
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
            states: [{ id: "s-progress", name: "In Progress", type: "started" }],
        }),
        issue_for_url: () => said("issue_for_url", null),
        issue: () => said("issue", null),
        create_issue: (input) => said("create_issue", {
            id: "i1", identifier: "GKA-1", url: "https://linear.app/x/GKA-1",
            title: input.title, state: { name: "In Progress", type: "started" }, parent: null,
        }),
        update_issue: () => said("update_issue", undefined),
        link_pr: () => said("link_pr", undefined),
        create_label: () => said("create_label", "l1"),
    };
}

describe("the poll round with the plugin", () => {
    it("makes the Linear ticket of an open pull request, only for a project with a team",
        async () => {
            const calls: string[] = [];
            const made = (): string[] => calls.filter((call) => call === "create_issue");
            bed_with(fake_linear(calls));
            const adopted = await bed.adopt_pull_request();
            // The project names no Linear team: the poll writes no ticket.
            await bed.poll();
            expect(made()).toEqual([]);
            expect(linear_of(adopted.dir)).toBeUndefined();
            // The project's spec as it is now is what the poll reads, not the copy the
            // session took of it before the team was named.
            name_team(adopted);
            const report = await bed.poll();
            expect(report.errors).toEqual([]);
            expect(made()).toHaveLength(1);
            expect(linear_of(adopted.dir)?.prs[FAKE_PR_URL]).toMatchObject({
                identifier: "GKA-1", state: "In Progress",
            });
            // The next round has nothing to send.
            await bed.poll();
            expect(made()).toHaveLength(1);
        });

    it("does not call Linear while the switch is off, and resumes when it is on", async () => {
        const calls: string[] = [];
        bed_with(fake_linear(calls), SWITCH_OFF);
        const adopted = await bed.adopt_pull_request();
        const { dir } = adopted;
        name_team(adopted);
        const settings = join(bed.home.root, "settings.yaml");
        await bed.poll();
        expect(calls).toEqual([]);
        expect(bed.slices(dir)).toBeUndefined();
        writeFileSync(settings, SWITCH_ON);
        await bed.poll();
        expect(calls.length).toBeGreaterThan(0);
        expect(calls).toContain("create_issue");
        expect(linear_of(dir)?.prs).toBeDefined();
        expect(bed.slices(dir)?.["linear"]).toEqual(linear_of(dir));
        // Off again: the view hides the tickets, and the file keeps them.
        writeFileSync(settings, SWITCH_OFF);
        expect(bed.slices(dir)).toBeUndefined();
        expect(linear_of(dir)).toBeDefined();
    });
});

/**
 * Each test below makes three git repositories, runs a poll round and starts a daemon. On a
 * loaded machine that passes the default five seconds.
 */
const SHIPPED_SWITCH_TEST_MS = 20_000;

describe("the switch as the plugin ships", { timeout: SHIPPED_SWITCH_TEST_MS }, () => {
    /** One poll round of a session with a team, on a home whose settings are `switched`. */
    async function round_with(switched: string | null): Promise<{
        calls: string[];
        row: IntegrationsResponse["integrations"][number] | undefined;
    }> {
        const calls: string[] = [];
        bed_with(fake_linear(calls), switched);
        const adopted = await bed.adopt_pull_request();
        name_team(adopted);
        await bed.poll();
        const base = await bed.serve();
        // SAFETY: `GET /integrations` answers an `IntegrationsResponse`.
        const listed = (await (await fetch(`${base}/integrations`)).json()) as
            IntegrationsResponse;
        return { calls, row: listed.integrations[0] };
    }

    it("is off on a fresh home: no settings file, no call, a row that says off", async () => {
        const { calls, row } = await round_with(null);
        expect(calls).toEqual([]);
        expect(row).toEqual({
            id: "linear", name: "Linear", enabled: false, state: "off", detail: "",
        });
    });

    it("is off for a settings file that does not state it", async () => {
        const { calls, row } = await round_with(SWITCH_ABSENT);
        expect(calls).toEqual([]);
        expect(row?.enabled).toBe(false);
    });

    it("stays on for a home that says `enabled: true`, as the operator's does", async () => {
        const { calls, row } = await round_with(SWITCH_ON);
        expect(calls).toContain("create_issue");
        expect(row).toMatchObject({ enabled: true, state: "no-key" });
    });

    it("stays off for a home that says `enabled: false`", async () => {
        const { calls, row } = await round_with(SWITCH_OFF);
        expect(calls).toEqual([]);
        expect(row).toMatchObject({ enabled: false, state: "off" });
    });
});

/** Starts the daemon of a bed with the plugin, or of one without any. */
async function serve(with_plugin: boolean): Promise<string> {
    if (with_plugin) {
        bed_with();
    } else {
        bed = plugin_bed({ plugins: [] });
    }
    return bed.serve();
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
            const dir = bed.create_session("Routes");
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

    it("refuses its routes in a sentence while the switch is off", async () => {
        const base = await serve(true);
        const dir = bed.create_session("Off");
        await call(`${base}/settings`, "PUT", {
            theme: "system", integrations: { linear: { enabled: false } },
        });
        const link = await call(`${base}/sessions/${dir}/linear/link`, "POST", {
            ticket: "GKA-2688",
        });
        expect(link.status).toBe(409);
        expect(await link.json())
            .toEqual({ error: "Linear is off. Turn it on in Settings \u203a Integrations." });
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
        expect(await rows()).toEqual([
            { id: "linear", name: "Linear", enabled: false, state: "off", detail: "" },
        ]);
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
    function yaml_of(path: string): PluginBlock {
        // SAFETY: each file read here is a YAML mapping the test or the daemon wrote.
        return parse(readFileSync(path, "utf8")) as PluginBlock;
    }

    /** A daemon without the plugin, over a session whose file holds the tickets. */
    async function serve_with_tickets(): Promise<{ base: string; dir: string }> {
        bed = plugin_bed({ plugins: [] });
        const dir = bed.create_session("Feasibility evals review");
        const file = join(bed.home.sessions, dir, "session.yaml");
        writeFileSync(file, stringify({ ...bed.session_file(dir), linear: REAL_BLOCK }));
        return { base: await bed.serve(), dir };
    }

    it("loads a session that holds tickets, writes it, and leaves the block as it was",
        async () => {
            const { base, dir } = await serve_with_tickets();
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
            bed.edit_session(dir, (session) => {
                session.needs_human = "look";
            });
            const after = bed.session_file(dir);
            expect(after).toMatchObject({
                title: "Evals", spend_limit_usd: 40, needs_human: "look",
            });
            expect(after["linear"]).toEqual(REAL_BLOCK);
        });

    it("has no Linear route and no integration row", async () => {
        const { base, dir } = await serve_with_tickets();
        const link = await call(`${base}/sessions/${dir}/linear/link`, "POST", {
            ticket: "GKA-1",
        });
        expect(link.status).toBe(404);
        const rows = (await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse;
        expect(rows.integrations).toEqual([]);
        expect(bed.session_file(dir)["linear"]).toEqual(REAL_BLOCK);
    });

    it("loads the settings without the switch, writes them, and leaves the switch in the file",
        async () => {
            bed = plugin_bed({ plugins: [] });
            const path = join(bed.home.root, "settings.yaml");
            writeFileSync(path, stringify(REAL_SETTINGS));
            const base = await bed.serve();
            const loaded = (await (await fetch(`${base}/settings`)).json()) as SettingsResponse;
            const { integrations, ...own } = REAL_SETTINGS;
            expect(loaded.settings).toEqual(own);
            const written = await call(`${base}/settings`, "PUT", { ...own, theme: "light" });
            expect(written.status).toBe(200);
            expect(yaml_of(path)).toEqual({ ...own, theme: "light", integrations });
        });

    it("lists a project whose spec names a team, and says nothing of the block", async () => {
        bed = plugin_bed({ plugins: [] });
        const dir = join(bed.home.root, "projects", "knit");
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
        const base = await bed.serve();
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

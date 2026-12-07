// Goal: the plugin on a real daemon. Its route sets the note through the base, a poll round
// counts the session's pull requests into its block, its row says its line, its setting is
// checked, and while it is switched off the base asks it for nothing. Method: the daemon's
// test kit, `@spinner/daemon/plugin-testing`: a bed on a temporary home with a fake GitHub
// that serves one pull request. No test reaches the network or the operator's home. The
// last group is the plugin on a project and on an agent: its project routes, its line of
// the check, and what a started agent (the kit's fake pi) has of it.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
    ApprovalResponse, ApprovalsResponse, BashGuardResponse, IntegrationsResponse, JobResponse,
    PluginBlock, PluginToolResponse, ProjectCheckResponse, ProjectExportResponse,
    ProjectInspectResponse, ProjectsResponse, SessionResponse, SettingsResponse,
} from "@spinner/protocol";
import { plugin_tool_chars } from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import { HELLO_TOOL } from "../protocol/hello.js";
import { plugin } from "./index.js";

let bed: PluginBed;

afterEach(async () => {
    await bed.close();
});

/** A bed with the plugin, on or off as a manifest's `default_enabled` would leave it. */
function bed_with(default_enabled: boolean): PluginBed {
    // Each agent the bed starts reports its variables that start with `HELLO_`.
    bed = plugin_bed({ plugins: [{ plugin, default_enabled }], report_env: ["HELLO_"] });
    return bed;
}

/** The JSON of a `GET`. */
async function get<T>(url: string): Promise<T> {
    // SAFETY: each caller names the response type of the route it reads.
    return (await (await fetch(url)).json()) as T;
}

function send(url: string, method: "POST" | "PUT", body: PluginBlock): Promise<Response> {
    const headers = { "content-type": "application/json" };
    return fetch(url, { method, headers, body: JSON.stringify(body) });
}

async function rows(base: string): Promise<IntegrationsResponse["integrations"]> {
    // SAFETY: `GET /integrations` answers an `IntegrationsResponse`.
    const body = (await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse;
    return body.integrations;
}

describe("the note route", () => {
    it("sets the note in the session's file and answers the session's view", async () => {
        const base = await bed_with(true).serve();
        const dir = bed.create_session("Refund flow");
        const set = await send(`${base}/sessions/${dir}/hello/note`, "POST", {
            note: "  ship on Friday ",
        });
        expect(set.status).toBe(200);
        // SAFETY: a plugin's route answers the session's view, as the base's routes do.
        const { session } = (await set.json()) as SessionResponse;
        expect(session.plugins).toEqual({ hello: { note: "ship on Friday", pull_requests: 0 } });
        expect(bed.session_file(dir)["hello"])
            .toEqual({ note: "ship on Friday", pull_requests: 0 });
        // The base's own fields are where they were.
        expect(bed.session_file(dir)["title"]).toBe("Refund flow");
        // An empty note removes the block: the file holds nothing that says nothing.
        await send(`${base}/sessions/${dir}/hello/note`, "POST", { note: "" });
        expect(bed.session_file(dir)["hello"]).toBeUndefined();
    });

    it("refuses in one sentence", async () => {
        const base = await bed_with(true).serve();
        const dir = bed.create_session("Refund flow");
        const refusal = async (path: string, body: PluginBlock): Promise<[number, unknown]> => {
            const response = await send(`${base}${path}`, "POST", body);
            return [response.status, await response.json()];
        };
        expect(await refusal(`/sessions/${dir}/hello/note`, { note: 3 }))
            .toEqual([400, { error: "`note` must be a string." }]);
        expect(await refusal(`/sessions/${dir}/hello/note`, { note: "x".repeat(281) }))
            .toEqual([400, { error: "A note is at most 280 characters." }]);
        expect(await refusal("/sessions/no-such/hello/note", { note: "hi" }))
            .toEqual([404, { error: "no session no-such" }]);
    });
});

describe("a poll round", () => {
    it("counts the session's pull requests into the block, and keeps the note", async () => {
        bed_with(true);
        const { dir } = await bed.adopt_pull_request();
        bed.context(plugin).write_block(dir, { note: "mine", pull_requests: 0 });
        const report = await bed.poll();
        expect(report.errors).toEqual([]);
        expect(bed.session_file(dir)["hello"]).toEqual({ note: "mine", pull_requests: 1 });
        expect(bed.slices(dir)).toEqual({ hello: { note: "mine", pull_requests: 1 } });
    });

    it("writes no block for a session that has neither a note nor a pull request", async () => {
        bed_with(true);
        const dir = bed.create_session("Quiet");
        await bed.poll();
        expect(bed.session_file(dir)["hello"]).toBeUndefined();
    });
});

describe("the row in Settings and the plugin's own setting", () => {
    it("says its line with the greeting the settings state", async () => {
        const base = await bed_with(true).serve();
        const dir = bed.create_session("Refund flow");
        bed.context(plugin).write_block(dir, { note: "mine", pull_requests: 0 });
        expect(await rows(base)).toEqual([{
            id: "hello", name: "Hello", enabled: true, state: "on",
            detail: "Hello: 1 session has a note",
            // The plugin adds to an agent, so its row says what; nothing was started yet.
            // A tool's size is prompt text the operator pays for, so the row counts it.
            agents: {
                bash_guard: true,
                tools: { names: [HELLO_TOOL.name], chars: plugin_tool_chars(HELLO_TOOL) },
            },
        }]);
        const saved = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { hello: { greeting: "Hi" } },
        });
        // SAFETY: `PUT /settings` answers a `SettingsResponse`.
        expect(((await saved.json()) as SettingsResponse).settings.integrations)
            .toEqual({ hello: { greeting: "Hi" } });
        expect((await rows(base))[0]?.detail).toBe("Hi: 1 session has a note");
    });

    it("refuses a greeting that is empty, and a key it does not know", async () => {
        const base = await bed_with(true).serve();
        const put = async (hello: PluginBlock): Promise<unknown> =>
            (await send(`${base}/settings`, "PUT", {
                theme: "system", integrations: { hello },
            })).json();
        expect(await put({ greeting: "" }))
            .toEqual({ error: "`integrations.hello.greeting` must be 1 to 40 characters" });
        expect(await put({ greetings: "Hi" })).toEqual({
            error: 'unknown key "integrations.hello.greetings" (known: enabled, greeting)',
        });
    });
});

describe("the plugin while it is switched off", () => {
    it("is asked for nothing: no count, no slice, a route that refuses, a row that says off",
        async () => {
            const base = await bed_with(false).serve();
            const { dir } = await bed.adopt_pull_request();
            bed.context(plugin).write_block(dir, { note: "kept", pull_requests: 0 });
            await bed.poll();
            // The block is as it was: the count did not run, and nothing was deleted.
            expect(bed.session_file(dir)["hello"]).toEqual({ note: "kept", pull_requests: 0 });
            expect(bed.slices(dir)).toBeUndefined();
            const set = await send(`${base}/sessions/${dir}/hello/note`, "POST", { note: "x" });
            expect(set.status).toBe(409);
            expect(await rows(base)).toEqual([
                { id: "hello", name: "Hello", enabled: false, state: "off", detail: "" },
            ]);
            // Switched on in the settings, the same daemon shows what the file kept.
            await send(`${base}/settings`, "PUT", {
                theme: "system", integrations: { hello: { enabled: true } },
            });
            expect(bed.slices(dir)).toEqual({ hello: { note: "kept", pull_requests: 0 } });
        });
});

describe("the plugin on a project", () => {
    it("answers its project routes with its own JSON, and its slice follows", async () => {
        const base = await bed_with(true).serve();
        bed.create_project("acme");
        const route = `${base}/projects/acme/hello/greeting`;
        expect(await get(route)).toEqual({ line: "Hello, acme", greeted: false });
        const said = await send(route, "POST", {});
        expect([said.status, await said.json()])
            .toEqual([200, { line: "Hello, acme", greeted: true }]);
        const { projects } = await get<ProjectsResponse>(`${base}/projects`);
        expect(projects.find((project) => project.name === "acme")?.plugins)
            .toEqual({ hello: { greeted: true } });
        const taken = await fetch(route, { method: "DELETE" });
        expect(await taken.json()).toEqual({ line: "Hello, acme", greeted: false });
        // The base answers for a project it does not list; the plugin is not asked.
        expect((await fetch(`${base}/projects/none/hello/greeting`)).status).toBe(404);
    });

    it("adds its line to the check under its own id, and its fix runs as a job", async () => {
        const base = await bed_with(true).serve();
        bed.create_project("acme");
        const line = async () => (await get<ProjectCheckResponse>(`${base}/projects/acme/check`))
            .lines.find((entry) => entry.id === "hello.greeted");
        expect(await line()).toEqual({
            id: "hello.greeted", name: "Hello to acme", state: "missing",
            detail: "not said yet",
            help: "Press the fix, or `Say hello` in the Hello section of this page.",
            fix: { label: "Say hello" },
        });
        const fix = await send(`${base}/projects/acme/check/hello.greeted/fix`, "POST", {});
        // SAFETY: a fix answers the job that runs it.
        const { job } = (await fix.json()) as JobResponse;
        expect(job.action).toBe("fix");
        await expect.poll(async () => (await line())?.state).toBe("ok");
        expect((await get<JobResponse>(`${base}/jobs/${job.id}`)).job.log)
            .toContain("Hello, acme");
    });
});

describe("the plugin on an agent", () => {
    it("hands a started agent its variable, and the row names it without its value",
        async () => {
            const base = await bed_with(true).serve();
            const dir = await bed.start_lead("Refund flow");
            expect(bed.agent_starts().map((start) => [start.agent, start.env]))
                .toEqual([["lead", { HELLO_GREETING: "Hello" }]]);
            expect((await rows(base))[0]?.agents?.env)
                .toEqual({ session: dir, agent: "lead", set: ["HELLO_GREETING"], unset: [] });
        });

    it("adds the note to the prompt lines of the session's view, and the row shows them",
        async () => {
            const base = await bed_with(true).serve();
            const dir = bed.create_session("Refund flow");
            const view = async () =>
                (await get<SessionResponse>(`${base}/sessions/${dir}`)).session.agent_seam;
            // Without a note the plugin adds no line; its guard's trigger is there.
            expect(await view()).toMatchObject({
                prompt_lines: [],
                bash_triggers: [{ plugin: "hello", trigger: "\\bhello-[a-z]+" }],
            });
            await send(`${base}/sessions/${dir}/hello/note`, "POST", { note: "ship on Friday" });
            const line = "Hello note: ship on Friday";
            expect((await view())?.prompt_lines).toEqual([line]);
            // The row shows the lines and their size: the operator pays per character.
            expect((await rows(base))[0]?.agents?.prompt)
                .toEqual({ session: dir, lines: [line], chars: line.length });
        });

    it("refuses the one command of its guard, through the route the extension asks",
        async () => {
            const base = await bed_with(true).serve();
            const dir = bed.create_session("Refund flow");
            const verdict = async (command: string): Promise<BashGuardResponse> =>
                // SAFETY: the route answers a `BashGuardResponse`.
                (await send(`${base}/sessions/${dir}/bash-guard`, "POST", { command })).json() as
                    Promise<BashGuardResponse>;
            expect(await verdict("hello-shout now")).toEqual({
                refuse: "`hello-shout` is refused by the Hello example. Say it quietly.",
            });
            expect(await verdict("hello-whisper now")).toEqual({});
            expect(await verdict("ls -la")).toEqual({});
        });

    it("adds nothing while it is off: no variable, no line, no route, no check line",
        async () => {
            const base = await bed_with(false).serve();
            bed.create_project("acme");
            const dir = await bed.start_lead("Refund flow");
            expect(bed.agent_starts().map((start) => start.env)).toEqual([{}]);
            expect((await get<SessionResponse>(`${base}/sessions/${dir}`)).session.agent_seam)
                .toBeUndefined();
            expect((await fetch(`${base}/projects/acme/hello/greeting`)).status).toBe(404);
            const check = await get<ProjectCheckResponse>(`${base}/projects/acme/check`);
            expect(check.lines.some((line) => line.id.startsWith("hello."))).toBe(false);
            const guard = await send(`${base}/sessions/${dir}/bash-guard`, "POST", {
                command: "hello-shout",
            });
            expect(await guard.json()).toEqual({});
        });
});

describe("the plugin's block of a project's file", () => {
    it("reads `hello.greeting` by the project's name, and export keeps the block", async () => {
        const base = await bed_with(true).serve();
        appendFileSync(bed.create_project("acme"), "hello:\n  greeting: Ahoy\n");
        expect(await get(`${base}/projects/acme/hello/greeting`))
            .toEqual({ line: "Ahoy, acme", greeted: false });
        const exported = await get<ProjectExportResponse>(`${base}/projects/acme/export`);
        expect(exported.text).toContain("hello:\n  greeting: Ahoy\n");
    });

    it("loads and is listed with the problem, and a wave is refused with it", async () => {
        const base = await bed_with(true).serve();
        const file = bed.create_project("acme");
        writeFileSync(file, `${readFileSync(file, "utf8")}hello:\n  greeting: ""\n`);
        const problem = "line 6: `hello.greeting` must be 1 to 40 characters";
        const { projects } = await get<ProjectsResponse>(`${base}/projects`);
        expect(projects.find((project) => project.name === "acme")?.block_problems)
            .toEqual([{ plugin: "hello", message: problem }]);
        const wave = await send(`${base}/projects/acme/hello/wave`, "POST", {});
        expect([wave.status, await wave.json()]).toEqual([409, {
            error: `The \`hello\` block of acme has a problem: ${problem}.`,
        }]);
        // What needs no block still answers, an import of the text is not refused, and an
        // export keeps the block as it is.
        expect(await get(`${base}/projects/acme/hello/greeting`))
            .toEqual({ line: "Hello, acme", greeted: false });
        const inspected = await send(`${base}/projects/import/inspect`, "POST", {
            text: readFileSync(file, "utf8"),
        });
        // SAFETY: the route answers a `ProjectInspectResponse`.
        expect(((await inspected.json()) as ProjectInspectResponse).problems).toEqual([]);
        const exported = await get<ProjectExportResponse>(`${base}/projects/acme/export`);
        expect(exported.text).toContain("hello:\n  greeting: \"\"\n");
    });

    it("carries a block it would refuse while the plugin is off", async () => {
        const base = await bed_with(false).serve();
        appendFileSync(bed.create_project("acme"), "hello:\n  greeting: \"\"\n");
        const { projects } = await get<ProjectsResponse>(`${base}/projects`);
        expect(projects.map((project) => project.name)).toContain("acme");
    });
});

describe("a wave: a job, an approval, a tool and a notice", () => {
    async function approvals(base: string): Promise<ApprovalsResponse["approvals"]> {
        return (await get<ApprovalsResponse>(`${base}/approvals`)).approvals;
    }

    async function waiting(base: string): Promise<ApprovalsResponse["approvals"][number]> {
        await expect.poll(async () => (await approvals(base)).length).toBe(1);
        const [approval] = await approvals(base);
        if (approval === undefined) {
            throw new Error("no approval waits");
        }
        return approval;
    }

    it("runs a job with steps and a redacted value, then asks the operator", async () => {
        const base = await bed_with(true).serve();
        bed.create_project("acme");
        const started = await send(`${base}/projects/acme/hello/wave`, "POST", {
            whisper: "open-sesame-42",
        });
        // SAFETY: the plugin's route answers the id of the job it started.
        const { job: id } = (await started.json()) as { job: string };
        await expect.poll(async () => (await get<JobResponse>(`${base}/jobs/${id}`)).job.state)
            .toBe("ok");
        const { job } = await get<JobResponse>(`${base}/jobs/${id}`);
        expect(job).toMatchObject({
            action: "plugin", session: null,
            plugin: { id: "hello", title: "Wave at acme", project: "acme" },
        });
        // Not marked as drawn by the plugin's section: the base draws its strip.
        expect(job.plugin?.in_section).toBeUndefined();
        expect(job.log).toEqual([
            "step 1 of 2: raising a hand",
            "whispering [redacted:secret]",
            "step 2 of 2: asking the operator",
        ]);
        expect(await waiting(base)).toMatchObject({
            id: "a-1", plugin: "hello", plugin_label: "Hello", project: "acme", key: "acme",
            title: "Say hello to acme out loud", state: "waiting", act: "Say it",
            items: [{ kind: "note", text: "Hello, acme" }], commands: ['echo "Hello, acme"'],
        });
    });

    it("takes one answer, once, and the plugin then greets the project", async () => {
        const base = await bed_with(true).serve();
        bed.create_project("acme");
        await send(`${base}/projects/acme/hello/wave`, "POST", {});
        const { id } = await waiting(base);
        const approved = await send(`${base}/approvals/${id}/approve`, "POST", {});
        // SAFETY: the route answers an `ApprovalResponse`.
        expect(((await approved.json()) as ApprovalResponse).approval)
            .toMatchObject({ state: "approved", answered_by: "operator" });
        await expect.poll(async () => get(`${base}/projects/acme/hello/greeting`))
            .toEqual({ line: "Hello, acme", greeted: true });
        const second = await send(`${base}/approvals/${id}/refuse`, "POST", {});
        expect(second.status).toBe(409);
        expect(await second.json()).toMatchObject({
            error: expect.stringContaining("An approval takes one answer."),
        });
    });

    it("keeps a waiting approval across a daemon restart, and a refusal greets nobody",
        async () => {
            let base = await bed_with(true).serve();
            bed.create_project("acme");
            await send(`${base}/projects/acme/hello/wave`, "POST", {});
            const { id } = await waiting(base);
            await bed.restart();
            base = await bed.serve();
            expect((await approvals(base)).map((approval) => [approval.id, approval.state]))
                .toEqual([[id, "waiting"]]);
            expect((await send(`${base}/approvals/${id}/refuse`, "POST", {})).status).toBe(200);
            expect(await get(`${base}/projects/acme/hello/greeting`))
                .toEqual({ line: "Hello, acme", greeted: false });
        });

    it("withdraws a wave that waits when a newer one is asked: the old approval takes no "
        + "answer", async () => {
        const base = await bed_with(true).serve();
        bed.create_project("acme");
        await send(`${base}/projects/acme/hello/wave`, "POST", {});
        const first = await waiting(base);
        const started = await send(`${base}/projects/acme/hello/wave`, "POST", {});
        // SAFETY: the plugin's route answers the id of the job it started.
        const { job: id } = (await started.json()) as { job: string };
        await expect.poll(async () => (await get<JobResponse>(`${base}/jobs/${id}`)).job.state)
            .toBe("ok");
        expect((await get<JobResponse>(`${base}/jobs/${id}`)).job.log)
            .toContain(`withdrew the wave that waited (${first.id})`);
        expect((await approvals(base)).map((approval) => [approval.id, approval.state,
            approval.answered_by, approval.reason])).toEqual([
            ["a-2", "waiting", undefined, undefined],
            [first.id, "withdrawn", "plugin", "replaced by a newer wave"],
        ]);
        const late = await send(`${base}/approvals/${first.id}/approve`, "POST", {});
        expect(late.status).toBe(409);
        expect(await late.json()).toMatchObject({ error: expect.stringMatching(
            /^Approval a-1 was withdrawn by Hello at \S+ \(replaced by a newer wave\), so it /,
        ) });
        // The withdrawal was the plugin's own act: nobody was greeted by it.
        expect(await get(`${base}/projects/acme/hello/greeting`))
            .toEqual({ line: "Hello, acme", greeted: false });
    });

    it("blocks a rename of the project while a wave waits, and follows the rename after",
        async () => {
            const base = await bed_with(true).serve();
            bed.create_project("acme");
            await send(`${base}/projects/acme/hello/wave`, "POST", {});
            const { id } = await waiting(base);
            const blocker = `A wave at acme waits for your answer (${id}). Approve or ` +
                "refuse it, then rename.";
            expect(await get(`${base}/projects/acme/rename`)).toEqual({ blockers: [blocker] });
            const held = await send(`${base}/projects/acme/rename`, "POST", { to: "atlas" });
            expect(held.status).toBe(409);

            await send(`${base}/approvals/${id}/approve`, "POST", {});
            await expect.poll(async () => get(`${base}/projects/acme/hello/greeting`))
                .toEqual({ line: "Hello, acme", greeted: true });
            const renamed = await send(`${base}/projects/acme/rename`, "POST", { to: "atlas" });
            expect(renamed.status).toBe(200);
            // The store names the project by its new name: it is still greeted.
            expect(await get(`${base}/projects/atlas/hello/greeting`))
                .toEqual({ line: "Hello, atlas", greeted: true });
        });

    it("gives the session's agents its tool, shows the approval in that session, and tells "
        + "the session the answer", async () => {
        const base = await bed_with(true).serve();
        bed.create_project("acme");
        const dir = await bed.start_lead("Wave", "acme");
        const view = async () => (await get<SessionResponse>(`${base}/sessions/${dir}`)).session;
        expect((await view()).agent_seam?.tools).toMatchObject([
            { name: "hello_wave", roles: ["lead", "worker"], required: [] },
        ]);
        expect((await rows(base))[0]?.agents?.tools?.names).toEqual(["hello_wave"]);
        const called = await send(`${base}/sessions/${dir}/plugin-tool`, "POST", {
            tool: "hello_wave", agent: "lead", args: { reason: "to greet" },
        });
        // SAFETY: the route answers a `PluginToolResponse`.
        expect(((await called.json()) as PluginToolResponse).text)
            .toMatch(/^Started j-\d+\. The operator must approve the wave\.$/);
        const approval = await waiting(base);
        expect(approval.session).toBe(dir);
        expect((await view()).approvals?.map((entry) => entry.id)).toEqual([approval.id]);
        await send(`${base}/approvals/${approval.id}/approve`, "POST", {});
        const mission = join(bed.home.sessions, dir, "MISSION.md");
        await expect.poll(() => readFileSync(mission, "utf8"))
            .toContain("spinner: hello: Hello: the wave at acme was approved.");
        expect((await view()).approvals).toBeUndefined();
    });

    it("has no tool while it is off", async () => {
        const base = await bed_with(false).serve();
        bed.create_project("acme");
        const dir = await bed.start_lead("Wave", "acme");
        const called = await send(`${base}/sessions/${dir}/plugin-tool`, "POST", {
            tool: "hello_wave", agent: "lead", args: {},
        });
        expect(await called.json()).toEqual({
            text: "There is no tool hello_wave for lead here.", error: true,
        });
    });
});

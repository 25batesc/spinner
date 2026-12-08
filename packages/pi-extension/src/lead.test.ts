// Goal: in the lead role (MISSION.md s014) the extension registers the mission tools, the
// lead's own ones (`session_title`, `mission_goal`, `mission_done_when`, `mission_plan`,
// `adopt`) and the shared `agent_add` and `agent_steer` on its own session, turns each into
// the daemon route's body (the `item` mode of the section route, the title route with the
// author, the adopt job waited on), names the lead in its prompt section, and blocks the
// bash calls the operator keeps. Method: a fake `pi` that records registrations, a temporary
// session directory, and a fake daemon (`node:http`) that records requests.
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXTENSION_MANIFEST, type SessionView } from "@spinner/protocol";
import { read_env } from "./env.js";
import { refuse_branch_change } from "./guard.js";
import { register } from "./index.js";
import {
    LIBRARY_LINE_CHARS_MAX,
    library_prompt_line,
    LIVE_LINES,
    load_session_files,
    render_prompt_section,
    REPO_LINE,
    WAKE_LINE,
} from "./prompt.js";
import type {
    BeforeAgentStartEvent,
    ExtensionAPI,
    RegisteredCommand,
    ToolCallEvent,
    ToolCallResult,
    ToolDefinition,
} from "./pi-api.js";

interface FakePi extends ExtensionAPI {
    tools: Map<string, ToolDefinition>;
    commands: Map<string, RegisteredCommand>;
    handlers: Map<string, ((event: never, ctx: never) => unknown)[]>;
}

function fake_pi(): FakePi {
    const pi: FakePi = {
        tools: new Map(),
        commands: new Map(),
        handlers: new Map(),
        registerTool: (tool) => pi.tools.set(tool.name, tool),
        registerCommand: (name, command) => pi.commands.set(name, command),
        on: (event: string, handler: (event: never, ctx: never) => unknown) => {
            pi.handlers.set(event, [...(pi.handlers.get(event) ?? []), handler]);
            return () => undefined;
        },
    } as FakePi;
    return pi;
}

interface Recorded {
    method: string;
    path: string;
    body: unknown;
}

const DIR = "s4-refunds";

/** What the daemon answers for a session's own stack spec. */
const OWN_SPEC = { owner: "session", spec: "services:\n  web:\n    runtime: host\n" };

/** Answers the lead tools' routes; the adopt job finishes on the second poll. */
async function fake_daemon(): Promise<{ url: string; requests: Recorded[]; close(): void }> {
    const requests: Recorded[] = [];
    let polls = 0;
    const server: Server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
        request.on("end", () => {
            const path = request.url ?? "";
            const method = request.method ?? "";
            const body = raw.length === 0 ? undefined : (JSON.parse(raw) as unknown);
            requests.push({ method, path, body });
            const answer = (status: number, json: unknown): void => {
                response.writeHead(status, { "content-type": "application/json" });
                response.end(JSON.stringify(json));
            };
            const job = (state: string) => ({
                id: "j-7",
                action: "adopt",
                session: DIR,
                state,
                started: "2026-11-02T01:00:00.000Z",
                finished: state === "running" ? null : "2026-11-02T01:00:02.000Z",
                log: ["refused other#1: `other` is not a repo of the project", "adopted 1 PR"],
                error: null,
            });
            if (path === "/projects/help") {
                answer(200, { doc: "/repo/docs/STACK_SPEC.md", example: "name: my-game\n" });
            } else if (path === "/projects" && method === "POST") {
                answer(201, {
                    project: {
                        name: "snake", path: "/home/projects/snake/spinner.yaml", source: "home",
                        repos: ["game"], services: ["web"],
                    },
                });
            } else if (path.endsWith("/mission/section")) {
                answer(200, { ok: true, sections: [(body as { section: string }).section] });
            } else if (path.startsWith(`/sessions/${DIR}/title`)) {
                answer(200, { session: { summary: { session: { title: "x" } } } });
            } else if (path.includes("/group")) {
                // The group routes answer with the session and its groups.
                const hold = method === "PUT" && path.endsWith("/hold")
                    ? { hold: { by: "lead", reason: "other work first", at: "t" } }
                    : {};
                const group = { id: "g1", name: "Price rule", purpose: "No card without a price" };
                const change = {
                    id: "c2", title: "fix: price", state: "PR open", branch: "fix/price",
                    current: true, on: null, group: "g1", prs: [],
                };
                answer(200, { session: { changes: [change], groups: [{ ...group, ...hold }] } });
            } else if (
                path === `/sessions/${DIR}/adopt` ||
                path === `/sessions/${DIR}/pr` ||
                path === `/sessions/${DIR}/up` ||
                path === `/sessions/${DIR}/attach` ||
                path.startsWith(`/sessions/${DIR}/changes`)
            ) {
                polls = 0;
                answer(202, { job: job("running") });
            } else if (path === "/jobs/j-7") {
                polls += 1;
                answer(200, { job: job(polls >= 2 ? "ok" : "running") });
            } else if (method === "POST" && path === `/sessions/${DIR}/agents`) {
                answer(201, {
                    name: (body as { name: string }).name,
                    pi_session_id: "backend",
                    first_turn: "started",
                });
            } else if (path.endsWith("/steer")) {
                answer(200, { ok: true, disposition: "queued" });
            } else if (path === `/sessions/${DIR}/stack-spec` && method === "PUT") {
                const refused = (body as { spec: string }).spec.includes("repos:");
                const sentence =
                    "`repos` belongs to a project; a session's own stack spec has no `repos`.";
                answer(refused ? 400 : 200, refused ? { error: sentence } : OWN_SPEC);
            } else if (path === `/sessions/${DIR}/stack-spec`) {
                answer(200, OWN_SPEC);
            } else if (path === `/sessions/${DIR}`) {
                answer(200, { session: { stack: { services: [] } } });
            } else {
                answer(404, { error: `no route ${path}` });
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return { url: `http://127.0.0.1:${port}`, requests, close: () => server.close() };
}

let session_dir: string;

beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), "spinner-ext-lead-"));
    session_dir = join(root, DIR);
    mkdirSync(join(session_dir, "agents", "lead"), { recursive: true });
    writeFileSync(join(session_dir, "session.yaml"), "version: 1\nid: s4\ntitle: Refunds\n");
    writeFileSync(join(session_dir, "MISSION.md"), "# s4 · Refunds\n\n## Goal\n\n## Log\n");
    writeFileSync(join(session_dir, "agents", "lead", "BRIEF.md"), "# lead\n\nYou own it.\n");
});

afterEach(() => {
    rmSync(join(session_dir, ".."), { recursive: true, force: true });
});

function env_for(daemon_url: string): NodeJS.ProcessEnv {
    return {
        SPINNER_SESSION_DIR: session_dir,
        SPINNER_AGENT: "lead",
        SPINNER_DAEMON_URL: daemon_url,
        SPINNER_ROLE: "lead",
    };
}

async function run(pi: FakePi, name: string, args: Record<string, unknown>): Promise<string> {
    const tool = pi.tools.get(name);
    expect(tool, name).toBeDefined();
    const result = await tool!.execute("id", args, undefined, undefined, { cwd: session_dir });
    const first = result.content[0];
    return first?.type === "text" ? first.text : "";
}

describe("the lead role", () => {
    it("registers the lead's tools and names the lead in its prompt section", async () => {
        const pi = fake_pi();
        const registered = register(pi, { env: env_for("") });
        expect(registered?.role).toBe("lead");
        const names = [...pi.tools.keys()];
        for (const name of ["session_title", "mission_goal", "mission_done_when", "mission_plan"]) {
            expect(names).toContain(name);
        }
        expect(names).toContain("adopt");
        expect(names).toContain("agent_add");
        expect(names).toContain("agent_steer");
        expect(names).not.toContain("session_new");
        // The lead keeps its own pull request ready (talk-change-ship.md, 1.4).
        expect(names).toContain("thread_reply");
        expect(names).toContain("thread_resolve");
        // The EGM lifecycle is gone, and its tools with it.
        expect(names).not.toContain("design_doc");
        expect(names).not.toContain("ask_question");
        const handler = pi.handlers.get("before_agent_start")?.[0];
        const event: BeforeAgentStartEvent = { systemPromptOptions: { sections: {} } };
        await handler?.(event as never, {} as never);
        const section = event.systemPromptOptions.sections["spinner_session"] ?? "";
        expect(section).toContain("You are the lead");
        // He must see that his ask was heard before the lead goes quiet into its tools.
        expect(section).toContain("Begin your answer to a new ask");
        // He found a lead at 58 % of its context that had started no other agent.
        // The lead delegates all building: it plans, briefs, reviews and integrates.
        expect(section).toContain("you do not write the code");
        expect(section).toContain("agent `builder`, no `model` argument");
        expect(section).toContain("what done means and how to check it");
        expect(section).not.toContain("Do not do all the work yourself.");
        expect(section).not.toContain("Build the change, verify it yourself");
        // What it writes during a turn shows at once, and a message of his gets a word first.
        expect(section).toContain(LIVE_LINES.join("\n"));
        expect(LIVE_LINES.join(" ")).toContain("answer him first in one or two sentences");
        // He pays for each token: three short lines and no more.
        expect(LIVE_LINES).toHaveLength(3);
        expect(LIVE_LINES.join("\n").length).toBeLessThanOrEqual(200);
        // A worker's text is read by the lead when its turn ends: it does not get the lines.
        const worker = fake_pi();
        register(worker, { env: { ...env_for(""), SPINNER_ROLE: "worker" } });
        const told: BeforeAgentStartEvent = { systemPromptOptions: { sections: {} } };
        await worker.handlers.get("before_agent_start")?.[0]?.(told as never, {} as never);
        const workers = told.systemPromptOptions.sections["spinner_session"] ?? "";
        expect(workers).toContain("Session directory:");
        expect(workers).not.toContain(LIVE_LINES[0]);
        // Every agent is told once, in one line, to keep Spinner out of a repo.
        expect(REPO_LINE.length).toBeLessThanOrEqual(100);
        for (const text of [section, workers]) {
            expect(text.split(REPO_LINE)).toHaveLength(2);
        }
        // A long wait is a `wake`: one line, once, for every role that has the tool.
        expect(WAKE_LINE.length).toBeLessThanOrEqual(100);
        expect(WAKE_LINE).toContain("`wake`");
        const wake = EXTENSION_MANIFEST.tools.find((tool) => tool.name === "wake");
        expect(wake?.roles).toEqual(["worker", "lead"]);
        for (const text of [section, workers]) {
            expect(text.split(WAKE_LINE)).toHaveLength(2);
            expect(text.split("`wake`")).toHaveLength(2);
        }
        expect(section).toContain("`mission_plan`");
        expect(section).toContain("You own it.");
        expect(section).toContain("The operator pushes, posts, approves");
        expect(section).not.toContain("GitHub access: full");
    });

    it("says the lead acts on GitHub as the operator when the setting is full", async () => {
        const pi = fake_pi();
        register(pi, { env: { ...env_for(""), SPINNER_GITHUB: "full" } });
        const handler = pi.handlers.get("before_agent_start")?.[0];
        const event: BeforeAgentStartEvent = { systemPromptOptions: { sections: {} } };
        await handler?.(event as never, {} as never);
        const section = event.systemPromptOptions.sections["spinner_session"] ?? "";
        expect(section).toContain("GitHub access: full");
        expect(section).toContain("`gh pr comment`");
        expect(section).toContain("stay the operator's");
        expect(section).not.toContain("The operator pushes, posts, approves");
    });

    it("opens the pull request and starts the stack itself; GitHub writes need full", async () => {
        const daemon = await fake_daemon();
        try {
            // Guarded (the default): the lead is told the operator does it; nothing is sent.
            const guarded = fake_pi();
            register(guarded, { env: env_for(daemon.url), job_poll_ms: 5 });
            await expect(run(guarded, "pr", { command: "open" })).rejects.toThrow(
                /GitHub access is guarded/,
            );
            const reply = { thread: "T1", pr: "backend", text: "fixed" };
            await expect(run(guarded, "thread_reply", reply)).rejects.toThrow(/guarded/);
            expect(daemon.requests).toEqual([]);
            // The stack is local: no setting holds it back.
            expect(await run(guarded, "stack", { command: "up" })).toContain("The stack is up.");
            expect(daemon.requests[0]).toMatchObject({
                method: "POST",
                path: `/sessions/${DIR}/up`,
            });

            const full = fake_pi();
            const env = { ...env_for(daemon.url), SPINNER_GITHUB: "full" };
            register(full, { env, job_poll_ms: 5 });
            const opened = await run(full, "pr", { command: "open", body: "What and why." });
            expect(opened).toContain("The pull request job ran.");
            const pr_request = daemon.requests.find((r) => r.path === `/sessions/${DIR}/pr`);
            expect(pr_request?.body).toEqual({ body: "What and why." });
        } finally {
            daemon.close();
        }
    });

    it("makes a project and attaches it to its own session", async () => {
        const daemon = await fake_daemon();
        try {
            const pi = fake_pi();
            register(pi, { env: env_for(daemon.url), job_poll_ms: 5 });
            const help = await run(pi, "project", { command: "help" });
            expect(help).toContain("/repo/docs/STACK_SPEC.md");
            expect(help).toContain("name: my-game");
            const spec = "name: snake\nbase: main\n";
            const made = await run(pi, "project", { command: "create", spec });
            expect(made).toContain("Project snake saved at /home/projects/snake/spinner.yaml");
            const create = daemon.requests.find(
                (r) => r.method === "POST" && r.path === "/projects",
            );
            expect(create?.body).toEqual({ spec, replace: false });
            await run(pi, "project", { command: "update", spec });
            expect(daemon.requests.at(-1)?.body).toEqual({ spec, replace: true });
            const attached = await run(pi, "project", { command: "attach", name: "snake" });
            expect(attached).toContain("Project snake is attached to this session.");
            const attach = daemon.requests.find((r) => r.path === `/sessions/${DIR}/attach`);
            expect(attach?.body).toEqual({ project: "snake" });
        } finally {
            daemon.close();
        }
    });

    it("starts and switches changes through the daemon, never with git", async () => {
        const daemon = await fake_daemon();
        try {
            const pi = fake_pi();
            register(pi, { env: env_for(daemon.url), job_poll_ms: 5 });
            await run(pi, "change", { command: "start", title: "Fix the button", on: "c1" });
            expect(daemon.requests[0]).toEqual({
                method: "POST",
                path: `/sessions/${DIR}/changes`,
                body: { title: "Fix the button", on: "c1" },
            });
            await run(pi, "change", { command: "switch", id: "c1" });
            const switched = daemon.requests.find((r) => r.path.endsWith("/changes/c1/switch"));
            expect(switched?.method).toBe("POST");
        } finally {
            daemon.close();
        }
        // The prompt names the change that is checked out: the operator's `test locally`
        // can switch the worktrees between two turns.
        const change = { stage: "verifying", needs_human: null, prs: [], on: null };
        const view = {
            stack: { services: [] },
            changes: [
                { ...change, id: "r1", title: "old", branch: "feat/old", state: "merged" },
                { ...change, id: "c1", title: "Exports", branch: "feat/exports", state: "PR open",
                  group: "g1" },
                { ...change, id: "c2", title: "Button", branch: "feat/button", state: "building",
                  current: true },
            ],
            groups: [
                { id: "g1", name: "CSV export", purpose: "Exports for finance",
                  hold: { by: "operator", reason: "other work first", at: "t" } },
            ],
        } as unknown as SessionView;
        const env = read_env(env_for("http://127.0.0.1:1"));
        const section = render_prompt_section(env, load_session_files(env, view));
        expect(section).toContain("Changes of this session:");
        // Each change with its group, so the lead sees what is ungrouped and what is on hold.
        const exports = '- c1 "Exports" · PR open · feat/exports · group "CSV export"';
        expect(section).toContain(`${exports} · ON HOLD: other work first`);
        expect(section).toContain(
            '- c2 "Button" · building · feat/button · no group yet: put it in one with ' +
                "`change` `group` (checked out now)",
        );
        expect(section).not.toContain('"old"');
        // The guard refuses a branch made or switched with git, for the lead and a worker.
        expect(refuse_branch_change("git checkout -b feat/x")).toMatch(/`change` tool/);
        expect(refuse_branch_change("cd app && git switch -c feat/x")).toMatch(/refused/);
        expect(refuse_branch_change("git switch main")).toMatch(/refused/);
        expect(refuse_branch_change("git branch feat/x")).toMatch(/refused/);
        expect(refuse_branch_change("git branch -m old new")).toMatch(/refused/);
        // Reading branches, restoring a file and a scratch repository stay allowed.
        expect(refuse_branch_change("git branch --show-current")).toBeNull();
        expect(refuse_branch_change("git branch -a")).toBeNull();
        expect(refuse_branch_change("git checkout src/a.ts")).toBeNull();
        expect(refuse_branch_change("git checkout -- src/a.ts")).toBeNull();
        expect(refuse_branch_change("git -C /tmp/scratch checkout -b x")).toBeNull();
        expect(refuse_branch_change("git log --oneline")).toBeNull();
    });

    it("writes the session's own stack spec through the daemon, and explains it", async () => {
        const daemon = await fake_daemon();
        try {
            const pi = fake_pi();
            register(pi, { env: env_for(daemon.url), job_poll_ms: 1 });
            const spec = "services:\n  web:\n    runtime: host\n    command: node server.js\n";
            expect(await run(pi, "stack", { command: "define", spec })).toBe(
                "Saved the session's own stack spec. Spin the stack up with `stack` `up`.",
            );
            expect(daemon.requests.at(-1)).toEqual({
                method: "PUT",
                path: `/sessions/${DIR}/stack-spec`,
                body: { spec },
            });
            // A refused spec is the daemon's sentence, so the agent can fix it.
            await expect(run(pi, "stack", { command: "define", spec: `repos: {}\n${spec}` }))
                .rejects.toThrow(
                    "`repos` belongs to a project; a session's own stack spec has no `repos`.",
                );
            const help = await run(pi, "stack", { command: "help" });
            expect(help).toContain("A service runs from `artifacts/`");
            expect(help).toContain("    command: python3 -m http.server $PORT");
            expect(help).toContain(
                'Reference: /repo/docs/STACK_SPEC.md, "A session\'s own stack spec".',
            );
            expect(help.split("\n").length).toBeLessThanOrEqual(18);
        } finally {
            daemon.close();
        }
        // Another agent of the session reads the stack; the write is the lead's.
        const worker = fake_pi();
        register(worker, { env: { ...env_for("http://127.0.0.1:1"), SPINNER_ROLE: "worker" } });
        await expect(run(worker, "stack", { command: "define", spec: "x" })).rejects.toThrow(
            "`stack` `define` is the lead's; ask the lead",
        );
    });

    it("tells the lead what a session without a project has, in five lines", () => {
        const env = read_env(env_for("http://127.0.0.1:1"));
        const section = render_prompt_section(env, load_session_files(env, null));
        const lines = [
            "A session without a project has no worktree, no change and no pull request. Build a",
            "small or one-off ask (a page, a demo, a script, a report) under `artifacts/`: he " +
                "runs it",
            "in the Library. When it needs a server, write the session's own stack spec (`stack`",
            "`help`, `define`), then `stack` `up`. Make a project only when he asks for one.",
            "Never create a GitHub repository unless he asks for one.",
        ].join("\n");
        expect(section).toContain(lines);
        // The five lines they replace were 398 characters; he pays for each on every turn.
        expect(lines.length).toBe(393);
    });

    it("groups a change, holds the group with a reason, and resumes it", async () => {
        const daemon = await fake_daemon();
        const { requests } = daemon;
        const pi = fake_pi();
        register(pi, { env: env_for(daemon.url), job_poll_ms: 1 });
        const grouped = await run(pi, "change", {
            command: "group", id: "c2", group: "Price rule", purpose: "No card without a price",
        });
        expect(requests.at(-1)).toEqual({
            method: "PUT",
            path: `/sessions/${DIR}/changes/c2/group`,
            body: { group: "Price rule", purpose: "No card without a price" },
        });
        // The answer lists the groups first, then each change with its group.
        expect(grouped).toContain('group "Price rule": No card without a price');
        expect(grouped).toContain('c2 "fix: price" · PR open · fix/price · group "Price rule"');

        const held = await run(pi, "change", {
            command: "hold", group: "Price rule", reason: "other work first",
        });
        expect(requests.at(-1)).toEqual({
            method: "PUT",
            path: `/sessions/${DIR}/groups/Price%20rule/hold`,
            body: { reason: "other work first", by: "lead" },
        });
        expect(held).toContain("ON HOLD by lead: other work first");

        await run(pi, "change", { command: "resume", group: "Price rule" });
        expect(requests.at(-1)).toMatchObject({
            method: "DELETE",
            path: `/sessions/${DIR}/groups/Price%20rule/hold`,
        });
        await expect(run(pi, "change", { command: "hold", reason: "x" })).rejects.toThrow(
            /`group` is required/,
        );
        daemon.close();
    });

    it("turns each tool into the route's body on its own session", async () => {
        const daemon = await fake_daemon();
        try {
            const pi = fake_pi();
            register(pi, { env: env_for(daemon.url), job_poll_ms: 5 });
            const section = `/sessions/${DIR}/mission/section`;

            expect(await run(pi, "session_title", { title: "Refunds, end to end" })).toContain(
                "Title set",
            );
            expect(daemon.requests.at(-1)).toEqual({
                method: "PUT",
                path: `/sessions/${DIR}/title?author=lead`,
                body: { title: "Refunds, end to end" },
            });

            await run(pi, "mission_goal", { text: "Ship refunds." });
            expect(daemon.requests.at(-1)).toEqual({
                method: "PUT",
                path: section,
                body: { section: "goal", mode: "replace", text: "Ship refunds.", author: "lead" },
            });

            const items = "API agreed\n- UI done\n";
            await run(pi, "mission_done_when", { command: "set", items });
            expect(daemon.requests.at(-1)?.body).toEqual({
                section: "done_when",
                mode: "replace",
                text: "- [ ] API agreed\n- [ ] UI done",
                author: "lead",
            });
            await run(pi, "mission_done_when", { command: "tick", id: 2 });
            expect(daemon.requests.at(-1)?.body).toEqual({
                section: "done_when",
                mode: "item",
                text: "",
                author: "lead",
                item: { command: "tick", id: 2 },
            });

            await run(pi, "mission_plan", { command: "add", text: "contract", owner: "backend" });
            expect(daemon.requests.at(-1)?.body).toEqual({
                section: "plan",
                mode: "item",
                text: "",
                author: "lead",
                item: { command: "add", text: "contract", owner: "backend" },
            });
            await run(pi, "mission_plan", { command: "add", text: "tests", entry: " 2.3 " });
            expect((daemon.requests.at(-1)?.body as { item: unknown }).item).toEqual({
                command: "add",
                text: "tests",
                entry: "2.3",
            });
            await run(pi, "mission_plan", { command: "reorder", order: "3 1, 2" });
            expect((daemon.requests.at(-1)?.body as { item: unknown }).item).toEqual({
                command: "reorder",
                order: [3, 1, 2],
            });
            await expect(run(pi, "mission_plan", { command: "tick", id: "x" })).rejects.toThrow(
                /`id` must be/,
            );
            await expect(run(pi, "mission_plan", { command: "drop" })).rejects.toThrow(
                /must be one of/,
            );

            const adopted = await run(pi, "adopt", { refs: "backend#4825, other#1" });
            expect(adopted).toContain("refused other#1");
            expect(daemon.requests.find((r) => r.path === `/sessions/${DIR}/adopt`)?.body).toEqual({
                refs: ["backend#4825", "other#1"],
            });
            expect(daemon.requests.filter((r) => r.path === "/jobs/j-7")).toHaveLength(2);

            const added = await run(pi, "agent_add", { name: "backend", repo: "api" });
            expect(added).toContain(`Agent backend started in ${DIR}`);
            expect(added).toContain(
                "The go signal (read the mission and brief, start) is its first turn (started).",
            );
            expect(daemon.requests.at(-1)).toEqual({
                method: "POST",
                path: `/sessions/${DIR}/agents`,
                body: { name: "backend", repo: "api" },
            });
            // A message of the lead's replaces the go signal and the reply says so.
            const custom = await run(pi, "agent_add", { name: "web", message: "Build the form." });
            expect(custom).toContain("Your message is its first turn (started).");
            expect(daemon.requests.at(-1)?.body).toEqual({
                name: "web",
                message: "Build the form.",
            });
            const steered = await run(pi, "agent_steer", { agent: "backend", text: "go" });
            expect(steered).toContain("queued");
            expect(daemon.requests.at(-1)?.path).toBe(`/sessions/${DIR}/agents/backend/steer`);
        } finally {
            daemon.close();
        }
    });

    it("blocks the bash calls the operator keeps", () => {
        const pi = fake_pi();
        register(pi, { env: env_for("") });
        const handler = pi.handlers.get("tool_call")?.[0];
        const verdict = (command: string): ToolCallResult | undefined => {
            const event: ToolCallEvent = { toolName: "bash", input: { command } };
            return handler?.(event as never, { cwd: session_dir, hasUI: false } as never) as
                ToolCallResult | undefined;
        };
        expect(verdict("spinner land s4")?.block).toBe(true);
        expect(verdict("git push")?.reason).toMatch(/the operator must do it/);
        expect(verdict("git commit -m x")).toBeUndefined();
        // The review lead never posts (s016): the review verbs and gh api writes are refused.
        expect(verdict("gh pr review 2 --approve")?.block).toBe(true);
        expect(verdict("gh pr comment 2 --body hi")?.block).toBe(true);
        expect(verdict("gh api -X POST repos/a/b/pulls/2/reviews --input r.json")?.block).toBe(
            true,
        );
        expect(verdict("gh api repos/a/b/pulls/2/reviews --method POST -f body=x")?.block).toBe(
            true,
        );
        expect(verdict("gh api repos/a/b/pulls/2/reviews -f event=COMMENT")?.block).toBe(true);
        expect(verdict("gh api repos/a/b/pulls/2/files --paginate")).toBeUndefined();
        expect(verdict("gh api -X GET repos/a/b/pulls/2")).toBeUndefined();
        expect(verdict("gh pr diff 2")).toBeUndefined();
    });

    it("adds one short project library line only when the session has an agent_path", () => {
        const env = read_env(env_for(""));
        expect(env).not.toBeNull();
        if (env === null) {
            return;
        }
        const none = load_session_files(env, null);
        expect(render_prompt_section(env, none)).not.toContain("Project library");

        const base_view: SessionView = {
            summary: {
                dir: DIR,
                path: session_dir,
                session: {
                    version: 1,
                    id: "s4",
                    slug: "refunds",
                    title: "Refunds",
                    created: "2026-12-08T00:00:00Z",
                    stage: "building",
                    needs_human: null,
                    branch: "feat/refunds",
                    base: "main",
                    repos: {},
                    stack: { state: "none" },
                    agents: {},
                    pipeline: { slack_post: null },
                },
            },
            board: null,
            stack: {
                state: "none",
                project: null,
                database: null,
                services: [],
                observed: null,
                last_job: null,
            },
            agents_running: [],
        };
        const main_only = load_session_files(env, {
            ...base_view,
            library: { repo: "web", path: "docs", source: "main", agent_path: null },
        });
        expect(render_prompt_section(env, main_only)).not.toContain("Project library");

        const wt = load_session_files(env, {
            ...base_view,
            library: {
                repo: "web",
                path: "docs",
                source: "worktree",
                agent_path: "worktrees/web/docs",
            },
        });
        const line = library_prompt_line("worktrees/web/docs");
        expect(line.length).toBeLessThanOrEqual(LIBRARY_LINE_CHARS_MAX);
        const section = render_prompt_section(env, wt);
        expect(section.split("\n").filter((l) => l.includes("Project library"))).toEqual([line]);

        const priv_line = library_prompt_line("/Users/alice/.spinner/library/webshop");
        expect(priv_line.length).toBeLessThanOrEqual(LIBRARY_LINE_CHARS_MAX);
    });
});

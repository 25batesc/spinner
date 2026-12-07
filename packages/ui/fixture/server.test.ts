// Starts the real fixture server on a free port and drives it with fetch and a real WebSocket,
// so the test fails if the routes or the job events stop matching API v1 as the UI uses it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    EVENTS_PATH,
    MODEL_RETRY_PROMPT,
    type AgentTranscriptResponse,
    type CodeChangedResponse,
    type CodeFileResponse,
    type CodeReposResponse,
    type CodeResolveResponse,
    type CodeTreeResponse,
    type CommentsResponse,
    type CostsResponse,
    type HealthResponse,
    type JobResponse,
    type MissionView,
    type SessionFileResponse,
    type SessionFilesResponse,
    type SessionResponse,
    type SessionsResponse,
    type SpinnerEvent,
} from "@spinner/protocol";
import { afterEach, expect, it } from "vitest";
import { WebSocket } from "ws";

import {
    chromeSessions, initialSessions, initialWorkSessions, setupDemoSessions,
} from "./data.ts";
import { FIXTURE_SITE_TOKEN } from "./files.ts";
import { COMPACTED_PCT, FIXTURE_COMMIT, startFixture } from "./server.ts";

const servers: ReturnType<typeof startFixture>[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        server.closeAllConnections();
    }
});

function start(uiDir: string | null = null) {
    const server = startFixture(0, [], uiDir);
    servers.push(server);
    return new Promise<number>((resolve) => {
        server.on("listening", () => resolve((server.address() as AddressInfo).port));
    });
}

it("serves GET /sessions as SessionViews", async () => {
    const port = await start();
    const response = await fetch(`http://127.0.0.1:${port}/sessions`);
    const body = (await response.json()) as SessionsResponse;
    expect(body.sessions.map((s) => s.summary.dir)).toEqual(
        [
            ...setupDemoSessions(),
            ...initialSessions(),
            ...initialWorkSessions(),
            ...chromeSessions(),
        ]
            .map((s) => s.summary.dir),
    );
});

it("runs `up` as a job: 202, job.log lines, job.finished, then a healthy stack", async () => {
    const port = await start();
    const socket = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => socket.on("open", resolve));
    const events: SpinnerEvent[] = [];
    socket.on("message", (data) => events.push(JSON.parse(data.toString()) as SpinnerEvent));

    const response = await fetch(`http://127.0.0.1:${port}/sessions/s001-bootstrap/up`, {
        method: "POST",
    });
    expect(response.status).toBe(202);
    const { job } = (await response.json()) as JobResponse;
    expect(job.action).toBe("up");

    await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
            if (events.some((e) => e.type === "job.finished")) {
                clearInterval(timer);
                resolve();
            }
        }, 50);
    });
    socket.close();
    const types = events.map((e) => e.type);
    expect(types).toContain("job.log");
    expect(types.at(-1)).toBe("job.finished");
    const updated = events.filter((e) => e.type === "session.updated");
    const last = updated.at(-1);
    expect(last?.type === "session.updated" && last.data.stack.state).toBe("up");
});

it("compacts a hosted agent: its figure drops; 409 for an agent it does not host (#45)",
    async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}/sessions/s17-refund-flow`;
    const figure = async (name: string) => {
        const body = (await (await fetch(base)).json()) as SessionResponse;
        return body.session.cost?.agents[name]?.context?.pct;
    };
    expect(await figure("backend")).toBe(45);
    const compact = (name: string) =>
        fetch(`${base}/agents/${name}/compact`, { method: "POST", body: "{}" });
    const done = await compact("backend");
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ ok: true });
    expect(await figure("backend")).toBe(COMPACTED_PCT);
    // The frontend agent is not hosted: the daemon refuses, and the figure stays unknown.
    const refused = await compact("frontend");
    expect(refused.status).toBe(409);
    expect(await figure("frontend")).toBeUndefined();
});

it("shows a compaction: the transcript says so, then the event ends it and the figure drops",
    async () => {
    const port = await start();
    const at = `http://127.0.0.1:${port}`;
    const socket = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => socket.on("open", resolve));
    const events: SpinnerEvent[] = [];
    socket.on("message", (data) => events.push(JSON.parse(String(data)) as SpinnerEvent));
    const set = (on: boolean) => fetch(`${at}/fixture/compacting`, {
        method: "POST", body: JSON.stringify({ session: "s17-refund-flow", agent: "lead", on }),
    });
    const transcript = async () => {
        const page = await fetch(`${at}/sessions/s17-refund-flow/agents/lead/transcript`);
        return (await page.json()) as AgentTranscriptResponse;
    };
    expect((await transcript()).compacting).toBe(false);
    expect((await set(true)).status).toBe(200);
    expect((await transcript()).compacting).toBe(true);
    // A second start has nothing to change.
    expect((await set(true)).status).toBe(409);
    expect((await set(false)).status).toBe(200);
    expect((await transcript()).compacting).toBe(false);
    const session = await fetch(`${at}/sessions/s17-refund-flow`);
    const body = (await session.json()) as SessionResponse;
    expect(body.session.cost?.agents["lead"]?.context?.pct).toBe(COMPACTED_PCT);
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.close();
    const kinds = events.flatMap((event) =>
        event.type === "agent.event" ? [event.event.type] : []);
    expect(kinds).toEqual(["compaction_start", "compaction_end"]);
});

it("plays a turn in time: a message sent into it waits for the tool call, then is taken in",
    async () => {
    const port = await start();
    const at = `http://127.0.0.1:${port}`;
    const agent = `${at}/sessions/s17-refund-flow/agents/backend`;
    const post = (path: string, body: Record<string, unknown>) =>
        fetch(path, { method: "POST", body: JSON.stringify(body) });
    const transcript = async () =>
        (await (await fetch(`${agent}/transcript`)).json()) as AgentTranscriptResponse;
    const view = async () => {
        const found = await fetch(`${at}/sessions/s17-refund-flow`);
        return ((await found.json()) as SessionResponse).session;
    };
    const before = (await transcript()).events.length;
    expect((await post(`${at}/fixture/turn`, { session: "s17-refund-flow" })).status).toBe(400);
    const played = await post(`${at}/fixture/turn`, {
        session: "s17-refund-flow", agent: "backend", prompt: "run the tests",
        steps: [
            { say: "I run them.", tools: [{ name: "bash", command: "pnpm test", ms: 150 }] },
            { say: "Hello." },
        ],
    });
    expect(played.status).toBe(200);
    // While the tool call runs, the session view says the agent works and what runs.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const during = await view();
    expect(during.summary.session.agents["backend"]?.process).toBe("running");
    expect(during.activity?.["backend"]).toMatchObject({
        kind: "tool", tool: "bash", summary: "pnpm test",
    });
    // As pi: the message is kept until the running tool call ended.
    const steered = await post(`${agent}/steer`, { text: "hello", source: "operator" });
    expect(await steered.json()).toEqual({ ok: true, disposition: "queued" });
    // A second turn of the same agent does not start over the first.
    const twice = await post(`${at}/fixture/turn`, {
        session: "s17-refund-flow", agent: "backend", steps: [{ say: "x" }],
    });
    expect(twice.status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const texts = (await transcript()).events.slice(before).flatMap((event) =>
        event.type === "message_end" && event.message.role === "user"
            ? [String(event.message.content)]
            : []);
    expect(texts).toEqual(["run the tests", "hello"]);
    const after = await view();
    expect(after.summary.session.agents["backend"]?.process).toBe("idle");
    expect(after.activity?.["backend"]).toBeUndefined();
});

it("plays a turn that ends on a model error, the wait after it, and its end", async () => {
    const port = await start();
    const at = `http://127.0.0.1:${port}`;
    const agent = `${at}/sessions/s211-solo-note/agents/lead`;
    const post = (url: string, body: unknown) =>
        fetch(url, { method: "POST", body: JSON.stringify(body) });
    const lead = async () => {
        const found = await fetch(`${at}/sessions/s211-solo-note`);
        const session = ((await found.json()) as SessionResponse).session;
        return {
            process: session.summary.session.agents["lead"]?.process,
            error: session.activity?.["lead"]?.model_error,
        };
    };
    const then = { try_in_ms: 60_000, steps: [{ say: "Yes." }] };
    const refused = { fails: 2, wait_ms: 10, then };
    const played = await post(`${at}/fixture/turn`, {
        session: "s211-solo-note", agent: "lead", prompt: "are you there?",
        steps: [{ refuse: refused }],
    });
    expect(played.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // As the daemon: the agent is in no turn, and the view says when the next try is.
    expect(await lead()).toMatchObject({ process: "idle", error: { state: "scheduled" } });
    expect((await post(`${agent}/model-retry`, { command: "stop" })).status).toBe(200);
    expect((await lead()).error).toMatchObject({ state: "ended", why: "stopped" });
    expect((await post(`${agent}/model-retry`, { command: "now" })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await lead()).toEqual({ process: "idle", error: undefined });
    const page = (await (await fetch(`${agent}/transcript`)).json()) as AgentTranscriptResponse;
    const said = page.events.flatMap((event) =>
        event.type === "message_end" && event.message.role !== "toolResult"
            ? [JSON.stringify(event.message.content)]
            : []);
    expect(said.slice(-5)).toEqual([
        '"are you there?"', "[]", "[]", `"${MODEL_RETRY_PROMPT}"`,
        '[{"type":"text","text":"Yes."}]',
    ]);
});

it("saves a file attached in the chat box and answers where it is", async () => {
    const port = await start();
    const saved = await fetch(`http://127.0.0.1:${port}/sessions/s17-refund-flow/uploads`, {
        method: "POST", body: JSON.stringify({ name: "orders.csv", data: "YQ==" }),
    });
    expect(await saved.json()).toEqual({ name: "orders.csv", path: "uploads/orders.csv" });
});

it("holds a message sent to an agent that compacts, and says so", async () => {
    const port = await start();
    const at = `http://127.0.0.1:${port}`;
    const post = (path: string, body: Record<string, unknown>) =>
        fetch(`${at}${path}`, { method: "POST", body: JSON.stringify(body) });
    await post("/fixture/compacting", { session: "s17-refund-flow", agent: "backend", on: true });
    const sent = await post("/sessions/s17-refund-flow/agents/backend/prompt", {
        text: "one more thing", source: "operator",
    });
    expect(await sent.json()).toEqual({ ok: true, disposition: "held" });
});

it("merges the next open pull request of a group, one a call, until none is left", async () => {
    const port = await start();
    const at = `http://127.0.0.1:${port}`;
    const merged = async () => {
        const session = await fetch(`${at}/sessions/s17-refund-flow`);
        const body = (await session.json()) as SessionResponse;
        return (body.session.changes ?? [])
            .filter((change) => (change.group ?? null) !== null)
            .flatMap((change) => change.prs)
            .filter((pr) => pr.state === "merged").length;
    };
    const next = () => fetch(`${at}/fixture/merge-next`, {
        method: "POST", body: JSON.stringify({ session: "s17-refund-flow" }),
    });
    const before = await merged();
    expect((await next()).status).toBe(200);
    expect(await merged()).toBe(before + 1);
    let calls = 0;
    while ((await next()).status === 200 && calls < 20) {
        calls += 1;
    }
    expect(calls).toBeGreaterThan(0);
    expect((await next()).status).toBe(409);
    // A session with no group has no pull request to merge.
    const none = await fetch(`${at}/fixture/merge-next`, {
        method: "POST", body: JSON.stringify({ session: "s001-bootstrap" }),
    });
    expect(none.status).toBe(409);
});

it("refuses post without confirm and runs it with it", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}/sessions/s17-refund-flow`;
    const send = (route: string, body: unknown) =>
        fetch(`${base}/${route}`, { method: "POST", body: JSON.stringify(body) });
    expect((await send("post", {})).status).toBe(400);
    expect((await send("post", { confirm: true })).status).toBe(202);
    const preview = (await (await fetch(`${base}/post`)).json()) as { post: { text: string } };
    expect(preview.post.text).toContain("web#412");
});

it("refuses approve without confirm and previews the head", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}/sessions/s17-refund-flow`;
    const send = (body: unknown) =>
        fetch(`${base}/approve`, { method: "POST", body: JSON.stringify(body) });
    expect((await send({})).status).toBe(400);
    const preview = (await (await fetch(`${base}/approve`)).json()) as {
        approve: { as: string; prs: { repo: string; blocked: string | null }[] };
    };
    expect(preview.approve.as).toBe("operator");
    const web = preview.approve.prs.find((pr) => pr.repo === "web");
    expect(web?.blocked).toBeNull();
    expect((await send({ confirm: true })).status).toBe(202);
});

it("rewrites one mission section and keeps the rest", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}/sessions/s17-refund-flow/mission`;
    await fetch(`${base}/section`, {
        method: "PUT",
        body: JSON.stringify({
            section: "goal", mode: "replace", text: "New goal.", author: "operator",
        }),
    });
    const text = await (await fetch(base)).text();
    expect(text).toContain("## Goal\nNew goal.\n\n## Done when");
    expect(text).toContain("refund button works");
});

it("a write to another section leaves an old Open questions block in place", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}/sessions/s17-refund-flow/mission`;
    const before = await (await fetch(base)).text();
    const startAt = before.indexOf("## Open questions\n");
    const endAt = before.indexOf("\n## Log\n");
    const block = before.slice(startAt, endAt);
    expect(block).toContain("partial refunds");
    const written = await fetch(`${base}/section`, {
        method: "PUT",
        body: JSON.stringify({
            section: "goal", mode: "replace", text: "New goal.", author: "operator",
        }),
    });
    expect(written.status).toBe(200);
    const after = await (await fetch(base)).text();
    expect(after.slice(after.indexOf("## Open questions\n"), after.indexOf("\n## Log\n")))
        .toBe(block);
    const view = (await (await fetch(`${base}/view`)).json()) as { view: MissionView };
    expect(view.view.goal).toBe("New goal.");
    expect("questions" in view.view).toBe(false);
});

it("GET /costs: 30 days by default, grouped by week on request, 400 for a bad span", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}`;
    const byDay = (await (await fetch(`${base}/costs`)).json()) as CostsResponse;
    expect(byDay.group).toBe("day");
    // Two days of the month cost nothing, so the list is short of 30 by at most two.
    expect(byDay.by_period.length).toBeGreaterThanOrEqual(28);
    expect(byDay.by_period.length).toBeLessThanOrEqual(30);
    // The 7th and the 21st cost nothing and are left out, so when `from` lands on one of
    // them the first period is the day after.
    const firstPeriod = byDay.by_period[0]?.period ?? "";
    expect([byDay.from, dayAfter(byDay.from)]).toContain(firstPeriod);
    expect(byDay.total.usd).toBeGreaterThan(0);
    expect(byDay.by_session.map((row) => row.dir)).toContain("operator");
    expect(byDay.by_session[0]?.usd ?? 0).toBeGreaterThanOrEqual(byDay.by_session[1]?.usd ?? 0);
    const byWeek = (await (await fetch(`${base}/costs?group=week`)).json()) as CostsResponse;
    expect(byWeek.by_period.length).toBeGreaterThanOrEqual(5);
    expect(byWeek.by_period.length).toBeLessThanOrEqual(6);
    expect(Math.abs(byWeek.total.usd - byDay.total.usd)).toBeLessThan(1e-6);
    const bad = await fetch(`${base}/costs?from=2026-01-01&to=2025-01-01`);
    expect(bad.status).toBe(400);
    const long = await fetch(`${base}/costs?from=2024-01-01&to=2026-01-01`);
    expect(long.status).toBe(400);
    const sessions = (await (await fetch(`${base}/sessions`)).json()) as SessionsResponse;
    const refund = sessions.sessions.find((s) => s.summary.dir === "s17-refund-flow");
    expect(refund?.cost?.usd).toBeGreaterThan(0);
    expect(Object.keys(refund?.cost?.agents ?? {})).toEqual([
        "lead", "backend", "frontend", "worker",
    ]);
    expect(refund?.cost?.agents["lead"]?.model).toBe("anthropic/claude-fable-5-1");
    expect(refund?.cost?.agents["backend"]?.model).toBe("anthropic/claude-sonnet-5-5");
    expect(sessions.sessions.find((s) => s.summary.dir === "s001-bootstrap")?.cost?.usd).toBe(0);
});

it("serves the lead's six subagents and the transcript of one", async () => {
    // Only the critic step has a transcript, so the other steps and an unknown run answer
    // 404 as the daemon does.
    const base = `http://127.0.0.1:${await start()}`;
    const dir = "s213-csv-seeded";
    const seeded = ((await (await fetch(`${base}/sessions/${dir}`)).json()) as SessionResponse)
        .session;
    expect(seeded.subagents?.map((item) => item.state)).toEqual([
        "done", "stopped", "running", "running", "failed", "queued",
    ]);
    const events = (step: string, run = "e5f6a7b8") =>
        fetch(`${base}/sessions/${dir}/subagents/${run}/${step}/events`);
    const found = await events("0");
    expect(found.status).toBe(200);
    const body = (await found.json()) as { events: { type: string }[] };
    expect(body.events.map((event) => event.type)).toEqual([
        "message_end", "message_end", "message_end", "message_end",
    ]);
    expect((await events("1")).status).toBe(404);
    expect((await events("0", "unknown")).status).toBe(404);
});

it("serves a session's code read-only: the tree, a file, the changes, the links", async () => {
    const at = `http://127.0.0.1:${await start()}/sessions/s17-refund-flow`;
    const get = async <Body>(path: string): Promise<Body> =>
        (await (await fetch(`${at}${path}`)).json()) as Body;
    const root = await get<CodeReposResponse>("/code");
    expect(root.repos.map((repo) => repo.key)).toEqual(["web", "api"]);
    const top = await get<CodeTreeResponse>("/code/web/tree?path=");
    expect(top.entries.map((entry) => entry.name)).toEqual(
        ["docs", "src", ".gitignore", "package.json", "README.md"]);
    const layers = await get<CodeTreeResponse>("/code/web/tree?path=src");
    expect(layers.entries.map((entry) => entry.name)).toEqual(
        ["application", "domain", "infrastructure", "presentation"]);
    // The secret file is in the repo and is never listed and never served.
    expect((await fetch(`${at}/code/web/file?path=.env`)).status).toBe(403);
    const tile = await get<CodeFileResponse>("/code/web/file?path=src/domain/world/tile.ts");
    expect(tile.text.split("\n")[13]).toBe("export function stepCost(tile: Tile): number {");
    const changed = await get<CodeChangedResponse>("/code/web/changed");
    expect(changed.files.map((file) => file.change)).toEqual(["added", "deleted", "modified"]);
    const resolved = await fetch(`${at}/code/resolve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ candidates: ["src/domain", "api:README.md:2", ".env", "no/where"] }),
    });
    const { found } = (await resolved.json()) as CodeResolveResponse;
    expect(found.map((item) => [item.repo, item.path, item.kind, item.first])).toEqual([
        ["web", "src/domain", "dir", null], ["api", "README.md", "file", 2],
    ]);
    // The session starts with one comment on lines of its code.
    const listed = await get<CommentsResponse>("/comments");
    expect(listed.comments.map((item) => [item.id, item.anchor.kind])).toEqual([["c1", "code"]]);
});

it("serves a session's files, saves an edit and keeps a comment thread", async () => {
    const at = `http://127.0.0.1:${await start()}/sessions/s213-csv-seeded`;
    const send = (method: string, path: string, body: unknown) =>
        fetch(`${at}${path}`, {
            method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
    const tree = (await (await fetch(`${at}/files`)).json()) as SessionFilesResponse;
    expect(tree.entries.map((entry) => entry.path)).toEqual(expect.arrayContaining([
        "MISSION.md", "egm", "egm/concepts_brief.md", "egm/reviews/critic_report.md",
    ]));
    const path = "egm/concepts_brief.md";
    const file = (await (await fetch(`${at}/files/text?path=${path}`)).json()) as
        SessionFileResponse;
    expect(file.text).toContain("# CSV export: concepts");
    const saved = await send("PUT", "/files/text", { path, text: "# New\n", mtime: file.mtime });
    expect(saved.status).toBe(200);
    // The page still holds the first version: the fixture refuses as the daemon does.
    const stale = await send("PUT", "/files/text", { path, text: "x", mtime: file.mtime });
    expect(stale.status).toBe(409);
    expect((await fetch(`${at}/files/text?path=egm/none.md`)).status).toBe(404);
    const anchor = { kind: "doc", path, quote: "New", heading: null, line: null };
    const made = await send("POST", "/comments", { agent: "lead", text: "Shorter.", anchor });
    expect(made.status).toBe(201);
    await send("POST", "/comments/c1/resolve", {});
    const listed = (await (await fetch(`${at}/comments`)).json()) as CommentsResponse;
    expect(listed.comments.map((item) => [item.id, item.state])).toEqual([["c1", "resolved"]]);
});

it("serves a fake terminal: a place, an echoed line and an exit", async () => {
    const port = await start();
    const dir = "s001-bootstrap";
    const created = await fetch(`http://127.0.0.1:${port}/sessions/${dir}/terminals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ where: "session" }),
    });
    expect(created.status).toBe(201);
    const { terminal } = (await created.json()) as { terminal: { id: string } };
    const socket = new WebSocket(
        `ws://127.0.0.1:${port}/sessions/${dir}/terminals/${terminal.id}/socket`,
    );
    const frames: string[] = [];
    socket.on("message", (data, isBinary) => {
        frames.push(isBinary ? data.toString() : `text:${data.toString()}`);
    });
    await new Promise((resolve) => socket.on("open", resolve));
    socket.send(Buffer.from("hello\nexit\n"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(frames.join("")).toContain("hello");
    expect(frames.join("")).toContain("replay_done");
    expect(frames.join("")).toContain("\"type\":\"exit\"");
    socket.close();
});

it("serves a site file only under the fixture token", async () => {
    const port = await start();
    const dir = "s001-bootstrap";
    const base = `http://127.0.0.1:${port}/sessions/${dir}/files/site`;
    const view = (await (await fetch(`http://127.0.0.1:${port}/sessions/${dir}`)).json()) as {
        session: { files_site_token?: string };
    };
    expect(view.session.files_site_token).toBe(FIXTURE_SITE_TOKEN);
    const found = await fetch(`${base}/${FIXTURE_SITE_TOKEN}/MISSION.md`);
    expect(found.status).toBe(200);
    expect((await fetch(`${base}/MISSION.md`)).status).toBe(404);
    expect((await fetch(`${base}/${"ab".repeat(16)}/MISSION.md`)).status).toBe(404);
});

/** The `YYYY-MM-DD` of the local day after `day`. */
function dayAfter(day: string): string {
    const [y, m, d] = day.split("-").map(Number);
    const next = new Date(y ?? 0, (m ?? 1) - 1, (d ?? 1) + 1);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
}

it("empties the home for the first run: no session, no archive, until a restart", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}`;
    const before: SessionsResponse = await (await fetch(`${base}/sessions`)).json();
    expect(before.sessions.length).toBeGreaterThan(0);
    expect((await fetch(`${base}/fixture/empty`, { method: "POST" })).status).toBe(200);
    expect(await (await fetch(`${base}/sessions`)).json()).toEqual({ sessions: [] });
    expect(await (await fetch(`${base}/archive`)).json()).toEqual({ sessions: [] });
});

/** Resolves when the socket has closed. */
function closed(socket: WebSocket): Promise<void> {
    return new Promise((resolve) => socket.on("close", () => resolve()));
}

async function commitOf(base: string): Promise<string | null> {
    const health: HealthResponse = await (await fetch(`${base}/health`)).json();
    return health.build.commit;
}

it("plays a restart on a new build: the sockets drop and /health names the commit", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}`;
    expect(await commitOf(base)).toBe(FIXTURE_COMMIT);
    const socket = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => socket.on("open", resolve));
    const dropped = closed(socket);

    const answer = await fetch(`${base}/fixture/build`, {
        method: "POST", body: JSON.stringify({ commit: "b7d9c20" }),
    });
    expect(await answer.json()).toEqual({ ok: true, commit: "b7d9c20" });
    await dropped;
    expect(await commitOf(base)).toBe("b7d9c20");

    // The page's socket comes back at once: the daemon is up on the new build.
    const again = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => again.on("open", resolve));
    again.close();
});

it("plays a restart on the same build, and is away for as long as it is told", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}`;
    const socket = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => socket.on("open", resolve));
    const dropped = closed(socket);
    const before: HealthResponse = await (await fetch(`${base}/health`)).json();

    const answer = await fetch(`${base}/fixture/build`, {
        method: "POST", body: JSON.stringify({ away_ms: 400 }),
    });
    expect(answer.status).toBe(200);
    await dropped;
    await expect(fetch(`${base}/health`)).rejects.toThrow();
    const refused = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => refused.on("error", resolve));

    await new Promise((resolve) => setTimeout(resolve, 450));
    const after: HealthResponse = await (await fetch(`${base}/health`)).json();
    expect(after.build.commit).toBe(before.build.commit);
    expect(after.started).not.toBe(before.started);
});

it("refuses a restart that would be away for longer than its bound", async () => {
    const port = await start();
    const answer = await fetch(`http://127.0.0.1:${port}/fixture/build`, {
        method: "POST", body: JSON.stringify({ away_ms: 3_600_000 }),
    });
    expect(answer.status).toBe(400);
});

it("holds a prompt's answer for as long as it is told, then answers as before", async () => {
    const port = await start();
    const base = `http://127.0.0.1:${port}`;
    const held = await fetch(`${base}/fixture/slow-prompt`, {
        method: "POST", body: JSON.stringify({ ms: 300 }),
    });
    expect(held.status).toBe(200);
    const asked = Date.now();
    const answer = await fetch(`${base}/sessions/s17-refund-flow/agents/lead/prompt`, {
        method: "POST", body: JSON.stringify({ text: "go", source: "operator" }),
    });
    expect(answer.status).toBe(200);
    expect(Date.now() - asked).toBeGreaterThanOrEqual(290);
    expect((await fetch(`${base}/fixture/slow-prompt`, {
        method: "POST", body: JSON.stringify({ ms: -1 }),
    })).status).toBe(400);
});

/** The body of `/` asked for under another host name: `fetch` does not send a `Host`. */
function pageOn(port: number, host: string): Promise<string> {
    return new Promise((resolve, reject) => {
        get({ host: "127.0.0.1", port, path: "/", headers: { host } }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => resolve(Buffer.concat(chunks).toString()));
        }).on("error", reject);
    });
}

it("serves the built UI from a directory it is started with, only on its own host", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spinner-fixture-ui-"));
    try {
        mkdirSync(join(dir, "assets"));
        writeFileSync(join(dir, "index.html"), "<!doctype html><title>built</title>");
        writeFileSync(join(dir, "assets", "index-abc.js"), "export {};");
        const port = await start(dir);
        const base = `http://127.0.0.1:${port}`;

        const page = await fetch(`${base}/`);
        expect(await page.text()).toContain("<title>built</title>");
        expect(page.headers.get("content-type")).toContain("text/html");
        expect(page.headers.get("cache-control")).toBe("no-cache");
        const script = await fetch(`${base}/assets/index-abc.js`);
        expect(script.headers.get("content-type")).toContain("text/javascript");
        expect(script.headers.get("cache-control")).toContain("immutable");

        // The API stays the fixture's, and so does a session's preview on its own host.
        expect((await fetch(`${base}/health`)).headers.get("content-type"))
            .toBe("application/json");
        expect(await pageOn(port, "web.s17.localhost")).not.toContain("<title>built</title>");
        // A path that leaves the directory is not a file of the UI.
        const outside = await fetch(`${base}/..%2F..%2Fetc%2Fhosts`);
        expect(outside.headers.get("cache-control")).toBeNull();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

it("serves no page of the UI when it is started without a directory", async () => {
    const port = await start();
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(page.headers.get("cache-control")).toBeNull();
    expect(await page.text()).toContain("127.0.0.1");
});

it("renames a project as the daemon does: blockers, refusals, the event, the sessions",
    async () => {
    const port = await start();
    const at = `http://127.0.0.1:${port}`;
    const socket = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`);
    await new Promise((resolve) => socket.on("open", resolve));
    const events: SpinnerEvent[] = [];
    socket.on("message", (data) => events.push(JSON.parse(String(data)) as SpinnerEvent));
    const post = (path: string, body: object) =>
        fetch(`${at}${path}`, { method: "POST", body: JSON.stringify(body) });
    const blocker = 'The agent lead of "Refund flow" is working; wait for its turn to end.';
    await post("/fixture/rename-blocker", { project: "webshop", blockers: [blocker] });
    expect(await (await fetch(`${at}/projects/webshop/rename`)).json())
        .toEqual({ blockers: [blocker] });
    const blocked = await post("/projects/webshop/rename", { to: "storefront" });
    expect([blocked.status, await blocked.json()])
        .toEqual([409, { error: blocker, blockers: [blocker] }]);

    await post("/fixture/rename-blocker", { project: "webshop", blockers: [] });
    expect((await post("/projects/webshop/rename", { to: "Store Front" })).status).toBe(400);
    expect((await post("/projects/webshop/rename", { to: "atlas" })).status).toBe(409);
    expect((await post("/projects/sample-stack/rename", { to: "storefront" })).status).toBe(409);
    const renamed = await post("/projects/webshop/rename", { to: "storefront" });
    expect(renamed.status).toBe(200);
    expect((await fetch(`${at}/projects/webshop`)).status).toBe(404);
    const listed = (await (await fetch(`${at}/sessions`)).json()) as SessionsResponse;
    const projects = listed.sessions.map((view) => view.summary.session.project);
    expect(projects).toContain("storefront");
    expect(projects).not.toContain("webshop");
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.close();
    expect(events.find((event) => event.type === "project.renamed")).toMatchObject({
        from: "webshop", to: "storefront",
        to_path: "/home/fixture/.spinner/projects/storefront/spinner.yaml",
    });
    expect(events.some((event) => event.type === "session.updated" &&
        event.data.summary.session.project === "storefront")).toBe(true);
});

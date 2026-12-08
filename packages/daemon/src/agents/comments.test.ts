// Goal: the operator's preview comment reaches the agent with its screenshot as an image, its
// record keeps no secret, and the thread moves between the two sides as the protocol says,
// with `needs_human` naming a comment that waits on the operator. Method: a daemon on a
// temporary home with the fake pi on the rpc harness (it echoes how many image bytes a prompt
// carried); every step goes through the HTTP routes, and the checks read the records on
// disk, `session.yaml` and the events.
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type {
    AttachmentResponse,
    CommentResponse,
    CommentsResponse,
    DeleteCommentResponse,
    PreviewAnchor,
    SendCommentDraftsResponse,
    SessionSummary,
    SpinnerEvent,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, read_session } from "../store/session-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
/** A 1×1 PNG. */
const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQ" +
        "AAAABJRU5ErkJggg==",
    "base64",
);
const SECRET_NAME = "SPINNER_COMMENTS_TEST_API_KEY";
const SECRET = "sk-comment-secret-123";

let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let events: SpinnerEvent[];
let client: WebSocket;
let summary: SessionSummary;

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    process.env[SECRET_NAME] = SECRET;
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-comments-")) });
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        pi: FAKE_PI,
    });
    base = `http://127.0.0.1:${daemon.port}`;
    summary = create_session(home, { title: "Alpha" });
    mkdirSync(join(summary.path, "agents", "lead"), { recursive: true });
    writeFileSync(join(summary.path, "agents", "lead", "BRIEF.md"), "# lead\n");
    events = [];
    client = new WebSocket(`ws://127.0.0.1:${daemon.port}/events`);
    client.on("message", (raw) => events.push(JSON.parse(String(raw)) as SpinnerEvent));
    await new Promise((done) => client.once("open", done));
});

afterEach(async () => {
    client.close();
    await daemon.close();
    rmSync(home.root, { recursive: true, force: true });
    delete process.env[SECRET_NAME];
});

function post(path: string, body?: unknown): Promise<Response> {
    return fetch(`${base}/sessions/${summary.dir}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/** Polls `check` until it is true, at most 3 s. */
async function until(check: () => boolean): Promise<void> {
    for (let poll = 0; poll < 150; poll += 1) {
        if (check()) {
            return;
        }
        await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error("condition not met in time");
}

/** The fake pi's `echo: …` texts, in order. */
function echoes(): string[] {
    const texts: string[] = [];
    for (const event of events) {
        if (event.type !== "agent.event" || event.event.type !== "message_end") {
            continue;
        }
        if (event.event.message.role !== "assistant") {
            continue;
        }
        const first = event.event.message.content[0];
        if (first !== undefined && first.type === "text") {
            texts.push(first.text);
        }
    }
    return texts;
}

function anchor(screenshot: string | null): PreviewAnchor {
    return {
        kind: "preview",
        service: "admin",
        url: `http://admin.s1.localhost/refunds?tab=2&token=${SECRET}`,
        selector: "#queue > li:nth-of-type(2)",
        text: "Refund 41",
        component: "RefundRow",
        source: "src/RefundQueue.tsx:41",
        rect: { x: 10.4, y: 20, width: 300, height: 40 },
        screenshot,
        console_errors: [`TypeError at fetch with key ${SECRET}`],
    };
}

async function upload(): Promise<AttachmentResponse> {
    const body = { mime: "image/png", data: PNG.toString("base64") };
    const response = await post("/attachments", body);
    expect(response.status).toBe(201);
    return (await response.json()) as AttachmentResponse;
}

async function needs_human(): Promise<string | null> {
    const read = read_session(home, summary.dir);
    if (!read.ok) {
        throw new Error(read.error);
    }
    return read.summary.session.needs_human;
}

describe("attachments", () => {
    it("saves a PNG under artifacts/comments and serves it back", async () => {
        const saved = await upload();
        expect(saved.path).toBe(`artifacts/comments/${saved.name}`);
        expect(readFileSync(join(summary.path, saved.path)).equals(PNG)).toBe(true);
        const served = await fetch(`${base}/sessions/${summary.dir}/attachments/${saved.name}`);
        expect(served.status).toBe(200);
        expect(served.headers.get("content-type")).toBe("image/png");
        expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);
    });

    it("refuses a body that is not a PNG, and a name it did not give", async () => {
        const text = Buffer.from("hello").toString("base64");
        expect((await post("/attachments", { mime: "image/png", data: text })).status).toBe(400);
        const jpeg = { mime: "image/jpeg", data: PNG.toString("base64") };
        expect((await post("/attachments", jpeg)).status).toBe(400);
        const sneaky = `${base}/sessions/${summary.dir}/attachments/..%2Fsession.yaml`;
        const missing = await fetch(sneaky);
        expect(missing.status).toBe(404);
    });
});

describe("doc comments", () => {
    it("sends a comment on a session file with its path, line and selected text", async () => {
        const added = await post("/agents", { name: "lead", message: "ready" });
        expect(added.status).toBe(201);
        await until(() => echoes().length === 1);
        mkdirSync(join(summary.path, "egm"), { recursive: true });
        const doc = "# Draft\n\n## Overview\n\nThe poller reads every session.\n";
        writeFileSync(join(summary.path, "egm", "design_draft.md"), doc);

        const created = await post("/comments", {
            agent: "lead",
            text: "Only the focused session, please.",
            // The page's `line` is not trusted: the daemon finds it in the file.
            anchor: {
                kind: "doc",
                path: "egm/design_draft.md",
                quote: `The poller reads every session. ${SECRET}`,
                heading: "Overview",
                line: 99,
            },
        });
        expect(created.status).toBe(201);
        const { comment } = (await created.json()) as CommentResponse;
        expect(comment.anchor).toMatchObject({ kind: "doc", heading: "Overview", line: 5 });
        await until(() => echoes().length === 2);
        const prompt = echoes()[1] ?? "";
        expect(prompt).toContain("Doc comment c1 from operator on egm/design_draft.md · Overview");
        expect(prompt).toContain("/egm/design_draft.md\n- line: 5");
        expect(prompt).toContain("Only the focused session, please.");
        expect(prompt).not.toContain(SECRET);

        // The agent answers; the operator's needs-you line names the file.
        await post("/comments/c1/suggest-resolve", { author: "lead", text: "Changed." });
        expect(await needs_human()).toBe(
            "answer doc comment c1 on egm/design_draft.md · Overview",
        );
        expect((await post("/comments/c1/resolve")).status).toBe(200);
        expect(await needs_human()).toBeNull();

        // A file the Files view does not serve cannot be commented on.
        const refused: Array<[string, number]> = [
            ["egm/missing.md", 404],
            ["../session.yaml", 400],
            ["worktrees/backend/README.md", 400],
        ];
        for (const [path, status] of refused) {
            const anchor = { kind: "doc", path, quote: "", heading: null };
            const response = await post("/comments", { agent: "lead", text: "x", anchor });
            expect([path, response.status]).toEqual([path, status]);
        }
    });
});

describe("preview comments", () => {
    it("sends the comment with the image, keeps secrets out, and moves the thread", async () => {
        const added = await post("/agents", { name: "lead", message: "ready" });
        expect(added.status).toBe(201);
        await until(() => echoes().length === 1);
        const shot = await upload();

        const created = await post("/comments", {
            agent: "lead",
            text: `Make the amount bold; my key is ${SECRET}`,
            anchor: anchor(shot.path),
        });
        expect(created.status).toBe(201);
        const { comment, delivered } = (await created.json()) as CommentResponse;
        expect(comment.id).toBe("c1");
        expect(delivered).toBe("started");
        expect(comment).toMatchObject({ state: "open", waiting_on: "agent", agent: "lead" });

        // The agent's prompt: the text, the place and the image bytes.
        await until(() => echoes().length === 2);
        const prompt = echoes()[1] ?? "";
        expect(prompt).toContain("Preview comment c1 from operator on admin /refunds");
        expect(prompt).toContain("- component: RefundRow");
        expect(prompt).toContain(`- screenshot: ${join(summary.path, shot.path)}`);
        expect(prompt).toContain(`[1 image(s) of ${PNG.length} bytes]`);

        // The record on disk keeps no secret value, in the URL, the text or the errors.
        const record = readFileSync(join(summary.path, "artifacts", "comments", "c1.json"), "utf8");
        expect(record).not.toContain(SECRET);
        expect(record).toContain(`[redacted:${SECRET_NAME}]`);
        expect(record).toContain("token=%5Bredacted%5D");
        expect(prompt).not.toContain(SECRET);
        expect(events.some((e) => e.type === "comment.updated" && e.id === "c1")).toBe(true);

        // The agent answers: the comment now waits on the operator, who sees it as needs-you.
        const replied = await post("/comments/c1/reply", { author: "lead", text: "Which one?" });
        expect(((await replied.json()) as CommentResponse).comment.waiting_on).toBe("operator");
        expect(await needs_human()).toBe(
            "answer preview comment c1 on admin /refunds?tab=2&token=%5Bredacted%5D · RefundRow",
        );

        // The operator answers: it goes to the agent and waits on it again.
        const answered = await post("/comments/c1/reply", { text: "The second row." });
        const back = (await answered.json()) as CommentResponse;
        expect(back.comment).toMatchObject({ state: "open", waiting_on: "agent" });
        expect(back.delivered).toBeDefined();
        await until(() => echoes().some((text) => text.includes("The second row.")));
        expect(await needs_human()).toBeNull();

        // Only an agent suggests; only the operator resolves.
        expect((await post("/comments/c1/suggest-resolve", { text: "done" })).status).toBe(400);
        const suggested = await post("/comments/c1/suggest-resolve", {
            author: "lead",
            text: "Bold since a1b2c3.",
        });
        expect(((await suggested.json()) as CommentResponse).comment.state).toBe("suggested");
        expect(await needs_human()).toMatch(/^answer preview comment c1/);
        const resolved = await post("/comments/c1/resolve");
        expect(((await resolved.json()) as CommentResponse).comment.state).toBe("resolved");
        expect(await needs_human()).toBeNull();
        expect((await post("/comments/c1/reply", { text: "more" })).status).toBe(409);

        const listed = await fetch(`${base}/sessions/${summary.dir}/comments`);
        const { comments } = (await listed.json()) as CommentsResponse;
        expect(comments.map((entry) => entry.messages.length)).toEqual([4]);
    });

    it("keeps the text for a stopped agent; refuses an unknown one or a bad anchor", async () => {
        const nobody = { agent: "nobody", text: "x", anchor: anchor(null) };
        const unknown = await post("/comments", nobody);
        expect(unknown.status).toBe(404);
        await post("/agents", { name: "lead" });
        await until(() => echoes().length === 1);
        expect((await post("/agents/lead/stop")).status).toBe(200);

        const wider = { agent: "lead", text: "Wider.", anchor: anchor(null) };
        const created = await post("/comments", wider);
        expect(created.status).toBe(201);
        expect(((await created.json()) as CommentResponse).delivered).toBe("stopped");
        expect(daemon.agents.pending_for(summary.dir, "lead")[0]).toContain("Wider.");

        const doc = { kind: "page", path: "docs/a.md" };
        const on_doc = { agent: "lead", text: "x", anchor: doc };
        expect((await post("/comments", on_doc)).status).toBe(400);
        const outside = { agent: "lead", text: "x", anchor: anchor("artifacts/../session.yaml") };
        expect((await post("/comments", outside)).status).toBe(400);
        expect(existsSync(join(summary.path, "artifacts", "comments", "c2.json"))).toBe(false);
    });
});

describe("draft comments and review send", () => {
    function send_req(method: string, path: string, body?: unknown): Promise<Response> {
        return fetch(`${base}/sessions/${summary.dir}${path}`, {
            method,
            headers: { "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    }

    it("stores drafts without delivering, edits, discards, and sends one batch", async () => {
        const added = await post("/agents", { name: "lead", message: "ready" });
        expect(added.status).toBe(201);
        await until(() => echoes().length === 1);
        mkdirSync(join(summary.path, "docs"), { recursive: true });
        writeFileSync(
            join(summary.path, "docs", "a.md"),
            "# A\n\n## First\n\nAlpha line.\n\n## Second\n\nBeta line.\n",
        );
        writeFileSync(join(summary.path, "docs", "b.md"), "# B\n\nGamma line.\n");

        // Preview comments cannot be drafts.
        const preview_draft = await post("/comments", {
            agent: "lead", text: "nope", anchor: anchor(null), draft: true,
        });
        expect(preview_draft.status).toBe(400);

        // Create drafts out of document order (b.md, a.md line 9, a.md line 5, plus a discard).
        const d1 = await post("/comments", {
            agent: "lead",
            text: "Fix gamma.",
            draft: true,
            anchor: { kind: "doc", path: "docs/b.md", quote: "Gamma line.", heading: "B" },
        });
        expect(d1.status).toBe(201);
        const c1 = (await d1.json()) as CommentResponse;
        expect(c1.delivered).toBeUndefined();
        expect(c1.comment).toMatchObject({ id: "c1", state: "draft", waiting_on: "none" });

        const d2 = await post("/comments", {
            agent: "lead",
            text: "Fix beta.",
            draft: true,
            anchor: { kind: "doc", path: "docs/a.md", quote: "Beta line.", heading: "Second" },
        });
        const d3 = await post("/comments", {
            agent: "lead",
            text: "Fix alpha.",
            draft: true,
            anchor: { kind: "doc", path: "docs/a.md", quote: "Alpha line.", heading: "First" },
        });
        const d4 = await post("/comments", {
            agent: "lead",
            text: "Discard me.",
            draft: true,
            anchor: { kind: "doc", path: "docs/b.md", quote: "", heading: null },
        });
        expect([d2.status, d3.status, d4.status]).toEqual([201, 201, 201]);

        // Nothing delivered, nothing queued, needs_human unchanged.
        await new Promise((done) => setTimeout(done, 100));
        expect(echoes().length).toBe(1);
        expect(daemon.agents.pending_for(summary.dir, "lead")).toEqual([]);
        expect(await needs_human()).toBeNull();

        // Drafts refuse reply, suggest-resolve, resolve.
        expect((await post("/comments/c1/reply", { text: "hi" })).status).toBe(409);
        expect(
            (await post("/comments/c1/suggest-resolve", { author: "lead", text: "done" })).status,
        ).toBe(409);
        expect((await post("/comments/c1/resolve")).status).toBe(409);

        // Edit c3 (redacting secrets) and discard c4 (real file deletion).
        const edited = await send_req("PUT", "/comments/c3", {
            text: `Tighten alpha (avoid ${SECRET}).`,
        });
        expect(edited.status).toBe(200);
        const edited_body = (await edited.json()) as CommentResponse;
        expect(edited_body.comment.messages[0]?.text).toContain(`[redacted:${SECRET_NAME}]`);
        expect(edited_body.comment.messages[0]?.text).not.toContain(SECRET);

        const discarded = await send_req("DELETE", "/comments/c4");
        expect(discarded.status).toBe(200);
        expect(((await discarded.json()) as DeleteCommentResponse).deleted).toBe("c4");
        expect(existsSync(join(summary.path, "artifacts", "comments", "c4.json"))).toBe(false);

        // Send only docs/a.md's drafts first via `ids`, with a note.
        const partial = await post("/comments/send", {
            ids: ["c2", "c3"],
            note: `Check ${SECRET} first.`,
        });
        expect(partial.status).toBe(200);
        const partial_body = (await partial.json()) as SendCommentDraftsResponse;
        expect(partial_body.deliveries).toEqual([
            { agent: "lead", ids: ["c3", "c2"], delivered: "started" },
        ]);
        await until(() => echoes().length === 2);
        const prompt = echoes()[1] ?? "";
        expect(prompt).toContain("Review: 2 comments from operator.");
        expect(prompt).toContain(`Note: Check [redacted:${SECRET_NAME}] first.`);
        expect(prompt).not.toContain(SECRET);
        // Document order: c3 (line 5) before c2 (line 9).
        expect(prompt.indexOf("1. Doc comment c3"))
            .toBeLessThan(prompt.indexOf("2. Doc comment c2"));

        // c2 and c3 are now sent; editing or discarding them is refused (409), c1 stays draft.
        expect((await send_req("PUT", "/comments/c3", { text: "late" })).status).toBe(409);
        expect((await send_req("DELETE", "/comments/c3")).status).toBe(409);
        const remaining = await post("/comments/send", {});
        expect(remaining.status).toBe(200);
        const rem_body = (await remaining.json()) as SendCommentDraftsResponse;
        expect(rem_body.deliveries.map((item) => item.ids)).toEqual([["c1"]]);
        await until(() => echoes().length === 3);

        // Sending with no drafts left answers plainly (409).
        const empty = await post("/comments/send", {});
        expect(empty.status).toBe(409);
        expect(((await empty.json()) as { error: string }).error).toMatch(/No draft comments/);
    });

    it("sends one message per agent, chunks past 30, and handles failures", async () => {
        mkdirSync(join(summary.path, "agents", "worker"), { recursive: true });
        writeFileSync(join(summary.path, "agents", "worker", "BRIEF.md"), "# worker\n");
        mkdirSync(join(summary.path, "docs"), { recursive: true });
        writeFileSync(join(summary.path, "docs", "notes.md"), "# Notes\n\nLine one.\n");

        // Add lead (running) and worker (stopped).
        await post("/agents", { name: "lead", message: "ready" });
        await until(() => echoes().length === 1);
        await post("/agents", { name: "worker", message: "ready" });
        await until(() => echoes().length === 2);
        expect((await post("/agents/worker/stop")).status).toBe(200);

        // 32 drafts for lead -> 2 messages (30 + 2); 1 draft for stopped worker.
        for (let i = 1; i <= 32; i += 1) {
            const res = await post("/comments", {
                agent: "lead",
                text: `Note ${i}.`,
                draft: true,
                anchor: {
                    kind: "doc", path: "docs/notes.md", quote: "Line one.", heading: "Notes",
                },
            });
            expect(res.status).toBe(201);
        }
        const for_worker = await post("/comments", {
            agent: "worker",
            text: "For stopped worker.",
            draft: true,
            anchor: { kind: "doc", path: "docs/notes.md", quote: "Line one.", heading: "Notes" },
        });
        expect(for_worker.status).toBe(201);

        const sent = await post("/comments/send", {});
        expect(sent.status).toBe(200);
        const body = (await sent.json()) as SendCommentDraftsResponse;
        expect(body.deliveries.map((d) => [d.agent, d.ids.length])).toEqual([
            ["lead", 30],
            ["lead", 2],
            ["worker", 1],
        ]);
        expect(body.deliveries[2]?.delivered).toBe("stopped");
        expect(["started", "queued", "steered"]).toContain(body.deliveries[0]?.delivered);
        expect(["started", "queued", "steered"]).toContain(body.deliveries[1]?.delivered);
        expect(daemon.agents.pending_for(summary.dir, "worker")).toHaveLength(1);
        expect(daemon.agents.pending_for(summary.dir, "worker")[0])
            .toContain("For stopped worker.");

        // A second Send delivers nothing twice and loses no draft.
        const second = await post("/comments/send", {});
        expect(second.status).toBe(409);
        expect(daemon.agents.pending_for(summary.dir, "worker")).toHaveLength(1);

        // Delivery failure: make lead's rpc prompt throw; `deliver_message` catches it, queues
        // for the next prompt, answers `queued`, and a second Send does not duplicate it.
        const d_fail = await post("/comments", {
            agent: "lead",
            text: "Survive delivery failure.",
            draft: true,
            anchor: { kind: "doc", path: "docs/notes.md", quote: "Line one.", heading: "Notes" },
        });
        expect(d_fail.status).toBe(201);
        const handle = daemon.agents.get(summary.dir, "lead");
        expect(handle).not.toBeNull();
        // Force the next prompt call to throw as a broken rpc pipe would.
        if (handle !== null) {
            handle.prompt = () => Promise.reject(new Error("rpc pipe closed"));
            handle.steer = () => Promise.reject(new Error("rpc pipe closed"));
        }
        const failed_send = await post("/comments/send", {});
        expect(failed_send.status).toBe(200);
        const failed_body = (await failed_send.json()) as SendCommentDraftsResponse;
        expect(failed_body.deliveries).toHaveLength(1);
        expect(failed_body.deliveries[0]?.delivered).toBe("queued");
        expect(failed_body.comments[0]?.state).toBe("open");
        expect(daemon.agents.pending_for(summary.dir, "lead")).toHaveLength(1);
        expect(daemon.agents.pending_for(summary.dir, "lead")[0])
            .toContain("Survive delivery failure.");
        // Second Send sees no drafts left and does not queue a duplicate.
        expect((await post("/comments/send", {})).status).toBe(409);
        expect(daemon.agents.pending_for(summary.dir, "lead")).toHaveLength(1);

        // An old comment file on disk without any draft field loads as a sent comment.
        const old_comment = {
            id: "c99",
            agent: "lead",
            anchor: { kind: "doc", path: "docs/notes.md", quote: "", heading: null, line: null },
            messages: [{ author: "operator", text: "Legacy.", created: "2026-10-01T00:00:00Z" }],
            state: "open",
            waiting_on: "operator",
            created: "2026-10-01T00:00:00Z",
            updated: "2026-10-01T00:00:00Z",
        };
        writeFileSync(
            join(summary.path, "artifacts", "comments", "c99.json"),
            JSON.stringify(old_comment),
        );
        const listed_res = await fetch(`${base}/sessions/${summary.dir}/comments`);
        const listed = (await listed_res.json()) as CommentsResponse;
        const legacy = listed.comments.find((c) => c.id === "c99");
        expect(legacy).toMatchObject({ id: "c99", state: "open", waiting_on: "operator" });
    });
});

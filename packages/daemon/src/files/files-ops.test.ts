// Goal: the operator can file a session's documents, and a refusal writes nothing.
// Method: the HTTP routes of a daemon on a temporary home, then the files on disk.
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    SESSION_FILE_BATCH_MAX,
    UPLOAD_BYTES_MAX,
    type Comment,
    type SessionFileMoveResponse,
    type SessionFileTrashResponse,
    type SessionFilesResponse,
    type SessionSummary,
} from "@spinner/protocol";
import { parse } from "yaml";
import { read_comment, write_comment } from "../agents/comments.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session } from "../store/session-store.js";

let home: SpinnerHome;
let daemon: Daemon;
let summary: SessionSummary;
let outside: string;

function put(relative: string, text: string): void {
    const path = join(summary.path, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
}

beforeEach(async () => {
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-file-ops-")) });
    outside = mkdtempSync(join(tmpdir(), "spinner-file-ops-out-"));
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
    });
    summary = create_session(home, { title: "Filing" });
    put("egm/concepts_brief.md", "# Brief\n");
    put("egm/reviews/note.md", "note\n");
    put("artifacts/team-writeup.md", "# Writeup\n");
    put("design/button.md", "# Button\n");
    writeFileSync(join(outside, "secret.md"), "outside\n");
    symlinkSync(join(outside, "secret.md"), join(summary.path, "artifacts", "link.md"));
});

afterEach(async () => {
    await daemon.close();
    rmSync(home.root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
});

function send(path: string, body: unknown): Promise<Response> {
    return fetch(`http://127.0.0.1:${daemon.port}/sessions/${summary.dir}/files${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

async function listed(): Promise<string[]> {
    const response = await fetch(
        `http://127.0.0.1:${daemon.port}/sessions/${summary.dir}/files`,
    );
    const body = (await response.json()) as SessionFilesResponse;
    return body.entries.map((entry) => entry.path);
}

function on_disk(relative: string): string {
    return readFileSync(join(summary.path, relative), "utf8");
}

function comment(path: string, id: string, waiting: "agent" | "operator"): Comment {
    return {
        id,
        agent: "lead",
        anchor: { kind: "doc", path, quote: "Brief", heading: null, line: 1 },
        messages: [{ author: "operator", text: "see this", created: "2026-11-30T00:00:00.000Z" }],
        state: "open",
        waiting_on: waiting,
        created: "2026-11-30T00:00:00.000Z",
        updated: "2026-11-30T00:00:00.000Z",
    };
}

describe("session file operations", () => {
    it("moves and renames, and a doc comment follows the file", async () => {
        write_comment(summary, comment("egm/concepts_brief.md", "c1", "operator"));
        write_comment(summary, comment("egm/reviews/note.md", "c2", "agent"));
        write_comment(summary, {
            ...comment("egm/concepts_brief.md", "c3", "agent"),
            anchor: {
                kind: "preview",
                service: "web",
                url: "http://web.localhost/",
                selector: null,
                text: null,
                component: null,
                source: null,
                rect: null,
                screenshot: null,
                console_errors: [],
            },
        });
        const moved = await send("/move", { from: ["egm/concepts_brief.md"], to: "artifacts" });
        expect(moved.status).toBe(200);
        const body = (await moved.json()) as SessionFileMoveResponse;
        expect(body.moved).toEqual([
            { from: "egm/concepts_brief.md", to: "artifacts/concepts_brief.md" },
        ]);
        expect(on_disk("artifacts/concepts_brief.md")).toBe("# Brief\n");
        expect(existsSync(join(summary.path, "egm/concepts_brief.md"))).toBe(false);
        expect(read_comment(summary, "c1")?.anchor).toMatchObject({
            kind: "doc", path: "artifacts/concepts_brief.md",
        });
        expect(read_comment(summary, "c3")?.anchor.kind).toBe("preview");
        const yaml = parse(on_disk("session.yaml")) as {
            comments?: { waiting: { where: string }[] };
        };
        expect(yaml.comments?.waiting[0]?.where).toBe("artifacts/concepts_brief.md");

        const folder = await send("/move", { from: ["egm"], to: "design" });
        expect(folder.status).toBe(200);
        expect(on_disk("design/egm/reviews/note.md")).toBe("note\n");
        expect(read_comment(summary, "c2")?.anchor).toMatchObject({
            path: "design/egm/reviews/note.md",
        });

        const renamed = await send("/rename", {
            path: "artifacts/team-writeup.md", name: "week.md",
        });
        expect(renamed.status).toBe(200);
        expect(on_disk("artifacts/week.md")).toBe("# Writeup\n");
        expect((await renamed.json()) as { path: string }).toMatchObject({
            path: "artifacts/week.md",
        });
    });

    it("makes a folder, drops a file in, and trashes without deleting", async () => {
        const made = await send("/folder", { path: "artifacts/specs" });
        expect(made.status).toBe(201);
        expect(lstatSync(join(summary.path, "artifacts/specs")).isDirectory()).toBe(true);
        const data = Buffer.from("dropped\n").toString("base64");
        const put = await send("/put", { folder: "artifacts/specs", name: "note.txt", data });
        expect(put.status).toBe(201);
        expect(on_disk("artifacts/specs/note.txt")).toBe("dropped\n");
        const again = await send("/put", { folder: "artifacts/specs", name: "note.txt", data });
        expect(again.status).toBe(409);
        expect(on_disk("artifacts/specs/note.txt")).toBe("dropped\n");

        const trashed = await send("/trash", {
            paths: ["artifacts/specs/note.txt", "design/button.md"],
        });
        expect(trashed.status).toBe(200);
        const body = (await trashed.json()) as SessionFileTrashResponse;
        expect(body.trashed).toHaveLength(2);
        for (const item of body.trashed) {
            expect(item.to.startsWith(".trash/")).toBe(true);
            expect(item.to.endsWith(item.from)).toBe(true);
            expect(existsSync(join(summary.path, item.from))).toBe(false);
            const text = item.from.endsWith("note.txt") ? "dropped\n" : "# Button\n";
            expect(on_disk(item.to)).toBe(text);
        }
        expect((await listed()).some((path) => path.startsWith(".trash"))).toBe(false);
        const stamp = readdirSync(join(summary.path, ".trash"));
        expect(stamp).toHaveLength(1);
    });

    it("refuses a bad request and leaves every path where it was", async () => {
        put("artifacts/button.md", "taken\n");
        const before = await listed();
        const data = Buffer.from("a").toString("base64");
        const many = Array.from({ length: SESSION_FILE_BATCH_MAX + 1 }, () => "design/button.md");
        const cases: Array<[string, unknown, number]> = [
            ["/move", { from: ["egm/concepts_brief.md", "MISSION.md"], to: "artifacts" }, 409],
            ["/move", { from: ["egm"], to: "egm/reviews" }, 409],
            ["/move", { from: ["egm", "egm/concepts_brief.md"], to: "artifacts" }, 400],
            ["/move", { from: ["design/button.md"], to: "agents" }, 409],
            ["/move", { from: ["design/button.md"], to: "artifacts" }, 409],
            ["/move", { from: ["artifacts"], to: "design" }, 409],
            ["/rename", { path: "design", name: "sketches" }, 409],
            ["/rename", { path: "design/button.md", name: "a/b.md" }, 400],
            ["/rename", { path: "design/button.md", name: ".secret.md" }, 400],
            ["/rename", { path: "AGENTS.md", name: "people.md" }, 409],
            ["/folder", { path: "agents/extra" }, 409],
            ["/folder", { path: "egm" }, 409],
            ["/trash", { paths: ["session.yaml", "design/button.md"] }, 409],
            ["/trash", { paths: ["artifacts"] }, 409],
            ["/put", { folder: "artifacts/uploads", name: "a.txt", data }, 409],
            ["/put", { folder: "inbox", name: "a.txt", data }, 409],
            ["/move", { from: many, to: "" }, 400],
        ];
        for (const [path, body, status] of cases) {
            const response = await send(path, body);
            expect([path, response.status]).toEqual([path, status]);
            expect(await listed()).toEqual(before);
            expect(on_disk("design/button.md")).toBe("# Button\n");
            expect(on_disk("artifacts/button.md")).toBe("taken\n");
            expect(on_disk("MISSION.md").length).toBeGreaterThan(0);
        }
    });

    it("does not follow a symlink out of the session", async () => {
        const response = await send("/move", { from: ["artifacts/link.md"], to: "design" });
        expect(response.status).toBe(400);
        expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("outside\n");
        expect(lstatSync(join(summary.path, "artifacts/link.md")).isSymbolicLink()).toBe(true);
        expect(existsSync(join(summary.path, "design/link.md"))).toBe(false);
        expect(existsSync(join(summary.path, "design/secret.md"))).toBe(false);
    });

    it("refuses a dropped file past the upload bound and a name that is too long", async () => {
        const over = Buffer.alloc(UPLOAD_BYTES_MAX + 1).toString("base64");
        const huge = await send("/put", { folder: "artifacts", name: "big.bin", data: over });
        expect(huge.status).toBe(413);
        expect(existsSync(join(summary.path, "artifacts/big.bin"))).toBe(false);
        const long = await send("/rename", { path: "design/button.md", name: "a".repeat(256) });
        expect(long.status).toBe(400);
        expect(on_disk("design/button.md")).toBe("# Button\n");
    });
});

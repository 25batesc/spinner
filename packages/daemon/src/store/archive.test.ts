// Goal: archive routes list a session from disk, restore it, refuse a live name and a
// symlink, and delete only that archived directory. Method: a daemon on a temp home, fetch
// against the routes, and a real git worktree for the removal.
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    renameSync,
    rmSync,
    readFileSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    ArchiveListResponse,
    ArchiveSizeResponse,
    SessionsResponse,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { directory_measure } from "./archive.js";
import { create_session } from "./session-store.js";
import { run_ok } from "../stack/shell.js";
import { parse, stringify } from "yaml";

let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let scratch: string;

beforeEach(async () => {
    scratch = mkdtempSync(join(tmpdir(), "spinner-archive-"));
    home = resolve_home({
        SPINNER_HOME: join(scratch, "home"),
        SPINNER_SESSION_IDS: "home",
    });
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        archive_walk_max: 5,
    });
    base = `http://127.0.0.1:${daemon.port}`;
});

afterEach(async () => {
    await daemon.close();
    rmSync(scratch, { recursive: true, force: true });
});

function archive_of(dir: string): string {
    return join(home.archive, dir);
}

async function park(title: string): Promise<string> {
    const summary = create_session(home, { title });
    mkdirSync(home.archive, { recursive: true });
    renameSync(summary.path, archive_of(summary.dir));
    return summary.dir;
}

describe("archive routes", () => {
    it("lists an archived session with its title and cost, without starting it", async () => {
        const dir = await park("Refund flow");
        const transcript = join(archive_of(dir), "agents", "lead", "pi");
        mkdirSync(transcript, { recursive: true });
        writeFileSync(join(transcript, "t.jsonl"), JSON.stringify({
            type: "message",
            timestamp: "2026-11-30T12:00:00.000Z",
            message: {
                role: "assistant",
                provider: "anthropic",
                model: "test",
                usage: {
                    input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 1.25 },
                },
            },
        }));
        const response = await fetch(`${base}/archive`);
        expect(response.status).toBe(200);
        const body = (await response.json()) as ArchiveListResponse;
        expect(body.sessions.map((entry) => entry.view.summary.session.title)).toEqual([
            "Refund flow",
        ]);
        expect(body.sessions[0]?.view.summary.dir).toBe(dir);
        expect(body.sessions[0]?.view.cost?.usd).toBeCloseTo(1.25, 6);
        expect(body.sessions[0]?.bytes).toBeUndefined();
        expect(body.sessions[0]?.files).toBeUndefined();
        expect(body.sessions[0]?.view.agents_running).toEqual([]);
    });

    it("restores a session and refuses when that name is already live", async () => {
        const dir = await park("Restore me");
        const restored = await fetch(`${base}/archive/${dir}/restore`, { method: "POST" });
        expect(restored.status).toBe(200);
        expect(existsSync(join(home.sessions, dir, "session.yaml"))).toBe(true);
        expect(existsSync(archive_of(dir))).toBe(false);
        const listed = await fetch(`${base}/sessions`);
        const sessions = (await listed.json()) as SessionsResponse;
        expect(sessions.sessions.some((item) => item.summary.dir === dir)).toBe(true);

        const blocked = await park("Blocked");
        mkdirSync(join(home.sessions, blocked));
        const again = await fetch(`${base}/archive/${blocked}/restore`, { method: "POST" });
        expect(again.status).toBe(409);
        expect(existsSync(join(archive_of(blocked), "session.yaml"))).toBe(true);
    });

    it("deletes only the archived directory, and does not follow a symlink", async () => {
        const dir = await park("Gone");
        const neighbour = await park("Stay");
        const removed = await fetch(`${base}/archive/${dir}`, { method: "DELETE" });
        expect(removed.status).toBe(200);
        expect(existsSync(archive_of(dir))).toBe(false);
        expect(existsSync(join(archive_of(neighbour), "session.yaml"))).toBe(true);
        const outside = join(scratch, "outside");
        mkdirSync(outside);
        writeFileSync(join(outside, "keep.txt"), "keep");
        symlinkSync(outside, archive_of("s009-evil"));
        const followed = await fetch(`${base}/archive/s009-evil`, { method: "DELETE" });
        expect(followed.status).toBe(400);
        expect(existsSync(join(outside, "keep.txt"))).toBe(true);
        expect(existsSync(archive_of("s009-evil"))).toBe(true);
        const odd = await fetch(`${base}/archive/not-a-session`, { method: "DELETE" });
        expect(odd.status).toBe(400);
        const live = await fetch(`${base}/sessions/${neighbour}`, { method: "DELETE" });
        expect(live.status).toBe(404);
    });

    it("removes a registered worktree and keeps the branch", async () => {
        const repo = join(scratch, "repo");
        mkdirSync(repo);
        await run_ok("git", ["init", "--quiet", "--initial-branch", "main", repo]);
        writeFileSync(join(repo, "readme.txt"), "hi");
        await run_ok("git", ["-C", repo, "add", "readme.txt"]);
        await run_ok("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t",
            "commit", "--quiet", "-m", "init"]);
        const dir = await park("Worktree");
        const session_path = archive_of(dir);
        const worktree = join(session_path, "worktrees", "app");
        await run_ok("git", ["-C", repo, "worktree", "add", "-b", "feat/keep", worktree]);
        const yaml = join(session_path, "session.yaml");
        const parsed = parse(readFileSync(yaml, "utf8")) as { repos: unknown };
        parsed.repos = {
            app: { path: repo, worktree: "worktrees/app", changed: false },
        };
        writeFileSync(yaml, stringify(parsed));
        const removed = await fetch(`${base}/archive/${dir}`, { method: "DELETE" });
        expect(removed.status).toBe(200);
        expect(existsSync(worktree)).toBe(false);
        expect(existsSync(join(repo, "readme.txt"))).toBe(true);
        const branches = await run_ok("git", ["-C", repo, "branch", "--list", "feat/keep"]);
        expect(branches).toContain("feat/keep");
    });

    it("measures one session up to the bound, and the list does not walk", async () => {
        const flat = mkdtempSync(join(scratch, "flat-"));
        for (let index = 0; index < 6; index += 1) {
            writeFileSync(join(flat, `f${index}.txt`), "abcdef");
        }
        expect(directory_measure(flat, 3)).toEqual({
            bytes: 18,
            files: 3,
            truncated: true,
        });

        const dir = await park("Large");
        const root = archive_of(dir);
        const measured = await fetch(`${base}/archive/${dir}/size`);
        expect(measured.status).toBe(200);
        const size = (await measured.json()) as ArchiveSizeResponse;
        expect(size.truncated).toBe(true);
        expect(size.files).toBeLessThan(3);

        const blocked = join(root, "sealed");
        mkdirSync(blocked);
        chmodSync(blocked, 0);
        try {
            const listed = await fetch(`${base}/archive`);
            expect(listed.status).toBe(200);
            const body = (await listed.json()) as ArchiveListResponse;
            expect(body.sessions.some((entry) => entry.view.summary.dir === dir)).toBe(true);
        } finally {
            chmodSync(blocked, 0o755);
        }
    });
});

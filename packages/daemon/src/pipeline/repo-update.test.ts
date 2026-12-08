// Public-behaviour tests for `POST /sessions/:dir/repos/:repo/update` against real git
// repositories in a temp directory with a local bare repo as `origin` and the fake pi.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
    LEAD_NAME,
    SESSION_VERSION,
    UPDATE_CONFLICTS_MAX,
    type RepoUpdateConflict,
    type RepoUpdateResponse,
    type Session,
} from "@spinner/protocol";
import { add_worktree } from "../git/worktree.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { write_session } from "../store/session-store.js";
import {
    choose_update_strategy,
    UPDATE_NOTICE_CHARS_MAX,
    update_lead_notice,
} from "./repo-update.js";

const FAKE_PI = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../test/fixtures/fake-pi.ts",
);

const daemons: Daemon[] = [];
afterEach(async () => {
    while (daemons.length > 0) {
        await daemons.pop()?.close();
    }
});

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
        cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000,
    });
}

function make_repo(root: string): { origin: string; primary: string; pusher: string } {
    const origin = join(root, "origin.git");
    mkdirSync(origin, { recursive: true });
    git(origin, "init", "--bare", "--quiet", "--initial-branch=main");

    const pusher = join(root, "pusher");
    git(root, "clone", "--quiet", origin, pusher);
    git(pusher, "config", "user.email", "p@example.com");
    git(pusher, "config", "user.name", "pusher");
    mkdirSync(join(pusher, "docs"), { recursive: true });
    writeFileSync(join(pusher, "docs", "guide.md"), "line 1\n");
    writeFileSync(join(pusher, "app.txt"), "v1\n");
    git(pusher, "add", ".");
    git(pusher, "commit", "--quiet", "-m", "initial");
    git(pusher, "push", "--quiet", "origin", "HEAD:main");

    const primary = join(root, "primary");
    git(root, "clone", "--quiet", origin, primary);
    git(primary, "config", "user.email", "t@example.com");
    git(primary, "config", "user.name", "tester");
    return { origin, primary, pusher };
}

function file_hashes(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (rel: string): void => {
        for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
            if (entry.name === ".git" || entry.name === ".spinner") {
                continue;
            }
            const next = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (entry.isDirectory()) {
                walk(next);
            } else if (entry.isFile()) {
                const hash = createHash("sha256")
                    .update(readFileSync(join(dir, next)))
                    .digest("hex");
                out[next] = hash;
            }
        }
    };
    walk("");
    return out;
}

async function setup_env(root: string, options: { push_branch: boolean }): Promise<{
    daemon: Daemon;
    home: SpinnerHome;
    origin: string;
    primary: string;
    pusher: string;
    worktree: string;
    dir: string;
}> {
    const home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
    const { origin, primary, pusher } = make_repo(root);
    const project_dir = join(home.root, "projects", "webshop");
    mkdirSync(project_dir, { recursive: true });
    writeFileSync(
        join(project_dir, "spinner.yaml"),
        [
            "name: webshop",
            "base: main",
            "repos:",
            `  web: { path: ${primary} }`,
            "services: {}",
            "library: { repo: web, path: docs }",
            "",
        ].join("\n"),
    );

    const dir = "s1-behind";
    const sp = join(home.sessions, dir);
    mkdirSync(sp, { recursive: true });
    const worktree = join(sp, "worktrees", "web");
    await add_worktree({
        repo_path: primary,
        worktree_path: worktree,
        branch: "feat/work",
        base: "main",
        session_dir: sp,
    });
    git(worktree, "config", "user.email", "t@example.com");
    git(worktree, "config", "user.name", "tester");
    writeFileSync(join(worktree, "feature.txt"), "feature\n");
    git(worktree, "add", "feature.txt");
    git(worktree, "commit", "--quiet", "-m", "feature work");
    if (options.push_branch) {
        git(worktree, "push", "--quiet", "origin", "HEAD");
    }

    const session: Session = {
        version: SESSION_VERSION,
        id: "s1",
        slug: "behind",
        title: "Behind base",
        project: "webshop",
        created: "2026-12-08T10:00:00Z",
        stage: "building",
        needs_human: null,
        branch: "feat/work",
        base: "main",
        repos: {
            web: {
                path: primary,
                worktree: "worktrees/web",
                changed: true,
                pr: null,
            },
        },
        stack: { state: "none" },
        agents: {
            [LEAD_NAME]: { harness: "rpc", model: "fake/model", process: "idle" },
        },
    };
    write_session({ dir, path: sp, session });
    mkdirSync(join(sp, "agents", LEAD_NAME), { recursive: true });
    writeFileSync(join(sp, "agents", LEAD_NAME, "BRIEF.md"), "# lead\n");

    const daemon = await start_daemon({
        home,
        port: 0,
        poll_seconds: 0,
        sync_seconds: 0,
        ui_dir: null,
        pi: FAKE_PI,
        extension: null,
        log: () => {},
    });
    daemons.push(daemon);
    return { daemon, home, origin, primary, pusher, worktree, dir };
}

async function post_update(port: number, dir: string, repo: string): Promise<Response> {
    return fetch(`http://127.0.0.1:${port}/sessions/${dir}/repos/${repo}/update`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
    });
}

describe("repo-update helpers", () => {
    it("chooses merge for pushed branches and rebase for never-pushed branches", () => {
        expect(choose_update_strategy(true)).toBe("merge");
        expect(choose_update_strategy(false)).toBe("rebase");
    });

    it("formats lead notices under 120 chars starting with Spinner:", () => {
        const merge_lib = update_lead_notice("main", "web", "merge", 3, 2);
        expect(merge_lib).toBe(
            "Spinner: main was merged into web (3 commits); its library documents changed.",
        );
        expect(merge_lib.length).toBeLessThanOrEqual(UPDATE_NOTICE_CHARS_MAX);

        const rebase_plain = update_lead_notice("develop", "api", "rebase", 1, 0);
        expect(rebase_plain).toBe("Spinner: api was rebased onto develop (1 commit).");
        expect(rebase_plain.length).toBeLessThanOrEqual(UPDATE_NOTICE_CHARS_MAX);

        const long_line = update_lead_notice(
            "release/very-long-base-branch-name-for-testing-truncation",
            "very-long-repository-key-name-for-testing-truncation",
            "merge",
            42,
            5,
        );
        expect(long_line.length).toBeLessThanOrEqual(UPDATE_NOTICE_CHARS_MAX);
        expect(long_line.startsWith("Spinner: ")).toBe(true);
    });
});

describe("POST /sessions/:dir/repos/:repo/update", () => {
    it("merges a pushed branch, resets facts to 0, and queues one lead line", async () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-upd-merge-"));
        const env = await setup_env(root, { push_branch: true });

        // Push a new library document on origin/main.
        writeFileSync(join(env.pusher, "docs", "new.md"), "# New doc\n");
        git(env.pusher, "add", "docs/new.md");
        git(env.pusher, "commit", "--quiet", "-m", "add new doc");
        git(env.pusher, "push", "--quiet", "origin", "HEAD:main");

        const res = await post_update(env.daemon.port, env.dir, "web");
        expect(res.status).toBe(200);
        const body = (await res.json()) as RepoUpdateResponse;
        expect(body.kind).toBe("merge");
        expect(body.commits).toBe(1);
        expect(body.library_changed).toBe(1);
        expect(body.base).toBe("main");
        expect(body.session.summary.session.repos["web"]?.sync).toMatchObject({
            base: "main",
            base_behind: 0,
            library_behind: 0,
        });
        expect(readFileSync(join(env.worktree, "docs", "new.md"), "utf8")).toBe("# New doc\n");

        // HEAD is a merge commit whose message is git's own default and names no tool.
        const parents = git(env.worktree, "rev-list", "--parents", "-n", "1", "HEAD")
            .trim()
            .split(" ");
        expect(parents).toHaveLength(3);
        const msg = git(env.worktree, "log", "-1", "--pretty=%B").trim();
        expect(msg.toLowerCase()).not.toContain("spinner");

        // Lead has one line queued for its next prompt and no turn started.
        expect(env.daemon.agents.mid_turn(env.dir)).toEqual([]);
        const queued = env.daemon.agents.pending_for(env.dir, LEAD_NAME);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toBe(
            "Spinner: main was merged into web (1 commit); its library documents changed.",
        );
        expect((queued[0] ?? "").length).toBeLessThanOrEqual(UPDATE_NOTICE_CHARS_MAX);

        // Second call when already up to date changes nothing and queues nothing more.
        const second = await post_update(env.daemon.port, env.dir, "web");
        expect(second.status).toBe(200);
        expect(((await second.json()) as RepoUpdateResponse).kind).toBe("up_to_date");
        expect(env.daemon.agents.pending_for(env.dir, LEAD_NAME)).toHaveLength(1);
    });

    it("rebases a never-pushed branch cleanly onto origin/<base>", async () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-upd-rebase-"));
        const env = await setup_env(root, { push_branch: false });

        writeFileSync(join(env.pusher, "other.txt"), "from main\n");
        git(env.pusher, "add", "other.txt");
        git(env.pusher, "commit", "--quiet", "-m", "main change");
        git(env.pusher, "push", "--quiet", "origin", "HEAD:main");

        const res = await post_update(env.daemon.port, env.dir, "web");
        expect(res.status).toBe(200);
        const body = (await res.json()) as RepoUpdateResponse;
        expect(body.kind).toBe("rebase");
        expect(body.commits).toBe(1);
        expect(body.library_changed).toBe(0);

        // Straight history: HEAD has 1 parent and sits on top of origin/main.
        const parents = git(env.worktree, "rev-list", "--parents", "-n", "1", "HEAD")
            .trim()
            .split(" ");
        expect(parents).toHaveLength(2);
        const subjects = git(env.worktree, "log", "-2", "--pretty=%s").trim().split("\n");
        expect(subjects).toEqual(["feature work", "main change"]);
        expect(readFileSync(join(env.worktree, "other.txt"), "utf8")).toBe("from main\n");
    });

    it("refuses when dirty tracked files, a running job, or a mid-turn agent blocks", async () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-upd-refuse-"));
        const env = await setup_env(root, { push_branch: false });

        // 1. Dirty tracked file -> 409.
        writeFileSync(join(env.worktree, "app.txt"), "modified locally\n");
        const dirty_res = await post_update(env.daemon.port, env.dir, "web");
        expect(dirty_res.status).toBe(409);
        const dirty_body = (await dirty_res.json()) as { error: string };
        expect(dirty_body.error).toMatch(/uncommitted changes/i);
        git(env.worktree, "checkout", "--", "app.txt");

        // 2. Running job on the session -> 409.
        let finish_job!: () => void;
        const job_wait = new Promise<void>((r) => { finish_job = r; });
        env.daemon.jobs.start("up", env.dir, async () => { await job_wait; });
        const job_res = await post_update(env.daemon.port, env.dir, "web");
        expect(job_res.status).toBe(409);
        const job_body = (await job_res.json()) as { error: string };
        expect(job_body.error).toMatch(/The job up .* runs for "Behind base"/);
        finish_job();
        await new Promise((r) => setTimeout(r, 20));

        // 3. Agent mid turn (working) -> 409 using rename's wording. Lead was adopted on start.
        const prompt_res = await fetch(
            `http://127.0.0.1:${env.daemon.port}/sessions/${env.dir}/agents/${LEAD_NAME}/prompt`,
            {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ text: "ask confirm", source: "operator" }),
            },
        );
        expect(prompt_res.status).toBe(200);
        const deadline = Date.now() + 3_000;
        while (env.daemon.agents.mid_turn(env.dir).length === 0 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        expect(env.daemon.agents.mid_turn(env.dir).length).toBeGreaterThan(0);

        const busy_res = await post_update(env.daemon.port, env.dir, "web");
        expect(busy_res.status).toBe(409);
        const busy_body = (await busy_res.json()) as { error: string };
        expect(busy_body.error).toMatch(/The agent lead of "Behind base" is working/);

        // Abort the open dialog turn so the agent settles cleanly.
        await fetch(
            `http://127.0.0.1:${env.daemon.port}/sessions/${env.dir}/agents/${LEAD_NAME}/abort`,
            { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        );

        // Unknown repo -> 404.
        const missing = await post_update(env.daemon.port, env.dir, "nope");
        expect(missing.status).toBe(404);
    });

    it("aborts conflicts byte-for-byte on merge and rebase, capping at 10 files", async () => {
        for (const push_branch of [true, false]) {
            const root = mkdtempSync(join(tmpdir(), `spinner-upd-conf-${push_branch}-`));
            const env = await setup_env(root, { push_branch });

            // Create 12 conflicting files on both feature branch and main.
            for (let i = 1; i <= 12; i += 1) {
                const name = `f${String(i).padStart(2, "0")}.txt`;
                writeFileSync(join(env.worktree, name), `branch ${i}\n`);
                writeFileSync(join(env.pusher, name), `main ${i}\n`);
            }
            git(env.worktree, "add", ".");
            git(env.worktree, "commit", "--quiet", "-m", "branch edits");
            if (push_branch) {
                git(env.worktree, "push", "--quiet", "origin", "HEAD");
            }
            git(env.pusher, "add", ".");
            git(env.pusher, "commit", "--quiet", "-m", "main edits");
            git(env.pusher, "push", "--quiet", "origin", "HEAD:main");

            // Untracked file must also survive untouched!
            writeFileSync(join(env.worktree, "untracked.tmp"), "keep me\n");

            const head_before = git(env.worktree, "rev-parse", "HEAD").trim();
            const status_before = git(env.worktree, "status", "--porcelain=v2");
            const hashes_before = file_hashes(env.worktree);

            const res = await post_update(env.daemon.port, env.dir, "web");
            expect(res.status).toBe(409);
            const body = (await res.json()) as RepoUpdateConflict;
            expect(body.kind).toBe(push_branch ? "merge" : "rebase");
            expect(body.base).toBe("main");
            expect(body.conflicts).toHaveLength(UPDATE_CONFLICTS_MAX);
            expect(body.conflicts_total).toBe(12);
            expect(body.error).toContain("and 2 more (12 files)");
            expect(body.error).toContain("Nothing was changed.");

            // Byte-for-byte unchanged: HEAD, index/status, and every file's content hash.
            expect(git(env.worktree, "rev-parse", "HEAD").trim()).toBe(head_before);
            expect(git(env.worktree, "status", "--porcelain=v2")).toBe(status_before);
            expect(file_hashes(env.worktree)).toEqual(hashes_before);
        }
    });

    it("changes nothing when a file he has not added stands where the base has one", async () => {
        for (const push_branch of [true, false]) {
            const root = mkdtempSync(join(tmpdir(), `spinner-upd-untracked-${push_branch}-`));
            const env = await setup_env(root, { push_branch });
            // The base gains a file; the worktree holds his own file of that name, not added.
            writeFileSync(join(env.pusher, "notes.md"), "from main\n");
            git(env.pusher, "add", ".");
            git(env.pusher, "commit", "--quiet", "-m", "main adds notes");
            git(env.pusher, "push", "--quiet", "origin", "HEAD:main");
            writeFileSync(join(env.worktree, "notes.md"), "his own notes\n");

            const head_before = git(env.worktree, "rev-parse", "HEAD").trim();
            const status_before = git(env.worktree, "status", "--porcelain=v2");
            const hashes_before = file_hashes(env.worktree);

            const res = await post_update(env.daemon.port, env.dir, "web");
            // Git refuses to write over the file; the route says so and leaves all as it was.
            expect(res.status).toBe(409);
            expect(git(env.worktree, "rev-parse", "HEAD").trim()).toBe(head_before);
            expect(git(env.worktree, "status", "--porcelain=v2")).toBe(status_before);
            expect(file_hashes(env.worktree)).toEqual(hashes_before);
            expect(readFileSync(join(env.worktree, "notes.md"), "utf8")).toBe("his own notes\n");
        }
    });
});

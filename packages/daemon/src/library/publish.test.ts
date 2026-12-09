// Goal: `POST /projects/:name/library/publish/preview` and `POST /projects/:name/library/publish`
// diff a private library against `origin/<base>` without touching the main checkout or any
// session worktree, enforce hidden/secret/symlink guards, write_repos, mid-turn blockers,
// and concurrency locking, push a fresh branch and open one tool-neutral PR through
// `github_write`, and always clean up the temporary worktree and local branch.
// Method: real local bare git repo + real clone + real private library folder in a temp dir,
// with a stand-in `gh` in `GithubWriter` and a fake `origin` URL mapped to the bare repo.
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    LibraryPublishPreviewResponse,
    LibraryPublishResponse,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { git_runner, type GithubWriter } from "../pipeline/github-write.js";
import { create_project } from "../projects.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, write_session } from "../store/session-store.js";
import { private_library_dir } from "./project-library.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

interface CapturedPr {
    args: string[];
    body: string;
}

let root: string;
let home: SpinnerHome;
let bare_repo: string;
let clone_repo: string;
let daemon: Daemon;
let base_url: string;
let gh_calls: CapturedPr[];
let gh_fail: string | null;
let git_push_args: string[][];
let git_delay_ms: number;

function git_sync(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test Author",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test Author",
            GIT_COMMITTER_EMAIL: "test@example.com",
        },
    });
}

function make_bare_and_clone(): void {
    bare_repo = join(root, "bare.git");
    clone_repo = join(root, "atlas-web");
    mkdirSync(bare_repo, { recursive: true });
    git_sync(bare_repo, "init", "--bare", "--quiet", "--initial-branch=main");

    const seed = join(root, "seed");
    mkdirSync(join(seed, "docs", "old-dir"), { recursive: true });
    mkdirSync(join(seed, "src"), { recursive: true });
    writeFileSync(join(seed, "src", "index.ts"), "export const v = 1;\n");
    writeFileSync(join(seed, "docs", ".gitkeep"), "");
    writeFileSync(join(seed, "docs", "notes.md"), "# Notes\n\nOld body.\n");
    writeFileSync(join(seed, "docs", "same.md"), "# Same\n\nUnchanged.\n");
    writeFileSync(join(seed, "docs", "old-dir", "stale.md"), "# Stale\n");
    writeFileSync(join(seed, "docs", "file-not-dir"), "plain file\n");
    git_sync(seed, "init", "--quiet", "--initial-branch=main");
    git_sync(seed, "add", ".");
    git_sync(seed, "commit", "--quiet", "-m", "initial commit");
    git_sync(seed, "remote", "add", "origin", bare_repo);
    git_sync(seed, "push", "--quiet", "-u", "origin", "main");
    rmSync(seed, { recursive: true, force: true });

    git_sync(root, "clone", "--quiet", bare_repo, clone_repo);
    git_sync(clone_repo, "config", "user.name", "Test Author");
    git_sync(clone_repo, "config", "user.email", "test@example.com");
    // Point origin at a github.com URL and rewrite it to the local bare repo via repo config,
    // so zero network calls ever happen while `repo_from_remote` sees `acme/atlas-web`.
    git_sync(clone_repo, "remote", "set-url", "origin", "https://github.com/acme/atlas-web.git");
    git_sync(clone_repo, "config", `url.${bare_repo}.insteadOf`, "https://github.com/acme/atlas-web.git");
}

function project_spec(name: string, opts: {
    library: "private" | "repo" | "none";
    write_repos?: string[];
    repo_path?: string;
}): string {
    const lines = [
        `name: ${name}`,
        "base: main",
        "repos:",
        `  web: { path: ${opts.repo_path ?? clone_repo}, base: main }`,
        "services: {}",
    ];
    if (opts.library === "private") {
        lines.push("library: private");
    } else if (opts.library === "repo") {
        lines.push("library: { repo: web, path: docs }");
    }
    if (opts.write_repos !== undefined) {
        lines.push("pipeline:");
        lines.push("  github:");
        lines.push(`    write_repos: [${opts.write_repos.join(", ")}]`);
    }
    lines.push("");
    return lines.join("\n");
}

function populate_private_library(project: string): string {
    const dir = private_library_dir(home, project);
    mkdirSync(join(dir, "guides"), { recursive: true });
    writeFileSync(join(dir, "notes.md"), "# Notes\n\nUpdated body.\n");
    writeFileSync(join(dir, "same.md"), "# Same\n\nUnchanged.\n");
    writeFileSync(join(dir, "guides", "workflow.md"), "# Workflow\n\nManaged with Spinner.\n");
    writeFileSync(join(dir, "diagram.bin"), Buffer.from([0x00, 0x01, 0x53, 0x70, 0x69, 0x6e]));
    writeFileSync(join(dir, ".env"), "API_KEY=secret\n");
    writeFileSync(join(dir, ".hidden.md"), "hidden\n");
    writeFileSync(join(dir, "credentials.json"), '{"secret":true}\n');
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "do not leak\n");
    symlinkSync(outside, join(dir, "escape.md"));
    return dir;
}

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-publish-test-"));
    home = resolve_home({
        SPINNER_HOME: join(root, "home"),
        SPINNER_PROXY_DIR: join(root, "proxy"),
        SPINNER_SESSION_IDS: "home",
    });
    mkdirSync(home.root, { recursive: true });
    make_bare_and_clone();
    gh_calls = [];
    gh_fail = null;
    git_push_args = [];
    git_delay_ms = 0;

    const writer: GithubWriter = {
        git: async (cwd, args, options) => {
            if (git_delay_ms > 0 && args[0] === "fetch") {
                await new Promise((done) => setTimeout(done, git_delay_ms));
            }
            if (args[0] === "push") {
                git_push_args.push(args);
            }
            return git_runner(cwd, args, options);
        },
        gh: async (args) => {
            const body_index = args.indexOf("--body-file");
            const body_path = body_index >= 0 ? args[body_index + 1] : undefined;
            const body = body_path !== undefined ? readFileSync(body_path, "utf8") : "";
            gh_calls.push({ args, body });
            if (gh_fail !== null) {
                throw new Error(gh_fail);
            }
            return "https://github.com/acme/atlas-web/pull/42\n";
        },
    };

    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        sync_seconds: 0,
        pi: FAKE_PI,
        extension: null,
        gh: () => Promise.reject(new Error("read gh unused")),
        writer,
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
    });
    base_url = `http://127.0.0.1:${daemon.port}`;
});

afterEach(async () => {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

async function post_json<T>(path: string, body: unknown, expected: number): Promise<T> {
    const response = await fetch(`${base_url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    expect(response.status, `${path}`).toBe(expected);
    return (await response.json()) as T;
}

describe("private project library publish", () => {
    it("previews diff, guards hidden/symlink files, flags mentions, and never touches checkouts",
        async () => {
        create_project(
            home,
            project_spec("atlas", { library: "private", write_repos: ["acme/atlas-web"] }),
            false,
            () => {},
        );
        populate_private_library("atlas");

        // Dirty an untracked file and switch to a feature branch in the main checkout, and create
        // a session worktree to prove neither is touched.
        git_sync(clone_repo, "checkout", "--quiet", "-b", "operator-wip");
        writeFileSync(join(clone_repo, "wip-untracked.txt"), "hands off\n");
        const session_wt = join(root, "session-wt");
        git_sync(
            clone_repo, "worktree", "add", "--quiet", "-b", "session-branch", session_wt, "main",
        );
        writeFileSync(join(session_wt, "session-note.txt"), "session untouched\n");

        const head_before = git_sync(clone_repo, "rev-parse", "HEAD").trim();
        const branch_before = git_sync(clone_repo, "branch", "--show-current").trim();
        const status_before = git_sync(clone_repo, "status", "--porcelain");
        const worktrees_before = git_sync(clone_repo, "worktree", "list");
        const branches_before = git_sync(clone_repo, "branch");

        const preview = await post_json<LibraryPublishPreviewResponse>(
            "/projects/atlas/library/publish/preview",
            { repo: "web", path: "docs/" },
            200,
        );
        expect(preview.repo).toBe("web");
        expect(preview.full_name).toBe("acme/atlas-web");
        expect(preview.base).toBe("main");
        expect(preview.path).toBe("docs");
        expect(preview.add).toEqual(["diagram.bin", "guides/workflow.md"]);
        expect(preview.update).toEqual(["notes.md"]);
        expect(preview.remove).toEqual(["file-not-dir", "old-dir/stale.md"]);
        expect(preview.add_count).toBe(2);
        expect(preview.update_count).toBe(1);
        expect(preview.remove_count).toBe(2);
        expect(preview.skipped_hidden).toEqual([
            ".env", ".hidden.md", "credentials.json", "escape.md",
        ]);
        expect(preview.spinner_mentions).toEqual(["guides/workflow.md"]);
        expect(preview.blockers).toEqual([]);
        expect(preview.unchanged).toBe(false);

        expect(git_sync(clone_repo, "rev-parse", "HEAD").trim()).toBe(head_before);
        expect(git_sync(clone_repo, "branch", "--show-current").trim()).toBe(branch_before);
        expect(git_sync(clone_repo, "status", "--porcelain")).toBe(status_before);
        expect(git_sync(clone_repo, "worktree", "list")).toBe(worktrees_before);
        expect(git_sync(clone_repo, "branch")).toBe(branches_before);
        expect(readFileSync(join(session_wt, "session-note.txt"), "utf8"))
            .toBe("session untouched\n");
    });

    it("publishes via temp worktree, pushes tool-neutral PR, cleans up, then sees unchanged",
        async () => {
        create_project(
            home,
            project_spec("atlas", { library: "private", write_repos: ["acme/atlas-web"] }),
            false,
            () => {},
        );
        populate_private_library("atlas");

        git_sync(clone_repo, "checkout", "--quiet", "-b", "operator-wip");
        writeFileSync(join(clone_repo, "wip-untracked.txt"), "hands off\n");
        const head_before = git_sync(clone_repo, "rev-parse", "HEAD").trim();
        const status_before = git_sync(clone_repo, "status", "--porcelain");
        const worktrees_before = git_sync(clone_repo, "worktree", "list");
        const branches_before = git_sync(clone_repo, "branch");

        const result = await post_json<LibraryPublishResponse>(
            "/projects/atlas/library/publish",
            { repo: "web", path: "docs" },
            200,
        );
        expect(result.unchanged).toBe(false);
        if (result.unchanged) {
            throw new Error("expected changed publish");
        }
        expect(result.url).toBe("https://github.com/acme/atlas-web/pull/42");
        expect(result.branch).toMatch(/^docs\/library-\d{8}-\d{6}-[0-9a-f]{4}$/);
        expect(result.added).toBe(2);
        expect(result.updated).toBe(1);
        expect(result.removed).toBe(2);

        // Main checkout, branches, and worktrees are completely clean after publish.
        expect(git_sync(clone_repo, "rev-parse", "HEAD").trim()).toBe(head_before);
        expect(git_sync(clone_repo, "branch", "--show-current").trim()).toBe("operator-wip");
        expect(git_sync(clone_repo, "status", "--porcelain")).toBe(status_before);
        expect(git_sync(clone_repo, "worktree", "list")).toBe(worktrees_before);
        expect(git_sync(clone_repo, "branch")).toBe(branches_before);

        // Push never used --force and never pushed to main.
        expect(git_push_args).toEqual([["push", "--set-upstream", "origin", result.branch]]);

        // Commit message, PR title, and PR body are completely tool-neutral.
        const commit_msg = git_sync(bare_repo, "log", "-1", "--pretty=%B", result.branch).trim();
        expect(commit_msg).toBe("Update docs documentation");
        expect(commit_msg.toLowerCase()).not.toContain("spinner");

        expect(gh_calls).toHaveLength(1);
        const [pr] = gh_calls;
        expect(pr).toBeDefined();
        if (pr === undefined) {
            return;
        }
        const title_idx = pr.args.indexOf("--title");
        const pr_title = title_idx >= 0 ? pr.args[title_idx + 1] ?? "" : "";
        expect(pr.args).toContain("pr");
        expect(pr.args).toContain("create");
        expect(pr.args).toContain("--base");
        expect(pr.args).toContain("main");
        expect(pr.args).toContain("--head");
        expect(pr.args).toContain(result.branch);
        expect(pr_title).toBe("Update docs documentation");
        expect(pr_title.toLowerCase()).not.toContain("spinner");
        expect(result.branch.toLowerCase()).not.toContain("spinner");
        expect(pr.body.toLowerCase()).not.toContain("spinner");
        expect(pr.body).toContain("docs/guides/workflow.md");

        // Verify pushed branch contents in the bare repo.
        const tree_files = git_sync(
            bare_repo, "ls-tree", "-r", "--name-only", result.branch, "docs",
        )
            .trim()
            .split("\n")
            .sort();
        expect(tree_files).toEqual([
            "docs/.gitkeep",
            "docs/diagram.bin",
            "docs/guides/workflow.md",
            "docs/notes.md",
            "docs/same.md",
        ]);
        expect(git_sync(bare_repo, "show", `${result.branch}:docs/notes.md`))
            .toBe("# Notes\n\nUpdated body.\n");
        expect(git_sync(bare_repo, "show", `${result.branch}:docs/guides/workflow.md`))
            .toBe("# Workflow\n\nManaged with Spinner.\n");

        // Fast-forward main in bare repo to the published branch: next call is unchanged.
        const published_sha = git_sync(bare_repo, "rev-parse", result.branch).trim();
        git_sync(bare_repo, "update-ref", "refs/heads/main", published_sha);

        const second_preview = await post_json<LibraryPublishPreviewResponse>(
            "/projects/atlas/library/publish/preview",
            { repo: "web", path: "docs" },
            200,
        );
        expect(second_preview.unchanged).toBe(true);
        expect(second_preview.add_count).toBe(0);
        expect(second_preview.update_count).toBe(0);
        expect(second_preview.remove_count).toBe(0);

        const second_publish = await post_json<LibraryPublishResponse>(
            "/projects/atlas/library/publish",
            { repo: "web", path: "docs" },
            200,
        );
        expect(second_publish).toEqual({
            unchanged: true, repo: "web", base: "main", path: "docs",
        });
        expect(gh_calls).toHaveLength(1);
    });

    it("cleans up temp worktree and local branch even when gh pr create fails", async () => {
        create_project(
            home,
            project_spec("atlas", { library: "private", write_repos: ["acme/atlas-web"] }),
            false,
            () => {},
        );
        populate_private_library("atlas");
        gh_fail = "gh auth token expired";

        const worktrees_before = git_sync(clone_repo, "worktree", "list");
        const branches_before = git_sync(clone_repo, "branch");

        const refused = await post_json<{ error: string }>(
            "/projects/atlas/library/publish",
            { repo: "web", path: "docs" },
            409,
        );
        expect(refused.error).toContain("gh auth token expired");
        expect(git_sync(clone_repo, "worktree", "list")).toBe(worktrees_before);
        expect(git_sync(clone_repo, "branch")).toBe(branches_before);
    });

    it("blocks when repo is not in pipeline.github.write_repos", async () => {
        create_project(
            home,
            project_spec("atlas", { library: "private", write_repos: ["acme/other"] }),
            false,
            () => {},
        );
        populate_private_library("atlas");

        const preview = await post_json<LibraryPublishPreviewResponse>(
            "/projects/atlas/library/publish/preview",
            { repo: "web", path: "docs" },
            200,
        );
        expect(preview.blockers).toHaveLength(1);
        expect(preview.blockers[0]).toContain("write_repos");

        const refused = await post_json<{ error: string; blockers: string[] }>(
            "/projects/atlas/library/publish",
            { repo: "web", path: "docs" },
            409,
        );
        expect(refused.blockers).toHaveLength(1);
        expect(git_push_args).toHaveLength(0);
        expect(gh_calls).toHaveLength(0);
    });

    it("blocks while an agent of a session of the project is mid turn", async () => {
        create_project(
            home,
            project_spec("atlas", { library: "private", write_repos: ["acme/atlas-web"] }),
            false,
            () => {},
        );
        populate_private_library("atlas");

        const summary = create_session(home, { title: "Atlas work" });
        summary.session.project = "atlas";
        write_session(summary);

        // Start a fake-pi agent and hold it mid-turn using fake-pi's hold-bash prompt.
        await post_json(
            `/sessions/${summary.dir}/agents`,
            { name: "lead", brief: "# Brief\n", message: "hold-bash sleep 30" },
            201,
        );

        // Wait briefly for the agent to report working.
        const deadline = Date.now() + 5000;
        while (daemon.agents.mid_turn(summary.dir).length === 0 && Date.now() < deadline) {
            await new Promise((done) => setTimeout(done, 25));
        }
        expect(daemon.agents.mid_turn(summary.dir).length).toBeGreaterThan(0);

        const preview = await post_json<LibraryPublishPreviewResponse>(
            "/projects/atlas/library/publish/preview",
            { repo: "web", path: "docs" },
            200,
        );
        expect(preview.blockers.some((line) => line.includes("Atlas work"))).toBe(true);

        await post_json<{ error: string }>(
            "/projects/atlas/library/publish",
            { repo: "web", path: "docs" },
            409,
        );
        expect(gh_calls).toHaveLength(0);

        await post_json(`/sessions/${summary.dir}/agents/lead/abort`, {}, 200);
        await post_json(`/sessions/${summary.dir}/agents/lead/stop`, {}, 200);
    });

    it("rejects concurrent publishes for the same project and validates inputs", async () => {
        create_project(
            home,
            project_spec("atlas", { library: "private", write_repos: ["acme/atlas-web"] }),
            false,
            () => {},
        );
        create_project(
            home,
            project_spec("webshop", { library: "repo", write_repos: ["acme/atlas-web"] }),
            false,
            () => {},
        );
        populate_private_library("atlas");

        // In-repo library refuses preview and publish with 409.
        await post_json(
            "/projects/webshop/library/publish/preview", { repo: "web", path: "docs" }, 409,
        );
        await post_json("/projects/webshop/library/publish", { repo: "web", path: "docs" }, 409);

        // Bad repo and bad paths return 400; file-not-dir is 409; unknown project is 404.
        await post_json(
            "/projects/missing/library/publish/preview", { repo: "web", path: "docs" }, 404,
        );
        await post_json(
            "/projects/atlas/library/publish/preview", { repo: "nope", path: "docs" }, 400,
        );
        await post_json(
            "/projects/atlas/library/publish/preview", { repo: "web", path: "../x" }, 400,
        );
        await post_json(
            "/projects/atlas/library/publish/preview", { repo: "web", path: ".hidden" }, 400,
        );
        await post_json(
            "/projects/atlas/library/publish/preview",
            { repo: "web", path: "docs/file-not-dir" },
            409,
        );

        // Concurrent publishes: second call is refused 409 while first is in flight.
        git_delay_ms = 250;
        const [first, second] = await Promise.all([
            fetch(`${base_url}/projects/atlas/library/publish`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ repo: "web", path: "docs" }),
            }),
            fetch(`${base_url}/projects/atlas/library/publish`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ repo: "web", path: "docs" }),
            }),
        ]);
        const statuses = [first.status, second.status].sort();
        expect(statuses).toEqual([200, 409]);
        expect(existsSync(join(clone_repo, ".git", "worktrees"))).toBe(false);
    });
});

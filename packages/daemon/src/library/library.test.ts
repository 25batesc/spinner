// Goal: the project library shows a repo folder per session worktree (falling back to the
// main checkout when a session has no worktree of that repo) or a shared private folder
// under Spinner's home, hides secret and ignored files, refuses every path that leaves the
// folder, serves HTML under the same sandboxed CSP as session artifacts, and delivers
// passage comments with repo, path, file and quote to the agent.
// Method: one daemon on a temp home with real git repos, worktrees and the fake pi.
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    CommentResponse,
    LibraryResponse,
    ProjectDetailResponse,
    SessionFileResponse,
    SessionResponse,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_project } from "../projects.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session, write_session } from "../store/session-store.js";
import { private_library_dir } from "./project-library.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");

let root: string;
let home: SpinnerHome;
let web_repo: string;
let daemon: Daemon;
let base: string;

function git(cwd: string, ...args: string[]): void {
    execFileSync("git", args, {
        cwd,
        stdio: "ignore",
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
        },
    });
}

function make_repo(dir: string): void {
    mkdirSync(join(dir, "docs", "guides"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), "docs/ignored.md\n");
    writeFileSync(join(dir, "src", "app.ts"), "export const ok = true;\n");
    writeFileSync(
        join(dir, "docs", "overview.md"),
        "# Overview\n\n## Turns\n\nA turn is one move of every unit.\n",
    );
    writeFileSync(join(dir, "docs", "guides", "setup.md"), "# Setup\n\nRun pnpm install.\n");
    writeFileSync(join(dir, "docs", "demo.html"), "<!doctype html><h1>Demo</h1>\n");
    writeFileSync(join(dir, "docs", ".env"), "SECRET=1\n");
    writeFileSync(join(dir, "docs", "credentials.json"), '{"key":"secret"}\n');
    writeFileSync(join(dir, "docs", "ignored.md"), "ignored\n");
    git(dir, "init", "--quiet", "--initial-branch=main");
    git(dir, "add", ".gitignore", "src/app.ts", "docs/overview.md", "docs/guides/setup.md",
        "docs/demo.html");
    git(dir, "commit", "--quiet", "-m", "init");
}

function repo_spec(name: string, with_library: boolean): string {
    return [
        `name: ${name}`,
        "base: main",
        "repos:",
        `  web: { path: ${web_repo}, base: main, seed_files: [docs/seeded.txt] }`,
        "services: {}",
        ...(with_library ? ["library: { repo: web, path: docs }"] : []),
        "",
    ].join("\n");
}

function private_spec(name: string): string {
    return [
        `name: ${name}`,
        "base: main",
        "repos:",
        `  web: { path: ${web_repo}, base: main }`,
        "services: {}",
        "library: private",
        "",
    ].join("\n");
}

function add_worktree(summary_path: string, branch: string): string {
    const wt = join(summary_path, "worktrees", "web");
    mkdirSync(dirname(wt), { recursive: true });
    git(web_repo, "worktree", "add", "--quiet", "-b", branch, wt, "main");
    return wt;
}

function make_session(project: string | undefined, with_worktree: boolean, title: string) {
    const summary = create_session(home, { title });
    if (project !== undefined) {
        summary.session.project = project;
    }
    let worktree: string | null = null;
    if (with_worktree) {
        worktree = add_worktree(summary.path, `feat/${summary.session.id}`);
        summary.session.repos = { web: { path: web_repo, worktree: "worktrees/web" } };
    }
    write_session(summary);
    return { summary, worktree };
}

beforeEach(async () => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-library-"));
    home = resolve_home({
        SPINNER_HOME: join(root, "home"),
        SPINNER_PROXY_DIR: join(root, "proxy"),
        SPINNER_SESSION_IDS: "home",
    });
    mkdirSync(home.root, { recursive: true });
    web_repo = join(root, "web");
    make_repo(web_repo);
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        pi: FAKE_PI,
        extension: null,
        gh: () => Promise.reject(new Error("no gh")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
    });
    base = `http://127.0.0.1:${daemon.port}`;
});

afterEach(async () => {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
});

async function get_json<T>(path: string, expected = 200): Promise<T> {
    const response = await fetch(`${base}${path}`);
    expect(response.status, `${path}`).toBe(expected);
    return (await response.json()) as T;
}

describe("project library in a repo", () => {
    it(
        "isolates uncommitted docs per session worktree and falls back to main without one",
        async () => {
        create_project(home, repo_spec("webshop", true), false, () => {});
        const a = make_session("webshop", true, "Session A");
        const b = make_session("webshop", true, "Session B");
        const c = make_session("webshop", false, "No worktree");
        writeFileSync(join(a.worktree!, "docs", "draft.md"), "# Draft in A\n");
        writeFileSync(join(a.worktree!, "docs", ".env"), "KEY=secret\n");
        writeFileSync(join(a.worktree!, "docs", "seeded.txt"), "seed\n");
        writeFileSync(join(a.worktree!, "docs", "ignored.md"), "ignored\n");

        const view_a = await get_json<SessionResponse>(`/sessions/${a.summary.dir}`);
        expect(view_a.session.library).toEqual({
            repo: "web",
            path: "docs",
            source: "worktree",
            agent_path: "worktrees/web/docs",
        });
        const view_c = await get_json<SessionResponse>(`/sessions/${c.summary.dir}`);
        expect(view_c.session.library).toEqual({
            repo: "web",
            path: "docs",
            source: "main",
            agent_path: null,
        });

        const list_a = await get_json<LibraryResponse>(`/sessions/${a.summary.dir}/library`);
        const paths_a = list_a.entries.map((entry) => entry.path);
        expect(paths_a).toContain("draft.md");
        expect(paths_a).toContain("overview.md");
        expect(paths_a).toContain("guides/setup.md");
        expect(paths_a).not.toContain(".env");
        expect(paths_a).not.toContain("credentials.json");
        expect(paths_a).not.toContain("seeded.txt");
        expect(paths_a).not.toContain("ignored.md");

        const list_b = await get_json<LibraryResponse>(`/sessions/${b.summary.dir}/library`);
        expect(list_b.entries.map((entry) => entry.path)).not.toContain("draft.md");

        const list_c = await get_json<LibraryResponse>(`/sessions/${c.summary.dir}/library`);
        expect(list_c.entries.map((entry) => entry.path)).toContain("overview.md");
        expect(list_c.entries.map((entry) => entry.path)).not.toContain("draft.md");

        const doc = await get_json<SessionFileResponse>(
            `/sessions/${a.summary.dir}/library/text?path=draft.md`,
        );
        expect(doc.text).toBe("# Draft in A\n");
        expect(doc.editable).toBe(false);

        const detail = await get_json<ProjectDetailResponse>("/projects/webshop");
        expect(detail.summary.library).toEqual({ repo: "web", path: "docs" });
        const proj_list = await get_json<LibraryResponse>("/projects/webshop/library");
        expect(proj_list.entries.map((entry) => entry.path)).toContain("overview.md");
    });

    it("refuses hidden files, traversal, and symlinks leaving the library folder", async () => {
        create_project(home, repo_spec("webshop", true), false, () => {});
        const a = make_session("webshop", true, "Guards");
        writeFileSync(join(a.worktree!, "docs", ".env"), "SECRET=1\n");
        writeFileSync(join(a.worktree!, "docs", "seeded.txt"), "seed\n");
        symlinkSync("../src/app.ts", join(a.worktree!, "docs", "escape-repo.md"));
        symlinkSync("/etc/hosts", join(a.worktree!, "docs", "escape-host.md"));

        const dir = a.summary.dir;
        expect((await fetch(`${base}/sessions/${dir}/library/text?path=.env`)).status).toBe(403);
        expect((await fetch(`${base}/sessions/${dir}/library/text?path=seeded.txt`)).status)
            .toBe(403);
        expect((await fetch(`${base}/sessions/${dir}/library/text?path=ignored.md`)).status)
            .toBe(404);
        expect((await fetch(`${base}/sessions/${dir}/library/text?path=../src/app.ts`)).status)
            .toBe(400);
        expect((await fetch(`${base}/sessions/${dir}/library/text?path=escape-repo.md`)).status)
            .toBe(400);
        expect((await fetch(`${base}/sessions/${dir}/library/text?path=escape-host.md`)).status)
            .toBe(400);

        const list = await get_json<LibraryResponse>(`/sessions/${dir}/library`);
        const token = list.site_token ?? "";
        expect(token).toMatch(/^[0-9a-f]{32}$/);
        const html = await fetch(`${base}/sessions/${dir}/library/site/${token}/demo.html`);
        expect(html.status).toBe(200);
        expect(html.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
        expect(html.headers.get("content-security-policy")).not.toContain("allow-same-origin");
        expect(html.headers.get("x-content-type-options")).toBe("nosniff");
        const bad_token = await fetch(
            `${base}/sessions/${dir}/library/site/${"0".repeat(32)}/demo.html`,
        );
        expect(bad_token.status).toBe(404);
        const hidden_site = await fetch(`${base}/sessions/${dir}/library/site/${token}/.env`);
        expect(hidden_site.status).toBe(403);
    });

    it("changes nothing for a project without a library key", async () => {
        create_project(home, repo_spec("plain", false), false, () => {});
        const a = make_session("plain", true, "Plain");
        const view = await get_json<SessionResponse>(`/sessions/${a.summary.dir}`);
        expect(view.session.library).toBeUndefined();
        const detail = await get_json<ProjectDetailResponse>("/projects/plain");
        expect(detail.summary.library).toBeUndefined();
        expect((await fetch(`${base}/sessions/${a.summary.dir}/library`)).status).toBe(404);
        expect((await fetch(`${base}/projects/plain/library`)).status).toBe(404);
    });
});

describe("private library and passage comments", () => {
    it(
        "shares one folder between two sessions, hides dotfiles, and creates on agent start",
        async () => {
        create_project(home, private_spec("arena"), false, () => {});
        const a = make_session("arena", false, "Arena A");
        const b = make_session("arena", false, "Arena B");
        const dir = private_library_dir(home, "arena");
        expect(existsSync(dir)).toBe(false);

        const added = await fetch(`${base}/sessions/${a.summary.dir}/agents`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "lead", message: "hi" }),
        });
        expect(added.status).toBe(201);
        expect(existsSync(dir)).toBe(true);

        writeFileSync(
            join(dir, "bible.md"),
            "# Bible\n\n## Rules\n\nTurns resolve simultaneously.\n",
        );
        writeFileSync(join(dir, ".env"), "SECRET=1\n");
        writeFileSync(join(dir, ".hidden"), "skip\n");
        writeFileSync(join(dir, "credentials.json"), "{}\n");

        const list_b = await get_json<LibraryResponse>(`/sessions/${b.summary.dir}/library`);
        expect(list_b.entries.map((entry) => entry.path)).toEqual(["bible.md"]);
        expect((await fetch(`${base}/sessions/${b.summary.dir}/library/text?path=.env`)).status)
            .toBe(403);
        expect((await fetch(`${base}/sessions/${b.summary.dir}/library/text?path=.hidden`)).status)
            .toBe(404);

        const comment_res = await fetch(`${base}/sessions/${a.summary.dir}/comments`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                agent: "lead",
                text: "Clarify tie-breaking.",
                anchor: {
                    kind: "library",
                    repo: null,
                    path: "bible.md",
                    quote: "Turns resolve simultaneously.",
                    heading: "Rules",
                    line: null,
                },
            }),
        });
        expect(comment_res.status).toBe(201);
        const created = (await comment_res.json()) as CommentResponse;
        expect(created.comment.anchor).toEqual({
            kind: "library",
            repo: null,
            path: "bible.md",
            quote: "Turns resolve simultaneously.",
            heading: "Rules",
            line: 5,
        });
    });

    it(
        "delivers a repo library comment with repo, path and quote, and refuses on main checkout",
        async () => {
        create_project(home, repo_spec("webshop", true), false, () => {});
        const a = make_session("webshop", true, "With worktree");
        const no_wt = make_session("webshop", false, "Without worktree");
        for (const s of [a, no_wt]) {
            const added = await fetch(`${base}/sessions/${s.summary.dir}/agents`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ name: "lead", message: "ready" }),
            });
            expect(added.status).toBe(201);
        }
        const refused = await fetch(`${base}/sessions/${no_wt.summary.dir}/comments`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                agent: "lead",
                text: "Edit this.",
                anchor: {
                    kind: "library",
                    repo: "web",
                    path: "docs/overview.md",
                    quote: "A turn is one move",
                    heading: "Turns",
                    line: null,
                },
            }),
        });
        expect(refused.status).toBe(400);

        const ok = await fetch(`${base}/sessions/${a.summary.dir}/comments`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                agent: "lead",
                text: "Define unit.",
                anchor: {
                    kind: "library",
                    repo: "web",
                    path: "docs/overview.md",
                    quote: "A turn is one move of every unit.",
                    heading: "Turns",
                    line: null,
                },
            }),
        });
        expect(ok.status).toBe(201);
        const body = (await ok.json()) as CommentResponse;
        expect(body.comment.anchor).toEqual({
            kind: "library",
            repo: "web",
            path: "docs/overview.md",
            quote: "A turn is one move of every unit.",
            heading: "Turns",
            line: 5,
        });
    });
});

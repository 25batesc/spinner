// Goal: the project's page shows the primary checkout of each repo of a project read-only,
// through the routes that show a session's worktree: what git would commit, never a file
// that can hold a secret, never a `seed_files` entry (in a primary checkout those are the
// real files), nothing under `.git`, and no way out of the checkout. Method: a daemon on a
// temporary home; the project's repo is a real git repository this test makes in a
// temporary directory; every step goes through the HTTP routes.
import { execFileSync } from "node:child_process";
import {
    chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
    CodeFileResponse,
    CodeTreeResponse,
    ErrorResponse,
    ProjectCodeResponse,
} from "@spinner/protocol";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";

let home: SpinnerHome;
let daemon: Daemon;
let base: string;
let repos: string;
let bin: string;

function git(repo: string, ...args: string[]): string {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@acme.example"];
    const cwd = join(repos, repo);
    return execFileSync("git", [...identity, ...args], { cwd, encoding: "utf8" });
}

function put(repo: string, path: string, content: string): void {
    const absolute = join(repos, repo, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
}

beforeEach(async () => {
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-pcode-")) });
    repos = mkdtempSync(join(tmpdir(), "spinner-pcode-repos-"));
    bin = mkdtempSync(join(tmpdir(), "spinner-pcode-bin-"));
    mkdirSync(join(repos, "server"));
    git("server", "init", "--quiet", "--initial-branch=main");
    put("server", ".gitignore", "node_modules/\nlocal/\n");
    put("server", "README.md", "# arena\n");
    put("server", "src/domain/tile.ts", "export const tile = 1;\nexport const rock = 3;\n");
    // Tracked on purpose: the rule holds whether git tracks the file or not.
    put("server", ".env", "API_KEY=the-real-key\n");
    put("server", "config/local.settings", "token = the-real-token\n");
    git("server", "add", "--all", "--force");
    git("server", "commit", "--quiet", "-m", "base");
    // A seed file as it usually is in a primary checkout: on disk, ignored by git.
    put("server", "local/secrets.json", "{\"token\":\"the-real-token\"}\n");
    mkdirSync(join(home.root, "projects", "arena"), { recursive: true });
    writeFileSync(join(home.root, "projects", "arena", "spinner.yaml"), [
        "name: arena", "base: main", "repos:",
        `  server: { path: ${join(repos, "server")}, ` +
            "seed_files: [config/local.settings, local/secrets.json] }",
        `  web: { path: ${join(repos, "web")} }`,
        "services: {}", "",
    ].join("\n"));
    daemon = await start_daemon({
        home,
        port: 0,
        log: () => undefined,
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: async () => undefined,
        ui_dir: null,
        observe_interval_ms: 60_000,
        // The editor is looked for here only: the real VS Code is never started.
        code: { path: bin, app_dirs: [] },
    });
    base = `http://127.0.0.1:${daemon.port}`;
});

afterEach(async () => {
    await daemon.close();
    for (const dir of [home.root, repos, bin]) {
        rmSync(dir, { recursive: true, force: true });
    }
});

function code_url(rest: string, project = "arena"): string {
    return `${base}/projects/${project}/code${rest}`;
}

function file_url(repo: string, path: string, route = "file"): string {
    return code_url(`/${repo}/${route}?path=${encodeURIComponent(path)}`);
}

/** A refusal: the status, and the sentence, which must be the whole body. */
async function refused(url: string, init?: RequestInit): Promise<[number, string]> {
    const response = await fetch(url, init);
    const body = (await response.json()) as ErrorResponse;
    expect(Object.keys(body)).toEqual(["error"]);
    return [response.status, body.error];
}

async function listed(): Promise<ProjectCodeResponse> {
    const response = await fetch(code_url(""));
    expect(response.status).toBe(200);
    return (await response.json()) as ProjectCodeResponse;
}

describe("the repos of a project", () => {
    it("names each repo with the branch and the commit of its primary checkout", async () => {
        const head = git("server", "rev-parse", "HEAD").trim();
        expect(await listed()).toEqual({
            repos: [
                {
                    key: "server", path: join(repos, "server"), cloned: true,
                    branch: "main", commit: head,
                },
                { key: "web", path: join(repos, "web"), cloned: false, branch: null, commit: null },
            ],
            vscode: false,
        });
    });

    it("says the branch that is checked out now, and none for a detached HEAD", async () => {
        git("server", "checkout", "--quiet", "-b", "feature/fog");
        expect((await listed()).repos[0]?.branch).toBe("feature/fog");
        git("server", "checkout", "--quiet", "--detach");
        const detached = (await listed()).repos[0];
        expect([detached?.branch, detached?.commit?.length]).toEqual([null, 40]);
    });

    it("refuses an unknown project, an unknown repo and a repo that is not cloned", async () => {
        expect(await refused(code_url("", "ghost"))).toEqual([404, "no project \"ghost\""]);
        expect(await refused(code_url("/server/tree?path=", "ghost")))
            .toEqual([404, "no project \"ghost\""]);
        expect(await refused(file_url("docs", "README.md")))
            .toEqual([404, "the project arena has no repo docs"]);
        for (const route of ["tree", "file", "image"]) {
            expect(await refused(file_url("web", "README.md", route)))
                .toEqual([404, "web of arena is not cloned on this machine"]);
        }
    });
});

describe("the tree and a file of a primary checkout", () => {
    it("lists what git would commit and reads a file as its source", async () => {
        put("server", "notes.md", "untracked\n");
        put("server", "node_modules/left-pad/index.js", "module.exports = 1;\n");
        const root = await fetch(file_url("server", "", "tree"));
        const tree = (await root.json()) as CodeTreeResponse;
        expect(tree.entries.map((entry) => entry.path))
            .toEqual(["src", ".gitignore", "notes.md", "README.md"]);
        const response = await fetch(file_url("server", "src/domain/tile.ts"));
        const file = (await response.json()) as CodeFileResponse;
        expect(file).toMatchObject({
            repo: "server", path: "src/domain/tile.ts", kind: "text",
            text: "export const tile = 1;\nexport const rock = 3;\n",
            commit: git("server", "rev-parse", "HEAD").trim(), dirty: false,
        });
    });

    it("shows the checkout as it is on disk: uncommitted work shows, and is said", async () => {
        put("server", "src/domain/tile.ts", "export const tile = 2;\n");
        const response = await fetch(file_url("server", "src/domain/tile.ts"));
        const file = (await response.json()) as CodeFileResponse;
        expect([file.text, file.dirty]).toEqual(["export const tile = 2;\n", true]);
    });

    it("refuses every way out, every secret name, the seed files and .git", async () => {
        const server = join(repos, "server");
        writeFileSync(join(repos, "outside.txt"), "outside\n");
        symlinkSync(join(repos, "outside.txt"), join(server, "src", "out-link.ts"));
        symlinkSync(join(server, ".env"), join(server, "env-link"));
        const cases: [string, number, string][] = [
            ["../outside.txt", 400, "../outside.txt leaves the worktree of server"],
            ["/etc/hosts", 400, "/etc/hosts must be a path relative to the repo server"],
            [
                "src/out-link.ts", 400,
                "src/out-link.ts is a link that leaves the worktree of server",
            ],
            [
                ".env", 403,
                ".env is not shown: its name is on the list of files that can hold secrets",
            ],
            [
                "env-link", 403,
                "env-link is not shown: its name is on the list of files that can hold secrets",
            ],
            [
                "config/local.settings", 403,
                "config/local.settings is not shown: the project copies it in from the " +
                    "primary checkout (seed_files)",
            ],
            [
                "local/secrets.json", 403,
                "local/secrets.json is not shown: the project copies it in from the " +
                    "primary checkout (seed_files)",
            ],
            [".git/config", 403, ".git/config is not shown: it is inside .git"],
            ["node_modules/x.js", 404, "no file node_modules/x.js in server"],
        ];
        for (const [path, status, sentence] of cases) {
            expect([path, ...(await refused(file_url("server", path)))])
                .toEqual([path, status, sentence]);
        }
        expect((await refused(file_url("server", "..", "tree")))[0]).toBe(400);
        expect((await refused(file_url("server", ".git", "tree")))[0]).toBe(403);
        expect((await refused(file_url("server", "config/local.settings", "image")))[0])
            .toBe(415);
        // Neither the secret file nor a seed file is in a listing, tracked or not.
        const root = (await (await fetch(file_url("server", "", "tree"))).json()) as
            CodeTreeResponse;
        expect(root.entries.map((entry) => entry.path)).toEqual(["src", ".gitignore", "README.md"]);
        const text = JSON.stringify(root);
        expect([text.includes(".env"), text.includes("config"), text.includes("env-link")])
            .toEqual([false, false, false]);
    });

    it("has no changed list, no resolve and no comment: those are a session's", async () => {
        for (const path of ["/server/changed", "/server/diff?path=README.md"]) {
            expect([path, (await fetch(code_url(path))).status]).toEqual([path, 404]);
        }
        const resolve = await fetch(code_url("/resolve"), { method: "POST", body: "{}" });
        expect(resolve.status).toBe(404);
    });
});

describe("Open in VS Code from a project", () => {
    const open = (body: unknown): RequestInit => ({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });

    it("starts the `code` on PATH at the file and the line, and never at a seed file", async () => {
        const calls = join(bin, "calls.txt");
        writeFileSync(join(bin, "code"), `#!/bin/sh\necho "$@" >> '${calls}'\n`);
        chmodSync(join(bin, "code"), 0o755);
        expect((await listed()).vscode).toBe(true);
        const request = { repo: "server", path: "src/domain/tile.ts", line: 2 };
        const response = await fetch(code_url("/open"), open(request));
        expect(response.status).toBe(200);
        const absolute = join(repos, "server", "src/domain/tile.ts");
        expect(readFileSync(calls, "utf8").trim().endsWith(`${absolute}:2`)).toBe(true);
        const seed = { repo: "server", path: "local/secrets.json" };
        expect((await refused(code_url("/open"), open(seed)))[0]).toBe(403);
        expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
    });
});

// Goal: `seed_links` links a directory only when the lockfile next to it is the same in the
// primary checkout and the worktree; a changed lockfile means an install of its own.
// Method: two temporary trees with and without a lockfile difference.
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolve_home } from "../home.js";
import { next_session_id } from "../store/session-store.js";
import {
    ensure_proxy,
    postgres_version_conflict,
    proxy_mount_of,
    session_numbers_of,
    shared_use_lines,
} from "./docker.js";
import { homes_in_route_files, session_numbers_in_route_files } from "./host-service.js";
import { copy_seed_files, hide_seed_files, link_seed_dirs, stack_has_database } from "./runner.js";
import { run_ok } from "./shell.js";

describe("link_seed_dirs", () => {
    it("links when the lockfile matches and skips when it differs", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-links-"));
        const primary = join(root, "primary");
        const worktree = join(root, "worktree");
        for (const base of [primary, worktree]) {
            mkdirSync(join(base, "web"), { recursive: true });
            mkdirSync(join(base, "apps", "api"), { recursive: true });
            writeFileSync(join(base, "apps", "api", "requirements-ci.txt"), "litellm==1\n");
        }
        mkdirSync(join(primary, "web", "node_modules"));
        mkdirSync(join(primary, "apps", "api", ".venv"));
        writeFileSync(join(primary, "web", "package-lock.json"), '{"a":1}');
        writeFileSync(join(worktree, "web", "package-lock.json"), '{"a":1,"b":1}');

        const outcome = link_seed_dirs(primary, worktree, ["web/node_modules", "apps/api/.venv"]);
        expect(outcome.linked).toEqual(["apps/api/.venv"]);
        expect(outcome.present).toEqual([]);
        expect(outcome.skipped).toEqual([
            {
                dir: "web/node_modules",
                lockfile: "package-lock.json",
                cwd: join(worktree, "web"),
            },
        ]);
        expect(lstatSync(join(worktree, "apps", "api", ".venv")).isSymbolicLink()).toBe(true);
    });

    // Git reads `info/exclude` from the common dir, never from `.git/worktrees/<name>/info`.
    it("lists each link in the common dir's exclude file of a linked worktree", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-links-"));
        const primary = join(root, "primary");
        const worktree = join(root, "worktree");
        const common = join(root, "repo.git");
        const git_dir = join(common, "worktrees", "wt");
        mkdirSync(join(primary, "node_modules"), { recursive: true });
        mkdirSync(worktree, { recursive: true });
        mkdirSync(git_dir, { recursive: true });
        writeFileSync(join(worktree, ".git"), `gitdir: ${git_dir}\n`);
        writeFileSync(join(git_dir, "commondir"), "../..\n");

        const outcome = link_seed_dirs(primary, worktree, ["node_modules"]);
        expect(outcome.linked).toEqual(["node_modules"]);
        expect(readFileSync(join(common, "info", "exclude"), "utf8")).toBe("/node_modules\n");
        expect(existsSync(join(git_dir, "info", "exclude"))).toBe(false);
    });

    it("lists the link in .git/info/exclude of a plain checkout", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-links-"));
        const primary = join(root, "primary");
        const worktree = join(root, "worktree");
        mkdirSync(join(primary, "node_modules"), { recursive: true });
        mkdirSync(join(worktree, ".git"), { recursive: true });

        link_seed_dirs(primary, worktree, ["node_modules"]);
        const exclude = readFileSync(join(worktree, ".git", "info", "exclude"), "utf8");
        expect(exclude).toBe("/node_modules\n");
    });
});

// Goal: a spec without a `database` block has no database, so `up` clones nothing and `close`
// drops nothing; a block of any shape means one.
describe("stack_has_database", () => {
    const base = { name: "p", base: "main", repos: {}, services: {} };
    it("is false without a database block and true with one", () => {
        expect(stack_has_database(base)).toBe(false);
        expect(stack_has_database({ ...base, database: { mode: "template" } })).toBe(true);
        expect(stack_has_database({
            ...base,
            database: { mode: "template", server: "external" },
        })).toBe(true);
    });
});

describe("copy_seed_files", () => {
    it("copies a file once and a directory whole", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-seed-"));
        const primary = join(root, "primary");
        const worktree = join(root, "worktree");
        mkdirSync(join(primary, "vendor", "darwin-arm64"), { recursive: true });
        mkdirSync(worktree);
        writeFileSync(join(primary, ".env"), "TOKEN=x\n");
        writeFileSync(join(primary, "vendor", "darwin-arm64", "binding.node"), "bin");

        const entries = [".env", "vendor/darwin-arm64", "missing"];
        const first = copy_seed_files(primary, worktree, entries);
        expect(first).toEqual([".env", "vendor/darwin-arm64"]);
        expect(existsSync(join(worktree, "vendor", "darwin-arm64", "binding.node"))).toBe(true);
        const second = copy_seed_files(primary, worktree, [".env", "vendor/darwin-arm64"]);
        expect(second).toEqual(["vendor/darwin-arm64"]);
    });

    it("hides a tracked seed file from git status, and leaves an untracked one alone", async () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-seed-"));
        const primary = join(root, "primary");
        const worktree = join(root, "worktree");
        mkdirSync(primary);
        mkdirSync(worktree);
        const git = (...args: string[]) => run_ok("git", args, { cwd: worktree });
        await git("init", "--quiet");
        await git("config", "user.email", "t@example.com");
        await git("config", "user.name", "t");
        writeFileSync(join(worktree, ".env.local"), "PORT=3000\n");
        writeFileSync(join(worktree, ".gitignore"), ".npmrc\n");
        await git("add", ".env.local", ".gitignore");
        await git("commit", "--quiet", "-m", "seed");
        // The primary's copies differ: the local values Spinner seeds in.
        writeFileSync(join(primary, ".env.local"), "PORT=4100\n");
        writeFileSync(join(primary, ".npmrc"), "//registry/:_authToken=x\n");
        expect(copy_seed_files(primary, worktree, [".env.local", ".npmrc"])).toEqual([
            ".env.local",
            ".npmrc",
        ]);
        expect((await git("status", "--short")).trim()).toBe("M .env.local");
        expect(await hide_seed_files(worktree, [".env.local", ".npmrc", "missing"])).toEqual([
            ".env.local",
        ]);
        expect((await git("status", "--short")).trim()).toBe("");
        expect(readFileSync(join(worktree, ".env.local"), "utf8")).toBe("PORT=4100\n");
        // Again: still hidden, still reported.
        expect(await hide_seed_files(worktree, [".env.local"])).toEqual([".env.local"]);
    });

    it("reports a path the worktree already has and skips a copy into a linked directory", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-seed-"));
        const primary = join(root, "primary");
        const worktree = join(root, "worktree");
        mkdirSync(join(primary, "node_modules", "sass", "vendor"), { recursive: true });
        writeFileSync(join(primary, "node_modules", "sass", "vendor", "binding.node"), "bin");
        mkdirSync(worktree);

        const links = link_seed_dirs(primary, worktree, ["node_modules"]);
        expect(links.linked).toEqual(["node_modules"]);
        const again = link_seed_dirs(primary, worktree, ["node_modules"]);
        expect(again.present).toEqual(["node_modules"]);
        const copied = copy_seed_files(primary, worktree, ["node_modules/sass/vendor"]);
        expect(copied).toEqual([]);
    });
});

describe("shared containers are machine-global", () => {
    it("lists every use that down --shared would break", () => {
        expect(shared_use_lines({ projects: [], route_files: [], live_pids: [] })).toEqual([]);
        const lines = shared_use_lines({
            projects: ["spinner-s016", "spinner-s017"],
            route_files: ["spinner-s016.yaml"],
            live_pids: ["s016-a/backend"],
        });
        expect(lines).toEqual([
            "stacks with containers: spinner-s016, spinner-s017",
            "route files in the proxy directory: spinner-s016.yaml",
            "host services alive: s016-a/backend",
        ]);
    });

    it("publishes the configured preview port only on loopback", async () => {
        // Record the arguments instead of starting a second machine-wide proxy.
        const root = mkdtempSync(join(tmpdir(), "spinner-proxy-"));
        const before = process.env["PATH"];
        try {
            writeFileSync(join(root, "docker"), [
                "#!/bin/sh",
                'test "$1" = run || exit 1',
                'printf "%s\\n" "$@" > "${0%/*}/args"',
            ].join("\n"), { mode: 0o755 });
            process.env["PATH"] = root;
            await ensure_proxy(8080, join(root, "routes"));
            const args = readFileSync(join(root, "args"), "utf8").split("\n");
            expect(args[args.indexOf("-p") + 1]).toBe("127.0.0.1:8080:80");
        } finally {
            process.env["PATH"] = before;
            rmSync(root, { recursive: true, force: true });
        }
    });

    it("reads the directory a running proxy mounts, and none for an unlabelled one", () => {
        const config = "traefik:v3.6|-v|/tmp/one/proxy:/dynamic:ro|--log.level=WARN";
        expect(proxy_mount_of(config)).toBe("/tmp/one/proxy");
        expect(proxy_mount_of("")).toBeNull();
        expect(proxy_mount_of("traefik:v3.6|--log.level=WARN")).toBeNull();
        const projects = ["spinner-s016", "spinner-proxy", "spinner-s3"];
        expect(session_numbers_of(projects)).toEqual([16, 3]);
    });

    it("refuses to recreate a running Postgres for another major version", () => {
        const running = { state: "running" as const, image: "postgres:16", config: "" };
        expect(postgres_version_conflict(running, "16")).toBeNull();
        expect(postgres_version_conflict(running, "17")).toMatch(/postgres:16/);
        const stopped = { state: "stopped" as const, image: "postgres:16", config: "" };
        expect(postgres_version_conflict(stopped, "17")).toBeNull();
    });

    it("next_session_id counts the proxy directory's route files and the home's own", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-ids-"));
        const proxy = join(root, "proxy");
        mkdirSync(proxy);
        writeFileSync(join(proxy, "spinner-s042.yaml"), "# home: /elsewhere\nhttp: {}\n");
        writeFileSync(join(proxy, "notes.yaml"), "");
        const machine = resolve_home({
            SPINNER_HOME: join(root, "home"),
            SPINNER_PROXY_DIR: proxy,
            SPINNER_SESSION_IDS: "machine",
        });
        expect(machine.ids_scope).toBe("machine");
        expect(next_session_id(machine).slice(0, 4) >= "s043").toBe(true);
        expect(session_numbers_in_route_files(proxy)).toEqual([42]);
        expect(homes_in_route_files(proxy)).toEqual(["/elsewhere"]);
        const local = resolve_home({
            SPINNER_HOME: join(root, "home"),
            SPINNER_PROXY_DIR: proxy,
            SPINNER_SESSION_IDS: "home",
        });
        expect(next_session_id(local)).toBe("s001");
    });
});

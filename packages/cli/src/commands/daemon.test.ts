// Goal: `spinner daemon start|status|stop` manage a real background spinnerd on a scratch
// home and a free port: start answers `/health` with the build, a second start is a no-op,
// a stale pid file does not block a start, and stop ends the process. Method: the built
// `packages/daemon/dist/main.js` (the build runs before the tests), a temporary SPINNER_HOME
// and a port the OS hands out, through the public `run_cli` entry.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EXIT_OLDER_BUILD } from "@spinner/daemon";
import { run_cli, type CliIo } from "../cli.js";

const daemon_dir = join(import.meta.dirname, "..", "..", "..", "daemon");
const main_js = join(daemon_dir, "dist", "main.js");
/** The daemon reports its package version; the test reads the same file. */
const daemon_version = (
    JSON.parse(readFileSync(join(daemon_dir, "package.json"), "utf8")) as { version: string }
).version;

let root: string;
let out: string[];
let err: string[];
let io: CliIo;

/** A port the OS says is free now; the daemon binds it a moment later. */
function free_port(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (address === null || typeof address === "string") {
                reject(new Error("no address"));
                return;
            }
            server.close(() => resolve(address.port));
        });
    });
}

async function setup(): Promise<void> {
    root = mkdtempSync(join(tmpdir(), "spinner-daemon-"));
    out = [];
    err = [];
    const port = await free_port();
    io = {
        env: {
            SPINNER_HOME: root,
            SPINNER_PORT: String(port),
            SPINNER_POLL_SECONDS: "0",
            SPINNER_NOTIFY: "off",
            SPINNER_SESSION_IDS: "home",
            PATH: process.env["PATH"] ?? "",
        },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
    };
}

afterEach(async () => {
    // A daemon left behind would hold its port and its pid across tests.
    await run_cli(["daemon", "stop"], io);
});

describe.skipIf(!existsSync(main_js))("spinner daemon", () => {
    it("starts once, reports its build, and stops", async () => {
        await setup();
        expect(await run_cli(["daemon", "status"], io)).toBe(1);
        expect(out[0]).toMatch(/not running/);

        expect(await run_cli(["daemon", "start"], io)).toBe(0);
        expect(out.at(-2)).toMatch(/started \(pid \d+\) at http:\/\/127\.0\.0\.1:\d+/);
        expect(out.at(-1)).toMatch(new RegExp(`build ${daemon_version.replace(/\./g, "\\.")} \\(`));
        const pid = Number.parseInt(readFileSync(join(root, "daemon.pid"), "utf8"), 10);
        expect(pid).toBeGreaterThan(0);

        expect(await run_cli(["daemon", "start"], io)).toBe(0);
        expect(out.at(-1)).toBe(`spinner daemon: already running (pid ${pid}) at ${url()}`);

        expect(await run_cli(["daemon", "status"], io)).toBe(0);
        expect(out.at(-3)).toBe(`spinner daemon: running (pid ${pid}) at ${url()}`);
        expect(out.at(-2)).toMatch(/, ui (none|\w+)$/);
        expect(out.at(-1)).toMatch(new RegExp(`home ${root}$`));

        expect(await run_cli(["daemon", "logs", "--no-follow"], io)).toBe(0);
        expect(out.at(-1)).toMatch(/spinnerd listening on/);

        expect(await run_cli(["daemon", "stop"], io)).toBe(0);
        expect(out.at(-1)).toBe(`spinner daemon: stopped (pid ${pid})`);
        expect(existsSync(join(root, "daemon.pid"))).toBe(false);
        expect(await run_cli(["daemon", "status"], io)).toBe(1);
        expect(err).toEqual([]);
    });

    it("restarts: a new process on the same port, with the home's env file sourced", async () => {
        await setup();
        expect(await run_cli(["daemon", "start"], io)).toBe(0);
        const first = Number.parseInt(readFileSync(join(root, "daemon.pid"), "utf8"), 10);

        // `<home>/env` holds what the daemon must have whoever starts it. It is sourced at
        // each start: a UI directory it names is the one the restarted daemon looks in.
        const ui_dir = join(root, "ui-from-env-file");
        writeFileSync(join(root, "env"), `SPINNER_UI_DIR=${ui_dir}\n`);
        expect(await run_cli(["daemon", "restart"], io)).toBe(0);
        const second = Number.parseInt(readFileSync(join(root, "daemon.pid"), "utf8"), 10);
        expect(second).not.toBe(first);
        expect(out).toContain(`spinner daemon: stopped (pid ${first})`);
        expect(out.at(-2)).toBe(`spinner daemon: started (pid ${second}) at ${url()}`);
        const page = await (await fetch(`${url()}/`)).text();
        expect(page).toContain(join(ui_dir, "index.html"));

        // A restart with no daemon running is a start.
        expect(await run_cli(["daemon", "stop"], io)).toBe(0);
        expect(await run_cli(["daemon", "restart"], io)).toBe(0);
        expect(out.at(-2)).toMatch(/started \(pid \d+\)/);
        expect(err).toEqual([]);
    }, 60_000);

    it("removes a stale pid file and starts", async () => {
        await setup();
        // The largest pid macOS and Linux hand out is below this; the process cannot exist.
        writeFileSync(join(root, "daemon.pid"), "4194304\n");
        expect(await run_cli(["daemon", "status"], io)).toBe(1);
        expect(out.at(-1)).toMatch(/stale pid file for 4194304 removed/);
        expect(await run_cli(["daemon", "start"], io)).toBe(0);
        expect(out.at(-2)).toMatch(/started \(pid \d+\)/);
    });

    it("rejects a config.yaml with a secret in it before starting anything", async () => {
        await setup();
        writeFileSync(join(root, "config.yaml"), "slack:\n  token: xoxp-not-here\n");
        expect(await run_cli(["daemon", "start"], io)).toBe(1);
        expect(err[0]).toMatch(/"slack.token" looks like a secret/);
        expect(existsSync(join(root, "daemon.pid"))).toBe(false);
    });

    it("records this build on a home that has no build.json", async () => {
        await setup();
        expect(existsSync(join(root, "build.json"))).toBe(false);
        expect(await run_cli(["daemon", "start"], io)).toBe(0);
        const record = JSON.parse(readFileSync(join(root, "build.json"), "utf8")) as {
            commit: unknown;
            version: string;
        };
        expect(record.version).toBe(daemon_version);
        expect(record.commit).toMatch(/^[0-9a-f]{40}$/);
        const health = (await (await fetch(`${url()}/health`)).json()) as {
            home_build: { commit: string };
            build: { commit_full?: string };
        };
        expect(health.home_build.commit).toBe(record.commit);
        expect(health.build.commit_full).toBe(record.commit);
    }, 60_000);

    it("refuses an older build without changing the home, unless allowed", async () => {
        await setup();
        writeFileSync(join(root, "settings.yaml"), "themes:\n  - kept\n");
        mkdirSync(join(root, "sessions", "s001-old"), { recursive: true });
        writeFileSync(join(root, "sessions", "s001-old", "session.yaml"), "title: kept\n");
        const recorded = {
            commit: "ab".repeat(20),
            version: "9.9.9",
            commit_time: "2026-12-01T00:00:00.000Z",
            written: "2026-12-01T00:00:00.000Z",
        };
        writeFileSync(join(root, "build.json"), `${JSON.stringify(recorded, null, 2)}\n`);
        const before = hash_tree(root);

        expect(await run_cli(["daemon", "start"], io)).toBe(EXIT_OLDER_BUILD);
        expect(err).toEqual([
            // The version is this package's own, whatever the release: 9.9.9 is above it.
            expect.stringMatching(
                /^This Spinner build \([0-9a-f]{7}, \d+\.\d+\.\d+\) is older than /,
            ),
        ]);
        expect(err[0]).toContain(root);
        expect(err[0]).toContain("abababa, 9.9.9");
        expect(err.join("\n")).not.toMatch(/exited with/);
        expect(hash_tree(root)).toBe(before);
        expect(existsSync(join(root, "daemon.pid"))).toBe(false);
        const logged = readFileSync(join(root, "daemon.log"), "utf8")
            .split("\n")
            .filter((line) => line.startsWith("This Spinner build ("));
        expect(logged).toEqual([err[0]]);

        expect(await run_cli(["daemon", "start", "--allow-older"], io)).toBe(0);
        const after = JSON.parse(readFileSync(join(root, "build.json"), "utf8")) as {
            version: string;
        };
        expect(after.version).toBe("9.9.9");
        expect(await run_cli(["daemon", "status"], io)).toBe(0);
        expect(out.at(-1)).toBe("spinner daemon: home last used by abababa, 9.9.9");
    }, 60_000);

    it("leaves a running newer daemon up when an older checkout restarts", async () => {
        await setup();
        const built = pair();
        expect(await run_cli(["daemon", "start"], io)).toBe(0);
        const pid = Number.parseInt(readFileSync(join(root, "daemon.pid"), "utf8"), 10);
        writeFileSync(
            join(root, "build.json"),
            `${JSON.stringify({
                commit: built.B,
                version: daemon_version,
                commit_time: "2026-12-01T00:00:00.000Z",
                written: "2026-12-01T00:00:00.000Z",
            })}\n`,
        );
        io.env["SPINNER_BUILD_DIR"] = built.worktree;

        expect(await run_cli(["daemon", "restart"], io)).toBe(EXIT_OLDER_BUILD);
        expect(err.at(-1)).toMatch(/is older than the one that last used/);
        expect(err.join("\n")).not.toMatch(/stopped/);
        expect(readFileSync(join(root, "daemon.pid"), "utf8")).toBe(`${pid}\n`);
        expect((await fetch(`${url()}/health`)).ok).toBe(true);
        rmSync(built.repo, { recursive: true, force: true });
    }, 60_000);
});

function url(): string {
    return `http://127.0.0.1:${io.env["SPINNER_PORT"] ?? ""}`;
}

/** Every file under `root` except the daemon log, which a refusal is allowed to append to. */
function hash_tree(dir: string): string {
    const hash = createHash("sha256");
    const walk = (current: string) => {
        for (const name of readdirSync(current).sort()) {
            const path = join(current, name);
            if (name === "daemon.log") {
                continue;
            }
            const stats = statSync(path);
            hash.update(path.slice(dir.length));
            if (stats.isDirectory()) {
                walk(path);
            } else {
                hash.update(readFileSync(path));
            }
        }
    };
    walk(dir);
    return hash.digest("hex");
}

/** Commits A → B, and a worktree checked out at A. The caller deletes `repo`. */
function pair(): { repo: string; worktree: string; B: string } {
    const repo = mkdtempSync(join(tmpdir(), "spinner-daemon-git-"));
    const git = (...args: string[]) => {
        execFileSync("git", ["-C", repo, ...args], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        });
    };
    const identity = ["-c", "user.email=t@t", "-c", "user.name=t"];
    git("init", "-q", "-b", "main");
    git(...identity, "commit", "-q", "--allow-empty", "-m", "A");
    const A = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    git(...identity, "commit", "-q", "--allow-empty", "-m", "B");
    const B = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const worktree = join(repo, "at-a");
    git("worktree", "add", "--detach", worktree, A);
    return { repo, worktree, B };
}

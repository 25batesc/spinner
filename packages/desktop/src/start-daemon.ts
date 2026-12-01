// Runs `spinner daemon start` or `spinner daemon restart` from the checkout:
// `node packages/cli/dist/main.js daemon <verb>`.
// The CLI spawns the daemon with its own `process.execPath`, so the Node that runs the CLI
// is the Node that runs the daemon. `node` on PATH wins; when the app was launched from
// Finder with no PATH to speak of, Electron's own Node runs it (`ELECTRON_RUN_AS_NODE`),
// which is the same major version. The checkout is the package's grandparent in development
// and `dist/repo.json`, written by `scripts/package.ts`, in the packaged app.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_MAIN = join("packages", "cli", "dist", "main.js");
/**
 * The CLI's own waits are 10 s for a daemon to stop and 20 s for `/health`; this bounds a
 * CLI that hangs for another reason.
 */
const START_COMMAND_TIMEOUT_MS = 40_000;

/**
 * Directories a Finder launch does not have. `~/.local/bin` is where `pi` lives on this
 * machine; Homebrew and the system dirs cover `git`, `gh` and `docker`.
 */
const DAEMON_PATH_TAIL = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

/** The packaged app recorded a Node that is no longer there. The operator can act on this. */
export class NodeMissingError extends Error {
    readonly node_path: string;

    constructor(node_path: string) {
        super(
            `Spinner cannot find Node at ${node_path}. ` +
                "Run `pnpm --filter @spinner/desktop install-app` again.",
        );
        this.name = "NodeMissingError";
        this.node_path = node_path;
    }
}

/** What the app asks the CLI to do with the daemon. */
export type DaemonVerb = "start" | "restart";

export interface StartCommand {
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    cwd: string;
}

/** The checkout this app runs from. `SPINNER_REPO` overrides, for a packaged app moved. */
export function repo_root(env: NodeJS.ProcessEnv = process.env): string {
    const override = env["SPINNER_REPO"];
    if (override !== undefined && override !== "") {
        return resolve(override);
    }
    const dist = dirname(fileURLToPath(import.meta.url));
    const baked = join(dist, "repo.json");
    if (existsSync(baked)) {
        const parsed = JSON.parse(readFileSync(baked, "utf8")) as { root?: unknown };
        assert.equal(typeof parsed.root, "string", "repo.json must hold { root }");
        return parsed.root as string;
    }
    return resolve(dist, "..", "..", "..");
}

export function find_node_on_path(env: NodeJS.ProcessEnv): string | null {
    const path = env["PATH"] ?? "";
    for (const dir of path.split(delimiter)) {
        if (dir === "") {
            continue;
        }
        const candidate = join(dir, "node");
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            continue;
        }
    }
    return null;
}

/** `{ node }` written by `scripts/package.ts` beside `repo.json`. Null in a dev run. */
export function recorded_node(path: string): string | null {
    if (!existsSync(path)) {
        return null;
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { node?: unknown };
    assert.equal(typeof parsed.node, "string", "node.json must hold { node }");
    return parsed.node as string;
}

/** Node's directory, `~/.local/bin`, then the usual bins, then whatever PATH already had. */
export function daemon_path(node_dir: string, home: string, existing: string | undefined): string {
    const head = [node_dir, join(home, ".local", "bin"), ...DAEMON_PATH_TAIL];
    const rest = (existing ?? "")
        .split(delimiter)
        .filter((part) => part !== "" && !head.includes(part));
    return [...head, ...rest].join(delimiter);
}

export function start_command(
    root: string,
    env: NodeJS.ProcessEnv,
    electron_exec_path: string,
    verb: DaemonVerb = "start",
    node_file?: string,
): StartCommand {
    const main = join(root, CLI_MAIN);
    assert.ok(existsSync(main), `${main} is missing: run pnpm -r build first`);
    const recorded = recorded_node(
        node_file ?? join(dirname(fileURLToPath(import.meta.url)), "node.json"),
    );
    let command: string;
    let child_env = env;
    if (recorded !== null) {
        if (!existsSync(recorded)) {
            throw new NodeMissingError(recorded);
        }
        command = recorded;
    } else {
        const node = find_node_on_path(env);
        if (node !== null) {
            command = node;
        } else {
            command = electron_exec_path;
            child_env = { ...env, ELECTRON_RUN_AS_NODE: "1" };
        }
    }
    const home = child_env["HOME"] ?? homedir();
    return {
        command,
        args: [main, "daemon", verb],
        env: { ...child_env, PATH: daemon_path(dirname(command), home, child_env["PATH"]) },
        cwd: root,
    };
}

const REFUSAL_PREFIX = "This Spinner build (";

/**
 * The daemon's refusal sentence, when `text` carries one. Kept here so the app does not
 * depend on the daemon package. The CLI prints this sentence alone on exit 78.
 */
export function refusal_sentence(text: string): string | null {
    const lines = text.split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const trimmed = (lines[index] ?? "").trim();
        if (trimmed.startsWith(REFUSAL_PREFIX)) {
            return trimmed;
        }
    }
    return null;
}

/**
 * What the window shows when start or restart fails. A home-build refusal is the sentence
 * alone, not the CLI wrapper and not the generic `/health` wait message.
 */
export function daemon_failure_message(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return refusal_sentence(text) ?? text;
}

/** Resolves when the CLI exits 0; rejects with its last output otherwise. */
export function run_start_command(command: StartCommand, log: (line: string) => void) {
    return new Promise<void>((resolve_promise, reject) => {
        log(`${command.command} ${command.args.join(" ")} (cwd ${command.cwd})`);
        const child = spawn(command.command, command.args, {
            cwd: command.cwd,
            env: command.env,
            stdio: ["ignore", "pipe", "pipe"],
        });
        const output: string[] = [];
        const collect = (chunk: Buffer) => {
            for (const line of chunk.toString("utf8").split("\n")) {
                if (line !== "") {
                    output.push(line);
                    log(line);
                }
            }
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        const timer = setTimeout(() => {
            child.kill("SIGTERM");
            reject(new Error(`spinner daemon: no exit after ${START_COMMAND_TIMEOUT_MS} ms`));
        }, START_COMMAND_TIMEOUT_MS);
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("exit", (code) => {
            clearTimeout(timer);
            if (code === 0) {
                resolve_promise();
            } else {
                const tail = output.slice(-5).join("\n");
                reject(new Error(`spinner daemon exited ${code}:\n${tail}`));
            }
        });
    });
}

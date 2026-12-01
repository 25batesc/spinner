// node-pty is loaded only when a terminal is asked for. A missing binary must not stop
// the rest of the daemon. The spawn-helper in the prebuild ships without the exec bit
// under pnpm, so the first load sets it; otherwise posix_spawnp fails on macOS.
import { chmodSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { IPty } from "node-pty";

export interface PtySpawnOptions {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
}

export interface SpawnedPty {
    pid: number;
    readonly process: string;
    onData(cb: (data: string) => void): void;
    onExit(cb: (event: { exitCode: number }) => void): void;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
}

export interface PtyModule {
    spawn(file: string, args: string[], options: PtySpawnOptions): SpawnedPty;
}

export type PtyLoader = () => Promise<PtyModule>;

const PTY_MISSING = "The terminal needs node-pty, which did not load";

export function pty_sentence(reason: string): string {
    const short = reason.replace(/\s+/g, " ").slice(0, 180);
    return `${PTY_MISSING}: ${short}. Run pnpm install in the Spinner checkout.`;
}

/** The prebuilt helper must be executable. pnpm's copy of the tarball leaves it 644. */
export function ensure_spawn_helper(): void {
    if (process.platform === "win32") {
        return;
    }
    const require = createRequire(import.meta.url);
    let entry: string;
    try {
        entry = require.resolve("node-pty");
    } catch {
        return;
    }
    const helper = join(
        dirname(entry),
        "..",
        "prebuilds",
        `${process.platform}-${process.arch}`,
        "spawn-helper",
    );
    if (existsSync(helper)) {
        chmodSync(helper, 0o755);
    }
}

export async function load_node_pty(): Promise<PtyModule> {
    ensure_spawn_helper();
    const imported = await import("node-pty");
    return {
        spawn(file, args, options): SpawnedPty {
            return wrap(imported.spawn(file, args, options));
        },
    };
}

function wrap(pty: IPty): SpawnedPty {
    return {
        pid: pty.pid,
        get process() {
            return pty.process;
        },
        onData(cb) {
            pty.onData(cb);
        },
        onExit(cb) {
            pty.onExit((event) => cb({ exitCode: event.exitCode }));
        },
        write(data) {
            pty.write(data);
        },
        resize(cols, rows) {
            pty.resize(cols, rows);
        },
        kill(signal) {
            pty.kill(signal);
        },
    };
}

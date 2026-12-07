// A throwaway Postgres cluster for a test or a proof: `initdb` into a directory of its own
// under the system's temp directory, `pg_ctl start` on 127.0.0.1 at a free port, and a unix
// socket directory inside the same directory. It never touches a server that is already on
// the machine: every run has its own directory and its own port, so a leftover of a crashed
// run blocks nothing. Authentication is `trust` for 127.0.0.1 alone. No Docker.
import { execFileSync, spawnSync } from "node:child_process";
import {
    existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** Where Homebrew puts the binaries of a versioned Postgres on an Apple silicon Mac. */
const MAC_BIN_DIRS: readonly string[] = ["/opt/homebrew/opt/postgresql@17/bin"];

/** Debian and Ubuntu (GitHub's runner too) keep them out of PATH, one directory per version. */
const LINUX_ROOT = "/usr/lib/postgresql";

/** The binaries a cluster needs. */
const BINARIES: readonly string[] = ["initdb", "pg_ctl", "postgres"];

/** Upper bounds, in seconds, on the waits of `pg_ctl`. */
const START_WAIT_S = 30;
const STOP_WAIT_S = 15;
/** Upper bound on `initdb`. */
const INITDB_MS = 60_000;
/** A start is tried again on another port when another process took the port first. */
const START_ATTEMPTS_MAX = 3;
/** Lines of the server's log an error of the start carries; the directory is removed. */
const LOG_LINES_MAX = 20;

/** The superuser of every throwaway cluster. */
const CLUSTER_USER = "tester";

export interface Cluster {
    host: string;
    port: number;
    /** The cluster's superuser; `trust` lets it in from 127.0.0.1 with no password. */
    user: string;
    /** The cluster's own directory: data, socket and log. */
    dir: string;
    /** Stops the server and removes the directory. Safe to call twice. */
    stop(): void;
}

function has_binaries(dir: string): boolean {
    return BINARIES.every((name) => existsSync(join(dir, name)));
}

/**
 * The directory that holds `initdb`, `pg_ctl` and `postgres`, or null: Homebrew's on a Mac,
 * the newest version under `/usr/lib/postgresql` on Linux, then PATH.
 */
export function find_postgres_bin(env: NodeJS.ProcessEnv = process.env): string | null {
    const candidates: string[] = [...MAC_BIN_DIRS];
    if (existsSync(LINUX_ROOT)) {
        const versions = readdirSync(LINUX_ROOT)
            .sort((a, b) => Number(b) - Number(a))
            .map((version) => join(LINUX_ROOT, version, "bin"));
        candidates.push(...versions);
    }
    candidates.push(...(env["PATH"] ?? "").split(delimiter).filter((dir) => dir !== ""));
    return candidates.find(has_binaries) ?? null;
}

/**
 * The binaries for a test file, or null when the tests must be skipped. Without Postgres the
 * file says so in one loud line; under `CI` a missing Postgres is an error, so a runner
 * without it fails the suite instead of passing with the read-only tests left out.
 */
export function postgres_for_tests(env: NodeJS.ProcessEnv = process.env): string | null {
    const bin = find_postgres_bin(env);
    if (bin !== null) {
        return bin;
    }
    const line =
        "NO POSTGRES BINARIES (initdb, pg_ctl, postgres) on this machine: " +
        "the database viewer's tests need them";
    if (env["CI"] !== undefined && env["CI"] !== "") {
        throw new Error(`${line}; CI is set, so this fails`);
    }
    console.warn(`\n!!! ${line}; THEY ARE SKIPPED !!!\n`);
    return null;
}

function free_port(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = createServer();
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", () => {
            // SAFETY: a TCP server that listens has an `AddressInfo`.
            const { port } = probe.address() as AddressInfo;
            probe.close(() => resolve(port));
        });
    });
}

function stop_cluster(bin: string, dir: string): void {
    if (!existsSync(dir)) {
        return;
    }
    // `immediate` does not wait for clients; the data is thrown away anyway.
    spawnSync(
        join(bin, "pg_ctl"),
        ["stop", "-D", join(dir, "data"), "-m", "immediate", "-w", "-t", String(STOP_WAIT_S)],
        { stdio: "ignore", timeout: (STOP_WAIT_S + 5) * 1000 },
    );
    rmSync(dir, { recursive: true, force: true });
}

/**
 * Makes and starts a cluster. `port` asks for one port (a proof's); without it the helper
 * picks a free one. The caller must call `stop`; the process's exit stops it too, so a test
 * run that throws leaves no server behind.
 */
export async function start_cluster(bin: string, port?: number): Promise<Cluster> {
    const dir = mkdtempSync(join(tmpdir(), "spinner-pg-"));
    const data = join(dir, "data");
    try {
        execFileSync(
            join(bin, "initdb"),
            ["-D", data, "-U", CLUSTER_USER, "-A", "trust", "-E", "UTF8", "--locale=C",
                "--no-sync"],
            { stdio: "ignore", timeout: INITDB_MS },
        );
        // Only 127.0.0.1 gets in: no `local` line, so the socket in `dir` admits nobody.
        writeFileSync(join(data, "pg_hba.conf"), "host all all 127.0.0.1/32 trust\n");
        let last = "";
        for (let attempt = 0; attempt < START_ATTEMPTS_MAX; attempt += 1) {
            const chosen = port ?? (await free_port());
            const options =
                `-p ${chosen} -c listen_addresses=127.0.0.1 ` +
                `-c unix_socket_directories=${dir} -c fsync=off -c max_connections=20`;
            const started = spawnSync(
                join(bin, "pg_ctl"),
                ["start", "-D", data, "-w", "-t", String(START_WAIT_S),
                    "-l", join(dir, "log"), "-o", options],
                { stdio: "ignore", timeout: (START_WAIT_S + 5) * 1000 },
            );
            if (started.status === 0) {
                const stop = (): void => stop_cluster(bin, dir);
                process.once("exit", stop);
                return { host: "127.0.0.1", port: chosen, user: CLUSTER_USER, dir, stop };
            }
            last = `pg_ctl start on port ${chosen} exited ${String(started.status)}`;
        }
        const log = existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8") : "";
        throw new Error(`${last}: ${log.split("\n").slice(-LOG_LINES_MAX).join("\n")}`);
    } catch (error) {
        stop_cluster(bin, dir);
        throw error;
    }
}

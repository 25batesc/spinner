// Entry of the terminal host process. The daemon starts it detached, with its output
// appended to `<home>/log/pty-host.log`: `node host-main.js --home <root> --build <commit>`.
import { fstatSync, ftruncateSync, writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { HOST_IDLE_EXIT_MS, HOST_LOG_BYTES_MAX } from "./bounds.js";
import { load_node_pty } from "./pty.js";
import { PtyHost } from "./pty-host.js";

/** Another live host already serves this home. Same meaning as the daemon's exit 3. */
const EXIT_HOME_TAKEN = 3;

/**
 * Standard output is the log file, opened for append by the daemon. Past the bound the
 * file is emptied before the next line, so the log cannot fill the disk.
 */
function log(line: string): void {
    try {
        if (fstatSync(1).size > HOST_LOG_BYTES_MAX) {
            ftruncateSync(1, 0);
        }
        writeSync(1, `${new Date().toISOString()} ${line}\n`);
    } catch {
        // A log that cannot be written must not end the operator's shells.
    }
}

async function main(): Promise<number | null> {
    const { values } = parseArgs({
        options: {
            home: { type: "string" },
            build: { type: "string" },
            "idle-ms": { type: "string" },
        },
    });
    if (values.home === undefined || values.home === "") {
        log("terminal host: --home <spinner home> is required");
        return 2;
    }
    const idle = Number(values["idle-ms"] ?? HOST_IDLE_EXIT_MS);
    const host = new PtyHost({
        home_root: values.home,
        build: values.build ?? "unknown",
        idle_ms: Number.isFinite(idle) && idle > 0 ? idle : HOST_IDLE_EXIT_MS,
        log,
        load_pty: load_node_pty,
        on_stopped: () => setImmediate(() => process.exit(0)),
    });
    // A machine shutdown sends SIGTERM: every shell is ended by its group first.
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
        process.on(signal, () => void host.stop(`received ${signal}`));
    }
    if (!(await host.start())) {
        log(`terminal host: another host already serves ${values.home}`);
        return EXIT_HOME_TAKEN;
    }
    return null;
}

main().then(
    (code) => {
        if (code !== null) {
            process.exit(code);
        }
    },
    (error: unknown) => {
        log(`terminal host: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    },
);

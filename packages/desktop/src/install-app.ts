// Copies a built Spinner.app into a folder the operator can open from the Dock or Spotlight.
// The copy lands under a temp name first and is renamed only when it is complete, so a failed
// copy never replaces a working app. The real default is ~/Applications; tests pass `--to`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const APP_BUNDLE_NAME = "Spinner.app";
const INCOMING_NAME = "Spinner.app.incoming";

export function install_refused_message(app_path: string): string {
    return (
        `Spinner is running from ${app_path}. Quit it (Spinner menu, Quit Spinner) ` +
        "and run install-app again."
    );
}

export function open_instructions(): string {
    return "Open it with `open -a Spinner`, from Spotlight, or by dragging it to the Dock.";
}

/** True when a process command line names the installed bundle. The caller's own app is not it. */
export function bundle_is_running(app_path: string, commands: readonly string[]): boolean {
    return commands.some((line) => line.includes(app_path));
}

export function read_process_commands(): string[] {
    const run = spawnSync("ps", ["-ax", "-o", "command="], { encoding: "utf8" });
    if (run.status !== 0) {
        throw new Error("Could not list processes to see if Spinner.app is running.");
    }
    return run.stdout.split("\\n").filter((line) => line !== "");
}

export interface InstallInput {
    source_app: string;
    dest_dir: string;
    running: (app_path: string) => boolean;
}

/** Copies `source_app` to `dest_dir/Spinner.app`. Returns the installed path. */
export function install_bundle(input: InstallInput): string {
    assert.ok(existsSync(input.source_app), `${input.source_app} is missing: run package first`);
    const final_app = join(input.dest_dir, APP_BUNDLE_NAME);
    if (input.running(final_app)) {
        throw new Error(install_refused_message(final_app));
    }
    mkdirSync(input.dest_dir, { recursive: true });
    const incoming = join(input.dest_dir, INCOMING_NAME);
    if (existsSync(incoming)) {
        renameSync(incoming, join(tmpdir(), `spinner-app-incoming-${Date.now()}`));
    }
    // The bundle's frameworks are relative symlinks (`Resources -> Versions/Current/Resources`).
    // Node's default rewrites each to an absolute path into the source, and the installed app
    // then crashed at launch with "icudtl.dat not found in bundle" (2026-12-01).
    cpSync(input.source_app, incoming, { recursive: true, verbatimSymlinks: true });
    assert.ok(existsSync(join(incoming, "Contents", "MacOS", "Spinner")), "the copy has no binary");
    if (existsSync(final_app)) {
        // Move the old app aside. A rename is the replace; the old copy is not deleted here.
        renameSync(final_app, join(tmpdir(), `spinner-app-previous-${Date.now()}`));
    }
    renameSync(incoming, final_app);
    return final_app;
}

/** The packaged bundle is stale when dist or the icon is newer than its binary. */
export function package_needed(app_binary: string, newer_than: readonly string[]): boolean {
    if (!existsSync(app_binary)) {
        return true;
    }
    const built = statSync(app_binary).mtimeMs;
    return newer_than.some((path) => existsSync(path) && statSync(path).mtimeMs > built);
}

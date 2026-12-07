// The way out of the Library's code reader: `Open in VS Code`. Spinner shows code and takes
// comments; an editor edits. The daemon and the operator share one machine, so the daemon
// starts the editor, as it reveals a file in the file manager: the `code` command when it is
// on PATH, else the application on macOS. Nothing is started when neither is there.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** Where the editor is looked for; tests pass a PATH with a stand-in and no application. */
export interface CodeHooks {
    /** The PATH `code` is looked for on; the daemon's own when absent. */
    path?: string;
    /** Directories that may hold `Visual Studio Code.app`; the two of macOS when absent. */
    app_dirs?: readonly string[];
}

/** How the editor is started: the command, or the macOS application. */
export type Editor = { kind: "command"; command: string } | { kind: "app" };

/** `code` and `open` return at once; one that hangs is killed after this long. */
const EDITOR_TIMEOUT_MS = 10_000;
/** The entries of PATH that are searched; a real PATH has a few dozen. */
const PATH_ENTRIES_MAX = 200;
const APP_NAME = "Visual Studio Code";

function executable(path: string): boolean {
    try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

/** The editor this machine has, or null: `code` on PATH first, then the macOS application. */
export function find_editor(hooks: CodeHooks = {}): Editor | null {
    const entries = (hooks.path ?? process.env["PATH"] ?? "").split(delimiter);
    for (const entry of entries.slice(0, PATH_ENTRIES_MAX)) {
        if (entry !== "" && executable(join(entry, "code"))) {
            return { kind: "command", command: join(entry, "code") };
        }
    }
    const mac_dirs = ["/Applications", join(homedir(), "Applications")];
    const app_dirs = hooks.app_dirs ?? (process.platform === "darwin" ? mac_dirs : []);
    return app_dirs.some((dir) => existsSync(join(dir, `${APP_NAME}.app`)))
        ? { kind: "app" }
        : null;
}

/**
 * The command that opens `absolute`: `code --goto <file>:<line>` for a file, `code <dir>`
 * for a worktree's root. The application takes the path alone, so the line is lost there.
 */
export function editor_command(
    editor: Editor,
    absolute: string,
    line: number | null,
): { command: string; args: string[] } {
    if (editor.kind === "app") {
        return { command: "open", args: ["-a", APP_NAME, absolute] };
    }
    const args = line === null ? [absolute] : ["--goto", `${absolute}:${line}`];
    return { command: editor.command, args };
}

/** Starts the editor on `absolute`. */
export function open_in_editor(
    editor: Editor,
    absolute: string,
    line: number | null,
): Promise<void> {
    const { command, args } = editor_command(editor, absolute, line);
    return new Promise((done, fail) => {
        execFile(command, args, { timeout: EDITOR_TIMEOUT_MS }, (error) => {
            if (error === null) {
                done();
            } else {
                fail(new Error(`${command} failed: ${error.message}`));
            }
        });
    });
}

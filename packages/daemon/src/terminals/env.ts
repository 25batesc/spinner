// The shell gets the daemon's environment without the secrets the launcher put in
// `<home>/env`, and without Spinner's own variables. The shell is the operator's, so
// it must not see API keys the daemon loaded for its plugins, GitHub and models.
import { readFileSync } from "node:fs";
import { ENV_FILE_BYTES_MAX } from "./bounds.js";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Names declared in an env file. Values are never returned. */
export function env_file_names(text: string): string[] {
    const names: string[] = [];
    for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "" || trimmed.startsWith("#")) {
            continue;
        }
        const body = trimmed.startsWith("export ")
            ? trimmed.slice("export ".length).trim()
            : trimmed;
        const eq = body.indexOf("=");
        if (eq <= 0) {
            continue;
        }
        const name = body.slice(0, eq).trim();
        if (NAME.test(name) && names.length < 512) {
            names.push(name);
        }
    }
    return names;
}

/** Names in `<home>/env`, or none when the file is absent. The read is bounded. */
export function names_in_env_file(path: string): string[] {
    let text: string;
    try {
        const buffer = readFileSync(path);
        text = buffer.subarray(0, ENV_FILE_BYTES_MAX).toString("utf8");
    } catch {
        return [];
    }
    return env_file_names(text);
}

/** A copy of `base` without the names of the env file. The terminal host starts with it. */
export function without_names(
    base: NodeJS.ProcessEnv,
    stripped: readonly string[],
): Record<string, string> {
    const drop = new Set(stripped);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(base)) {
        if (value !== undefined && !drop.has(key)) {
            env[key] = value;
        }
    }
    return env;
}

/**
 * A copy of `base` for the shell. Names from the env file are dropped, and so is every
 * `PI_*` and `SPINNER_*` variable. The three Spinner sets afterwards are the only ones
 * the shell is told.
 */
export function shell_env(
    base: NodeJS.ProcessEnv,
    stripped: readonly string[],
    session: string,
    id: string,
): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(without_names(base, stripped))) {
        if (key.startsWith("PI_") || key.startsWith("SPINNER_")) {
            continue;
        }
        env[key] = value;
    }
    env["SPINNER_SESSION"] = session;
    env["SPINNER_TERMINAL"] = id;
    env["TERM"] = "xterm-256color";
    env["COLORTERM"] = "truecolor";
    return env;
}

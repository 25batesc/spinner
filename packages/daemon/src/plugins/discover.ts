// Finds the plugins of the checkout the daemon runs from (docs/PLUGINS.md, "Discovery"). A
// plugin is a package under `plugins/<dir>/` whose `package.json` has `spinner.plugin.daemon`,
// the path of its built daemon entry; the entry's `plugin` export is the `DaemonPlugin`. The
// base names no plugin: a checkout without the directory has none. Nothing here throws: a
// package that cannot be read or imported is answered as a failure and the daemon runs on.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DaemonPlugin, PluginManifest } from "@spinner/protocol";
import type { PluginFailure } from "./host.js";

/** Upper bound on plugin packages one start reads. */
export const PLUGINS_MAX = 16;

export interface Discovered {
    plugins: DaemonPlugin[];
    failures: PluginFailure[];
}

/** `<checkout>/plugins`, from `packages/daemon/{src,dist}/plugins/discover.{ts,js}`. */
export function default_plugins_dir(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "plugins");
}

function message_of(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The daemon entry a package names, or null when the package is not a plugin. */
function daemon_entry(package_dir: string): string | null {
    const file = join(package_dir, "package.json");
    if (!existsSync(file)) {
        return null;
    }
    // SAFETY: only the one key is read, and its type is checked on the next lines.
    const manifest = JSON.parse(readFileSync(file, "utf8")) as {
        spinner?: { plugin?: Partial<PluginManifest> } | null;
    };
    const entry = manifest.spinner?.plugin?.daemon;
    return typeof entry === "string" && entry !== "" ? join(package_dir, entry) : null;
}

function is_plugin(value: unknown): value is DaemonPlugin {
    return (
        typeof value === "object" && value !== null && "id" in value &&
        typeof value.id === "string" && "start" in value && typeof value.start === "function"
    );
}

/**
 * Imports every plugin under `dir`, in directory order. A package without the manifest key
 * is not a plugin and is not mentioned; one that names an entry and fails is a failure
 * under its directory's name.
 */
export async function discover_plugins(dir: string): Promise<Discovered> {
    const found: Discovered = { plugins: [], failures: [] };
    if (!existsSync(dir)) {
        return found;
    }
    const names = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => entry.name)
        .sort()
        .slice(0, PLUGINS_MAX);
    for (const name of names) {
        try {
            const entry = daemon_entry(join(dir, name));
            if (entry === null) {
                continue;
            }
            if (!existsSync(entry)) {
                throw new Error(`${entry} does not exist; run pnpm build`);
            }
            const loaded: { plugin?: unknown } = await import(pathToFileURL(entry).href);
            if (!is_plugin(loaded.plugin)) {
                throw new Error(`${entry} has no \`plugin\` export with an id and a start`);
            }
            found.plugins.push(loaded.plugin);
        } catch (error) {
            found.failures.push({ id: name, reason: message_of(error) });
        }
    }
    return found;
}

// The fixture's side of the plugin seam (docs/PLUGINS.md, "Discovery"). The fixture server
// is an in-memory daemon for UI work; a plugin gives it what its daemon half would: the
// slices of the seeded sessions and projects, its row of `GET /integrations`, and its
// routes over the in-memory sessions. The fixture names no plugin: it lists the packages
// under `plugins/` and imports `spinner.plugin.fixture` of each. Without one it serves the
// base alone.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type {
    IntegrationView, PluginBlock, PluginJson, PluginManifest, ProjectView, Settings,
} from "@spinner/protocol";

export interface FixtureRequest {
    method: string;
    /** The path after `/sessions/:dir/<id>/`. */
    rest: string;
    body: PluginBlock;
    /** The session's slice as stored, whether the plugin is on or off. */
    slice: PluginJson | undefined;
    settings: Settings;
}

export interface FixtureAnswer {
    status: number;
    body: PluginBlock;
    /** Set when the route changed the session: its new slice, or none. */
    stored?: { slice: PluginJson | undefined };
}

export interface FixturePlugin {
    id: string;
    /** `SessionView.plugins.<id>` of the seeded sessions, by session id. */
    sessions: Record<string, PluginJson>;
    /** `plugins.<id>` of the seeded projects' rows and pages, by project name. */
    projects: Record<string, PluginJson>;
    /** The plugin's block as text, added to the seeded `spinner.yaml` of a project, by name. */
    specs: Record<string, string>;
    enabled(settings: Settings): boolean;
    integration(settings: Settings, projects: readonly ProjectView[]): IntegrationView;
    /** A request under `/sessions/:dir/<id>/` of a session the fixture has. */
    route(request: FixtureRequest): FixtureAnswer;
}

/** Upper bound on plugin packages one start reads. */
const PLUGINS_MAX = 16;

/** `<checkout>/plugins`, from `packages/ui/fixture/plugins.ts`. */
function pluginsDir(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "plugins");
}

/** Imports the fixture part of every plugin of the checkout. One that fails is left out. */
export async function loadFixturePlugins(dir: string = pluginsDir()): Promise<FixturePlugin[]> {
    if (!existsSync(dir)) {
        return [];
    }
    const plugins: FixturePlugin[] = [];
    for (const name of readdirSync(dir).sort().slice(0, PLUGINS_MAX)) {
        const manifest = join(dir, name, "package.json");
        if (!existsSync(manifest)) {
            continue;
        }
        try {
            // SAFETY: only the one key is read, and its type is checked on the next line.
            const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
                spinner?: { plugin?: Partial<PluginManifest> } | null;
            };
            const entry = parsed.spinner?.plugin?.fixture;
            if (typeof entry !== "string") {
                continue;
            }
            const loaded: { plugin: FixturePlugin } =
                await import(pathToFileURL(join(dir, name, entry)).href);
            plugins.push(loaded.plugin);
        } catch (failure) {
            console.error(`fixture: the plugin ${name} did not load: ${String(failure)}`);
        }
    }
    return plugins;
}

// The fixture's side of the plugin seam (docs/PLUGINS.md, "Discovery"). The fixture server
// is an in-memory daemon for UI work; a plugin gives it what its daemon half would: the
// slices of the seeded sessions and projects, its row of `GET /integrations`, and its
// routes over the in-memory sessions. The fixture names no plugin: it lists the packages
// under `plugins/` and imports `spinner.plugin.fixture` of each. Without one it serves the
// base alone. The switch is the fixture's, as it is the daemon's: a plugin that is off is
// asked for nothing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type {
    ApprovalView, IntegrationAgents, PluginBlock, PluginJson, PluginStatus, ProjectCheckLine,
    ProjectView,
} from "@spinner/protocol";
import { plugin_manifest } from "@spinner/protocol";

export interface FixtureRequest {
    method: string;
    /** The path after `/sessions/:dir/<id>/`. */
    rest: string;
    body: PluginBlock;
    /** The session's slice as stored. */
    slice: PluginJson | undefined;
}

export interface FixtureAnswer {
    status: number;
    body: PluginBlock;
    /** Set when the route changed the session: its new slice, or none. */
    stored?: { slice: PluginJson | undefined };
}

/** A request under `/projects/:name/<id>/` of a project the fixture has. */
export interface FixtureProjectRequest {
    method: string;
    /** The project's name. */
    project: string;
    /** The path after `/projects/:name/<id>/`. */
    rest: string;
    body: PluginBlock;
}

export interface FixturePlugin {
    id: string;
    /** `SessionView.plugins.<id>` of the seeded sessions, by session id. */
    sessions: Record<string, PluginJson>;
    /** `plugins.<id>` of the seeded projects' rows and pages, by project name. */
    projects: Record<string, PluginJson>;
    /** The plugin's block as text, added to the seeded `spinner.yaml` of a project, by name. */
    specs: Record<string, string>;
    /** The name on the plugin's row of `GET /integrations`. */
    label: string;
    /**
     * The state and the line of that row while the plugin is on. `settings` is the plugin's
     * own keys of `integrations.<id>`, as its daemon half's context answers them.
     */
    status(projects: readonly ProjectView[], settings: PluginBlock): PluginStatus;
    /** A request under `/sessions/:dir/<id>/` of a session the fixture has. */
    route(request: FixtureRequest): FixtureAnswer;
    /** A project route, as the daemon half's `project_routes` answer; its body is the JSON. */
    projectRoute?(request: FixtureProjectRequest): { status: number; body: PluginJson };
    /** The plugin's lines of a project's check, each id without the plugin's prefix. */
    checks?(project: string): ProjectCheckLine[];
    /** The fix of one of those lines ran: the lines of its log. The plugin moves its state. */
    fix?(project: string, id: string): string[];
    /** `IntegrationView.agents` of the plugin's row: what it adds to an agent. */
    agents?(): IntegrationAgents;
    /**
     * The approvals the plugin's in-memory state has now, as the daemon's store answers
     * them in `GET /approvals`. The fixture serves the two routes that answer one.
     */
    approvals?(): ApprovalView[];
    /** The operator answered one of them: the plugin moves its state, as its hook would. */
    answerApproval?(id: string, answer: "approved" | "refused"): void;
}

/** A fixture part with the default of its plugin's manifest. */
export interface LoadedFixturePlugin {
    plugin: FixturePlugin;
    default_enabled: boolean;
}

/** Upper bound on plugin packages one start reads. */
const PLUGINS_MAX = 16;

/** `<checkout>/plugins`, from `packages/ui/fixture/plugins.ts`. */
function pluginsDir(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "plugins");
}

/**
 * Imports the fixture part of every plugin of the checkout. One that fails, or that was
 * built for another plugin API, is said on the console and left out.
 */
export async function loadFixturePlugins(
    dir: string = pluginsDir(),
): Promise<LoadedFixturePlugin[]> {
    if (!existsSync(dir)) {
        return [];
    }
    const plugins: LoadedFixturePlugin[] = [];
    for (const name of readdirSync(dir).sort().slice(0, PLUGINS_MAX)) {
        const file = join(dir, name, "package.json");
        if (!existsSync(file)) {
            continue;
        }
        try {
            // SAFETY: only the one key is read, and `plugin_manifest` checks what it holds.
            const parsed = JSON.parse(readFileSync(file, "utf8")) as { spinner?: unknown } | null;
            const manifest = plugin_manifest(name, parsed?.spinner);
            if (typeof manifest === "string") {
                throw new Error(manifest);
            }
            if (manifest?.fixture === undefined) {
                continue;
            }
            const loaded: { plugin: FixturePlugin } =
                await import(pathToFileURL(join(dir, name, manifest.fixture)).href);
            plugins.push({ plugin: loaded.plugin, default_enabled: manifest.default_enabled });
        } catch (failure) {
            console.error(`fixture: the plugin ${name} did not load: ${String(failure)}`);
        }
    }
    return plugins;
}

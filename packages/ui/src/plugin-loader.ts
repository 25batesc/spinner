// Finds the UI half of each plugin at build time: `plugins/<id>/ui/index.ts` of this
// checkout (docs/PLUGINS.md, "Discovery"), and no other directory. Each plugin is a chunk
// of its own. A checkout without `plugins/` matches nothing and the app is the base app.
// The manifest (`spinner.plugin` of the plugin's `package.json`) is read as the daemon
// reads it: a plugin built for another plugin API is left out, and so is a chunk that does
// not load. Each is said on the console and the app starts without it.
import { plugin_manifest } from "@spinner/protocol";

import type { UiPlugin } from "./plugins.ts";

const CHUNKS = import.meta.glob<{ plugin: UiPlugin }>("../../../plugins/*/ui/index.ts");
/** The `spinner` key of each plugin's `package.json`; the rest of the file is not bundled. */
const MANIFESTS = import.meta.glob<unknown>("../../../plugins/*/package.json", {
    eager: true, import: "spinner",
});

export interface LoadedUiPlugins {
    plugins: UiPlugin[];
    /** The ids of the plugins whose manifest says `default_enabled`. */
    defaultOn: string[];
}

export async function loadUiPlugins(): Promise<LoadedUiPlugins> {
    const loaded: LoadedUiPlugins = { plugins: [], defaultOn: [] };
    for (const [path, load] of Object.entries(CHUNKS)) {
        const dir = path.slice(0, -"/ui/index.ts".length);
        const name = dir.slice(dir.lastIndexOf("/") + 1);
        const manifest = plugin_manifest(name, MANIFESTS[`${dir}/package.json`]);
        if (manifest === null || typeof manifest === "string") {
            const why = manifest ?? `Plugin ${name} has no \`spinner.plugin\` in its package.json.`;
            console.error(`${why} The app runs without it.`);
            continue;
        }
        try {
            const { plugin } = await load();
            loaded.plugins.push(plugin);
            if (manifest.default_enabled) {
                loaded.defaultOn.push(plugin.id);
            }
        } catch (failure) {
            console.error(`The plugin at ${path} did not load; the app runs without it.`, failure);
        }
    }
    return loaded;
}

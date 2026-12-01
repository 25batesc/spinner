// Finds the UI half of each plugin at build time: `plugins/<id>/ui/index.ts` of this
// checkout (docs/PLUGINS.md, "Discovery"). Each plugin is a chunk of its own. A checkout
// without `plugins/` matches nothing and the app is the base app. A chunk that does not
// load is said on the console and the app starts without it.
import type { UiPlugin } from "./plugins.ts";

const CHUNKS = import.meta.glob<{ plugin: UiPlugin }>("../../../plugins/*/ui/index.ts");

export async function loadUiPlugins(): Promise<UiPlugin[]> {
    const plugins: UiPlugin[] = [];
    for (const [path, load] of Object.entries(CHUNKS)) {
        try {
            plugins.push((await load()).plugin);
        } catch (failure) {
            console.error(`The plugin at ${path} did not load; the app runs without it.`, failure);
        }
    }
    return plugins;
}

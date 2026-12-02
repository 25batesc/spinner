// Goal: the switch of a plugin is the base's (docs/PLUGINS.md, "The switch"). It is
// `integrations.<id>.enabled` when the settings say, else the default of the plugin's
// manifest; the row in Settings writes that one key and leaves the plugin's own keys, and
// a plugin's own settings never touch the switch. The build finds the plugins under
// `plugins/` and not the example. Method: the pure functions with a plugin written here,
// and the loader on this checkout.
import { afterEach, describe, expect, it } from "vitest";

import type { Settings } from "@spinner/protocol";

import { loadUiPlugins } from "./plugin-loader.ts";
import { EMPTY_PLUGIN } from "./plugin-stub.ts";
import {
    panelsOff, pluginOn, pluginOwnBlock, pluginsOn, setUiPlugins, withPluginBlock,
    withPluginSwitch, type UiPlugin,
} from "./plugins.ts";

const PANEL = { label: "Tickets", railLabel: "Tickets", icon: "M2 8h12", Panel: () => null };
const TRACKER: UiPlugin = { ...EMPTY_PLUGIN, panels: [{ ...PANEL, id: "tickets" }] };
const QUIET: UiPlugin = { id: "quiet", panels: [{ ...PANEL, id: "notes" }] };

function settings(integrations?: Settings["integrations"]): Settings {
    return integrations === undefined ? { theme: "dark" } : { theme: "dark", integrations };
}

afterEach(() => {
    setUiPlugins([]);
});

describe("a plugin's switch", () => {
    it("is the manifest's default until the settings state it", () => {
        setUiPlugins([TRACKER, QUIET], ["tracker"]);
        // Before the settings load, and in a file without the key.
        expect([pluginOn(TRACKER, null), pluginOn(QUIET, null)]).toEqual([true, false]);
        expect(pluginsOn(settings()).map((plugin) => plugin.id)).toEqual(["tracker"]);
        expect(panelsOff(settings())).toEqual(["notes"]);
        const flipped = settings({ tracker: { enabled: false }, quiet: { enabled: true } });
        expect(pluginsOn(flipped).map((plugin) => plugin.id)).toEqual(["quiet"]);
        expect(panelsOff(flipped)).toEqual(["tickets"]);
    });

    it("is written as one key, beside the plugin's own keys and the other plugins'", () => {
        const before = settings({ tracker: { team: "GKA" }, quiet: { enabled: true } });
        const off = withPluginSwitch(before, "tracker", false);
        expect(off).toEqual({
            theme: "dark",
            integrations: { tracker: { team: "GKA", enabled: false }, quiet: { enabled: true } },
        });
        expect(withPluginSwitch(settings(), "tracker", true).integrations)
            .toEqual({ tracker: { enabled: true } });
    });

    it("is not among a plugin's own keys, and a plugin's save leaves it as it was", () => {
        const before = settings({ tracker: { team: "GKA", enabled: false } });
        expect(pluginOwnBlock(before, "tracker")).toEqual({ team: "GKA" });
        expect(pluginOwnBlock(settings(), "tracker")).toEqual({});
        expect(withPluginBlock(before, "tracker", { team: "WEB" }).integrations)
            .toEqual({ tracker: { team: "WEB", enabled: false } });
        // Without a stated switch the plugin's save states none.
        expect(withPluginBlock(settings(), "tracker", { team: "WEB" }).integrations)
            .toEqual({ tracker: { team: "WEB" } });
    });
});

describe("the build's plugins", () => {
    it("are the packages under `plugins/`, and never the example", async () => {
        const loaded = await loadUiPlugins();
        const ids = loaded.plugins.map((plugin) => plugin.id);
        expect(ids).not.toContain("hello");
        expect(ids.filter((id) => !/^[a-z][a-z0-9-]{0,31}$/.test(id))).toEqual([]);
        expect(loaded.defaultOn.filter((id) => !ids.includes(id))).toEqual([]);
    });
});

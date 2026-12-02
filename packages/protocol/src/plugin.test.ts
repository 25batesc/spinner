// Goal: the daemon, the UI build and the fixture server read a plugin's manifest and its
// switch by one rule each (docs/PLUGINS.md). A package without the key is not a plugin; one
// built for another plugin API is refused in a sentence; the switch is the settings' when
// they state it and the manifest's default otherwise. Method: the two pure functions.
import { describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION, plugin_enabled, plugin_manifest } from "./plugin.js";

describe("plugin_manifest", () => {
    it("reads the entries and the default, which is off when not stated", () => {
        const plugin = { api: PLUGIN_API_VERSION, daemon: "./dist/daemon/index.js" };
        expect(plugin_manifest("alpha", { plugin })).toEqual({ ...plugin, default_enabled: false });
        const full = { ...plugin, fixture: "./fixture/index.ts", default_enabled: true };
        expect(plugin_manifest("alpha", { plugin: full })).toEqual(full);
    });

    it("answers null for a package that is not a plugin", () => {
        expect(plugin_manifest("library", undefined)).toBeNull();
        expect(plugin_manifest("library", { other: true })).toBeNull();
        expect(plugin_manifest("library", { plugin: { api: PLUGIN_API_VERSION } })).toBeNull();
    });

    it("refuses another plugin API, and a manifest that states none", () => {
        const daemon = "./daemon.mjs";
        expect(plugin_manifest("greeter", { plugin: { api: 2, daemon } }))
            .toBe("Plugin greeter was built for plugin API 2; this Spinner has 1.");
        expect(plugin_manifest("greeter", { plugin: { daemon } }))
            .toBe("Plugin greeter states no plugin API; this Spinner has 1.");
    });
});

describe("plugin_enabled", () => {
    it("is the settings' switch when stated, else the manifest's default", () => {
        expect(plugin_enabled(undefined, true)).toBe(true);
        expect(plugin_enabled({}, false)).toBe(false);
        expect(plugin_enabled({ enabled: false }, true)).toBe(false);
        expect(plugin_enabled({ enabled: true, team: "GKA" }, false)).toBe(true);
    });
});

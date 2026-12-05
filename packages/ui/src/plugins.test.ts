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
    agentsAdded, mainTabsOn, panelsOff, pluginOn, pluginOwnBlock, pluginsOn, setUiPlugins,
    withPluginBlock,
    withPluginSwitch, type UiPlugin,
} from "./plugins.ts";

const PANEL = { label: "Board", Panel: () => null };
const TAB = { id: "tickets", label: "Tickets", Tab: () => null };
const TRACKER: UiPlugin = {
    ...EMPTY_PLUGIN, panels: [{ ...PANEL, id: "board" }], mainTabs: [TAB],
};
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
        expect(panelsOff(flipped)).toEqual(["board"]);
    });

    it("draws a plugin's page only while the plugin is on", () => {
        const reserved: UiPlugin = {
            id: "quiet", mainTabs: [{ ...TAB, id: "settings" }, { ...TAB, id: "notes" }],
        };
        setUiPlugins([TRACKER, reserved], ["tracker"]);
        expect(mainTabsOn(null).map((tab) => tab.id)).toEqual(["tickets"]);
        expect(mainTabsOn(settings({ tracker: { enabled: false } }))).toEqual([]);
        // A tab that takes an address of the base is left out: `#/settings` is the base's.
        const both = settings({ quiet: { enabled: true } });
        expect(mainTabsOn(both).map((tab) => tab.id)).toEqual(["tickets", "notes"]);
    });

    it("is written as one key, beside the plugin's own keys and the other plugins'", () => {
        const before = settings({ tracker: { team: "ENG" }, quiet: { enabled: true } });
        const off = withPluginSwitch(before, "tracker", false);
        expect(off).toEqual({
            theme: "dark",
            integrations: { tracker: { team: "ENG", enabled: false }, quiet: { enabled: true } },
        });
        expect(withPluginSwitch(settings(), "tracker", true).integrations)
            .toEqual({ tracker: { enabled: true } });
    });

    it("is not among a plugin's own keys, and a plugin's save leaves it as it was", () => {
        const before = settings({ tracker: { team: "ENG", enabled: false } });
        expect(pluginOwnBlock(before, "tracker")).toEqual({ team: "ENG" });
        expect(pluginOwnBlock(settings(), "tracker")).toEqual({});
        expect(withPluginBlock(before, "tracker", { team: "WEB" }).integrations)
            .toEqual({ tracker: { team: "WEB", enabled: false } });
        // Without a stated switch the plugin's save states none.
        expect(withPluginBlock(settings(), "tracker", { team: "WEB" }).integrations)
            .toEqual({ tracker: { team: "WEB" } });
    });
});

describe("what a plugin's row says it adds to an agent", () => {
    it("names the variables, the size of the prompt lines and the shell check", () => {
        expect(agentsAdded({
            env: {
                session: "s3-x", agent: "lead", set: ["TRACKER_TEAM"], unset: ["OLD_A", "OLD_B"],
            },
            prompt: { session: "s3-x", lines: ["One.", "Two."], chars: 9 },
            bash_guard: true,
        })).toEqual([
            {
                label: "Agent variables",
                text: "sets TRACKER_TEAM; removes OLD_A, OLD_B (lead of s3-x)",
            },
            { label: "Agent prompt", text: "2 lines, 9 characters (s3-x)" },
            { label: "Agent shell", text: "checks a command before it runs" },
        ]);
    });

    it("says why nothing was applied, and nothing for a plugin that adds nothing", () => {
        expect(agentsAdded({ problem: "the variables of lead in s3-x: boom" }))
            .toEqual([{ label: "Not applied", text: "the variables of lead in s3-x: boom" }]);
        expect(agentsAdded(undefined)).toEqual([]);
        expect(agentsAdded({})).toEqual([]);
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

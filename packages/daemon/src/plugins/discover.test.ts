// Goal: the daemon finds the plugins of a checkout by their manifest, and a package that is
// broken or was built for another plugin API is a failure with a reason, never a crash
// (docs/PLUGINS.md, "Discovery"). The example plugin under `examples/` is never loaded.
// Method: a temporary `plugins/` directory with small packages written by the test, and
// this checkout's own directories.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION } from "@spinner/protocol";
import { default_plugins_dir, discover_plugins } from "./discover.js";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

let dir: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "spinner-discover-"));
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

function write_package(name: string, manifest: string, entry?: string): void {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "package.json"), manifest);
    if (entry !== undefined) {
        writeFileSync(join(dir, name, "daemon.mjs"), entry);
    }
}

function manifest(plugin: { api?: number; default_enabled?: boolean }): string {
    return JSON.stringify({ spinner: { plugin: { daemon: "./daemon.mjs", ...plugin } } });
}

const MANIFEST = manifest({ api: PLUGIN_API_VERSION });
const PLUGIN = "export const plugin = { id: 'alpha', label: 'Alpha', env: [], " +
    "start: () => ({}) };\n";

describe("discover_plugins", () => {
    it("answers none for a checkout without the directory", async () => {
        expect(await discover_plugins(join(dir, "absent"))).toEqual({ plugins: [], failures: [] });
    });

    it("loads a plugin, skips a package that is not one, and names each failure", async () => {
        write_package("alpha", MANIFEST, PLUGIN);
        write_package("library", JSON.stringify({ name: "not-a-plugin" }));
        write_package("unbuilt", MANIFEST);
        write_package("broken", MANIFEST, "throw new Error('bad import');\n");
        write_package("empty", MANIFEST, "export const other = 1;\n");
        write_package("junk", "{ not json");
        const found = await discover_plugins(dir);
        expect(found.plugins.map((loaded) => [loaded.plugin.id, loaded.default_enabled]))
            .toEqual([["alpha", false]]);
        const reasons = Object.fromEntries(
            found.failures.map((failure) => [failure.id, failure.reason]),
        );
        expect(Object.keys(reasons).sort()).toEqual(["broken", "empty", "junk", "unbuilt"]);
        expect(reasons["unbuilt"]).toContain("does not exist; run pnpm build");
        expect(reasons["broken"]).toBe("bad import");
        expect(reasons["empty"]).toContain("has no `plugin` export");
    });

    it("reads the switch's default from the manifest", async () => {
        const on = manifest({ api: PLUGIN_API_VERSION, default_enabled: true });
        write_package("alpha", on, PLUGIN);
        const found = await discover_plugins(dir);
        expect(found.plugins.map((loaded) => loaded.default_enabled)).toEqual([true]);
    });

    it("refuses a plugin built for another plugin API, in one sentence", async () => {
        write_package("newer", manifest({ api: PLUGIN_API_VERSION + 1 }), PLUGIN);
        write_package("older", manifest({}), PLUGIN);
        const found = await discover_plugins(dir);
        expect(found.plugins).toEqual([]);
        expect(found.failures).toEqual([
            { id: "newer", reason: "Plugin newer was built for plugin API 2; this Spinner has 1." },
            { id: "older", reason: "Plugin older states no plugin API; this Spinner has 1." },
        ]);
    });

    it("reads `plugins/` of the checkout and never the example under `examples/`", async () => {
        expect(default_plugins_dir()).toBe(join(checkout, "plugins"));
        expect(existsSync(join(checkout, "examples", "plugins", "hello", "package.json")))
            .toBe(true);
        const found = await discover_plugins(default_plugins_dir());
        const ids = [
            ...found.plugins.map((loaded) => loaded.plugin.id),
            ...found.failures.map((failure) => failure.id),
        ];
        expect(ids).not.toContain("hello");
    });
});

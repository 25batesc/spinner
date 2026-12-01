// Goal: the daemon finds the plugins of a checkout by their manifest, and a package that is
// broken is a failure with a reason, never a crash (docs/PLUGINS.md, "Discovery"). Method:
// a temporary `plugins/` directory with small packages written by the test.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discover_plugins } from "./discover.js";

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

const MANIFEST = JSON.stringify({ spinner: { plugin: { daemon: "./daemon.mjs" } } });
const PLUGIN = "export const plugin = { id: 'alpha', label: 'Alpha', env: [], " +
    "check_settings: () => ({}), enabled: () => true, start: () => ({}) };\n";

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
        expect(found.plugins.map((plugin) => plugin.id)).toEqual(["alpha"]);
        const reasons = Object.fromEntries(
            found.failures.map((failure) => [failure.id, failure.reason]),
        );
        expect(Object.keys(reasons).sort()).toEqual(["broken", "empty", "junk", "unbuilt"]);
        expect(reasons["unbuilt"]).toContain("does not exist; run pnpm build");
        expect(reasons["broken"]).toBe("bad import");
        expect(reasons["empty"]).toContain("has no `plugin` export");
    });
});

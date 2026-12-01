// Goal: install refuses a running copy, replaces an old app only after the new one is
// complete, and rebuilds when dist is newer. Method: a scratch bundle and a scratch `--to`
// directory; the running check is a list of command lines, not the operator's processes.
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readlinkSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
    bundle_is_running,
    install_bundle,
    install_refused_message,
    open_instructions,
    package_needed,
} from "./install-app.js";

function fake_app(root: string): string {
    const app = join(root, "Spinner.app");
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(app, "Contents", "MacOS", "Spinner"), "binary");
    return app;
}

describe("install_bundle", () => {
    it("refuses while that copy is running and says how to quit", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-install-"));
        const source = fake_app(root);
        const dest = join(root, "Applications");
        const target = join(dest, "Spinner.app");
        expect(() =>
            install_bundle({
                source_app: source,
                dest_dir: dest,
                running: () => true,
            }),
        ).toThrow(install_refused_message(target));
        expect(existsSync(target)).toBe(false);
    });

    it("copies to a temp name and renames, replacing an older copy", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-install-"));
        const source = fake_app(join(root, "src"));
        writeFileSync(join(source, "Contents", "MacOS", "Spinner"), "new");
        const dest = join(root, "Applications");
        const older = fake_app(dest);
        writeFileSync(join(older, "Contents", "MacOS", "Spinner"), "old");
        const installed = install_bundle({
            source_app: source,
            dest_dir: dest,
            running: () => false,
        });
        expect(installed).toBe(join(dest, "Spinner.app"));
        expect(existsSync(join(dest, "Spinner.app.incoming"))).toBe(false);
        expect(readFileSync(join(installed, "Contents", "MacOS", "Spinner"), "utf8")).toBe("new");
    });

    it("keeps the bundle's relative symlinks relative, so the copy stands alone", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-install-"));
        const source = fake_app(join(root, "src"));
        const framework = join(source, "Contents", "Frameworks", "E.framework");
        mkdirSync(join(framework, "Versions", "A", "Resources"), { recursive: true });
        writeFileSync(join(framework, "Versions", "A", "Resources", "icudtl.dat"), "icu");
        symlinkSync("A", join(framework, "Versions", "Current"));
        symlinkSync("Versions/Current/Resources", join(framework, "Resources"));
        const installed = install_bundle({
            source_app: source,
            dest_dir: join(root, "Applications"),
            running: () => false,
        });
        const copy = join(installed, "Contents", "Frameworks", "E.framework");
        expect(readlinkSync(join(copy, "Resources"))).toBe("Versions/Current/Resources");
        expect(readlinkSync(join(copy, "Versions", "Current"))).toBe("A");
        expect(readFileSync(join(copy, "Resources", "icudtl.dat"), "utf8")).toBe("icu");
    });

    it("does not treat another checkout's Electron as the installed app", () => {
        const app = "/Users/me/Applications/Spinner.app";
        const commands = [
            "/Users/skad/Spinner/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .",
            "/usr/bin/login",
        ];
        expect(bundle_is_running(app, commands)).toBe(false);
        expect(bundle_is_running(app, [`${app}/Contents/MacOS/Spinner`])).toBe(true);
    });
});

describe("package_needed", () => {
    it("is true when the app is missing or dist is newer", () => {
        const root = mkdtempSync(join(tmpdir(), "spinner-install-"));
        const binary = join(root, "Spinner");
        const dist = join(root, "main.js");
        writeFileSync(dist, "");
        expect(package_needed(binary, [dist])).toBe(true);
        writeFileSync(binary, "");
        utimesSync(binary, new Date(2_000), new Date(2_000));
        utimesSync(dist, new Date(1_000), new Date(1_000));
        expect(package_needed(binary, [dist])).toBe(false);
        utimesSync(dist, new Date(3_000), new Date(3_000));
        expect(package_needed(binary, [dist])).toBe(true);
    });
});

describe("open_instructions", () => {
    it("names Spotlight and the Dock", () => {
        expect(open_instructions()).toMatch(/Spotlight/);
        expect(open_instructions()).toMatch(/Dock/);
    });
});

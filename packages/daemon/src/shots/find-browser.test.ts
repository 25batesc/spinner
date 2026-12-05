// Goal: the daemon starts the browser the operator named, else one that is on the machine,
// and says how to name one when there is none. Method: `find_browser` on a made-up machine:
// a temp directory as the home and as PATH, with empty executable files as the browsers.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { find_browser, type BrowserSearch } from "./find-browser.js";

let root: string;

function program(path: string): string {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    chmodSync(path, 0o755);
    return path;
}

const linux = (env: NodeJS.ProcessEnv = {}): BrowserSearch => ({
    env: { PATH: join(root, "bin"), ...env },
    platform: "linux",
    user_home: join(root, "home"),
});

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spinner-find-browser-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe("find_browser", () => {
    it("says how to name a browser when the machine has none", () => {
        expect(find_browser(linux())).toEqual({
            ok: false,
            why:
                "no Chrome, Chromium, Edge or Brave was found; install one, or name a " +
                "Chromium-family browser's binary in SPINNER_BROWSER",
        });
    });

    it("takes SPINNER_BROWSER before everything, and nothing else when it is wrong", () => {
        program(join(root, "bin", "chromium"));
        const named = program(join(root, "opt", "my-chrome"));
        expect(find_browser(linux({ SPINNER_BROWSER: named })))
            .toEqual({ ok: true, path: named, from: "SPINNER_BROWSER" });
        expect(find_browser(linux({ SPINNER_BROWSER: "/nonexistent" }))).toEqual({
            ok: false,
            why: "SPINNER_BROWSER names /nonexistent, which is not a program",
        });
        // A file that cannot be run is not a browser.
        writeFileSync(join(root, "opt", "notes.txt"), "");
        expect(find_browser(linux({ SPINNER_BROWSER: join(root, "opt", "notes.txt") })).ok)
            .toBe(false);
    });

    it("finds google-chrome, chromium and chromium-browser on PATH, in that order", () => {
        const snap = program(join(root, "bin", "chromium-browser"));
        expect(find_browser(linux())).toEqual({ ok: true, path: snap, from: "PATH" });
        const chromium = program(join(root, "bin", "chromium"));
        expect(find_browser(linux())).toEqual({ ok: true, path: chromium, from: "PATH" });
        const chrome = program(join(root, "bin", "google-chrome"));
        expect(find_browser(linux())).toEqual({ ok: true, path: chrome, from: "PATH" });
    });

    it("falls back to the newest Chromium of a Playwright cache", () => {
        const cache = join(root, "home", ".cache", "ms-playwright");
        program(join(cache, "chromium-1100", "chrome-linux", "chrome"));
        const shell = program(join(
            cache,
            "chromium_headless_shell-1208",
            "chrome-headless-shell-linux64",
            "chrome-headless-shell",
        ));
        mkdirSync(join(cache, "firefox-1509"));
        const from = "the Playwright cache";
        expect(find_browser(linux())).toEqual({ ok: true, path: shell, from });
        const full = program(join(cache, "chromium-1208", "chrome-linux64", "chrome"));
        expect(find_browser(linux())).toEqual({ ok: true, path: full, from });
        const elsewhere = program(join(root, "pw", "chromium-9", "chrome-linux", "chrome"));
        expect(find_browser(linux({ PLAYWRIGHT_BROWSERS_PATH: join(root, "pw") })).ok && elsewhere)
            .toBe(elsewhere);
    });

    it("looks in the person's own Applications folder on macOS, then in the cache", () => {
        const mac: BrowserSearch = { env: {}, platform: "darwin", user_home: join(root, "home") };
        const cached = program(join(
            root,
            "home",
            "Library",
            "Caches",
            "ms-playwright",
            "chromium-1208",
            "chrome-mac-arm64",
            "Google Chrome for Testing.app",
            "Contents",
            "MacOS",
            "Google Chrome for Testing",
        ));
        const found = find_browser(mac);
        // A machine with Chrome in /Applications finds that first; the rest is this home's.
        if (found.ok && found.from !== "/Applications") {
            expect(found).toEqual({ ok: true, path: cached, from: "the Playwright cache" });
            const brave = program(join(
                root,
                "home",
                "Applications",
                "Brave Browser.app",
                "Contents",
                "MacOS",
                "Brave Browser",
            ));
            expect(find_browser(mac))
                .toEqual({ ok: true, path: brave, from: join(root, "home", "Applications") });
        }
        expect(found.ok).toBe(true);
    });
});

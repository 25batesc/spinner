// Which browser the daemon takes pictures with. No browser is bundled or downloaded: the
// daemon uses a Chromium-family browser that is already on the machine. `SPINNER_BROWSER`
// wins, and when it is set nothing else is tried, so a wrong path is said and not hidden
// behind another browser. Then the fixed macOS paths, the usual names on PATH elsewhere,
// and last a Playwright cache. `spinner doctor` prints the answer.
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** The variable that names the browser's binary. */
export const BROWSER_ENV = "SPINNER_BROWSER";

/** Directories of PATH and entries of a Playwright cache that are looked at. */
const SEARCH_ENTRIES_MAX = 64;

const MAC_APPS: readonly string[] = [
    "Google Chrome.app/Contents/MacOS/Google Chrome",
    "Chromium.app/Contents/MacOS/Chromium",
    "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "Brave Browser.app/Contents/MacOS/Brave Browser",
];

const PATH_NAMES: readonly string[] = ["google-chrome", "chromium", "chromium-browser"];

/** Where a Playwright download keeps its binary, under `<cache>/chromium*-<revision>/`. */
const PLAYWRIGHT_BINARIES: readonly string[] = [
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-headless-shell-mac-arm64/chrome-headless-shell",
    "chrome-headless-shell-mac-x64/chrome-headless-shell",
    "chrome-headless-shell-linux64/chrome-headless-shell",
    "chrome-mac/headless_shell",
    "chrome-linux/headless_shell",
];

export interface BrowserSearch {
    env: NodeJS.ProcessEnv;
    platform: NodeJS.Platform;
    /** The person's home directory, for `~/Applications` and the Playwright cache. */
    user_home: string;
}

export type FoundBrowser =
    | { ok: true; path: string; from: string }
    /** `why` is one sentence that says how to name a browser. */
    | { ok: false; why: string };

function is_program(path: string): boolean {
    try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

function on_path(env: NodeJS.ProcessEnv): string | null {
    const dirs = (env["PATH"] ?? "").split(delimiter).filter((dir) => dir !== "");
    for (const name of PATH_NAMES) {
        for (const dir of dirs.slice(0, SEARCH_ENTRIES_MAX)) {
            if (is_program(join(dir, name))) {
                return join(dir, name);
            }
        }
    }
    return null;
}

/** The newest Chromium of a Playwright cache: the full browser before the headless shell. */
function in_playwright_cache(search: BrowserSearch): string | null {
    const named = search.env["PLAYWRIGHT_BROWSERS_PATH"];
    const caches = search.platform === "darwin"
        ? join(search.user_home, "Library", "Caches")
        : (search.env["XDG_CACHE_HOME"] ?? join(search.user_home, ".cache"));
    const cache = named !== undefined && named !== "" ? named : join(caches, "ms-playwright");
    let entries: string[];
    try {
        entries = readdirSync(cache);
    } catch {
        return null;
    }
    const revision = (entry: string): number => Number(entry.slice(entry.lastIndexOf("-") + 1));
    const shell = (entry: string): number => (entry.startsWith("chromium_") ? 1 : 0);
    const builds = entries
        .filter((entry) => /^chromium(_headless_shell)?-\d+$/.test(entry))
        .sort((left, right) => revision(right) - revision(left) || shell(left) - shell(right))
        .slice(0, SEARCH_ENTRIES_MAX);
    for (const build of builds) {
        for (const binary of PLAYWRIGHT_BINARIES) {
            if (is_program(join(cache, build, binary))) {
                return join(cache, build, binary);
            }
        }
    }
    return null;
}

/** The browser the daemon would start, or the sentence that says how to name one. */
export function find_browser(
    search: BrowserSearch = { env: process.env, platform: process.platform, user_home: homedir() },
): FoundBrowser {
    const named = search.env[BROWSER_ENV];
    if (named !== undefined && named !== "") {
        return is_program(named)
            ? { ok: true, path: named, from: BROWSER_ENV }
            : { ok: false, why: `${BROWSER_ENV} names ${named}, which is not a program` };
    }
    if (search.platform === "darwin") {
        for (const root of ["/Applications", join(search.user_home, "Applications")]) {
            for (const app of MAC_APPS) {
                if (is_program(join(root, app))) {
                    return { ok: true, path: join(root, app), from: root };
                }
            }
        }
    } else {
        const found = on_path(search.env);
        if (found !== null) {
            return { ok: true, path: found, from: "PATH" };
        }
    }
    const cached = in_playwright_cache(search);
    if (cached !== null) {
        return { ok: true, path: cached, from: "the Playwright cache" };
    }
    return {
        ok: false,
        why:
            "no Chrome, Chromium, Edge or Brave was found; install one, or name a " +
            `Chromium-family browser's binary in ${BROWSER_ENV}`,
    };
}

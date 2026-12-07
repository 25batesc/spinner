// The built UI (`dist`) from the fixture's own port, as the daemon serves it. Vite's dev
// server answers a page in which `import.meta.env.DEV` is true, and a page in DEV never
// loads itself again for a new build (`src/new-build.ts`), so a driver that proves that
// path needs the page a build makes. Off unless the fixture is started with a directory.
import { existsSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";

/** The variable that names the directory: `SPINNER_FIXTURE_UI=dist`, from `packages/ui`. */
export const FIXTURE_UI_ENV = "SPINNER_FIXTURE_UI";

const TYPES = new Map([
    [".html", "text/html; charset=utf-8"],
    [".js", "text/javascript; charset=utf-8"],
    [".css", "text/css; charset=utf-8"],
    [".svg", "image/svg+xml"],
    [".png", "image/png"],
    [".json", "application/json"],
    [".woff2", "font/woff2"],
]);

/** A session's preview is `<service>.<…>.localhost`; the UI's own host is one label or an IP. */
function fixtureHost(host: string | undefined): boolean {
    const name = (host ?? "").split(":")[0] ?? "";
    return name === "localhost" || /^[0-9.]+$/.test(name);
}

/**
 * Answers `path` from `dir` and returns true, or returns false: another host, or no such
 * file. The page is asked for again at every load and a hashed file is kept, as the daemon
 * says (`ui_cache_control`).
 */
export function serveBuiltUi(
    dir: string,
    host: string | undefined,
    path: string,
    response: ServerResponse,
): boolean {
    if (!fixtureHost(host)) {
        return false;
    }
    const root = resolve(dir);
    const file = resolve(join(root, path === "/" ? "index.html" : decodeURIComponent(path)));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        return false;
    }
    response.writeHead(200, {
        "content-type": TYPES.get(extname(file)) ?? "application/octet-stream",
        "cache-control": path.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
    });
    response.end(readFileSync(file));
    return true;
}

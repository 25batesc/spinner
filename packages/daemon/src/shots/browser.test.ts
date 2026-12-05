// Goal: the daemon's browser takes the picture that was asked for, at the size, the scale
// and the theme, reports what the page's console said, closes every page, and leaves no
// process behind. Method: ONE suite with a real browser, skipped with its reason when the
// machine has none (CI may have none). A local HTML file and a local HTTP server on a
// loopback port are the pages; the pictures are read back pixel by pixel.
import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolve_home } from "../home.js";
import { BrowserShots } from "./browser.js";
import { ShotRefused, type ShootRequest } from "./engine.js";
import { find_browser } from "./find-browser.js";
import { read_png } from "./png-fixture.js";

const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures");
const found = find_browser();
const reason = found.ok ? "" : ` (SKIPPED: ${found.why})`;
if (!found.ok) {
    // The default reporter does not print a skipped suite's name: say why here.
    console.warn(`The suite with a real browser is SKIPPED: ${found.why}.`);
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Shot page</title><style>
  html, body { margin: 0; background: rgb(250, 250, 250); }
  @media (prefers-color-scheme: dark) { html, body { background: rgb(16, 16, 16); } }
  #spacer { height: 1400px; }
  #box { margin-left: 40px; width: 200px; height: 100px; background: rgb(200, 30, 30); }
  #tall { width: 100px; height: 3000px; background: rgb(30, 30, 200); }
</style></head><body>
  <div id="spacer"></div><div id="box"></div><div id="tall"></div>
  <script>console.error("boom from the page"); alert("a dialog must not hold the page");</script>
</body></html>`;

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function gone(pid: number, within_ms: number): Promise<boolean> {
    const deadline = Date.now() + within_ms;
    while (alive(pid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return !alive(pid);
}

/**
 * The renderer processes under the browser `browser`. On macOS a renderer is the browser's
 * child; on Linux it is a child of the browser's zygote, so the search follows the parents
 * of each renderer upward. Only a renderer of this browser is answered: the machine may run
 * other browsers, the operator's own among them.
 */
function renderers_of(browser: number): number[] {
    const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" });
    const parents = new Map<number, number>();
    const renderers: number[] = [];
    for (const line of listed.stdout.split("\n")) {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (match === null) {
            continue;
        }
        parents.set(Number(match[1]), Number(match[2]));
        if ((match[3] ?? "").includes("--type=renderer")) {
            renderers.push(Number(match[1]));
        }
    }
    return renderers.filter((renderer) => {
        let at = renderer;
        for (let depth = 0; depth < 8; depth += 1) {
            const parent = parents.get(at);
            if (parent === undefined) {
                return false;
            }
            if (parent === browser) {
                return true;
            }
            at = parent;
        }
        return false;
    });
}

describe.skipIf(!found.ok)(`the daemon's browser${reason}`, () => {
    let root: string;
    let engine: BrowserShots;
    let server: Server;
    let origin: string;
    let file_url: string;
    const logged: string[] = [];

    const shot = (url: string, more: Partial<ShootRequest> = {}): ShootRequest => ({
        url,
        width: 400,
        height: 320,
        scale: 1,
        theme: "dark",
        selector: null,
        wait: null,
        ...more,
    });

    beforeAll(async () => {
        root = mkdtempSync(join(tmpdir(), "spinner-shots-browser-"));
        mkdirSync(join(root, "home"));
        writeFileSync(join(root, "page.html"), PAGE);
        file_url = pathToFileURL(join(root, "page.html")).href;
        server = createServer((request, response) => {
            if (request.url === "/go") {
                response.writeHead(302, { location: "/landed?x=1" }).end();
            } else if (request.url === "/report.zip") {
                response.writeHead(200, {
                    "content-type": "application/zip",
                    "content-disposition": "attachment; filename=report.zip",
                });
                response.end("PK");
            } else if (request.url === "/hang") {
                // Never answered: the page's time bound ends it.
            } else if (request.url?.startsWith("/landed") === true) {
                response.writeHead(200, { "content-type": "text/html" });
                response.end(
                    "<title>Landed</title><body style='margin:0'><img src='/missing.png'>" +
                        "<script>setTimeout(() => document.body.insertAdjacentHTML(" +
                        "'beforeend', '<p id=late>late</p>'), 300)</script>",
                );
            } else {
                response.writeHead(404).end("no such page");
            }
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        // SAFETY: a TCP server that listens has an AddressInfo.
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const home = resolve_home({ SPINNER_HOME: join(root, "home") });
        // The bound of a page is the daemon's own (20 s). A shorter one made pictures fail on
        // a machine that runs other work: five at once did not finish in 4 s under load.
        engine = new BrowserShots({ home, log: (line) => logged.push(line) });
    });

    afterAll(async () => {
        await engine.close();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        rmSync(root, { recursive: true, force: true });
    });

    it("takes a file at the window's size, dark and light, with different pixels", async () => {
        const dark = await engine.shoot(shot(file_url));
        const light = await engine.shoot(shot(file_url, { theme: "light" }));
        const dark_picture = read_png(dark.png);
        const light_picture = read_png(light.png);
        expect([dark_picture.width, dark_picture.height]).toEqual([400, 320]);
        expect(dark_picture.pixel(5, 5)).toEqual([16, 16, 16]);
        expect(light_picture.pixel(5, 5)).toEqual([250, 250, 250]);
        expect(dark.title).toBe("Shot page");
        expect(dark.url).toBe(file_url);
        // The dialog was dismissed, and the console's error came back with the picture.
        expect(dark.console_errors).toEqual(["boom from the page"]);
    });

    it("clips to an element's box at 2x, scrolled into view", async () => {
        const taken = await engine.shoot(shot(file_url, { selector: "#box", scale: 2 }));
        const picture = read_png(taken.png);
        expect([picture.width, picture.height]).toEqual([400, 200]);
        for (const [x, y] of [[0, 0], [399, 0], [0, 199], [399, 199], [200, 100]] as const) {
            expect(picture.pixel(x, y)).toEqual([200, 30, 30]);
        }
        expect(taken.notes).toEqual([]);
    });

    it("cuts an element taller than the window at the window, and says so", async () => {
        const taken = await engine.shoot(shot(file_url, { selector: "#tall" }));
        const picture = read_png(taken.png);
        expect([picture.width, picture.height]).toEqual([100, 320]);
        expect(picture.pixel(50, 5)).toEqual([30, 30, 200]);
        expect(taken.notes.join(" ")).toContain("100x3000");
    });

    it("follows a redirect, waits for a selector, and reports a failed request", async () => {
        const taken = await engine.shoot(shot(`${origin}/go`, { wait: "#late" }));
        expect(taken.url).toBe(`${origin}/landed?x=1`);
        expect(taken.title).toBe("Landed");
        expect(taken.console_errors.join("\n")).toContain("404");
        expect(taken.console_errors.join("\n")).toContain("/missing.png");
    });

    it("answers a sentence for each page it cannot show, and works after", async () => {
        const refused = async (request: ShootRequest): Promise<string> => {
            const error = await engine.shoot(request).then(() => null, (caught) => caught);
            expect(error).toBeInstanceOf(ShotRefused);
            return error instanceof ShotRefused ? `${error.status} ${error.message}` : "";
        };
        expect(await refused(shot(file_url, { selector: "#nope" })))
            .toMatch(/^409 No element matches the selector #nope/);
        expect(await refused(shot(file_url, { selector: "][" })))
            .toMatch(/^400 `selector` could not be read/);
        expect(await refused(shot("http://127.0.0.1:1/")))
            .toMatch(/^409 The page http:\/\/127\.0\.0\.1:1\/ did not load \(net::ERR_/);
        // A download is refused: nothing is saved, and the page has nothing to show.
        expect(await refused(shot(`${origin}/report.zip`)))
            .toMatch(/^409 The page .*\/report\.zip did not load \(net::ERR_ABORTED\)/);
        const after = await engine.shoot(shot(file_url));
        expect(read_png(after.png).width).toBe(400);
    }, 30_000);

    it("gives a page its bound and no longer: a sentence for a load and for a wait", async () => {
        // A browser of its own with a short bound, so that the two waits of this test do not
        // take the daemon's 20 s each and no other test runs under the short bound.
        mkdirSync(join(root, "short-home"));
        const home = resolve_home({ SPINNER_HOME: join(root, "short-home") });
        const short = new BrowserShots({ home, log: () => undefined, page_ms: 4_000 });
        const refused = async (request: ShootRequest): Promise<string> => {
            const error = await short.shoot(request).then(() => null, (caught: Error) => caught);
            expect(error).toBeInstanceOf(ShotRefused);
            return error instanceof ShotRefused ? `${error.status} ${error.message}` : "";
        };
        try {
            expect(await refused(shot(`${origin}/hang`)))
                .toMatch(/^504 The page .*\/hang did not load in 4 s/);
            expect(await refused(shot(`${origin}/landed`, { wait: "#never" })))
                .toMatch(/^504 Nothing matched the `wait` selector #never/);
        } finally {
            await short.close();
        }
    }, 30_000);

    it("survives a page that crashes: a sentence, the same browser, the next picture", async () => {
        const pid = engine.pid() ?? 0;
        // The page is loaded and waits for an element that never comes; its renderer, a
        // child of the browser this test started, is then killed under it.
        const waiting = engine.shoot(shot(`${origin}/landed`, { wait: "#never" }))
            .then(() => null, (caught: Error) => caught);
        await new Promise((resolve_wait) => setTimeout(resolve_wait, 1_000));
        const renderers = renderers_of(pid);
        expect(renderers.length).toBeGreaterThan(0);
        for (const renderer of renderers) {
            process.kill(renderer, "SIGKILL");
        }
        const error = await waiting;
        expect(error).toBeInstanceOf(ShotRefused);
        expect(error?.message).toMatch(/^The page .*\/landed crashed before its picture was taken/);
        expect(read_png((await engine.shoot(shot(file_url))).png).width).toBe(400);
        expect(engine.pid()).toBe(pid);
    });

    it("takes five pictures at once with one browser", async () => {
        const pid = engine.pid();
        const taken = await Promise.all(
            [320, 360, 400, 440, 480].map((width) => engine.shoot(shot(file_url, { width }))),
        );
        expect(taken.map((one) => read_png(one.png).width)).toEqual([320, 360, 400, 440, 480]);
        expect(engine.pid()).toBe(pid);
    });

    it("keeps its profile under the home it was given", () => {
        expect(logged.some((line) => /^screenshot browser pid \d+ started: /.test(line)))
            .toBe(true);
        expect(() => rmSync(join(root, "home", "browser", "profile"), { recursive: false }))
            .toThrow(/ENOTEMPTY|EISDIR|EPERM|directory/);
    });

    it("does not outlive a daemon that is killed: the browser ends with its pipe", async () => {
        mkdirSync(join(root, "held-home"));
        const holder = spawn(
            process.execPath,
            [
                "--experimental-transform-types",
                "--disable-warning=ExperimentalWarning",
                "--import",
                join(fixtures, "ts-imports.mjs"),
                join(fixtures, "browser-holder.ts"),
                join(root, "held-home"),
            ],
            { stdio: ["ignore", "pipe", "inherit"] },
        );
        const line = await new Promise<string>((resolve_line) => {
            holder.stdout.once("data", (chunk: Buffer) => resolve_line(chunk.toString()));
        });
        const pid = Number(line.trim());
        expect(pid).toBeGreaterThan(0);
        expect(alive(pid)).toBe(true);
        holder.kill("SIGKILL");
        expect(await gone(pid, 8_000)).toBe(true);
    }, 30_000);

    it("leaves no process after close, and none after the idle time", async () => {
        const pid = engine.pid();
        expect(pid).not.toBeNull();
        await engine.close();
        expect(await gone(pid ?? 0, 2_000)).toBe(true);
        await expect(engine.shoot(shot(file_url))).rejects.toThrow(/stopping/);

        mkdirSync(join(root, "idle-home"));
        const home = resolve_home({ SPINNER_HOME: join(root, "idle-home") });
        const idle = new BrowserShots({ home, log: () => undefined, idle_ms: 300 });
        await idle.shoot(shot(file_url));
        const idle_pid = idle.pid();
        expect(idle_pid).not.toBeNull();
        expect(await gone(idle_pid ?? 0, 6_000)).toBe(true);
        expect(idle.pid()).toBeNull();
        // A picture after the idle close starts a browser again.
        expect(read_png((await idle.shoot(shot(file_url))).png).width).toBe(400);
        const second_pid = idle.pid();
        await idle.close();
        expect(await gone(second_pid ?? 0, 2_000)).toBe(true);
    }, 30_000);
});

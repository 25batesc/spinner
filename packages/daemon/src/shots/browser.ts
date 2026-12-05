// The browser the daemon takes pictures with: the one implementation of `ShotEngine`. The
// daemon owns it, so no agent starts a browser and none can leak one. One headless browser
// per daemon, started at the first picture and closed after `idle_ms` without one and when
// the daemon stops. It runs on its own profile under `<home>/browser/`, never the
// operator's, and is driven over `--remote-debugging-pipe`: a debugging port on loopback
// would let any local process drive it. The browser exits by itself when the pipe closes,
// so it does not outlive a daemon that was killed.
// A picture is one new page in a browser context of its own, closed after it on success and
// on failure: two pictures share no cookie and no storage.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { SHOT_CONSOLE_LINES_MAX, SHOT_PAGE_MS } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { CdpConnection, CdpError, type RemoteObject } from "./cdp.js";
import {
    ShotRefused,
    type ShootRequest,
    type ShootResult,
    type ShotEngine,
} from "./engine.js";
import { BROWSER_ENV, find_browser, type FoundBrowser } from "./find-browser.js";

/** The variable that sets the idle close, in seconds: for the proof and for tests. */
export const BROWSER_IDLE_ENV = "SPINNER_BROWSER_IDLE_SECONDS";
export const BROWSER_IDLE_MS_DEFAULT = 60_000;

/** A browser that has not answered its first command by then is killed. */
const START_MS = 15_000;
/** A browser asked to close has this long; then it is killed. The same for one page. */
const CLOSE_MS = 3_000;
/** Between two looks for the `wait` selector. */
const WAIT_POLL_MS = 100;
/** After load: the fonts and two frames, or this long, whichever is first. */
const SETTLE_MS = 1_000;

/**
 * No first-run page, no extensions, no sync, no keychain prompt, no background requests of
 * the browser's own. `about:blank` keeps it from opening a start page.
 */
const BROWSER_FLAGS: readonly string[] = [
    "--headless",
    "--remote-debugging-pipe",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-features=Translate,MediaRouter,OptimizationHints",
    "--disable-breakpad",
    "--password-store=basic",
    "--use-mock-keychain",
    "--mute-audio",
    "--hide-scrollbars",
    "--force-color-profile=srgb",
    "about:blank",
];

export interface BrowserShotsOptions {
    home: SpinnerHome;
    log: (line: string) => void;
    /** The browser to start; `find_browser` when absent. A test names its own. */
    find?: () => FoundBrowser;
    idle_ms?: number;
    /** What one page gets from its start to its picture. Tests shorten it. */
    page_ms?: number;
}

interface Running {
    child: ChildProcess;
    pid: number;
    cdp: CdpConnection;
    /** Settles when the process is gone. */
    exited: Promise<void>;
}

/** What a page was doing when its time ran out: the sentence names it. */
type Phase = "load" | "wait" | "picture";

class PageTimeout extends Error {}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `promise`, or a `PageTimeout` after `ms`. The loser is left to settle by itself. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new PageTimeout()), Math.max(0, ms));
    });
    promise.catch(() => undefined);
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A console argument as one text. */
function text_of(value: RemoteObject): string {
    if (value.value !== undefined && value.value !== null) {
        return String(value.value);
    }
    return value.description ?? value.type;
}

/**
 * The element's box in page coordinates, cut at the window, after it was scrolled into
 * view: `x,y,width,height,full width,full height`, or the empty text when nothing matches.
 */
function box_expression(selector: string): string {
    return `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (el === null) return "";
        const tall = el.getBoundingClientRect().height > innerHeight;
        const wide = el.getBoundingClientRect().width > innerWidth;
        el.scrollIntoView({
            block: tall ? "start" : "center",
            inline: wide ? "start" : "center",
            behavior: "instant",
        });
        const box = el.getBoundingClientRect();
        const left = Math.max(box.left, 0);
        const top = Math.max(box.top, 0);
        const right = Math.min(box.right, innerWidth);
        const bottom = Math.min(box.bottom, innerHeight);
        return [left + scrollX, top + scrollY, right - left, bottom - top, box.width, box.height]
            .join(",");
    })()`;
}

const SETTLE_EXPRESSION = `Promise.race([
    document.fonts.ready.then(() => new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)))),
    new Promise((done) => setTimeout(done, ${SETTLE_MS})),
]).then(() => true)`;

export class BrowserShots implements ShotEngine {
    private readonly find: () => FoundBrowser;
    private readonly idle_ms: number;
    private readonly page_ms: number;
    private running: Running | null = null;
    private starting: Promise<Running> | null = null;
    private stopping: Promise<void> | null = null;
    private idle_timer: NodeJS.Timeout | null = null;
    private active = 0;
    private closed = false;

    constructor(private readonly options: BrowserShotsOptions) {
        this.find = options.find ?? find_browser;
        this.idle_ms = options.idle_ms ?? BROWSER_IDLE_MS_DEFAULT;
        this.page_ms = options.page_ms ?? SHOT_PAGE_MS;
        assert.ok(this.idle_ms > 0 && this.page_ms > 0, "the browser's bounds must be positive");
    }

    /** The pid of the browser that runs now, or null. A test checks that it is gone. */
    pid(): number | null {
        return this.running?.pid ?? null;
    }

    async shoot(request: ShootRequest): Promise<ShootResult> {
        if (this.closed) {
            throw new ShotRefused("The daemon is stopping; take the picture after it is up.", 503);
        }
        this.active += 1;
        if (this.idle_timer !== null) {
            clearTimeout(this.idle_timer);
            this.idle_timer = null;
        }
        try {
            const browser = await this.browser();
            return await this.picture(browser, request);
        } catch (error) {
            if (error instanceof CdpError) {
                throw new ShotRefused(
                    `The browser stopped before the picture was taken (${error.message}); ` +
                        "take it again.",
                    503,
                );
            }
            throw error;
        } finally {
            this.active -= 1;
            if (this.active === 0 && !this.closed) {
                this.idle_timer = setTimeout(() => void this.stop("idle"), this.idle_ms);
                this.idle_timer.unref();
            }
        }
    }

    /** Stops the browser and refuses every later picture. The process is gone on return. */
    async close(): Promise<void> {
        this.closed = true;
        if (this.idle_timer !== null) {
            clearTimeout(this.idle_timer);
            this.idle_timer = null;
        }
        await this.starting?.catch(() => undefined);
        await this.stop("the daemon stops");
    }

    /** The running browser, started when none runs. A stop in progress ends first. */
    private async browser(): Promise<Running> {
        await this.stopping;
        if (this.running !== null && !this.running.cdp.closed) {
            return this.running;
        }
        this.starting ??= this.start().finally(() => {
            this.starting = null;
        });
        return this.starting;
    }

    private async start(): Promise<Running> {
        const found = this.find();
        if (!found.ok) {
            throw new ShotRefused(
                `There is no browser to take the picture with: ${found.why}, then restart ` +
                    "the daemon. `spinner doctor` says which browser is found.",
                503,
            );
        }
        const profile = join(this.options.home.root, "browser", "profile");
        mkdirSync(profile, { recursive: true });
        // Descriptors 3 and 4 are the debugging pipe: the browser reads 3 and writes 4.
        const child = spawn(found.path, [...BROWSER_FLAGS, `--user-data-dir=${profile}`], {
            stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
        });
        const to_browser = child.stdio[3];
        const from_browser = child.stdio[4];
        assert.ok(to_browser instanceof Socket && from_browser instanceof Socket, "pipe stdio");
        const cdp = new CdpConnection(to_browser, from_browser);
        const exited = new Promise<void>((resolve) => {
            child.once("exit", () => resolve());
            // A binary that cannot be started has no exit; the first command fails instead.
            child.once("error", (error) => {
                cdp.close(`${found.path} did not start: ${error.message}`);
                resolve();
            });
        });
        const running: Running = { child, pid: child.pid ?? 0, cdp, exited };
        void exited.then(() => {
            cdp.close("the browser exited");
            if (this.running === running) {
                this.running = null;
                this.options.log(`screenshot browser pid ${running.pid} exited`);
            }
        });
        try {
            // The first command is answered when the browser is up; its context is not kept.
            const probe = cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
            const { browserContextId } = await within(probe, START_MS);
            await cdp.send("Target.disposeBrowserContext", { browserContextId });
        } catch (error) {
            child.kill("SIGKILL");
            await exited;
            const why = error instanceof CdpError ? error.message : `no answer in ${START_MS} ms`;
            throw new ShotRefused(
                `The browser ${found.path} did not start (${why}); name another ` +
                    `Chromium-family browser in ${BROWSER_ENV} and restart the daemon.`,
                503,
            );
        }
        this.running = running;
        this.options.log(`screenshot browser pid ${running.pid} started: ${found.path}`);
        return running;
    }

    /** Asks the browser to close, kills it when it does not, and waits until it is gone. */
    private stop(why: string): Promise<void> {
        const running = this.running;
        if (running === null) {
            return this.stopping ?? Promise.resolve();
        }
        this.running = null;
        const stopped = (async () => {
            running.cdp.send("Browser.close", {}).catch(() => undefined);
            const closed = await within(running.exited, CLOSE_MS).then(() => true, () => false);
            if (!closed) {
                running.child.kill("SIGKILL");
                await running.exited;
            }
            this.options.log(`screenshot browser pid ${running.pid} stopped: ${why}`);
        })();
        this.stopping = stopped.finally(() => {
            this.stopping = null;
        });
        return this.stopping;
    }

    /** One page from its start to its picture, within `page_ms`, closed on every path. */
    private async picture(browser: Running, request: ShootRequest): Promise<ShootResult> {
        const { cdp } = browser;
        const page: { context: string | null; session: string | null; phase: Phase } = {
            context: null,
            session: null,
            phase: "load",
        };
        try {
            return await within(this.steps(cdp, request, page), this.page_ms);
        } catch (error) {
            if (!(error instanceof PageTimeout)) {
                throw error;
            }
            const seconds = Math.round(this.page_ms / 1000);
            const sentences: Record<Phase, string> = {
                load:
                    `The page ${request.url} did not load in ${seconds} s; check that it is ` +
                    "up and answers, then take the picture again.",
                wait:
                    `Nothing matched the \`wait\` selector ${request.wait ?? ""} on ` +
                    `${request.url} in ${seconds} s; check the selector, or leave it out.`,
                picture:
                    `The page ${request.url} loaded, but its picture was not ready in ` +
                    `${seconds} s; take it again.`,
            };
            throw new ShotRefused(sentences[page.phase], 504);
        } finally {
            if (page.session !== null) {
                cdp.forget(page.session);
            }
            await this.close_page(browser, page.context);
        }
    }

    /**
     * Closes the page with its context. A browser that does not do it in `CLOSE_MS`, or
     * whose page timed out before it had a context, is stopped: the next picture starts one.
     */
    private async close_page(browser: Running, context: string | null): Promise<void> {
        if (browser.cdp.closed) {
            return;
        }
        if (context === null) {
            await this.stop("it did not open a page");
            return;
        }
        const disposed = browser.cdp.send("Target.disposeBrowserContext", {
            browserContextId: context,
        });
        const closed = await within(disposed, CLOSE_MS).then(() => true, () => false);
        if (!closed && this.running === browser) {
            await this.stop("it did not close a page");
        }
    }

    private async steps(
        cdp: CdpConnection,
        request: ShootRequest,
        page: { context: string | null; session: string | null; phase: Phase },
    ): Promise<ShootResult> {
        const { browserContextId } = await cdp.send("Target.createBrowserContext", {
            disposeOnDetach: true,
        });
        page.context = browserContextId;
        await cdp.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId });
        const { targetId } = await cdp.send("Target.createTarget", {
            url: "about:blank",
            browserContextId,
        });
        const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
        page.session = sessionId;

        const errors: string[] = [];
        const note = (line: string): void => {
            if (errors.length < SHOT_CONSOLE_LINES_MAX) {
                errors.push(line);
            }
        };
        cdp.on(sessionId, "Runtime.consoleAPICalled", (event) => {
            if (event.type === "error" || event.type === "assert") {
                note(event.args.map(text_of).join(" "));
            }
        });
        cdp.on(sessionId, "Runtime.exceptionThrown", ({ exceptionDetails }) => {
            note(exceptionDetails.exception?.description ?? exceptionDetails.text);
        });
        cdp.on(sessionId, "Log.entryAdded", ({ entry }) => {
            if (entry.level === "error") {
                note(entry.url === undefined ? entry.text : `${entry.text} (${entry.url})`);
            }
        });
        // A dialog would hold the page for ever: it is dismissed.
        cdp.on(sessionId, "Page.javascriptDialogOpening", () => {
            cdp.send("Page.handleJavaScriptDialog", { accept: false }, sessionId)
                .catch(() => undefined);
        });
        const loaded = new Promise<void>((resolve) => {
            cdp.on(sessionId, "Page.loadEventFired", () => resolve());
        });
        const crashed = new Promise<never>((_, reject) => {
            cdp.on(sessionId, "Inspector.targetCrashed", () => {
                reject(new ShotRefused(
                    `The page ${request.url} crashed before its picture was taken; take it ` +
                        "again, at a smaller `size` if it crashes again.",
                    409,
                ));
            });
        });
        crashed.catch(() => undefined);

        const shown = (async (): Promise<ShootResult> => {
            await cdp.send("Page.enable", {}, sessionId);
            await cdp.send("Runtime.enable", {}, sessionId);
            await cdp.send("Log.enable", {}, sessionId);
            await cdp.send(
                "Emulation.setDeviceMetricsOverride",
                {
                    width: request.width,
                    height: request.height,
                    deviceScaleFactor: request.scale,
                    mobile: false,
                },
                sessionId,
            );
            await cdp.send(
                "Emulation.setEmulatedMedia",
                { features: [{ name: "prefers-color-scheme", value: request.theme }] },
                sessionId,
            );
            const navigated = await cdp.send("Page.navigate", { url: request.url }, sessionId);
            if (navigated.errorText !== undefined && navigated.errorText !== "") {
                throw new ShotRefused(
                    `The page ${request.url} did not load (${navigated.errorText}); check ` +
                        "that it is up and answers, then take the picture again.",
                    409,
                );
            }
            await loaded;
            if (request.wait !== null) {
                page.phase = "wait";
                await this.wait_for(cdp, sessionId, request.wait);
            }
            page.phase = "picture";
            await evaluate(cdp, sessionId, SETTLE_EXPRESSION, "settle");
            const clip = request.selector === null
                ? null
                : await element_box(cdp, sessionId, request.selector, request.url);
            const url = String(await evaluate(cdp, sessionId, "location.href", "url"));
            const title = String(await evaluate(cdp, sessionId, "document.title", "title"));
            const { data } = await cdp.send(
                "Page.captureScreenshot",
                clip === null
                    ? { format: "png", captureBeyondViewport: false }
                    : { format: "png", captureBeyondViewport: false, clip: clip.clip },
                sessionId,
            );
            return {
                png: Buffer.from(data, "base64"),
                url,
                title,
                console_errors: errors,
                notes: clip === null ? [] : clip.notes,
            };
        })();
        return Promise.race([shown, crashed]);
    }

    /** Looks for `selector` until it matches. The page's own time bound ends the wait. */
    private async wait_for(cdp: CdpConnection, session: string, selector: string): Promise<void> {
        const expression = `document.querySelector(${JSON.stringify(selector)}) !== null`;
        const looks = Math.ceil(this.page_ms / WAIT_POLL_MS);
        for (let look = 0; look < looks; look += 1) {
            if ((await evaluate(cdp, session, expression, "`wait`")) === true) {
                return;
            }
            await sleep(WAIT_POLL_MS);
        }
    }
}

/** The value of `expression` in the page. `what` names it in the refusal of a bad selector. */
async function evaluate(
    cdp: CdpConnection,
    session: string,
    expression: string,
    what: string,
): Promise<RemoteObject["value"]> {
    const answer = await cdp.send(
        "Runtime.evaluate",
        { expression, returnByValue: true, awaitPromise: true },
        session,
    );
    if (answer.exceptionDetails !== undefined) {
        const why = answer.result.description?.split("\n")[0] ?? answer.exceptionDetails.text;
        throw new ShotRefused(`${what} could not be read in the page (${why}).`, 400);
    }
    return answer.result.value;
}

interface ElementBox {
    clip: { x: number; y: number; width: number; height: number; scale: 1 };
    notes: string[];
}

/** The clip for `selector`, with a note when the element is larger than what is shown. */
async function element_box(
    cdp: CdpConnection,
    session: string,
    selector: string,
    url: string,
): Promise<ElementBox> {
    const text = String(await evaluate(cdp, session, box_expression(selector), "`selector`"));
    if (text === "") {
        throw new ShotRefused(
            `No element matches the selector ${selector} on ${url}; check the selector, or ` +
                "name one to `wait` for when the element comes late.",
            409,
        );
    }
    const [x = 0, y = 0, width = 0, height = 0, full_width = 0, full_height = 0] =
        text.split(",").map(Number);
    if (!(width >= 1 && height >= 1)) {
        throw new ShotRefused(
            `The element ${selector} on ${url} has no visible box (${Math.round(full_width)}x` +
                `${Math.round(full_height)}); it may be hidden. Name an element that shows.`,
            409,
        );
    }
    const cut = full_width > width + 0.5 || full_height > height + 0.5;
    const notes = cut
        ? [
              `The element is ${Math.round(full_width)}x${Math.round(full_height)} CSS px, ` +
                  `larger than the window: the picture shows its first ${Math.round(width)}x` +
                  `${Math.round(height)}. Name a smaller element, or a larger \`size\`.`,
          ]
        : [];
    return { clip: { x, y, width, height, scale: 1 }, notes };
}

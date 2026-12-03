// Goal: the model list is not the daemon's for its lifetime. `GET /models` says when the
// list was read and reads an old one again behind its answer; `POST /models/refresh` has pi
// refresh its catalog first and never fails because pi could not. A daemon that kept its
// first list, or a refresh that answered an error when pi hung, would fail these.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelsRefreshResponse, ModelsResponse, ModelView } from "@spinner/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolve_home } from "../home.js";
import { start_daemon, type DaemonOptions, type Daemon } from "../server.js";
import { MODELS_FRESH_MS, MODELS_RETRY_MS, ModelCatalog } from "./models.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const START_MS = Date.parse("2026-12-03T08:00:00.000Z");
/** Upper bound on polls for a background read to land. */
const POLLS_MAX = 240;
const POLL_MS = 50;

const OPUS: ModelView = {
    provider: "anthropic", id: "claude-x", name: "Claude X", contextWindow: 2000, reasoning: true,
};
const NEON: ModelView = {
    provider: "openrouter", id: "google/gemini-neon", contextWindow: 1_000_000, reasoning: false,
};

let root: string;
let catalog_file: string;
let clock_ms: number;
let daemon: Daemon | null;
let base: string;
/** The daemon's log lines of this test: a background read says there when it has ended. */
let logged: string[];

async function start(options: Partial<DaemonOptions> = {}): Promise<void> {
    const started = await start_daemon({
        home: resolve_home({ SPINNER_HOME: root }),
        port: 0,
        log: (line) => {
            logged.push(line);
        },
        poll_seconds: 0,
        gh: () => Promise.reject(new Error("no gh in tests")),
        notify: () => Promise.resolve(),
        ui_dir: null,
        observe_interval_ms: 60_000,
        pi: FAKE_PI,
        now: () => new Date(clock_ms),
        ...options,
    });
    daemon = started;
    base = `http://127.0.0.1:${started.port}`;
}

const pi_has = (catalog: object): void => writeFileSync(catalog_file, JSON.stringify(catalog));
const get = async (): Promise<ModelsResponse> =>
    (await (await fetch(`${base}/models`)).json()) as ModelsResponse;
const refresh = async (): Promise<ModelsRefreshResponse> =>
    (await (await fetch(`${base}/models/refresh`, { method: "POST" })).json()) as
        ModelsRefreshResponse;
const ids = (body: ModelsResponse): string[] => body.models.map((model) => model.id);

/** Asks `GET /models` until `done` holds; the background read takes a pi start. */
async function until(done: (body: ModelsResponse) => boolean): Promise<ModelsResponse> {
    for (let poll = 0; poll < POLLS_MAX; poll += 1) {
        const body = await get();
        if (done(body)) {
            return body;
        }
        await new Promise((wake) => setTimeout(wake, POLL_MS));
    }
    throw new Error("the list did not change in time");
}

beforeEach(() => {
    chmodSync(FAKE_PI, 0o755);
    root = mkdtempSync(join(tmpdir(), "spinner-models-"));
    catalog_file = join(root, "catalog.json");
    process.env["FAKE_PI_CATALOG_FILE"] = catalog_file;
    clock_ms = START_MS;
    daemon = null;
    logged = [];
});

afterEach(async () => {
    await daemon?.close();
    delete process.env["FAKE_PI_CATALOG_FILE"];
    rmSync(root, { recursive: true, force: true });
});

describe("GET /models", () => {
    it("says when the list was read and keeps pi's display name", async () => {
        pi_has({ models: [OPUS, NEON] });
        await start();
        const body = await get();
        expect(body.read_at).toBe("2026-12-03T08:00:00.000Z");
        expect(body.models).toEqual([OPUS, NEON]);
        expect("name" in (body.models[1] ?? {})).toBe(false);
    });

    it("answers a list older than six hours at once and reads it again behind", async () => {
        pi_has({ models: [OPUS] });
        await start();
        await get();
        pi_has({ models: [OPUS, NEON] });
        clock_ms = START_MS + MODELS_FRESH_MS - 1;
        expect(ids(await get())).toEqual(["claude-x"]);
        await new Promise((wake) => setTimeout(wake, 4 * POLL_MS));
        expect(ids(await get())).toEqual(["claude-x"]);

        clock_ms = START_MS + MODELS_FRESH_MS;
        const old = await get();
        expect(ids(old)).toEqual(["claude-x"]);
        expect(old.read_at).toBe("2026-12-03T08:00:00.000Z");
        const fresh = await until((body) => body.models.length === 2);
        expect(ids(fresh)).toEqual(["claude-x", "google/gemini-neon"]);
        expect(fresh.read_at).toBe("2026-12-03T14:00:00.000Z");
    });

    it("keeps the old list and its time when the reread fails, and asks again later", async () => {
        pi_has({ models: [OPUS] });
        await start();
        await get();
        writeFileSync(catalog_file, "not json: this pi dies when it is asked");
        clock_ms = START_MS + MODELS_FRESH_MS;
        await get();
        // The reread runs behind the answer and takes a pi start. Its failure is logged: wait
        // for that line, not for a fixed time, or a loaded machine fails the test.
        for (let poll = 0; poll < POLLS_MAX; poll += 1) {
            if (logged.some((line) => line.includes("the list did not load"))) {
                break;
            }
            await new Promise((wake) => setTimeout(wake, POLL_MS));
        }
        expect(logged.some((line) => line.includes("the list did not load"))).toBe(true);
        pi_has({ models: [OPUS, NEON] });
        // Inside the retry delay the failed read is not repeated.
        const kept = await get();
        expect(ids(kept)).toEqual(["claude-x"]);
        expect(kept.read_at).toBe("2026-12-03T08:00:00.000Z");
        await new Promise((wake) => setTimeout(wake, 4 * POLL_MS));
        expect(ids(await get())).toEqual(["claude-x"]);

        clock_ms += MODELS_RETRY_MS;
        await get();
        expect((await until((body) => body.models.length === 2)).read_at).not.toBe(kept.read_at);
    });

    it("is a 503 on both routes when pi does not exist and there is no list", async () => {
        await start({ pi: join(root, "no-such-pi") });
        expect((await fetch(`${base}/models`)).status).toBe(503);
        expect((await fetch(`${base}/models/refresh`, { method: "POST" })).status).toBe(503);
    });
});

describe("POST /models/refresh", () => {
    it("has pi refresh its catalog and answers the new list", async () => {
        pi_has({ models: [OPUS], next: [OPUS, NEON] });
        await start();
        expect(ids(await get())).toEqual(["claude-x"]);
        clock_ms = START_MS + 60_000;
        const body = await refresh();
        expect(body).toEqual({
            models: [OPUS, NEON], read_at: "2026-12-03T08:01:00.000Z", refreshed: true,
        });
        expect(ids(await get())).toEqual(["claude-x", "google/gemini-neon"]);
    });

    it("answers a note and pi's list when pi fails, hangs or has no such command", async () => {
        pi_has({ models: [OPUS], update: "fail" });
        await start({ models_update_ms: 1_000 });
        const failed = await refresh();
        expect(failed.refreshed).toBe(false);
        expect(failed.note).toBe(
            "pi could not refresh its model catalog " +
                "(exit 1: Error: the catalog site did not answer).",
        );
        expect(failed.models).toEqual([OPUS]);
        expect(failed.read_at).toBe("2026-12-03T08:00:00.000Z");

        pi_has({ models: [OPUS, NEON], update: "hang" });
        const hung = await refresh();
        expect(hung.refreshed).toBe(false);
        expect(hung.note).toBe("pi did not refresh its model catalog within 1 s.");
        // The list is still read again: it is what pi has now.
        expect(ids(hung)).toEqual(["claude-x", "google/gemini-neon"]);

        pi_has({ models: [OPUS], update: "unknown", next: [NEON] });
        const unknown = await refresh();
        expect(unknown.refreshed).toBe(false);
        expect(unknown.note).toMatch(/^This pi cannot refresh its model catalog/);
        expect(unknown.models).toEqual([OPUS]);
    });

    it("joins a second call to the one that runs", async () => {
        pi_has({ models: [OPUS], next: [OPUS, NEON] });
        await start();
        const [first, second] = await Promise.all([refresh(), refresh()]);
        expect(second).toEqual(first);
        expect(ids(first)).toEqual(["claude-x", "google/gemini-neon"]);
    });
});

describe("ModelCatalog", () => {
    const wide: ModelView[] = [{ ...OPUS, contextWindow: 9000 }];

    it("runs one read at a time and answers windows through a reread", async () => {
        let clock = 0;
        let reads = 0;
        let land: (models: ModelView[]) => void = () => undefined;
        const catalog = new ModelCatalog(
            () => {
                reads += 1;
                return reads === 1
                    ? Promise.resolve([OPUS])
                    : new Promise((done) => (land = done));
            },
            { now: () => clock },
        );
        await catalog.current();
        expect(catalog.window_of("anthropic/claude-x")).toBe(2000);
        clock = MODELS_FRESH_MS;
        await catalog.current();
        await catalog.current();
        expect(reads).toBe(2);
        expect(catalog.window_of("anthropic/claude-x")).toBe(2000);
        land(wide);
        await Promise.resolve();
        expect(catalog.window_of("anthropic/claude-x")).toBe(9000);
        expect((await catalog.current()).read_at).toBe(new Date(MODELS_FRESH_MS).toISOString());
    });

    it("runs one update and one read for refreshes that overlap", async () => {
        let reads = 0;
        let updates = 0;
        const lines: string[] = [];
        const catalog = new ModelCatalog(
            () => {
                reads += 1;
                return Promise.resolve([OPUS]);
            },
            {
                now: () => 0,
                log: (line) => lines.push(line),
                update: () => {
                    updates += 1;
                    return Promise.resolve(null);
                },
            },
        );
        const [first, second] = await Promise.all([catalog.refresh(), catalog.refresh()]);
        expect(second).toBe(first);
        expect([updates, reads]).toEqual([1, 1]);
        expect(lines).toEqual(["models: refreshed, 1 models"]);
        await catalog.refresh();
        expect([updates, reads]).toEqual([2, 2]);
    });
});

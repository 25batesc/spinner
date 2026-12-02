// Goal: the site key is created once, mode 0600, and the token is stable across a restart.
// A short file is replaced. A relative link under a token path stays under that token.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { create_session } from "../store/session-store.js";
import { site_prefix } from "./site.js";
import { load_site_key, site_key_path, site_token } from "./site-key.js";

describe("site key", { timeout: 20_000 }, () => {
    let home: SpinnerHome;
    let daemon: Daemon | undefined;

    afterEach(async () => {
        await daemon?.close();
        if (home !== undefined) {
            rmSync(home.root, { recursive: true, force: true });
        }
    });

    async function start(): Promise<void> {
        daemon = await start_daemon({
            home,
            port: 0,
            log: () => undefined,
            poll_seconds: 0,
            ui_dir: null,
            notify: async () => undefined,
            gh: () => Promise.reject(new Error("no gh")),
            observe_interval_ms: 60_000,
        });
    }

    async function token_of(dir: string): Promise<string> {
        const listed = await fetch(`http://127.0.0.1:${daemon?.port}/sessions/${dir}`);
        const body = (await listed.json()) as { session: { files_site_token?: string } };
        return body.session.files_site_token ?? "";
    }

    it("creates the key 0600 and reuses it after a restart", async () => {
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-site-key-")) });
        await start();
        const dir = create_session(home, { title: "Key" }).dir;
        const first = await token_of(dir);
        expect(first).toMatch(/^[0-9a-f]{32}$/);
        const key = site_key_path(home.root);
        expect(statSync(key).mode & 0o777).toBe(0o600);
        expect(statSync(join(home.root, "run")).mode & 0o777).toBe(0o700);
        expect(readFileSync(key)).toHaveLength(32);
        await daemon?.close();
        await start();
        expect(await token_of(dir)).toBe(first);
    });

    it("replaces a malformed key and keeps a relative link under the token", async () => {
        home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-site-key-")) });
        await start();
        await daemon?.close();
        daemon = undefined;
        writeFileSync(site_key_path(home.root), Buffer.from("short"));
        const replaced = load_site_key(home.root);
        expect(replaced).toHaveLength(32);
        expect(readFileSync(site_key_path(home.root))).toEqual(replaced);
        const token = site_token(replaced, "s1");
        const doc = `http://127.0.0.1:9/sessions/s1/files/site/${token}/a/index.html`;
        expect(site_prefix(doc, "s1", token)).toBe(
            `http://127.0.0.1:9/sessions/s1/files/site/${token}/`,
        );
        const next = new URL("../b/page.html", doc);
        expect(next.pathname.startsWith(`/sessions/s1/files/site/${token}/`)).toBe(true);
    });
});

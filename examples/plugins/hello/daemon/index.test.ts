// Goal: the plugin on a real daemon. Its route sets the note through the base, a poll round
// counts the session's pull requests into its block, its row says its line, its setting is
// checked, and while it is switched off the base asks it for nothing. Method: the daemon's
// test kit, `@spinner/daemon/plugin-testing`: a bed on a temporary home with a fake GitHub
// that serves one pull request. No test reaches the network or the operator's home.
import { afterEach, describe, expect, it } from "vitest";
import type {
    IntegrationsResponse, PluginBlock, SessionResponse, SettingsResponse,
} from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "@spinner/daemon/plugin-testing";
import { plugin } from "./index.js";

let bed: PluginBed;

afterEach(async () => {
    await bed.close();
});

/** A bed with the plugin, on or off as a manifest's `default_enabled` would leave it. */
function bed_with(default_enabled: boolean): PluginBed {
    bed = plugin_bed({ plugins: [{ plugin, default_enabled }] });
    return bed;
}

function send(url: string, method: "POST" | "PUT", body: PluginBlock): Promise<Response> {
    const headers = { "content-type": "application/json" };
    return fetch(url, { method, headers, body: JSON.stringify(body) });
}

async function rows(base: string): Promise<IntegrationsResponse["integrations"]> {
    // SAFETY: `GET /integrations` answers an `IntegrationsResponse`.
    const body = (await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse;
    return body.integrations;
}

describe("the note route", () => {
    it("sets the note in the session's file and answers the session's view", async () => {
        const base = await bed_with(true).serve();
        const dir = bed.create_session("Refund flow");
        const set = await send(`${base}/sessions/${dir}/hello/note`, "POST", {
            note: "  ship on Friday ",
        });
        expect(set.status).toBe(200);
        // SAFETY: a plugin's route answers the session's view, as the base's routes do.
        const { session } = (await set.json()) as SessionResponse;
        expect(session.plugins).toEqual({ hello: { note: "ship on Friday", pull_requests: 0 } });
        expect(bed.session_file(dir)["hello"])
            .toEqual({ note: "ship on Friday", pull_requests: 0 });
        // The base's own fields are where they were.
        expect(bed.session_file(dir)["title"]).toBe("Refund flow");
        // An empty note removes the block: the file holds nothing that says nothing.
        await send(`${base}/sessions/${dir}/hello/note`, "POST", { note: "" });
        expect(bed.session_file(dir)["hello"]).toBeUndefined();
    });

    it("refuses in one sentence", async () => {
        const base = await bed_with(true).serve();
        const dir = bed.create_session("Refund flow");
        const refusal = async (path: string, body: PluginBlock): Promise<[number, unknown]> => {
            const response = await send(`${base}${path}`, "POST", body);
            return [response.status, await response.json()];
        };
        expect(await refusal(`/sessions/${dir}/hello/note`, { note: 3 }))
            .toEqual([400, { error: "`note` must be a string." }]);
        expect(await refusal(`/sessions/${dir}/hello/note`, { note: "x".repeat(281) }))
            .toEqual([400, { error: "A note is at most 280 characters." }]);
        expect(await refusal("/sessions/no-such/hello/note", { note: "hi" }))
            .toEqual([404, { error: "no session no-such" }]);
    });
});

describe("a poll round", () => {
    it("counts the session's pull requests into the block, and keeps the note", async () => {
        bed_with(true);
        const { dir } = await bed.adopt_pull_request();
        bed.context(plugin).write_block(dir, { note: "mine", pull_requests: 0 });
        const report = await bed.poll();
        expect(report.errors).toEqual([]);
        expect(bed.session_file(dir)["hello"]).toEqual({ note: "mine", pull_requests: 1 });
        expect(bed.slices(dir)).toEqual({ hello: { note: "mine", pull_requests: 1 } });
    });

    it("writes no block for a session that has neither a note nor a pull request", async () => {
        bed_with(true);
        const dir = bed.create_session("Quiet");
        await bed.poll();
        expect(bed.session_file(dir)["hello"]).toBeUndefined();
    });
});

describe("the row in Settings and the plugin's own setting", () => {
    it("says its line with the greeting the settings state", async () => {
        const base = await bed_with(true).serve();
        const dir = bed.create_session("Refund flow");
        bed.context(plugin).write_block(dir, { note: "mine", pull_requests: 0 });
        expect(await rows(base)).toEqual([{
            id: "hello", name: "Hello", enabled: true, state: "on",
            detail: "Hello: 1 session has a note",
        }]);
        const saved = await send(`${base}/settings`, "PUT", {
            theme: "system", integrations: { hello: { greeting: "Hi" } },
        });
        // SAFETY: `PUT /settings` answers a `SettingsResponse`.
        expect(((await saved.json()) as SettingsResponse).settings.integrations)
            .toEqual({ hello: { greeting: "Hi" } });
        expect((await rows(base))[0]?.detail).toBe("Hi: 1 session has a note");
    });

    it("refuses a greeting that is empty, and a key it does not know", async () => {
        const base = await bed_with(true).serve();
        const put = async (hello: PluginBlock): Promise<unknown> =>
            (await send(`${base}/settings`, "PUT", {
                theme: "system", integrations: { hello },
            })).json();
        expect(await put({ greeting: "" }))
            .toEqual({ error: "`integrations.hello.greeting` must be 1 to 40 characters" });
        expect(await put({ greetings: "Hi" })).toEqual({
            error: 'unknown key "integrations.hello.greetings" (known: enabled, greeting)',
        });
    });
});

describe("the plugin while it is switched off", () => {
    it("is asked for nothing: no count, no slice, a route that refuses, a row that says off",
        async () => {
            const base = await bed_with(false).serve();
            const { dir } = await bed.adopt_pull_request();
            bed.context(plugin).write_block(dir, { note: "kept", pull_requests: 0 });
            await bed.poll();
            // The block is as it was: the count did not run, and nothing was deleted.
            expect(bed.session_file(dir)["hello"]).toEqual({ note: "kept", pull_requests: 0 });
            expect(bed.slices(dir)).toBeUndefined();
            const set = await send(`${base}/sessions/${dir}/hello/note`, "POST", { note: "x" });
            expect(set.status).toBe(409);
            expect(await rows(base)).toEqual([
                { id: "hello", name: "Hello", enabled: false, state: "off", detail: "" },
            ]);
            // Switched on in the settings, the same daemon shows what the file kept.
            await send(`${base}/settings`, "PUT", {
                theme: "system", integrations: { hello: { enabled: true } },
            });
            expect(bed.slices(dir)).toEqual({ hello: { note: "kept", pull_requests: 0 } });
        });
});

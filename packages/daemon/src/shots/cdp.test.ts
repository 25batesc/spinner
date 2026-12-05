// Goal: the DevTools client frames its messages for the debugging pipe, pairs each answer
// with its command, hands a page's events to that page's handlers only, and fails every
// waiting command when the pipe ends. Method: two in-memory streams stand in for the pipe,
// and the test plays the browser: it reads what the client wrote and writes scripted
// answers, split and joined in ways a real pipe delivers them.
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { CDP_MESSAGE_BYTES_MAX, CdpConnection, CdpError } from "./cdp.js";

interface Sent {
    id: number;
    method: string;
    params: Record<string, string | number | boolean>;
    sessionId?: string;
}

function pipe(): { cdp: CdpConnection; sent: () => Sent[]; browser: PassThrough } {
    const to_browser = new PassThrough();
    const browser = new PassThrough();
    const written: Buffer[] = [];
    to_browser.on("data", (chunk: Buffer) => written.push(chunk));
    return {
        cdp: new CdpConnection(to_browser, browser),
        browser,
        sent: () =>
            Buffer.concat(written)
                .toString("utf8")
                .split("\0")
                .filter((text) => text !== "")
                // SAFETY: the client wrote each message as JSON.
                .map((text) => JSON.parse(text) as Sent),
    };
}

const frame = (message: object): string => `${JSON.stringify(message)}\0`;

describe("the DevTools client on a pipe", () => {
    it("ends each command with a NUL and pairs the answers by id, in any order", async () => {
        const { cdp, sent, browser } = pipe();
        const context = cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
        const shot = cdp.send(
            "Page.captureScreenshot",
            { format: "png", captureBeyondViewport: false },
            "S1",
        );
        expect(sent()).toEqual([
            { id: 1, method: "Target.createBrowserContext", params: { disposeOnDetach: true } },
            {
                id: 2,
                method: "Page.captureScreenshot",
                params: { format: "png", captureBeyondViewport: false },
                sessionId: "S1",
            },
        ]);
        browser.write(frame({ id: 2, result: { data: "AAAA" }, sessionId: "S1" }));
        browser.write(frame({ id: 1, result: { browserContextId: "C1" } }));
        expect(await shot).toEqual({ data: "AAAA" });
        expect(await context).toEqual({ browserContextId: "C1" });
    });

    it("reads a message that arrives in pieces and two that arrive as one", async () => {
        const { cdp, browser } = pipe();
        const first = cdp.send("Runtime.evaluate", {
            expression: "document.title",
            returnByValue: true,
            awaitPromise: true,
        }, "S1");
        const second = cdp.send("Page.enable", {}, "S1");
        const both =
            frame({ id: 1, result: { result: { type: "string", value: "Größe ✓" } } }) +
            frame({ id: 2, result: {} });
        const bytes = Buffer.from(both, "utf8");
        // The cut falls inside the two-byte `ö`, as a pipe may deliver it.
        const cut = bytes.indexOf(Buffer.from("ö", "utf8")) + 1;
        browser.write(bytes.subarray(0, cut));
        browser.write(bytes.subarray(cut));
        expect((await first).result.value).toBe("Größe ✓");
        expect(await second).toEqual({});
    });

    it("refuses a command the browser answers with an error, by its name", async () => {
        const { cdp, browser } = pipe();
        const navigated = cdp.send("Page.navigate", { url: "http://acme.example" }, "S1");
        browser.write(frame({ id: 1, error: { code: -32000, message: "Cannot navigate" } }));
        await expect(navigated).rejects.toThrow(new CdpError("Page.navigate: Cannot navigate"));
    });

    it("hands an event to the handlers of its page only, until the page is forgotten", async () => {
        const { cdp, browser } = pipe();
        const seen: string[] = [];
        cdp.on("S1", "Log.entryAdded", ({ entry }) => seen.push(`S1 ${entry.text}`));
        cdp.on("S2", "Log.entryAdded", ({ entry }) => seen.push(`S2 ${entry.text}`));
        cdp.on("S1", "Page.loadEventFired", () => seen.push("S1 loaded"));
        const event = (sessionId: string, text: string): string => {
            const params = { entry: { level: "error", text } };
            return frame({ method: "Log.entryAdded", params, sessionId });
        };
        browser.write(event("S1", "one"));
        browser.write(event("S2", "two"));
        browser.write(frame({ method: "Page.loadEventFired", params: {}, sessionId: "S1" }));
        browser.write(frame({ method: "Page.frameNavigated", params: {}, sessionId: "S1" }));
        browser.write(frame({ method: "Target.targetCreated", params: {} }));
        // A command to a page that was closed is not left waiting.
        const waits = expect(cdp.send("Page.enable", {}, "S1"))
            .rejects.toThrow("Page.enable: the page was closed");
        const other = cdp.send("Page.enable", {}, "S2");
        cdp.forget("S1");
        browser.write(event("S1", "after"));
        browser.write(frame({ id: 2, result: {} }));
        await other;
        await waits;
        expect(seen).toEqual(["S1 one", "S2 two", "S1 loaded"]);
    });

    it("fails what waits when the pipe ends, and every command after", async () => {
        const { cdp, browser } = pipe();
        const waits = cdp.send("Browser.close", {});
        expect(cdp.closed).toBe(false);
        browser.destroy();
        await expect(waits).rejects.toThrow("the browser closed its debugging pipe");
        expect(cdp.closed).toBe(true);
        await expect(cdp.send("Page.enable", {}, "S1"))
            .rejects.toThrow("the browser closed its debugging pipe");
    });

    it("closes on a message that is not JSON, and on one past the size bound", async () => {
        const bad = pipe();
        const waits = bad.cdp.send("Page.enable", {}, "S1");
        bad.browser.write("not json\0");
        await expect(waits).rejects.toThrow("the browser wrote a message that is not JSON");

        const flood = pipe();
        const pending = expect(flood.cdp.send("Page.enable", {}, "S1"))
            .rejects.toThrow("the browser wrote a message past the size bound");
        const megabyte = Buffer.alloc(1024 * 1024, 0x61);
        const writes = CDP_MESSAGE_BYTES_MAX / megabyte.length + 1;
        for (let sent = 0; sent < writes && !flood.cdp.closed; sent += 1) {
            flood.browser.write(megabyte);
            await new Promise((resolve) => setImmediate(resolve));
        }
        await pending;
        expect(flood.cdp.closed).toBe(true);
    });

    it("stops taking commands when 256 wait for an answer", async () => {
        const { cdp } = pipe();
        const waiting = Array.from({ length: 256 }, () => cdp.send("Page.enable", {}, "S1"));
        await expect(cdp.send("Page.enable", {}, "S1"))
            .rejects.toThrow("the browser stopped answering commands");
        cdp.close("the test ends");
        const ended = await Promise.allSettled(waiting);
        expect(ended.every((one) => one.status === "rejected")).toBe(true);
    });
});

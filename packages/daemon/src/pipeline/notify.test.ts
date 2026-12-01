// Goal: every notification is a `notify` event with its session, and the `osascript` banner
// runs only while no desktop app is connected; `SPINNER_NOTIFY=off` stays silent. Method: the
// real `macos_notifier_with` over a fake exec that records the program and its arguments, a
// list that records the published events, and a desktop count the test sets.
import { describe, expect, it } from "vitest";
import type { NotifyEvent } from "@spinner/protocol";
import {
    NOTIFY_SESSION_GAP_MS,
    applescript_string,
    bound_notifier,
    event_notifier,
    macos_notifier_with,
    silent_notifier,
    type BoundClock,
} from "./notify.js";

const NOW = new Date("2026-11-05T14:30:00.000Z");

function harness(fallback?: "silent") {
    const execs: { file: string; args: string[] }[] = [];
    const events: NotifyEvent[] = [];
    const state = { desktop: 0 };
    const banner = macos_notifier_with(async (file, args) => {
        execs.push({ file, args });
    });
    const notify = event_notifier({
        publish: (event) => events.push(event),
        desktop_clients: () => state.desktop,
        fallback: fallback === "silent" ? silent_notifier : banner,
        now: () => NOW,
    });
    return { execs, events, state, notify };
}

describe("event_notifier", () => {
    it("publishes the event and runs osascript when no desktop app is connected", async () => {
        const { execs, events, notify } = harness();
        await notify("Pay", 's7 "pay": verifying → merged', "s007-pay");
        expect(events).toEqual([
            {
                type: "notify",
                ts: NOW.toISOString(),
                session: "s007-pay",
                title: "Pay",
                message: 's7 "pay": verifying → merged',
            },
        ]);
        expect(execs).toEqual([
            {
                file: "osascript",
                args: [
                    "-e",
                    'display notification "s7 \\"pay\\": verifying → merged" ' +
                        'with title "Spinner: Pay"',
                ],
            },
        ]);
    });

    it("publishes the event only while a desktop app is connected", async () => {
        const { execs, events, state, notify } = harness();
        state.desktop = 1;
        await notify("Spinner", "s7: merged", "s007-pay");
        expect(events.map((event) => event.session)).toEqual(["s007-pay"]);
        expect(execs).toEqual([]);
        state.desktop = 0;
        await notify("Again", "s7: merged again", null);
        expect(events.map((event) => event.session)).toEqual(["s007-pay", null]);
        expect(execs).toHaveLength(1);
        expect(execs[0]?.args[1]).toContain('with title "Spinner"');
    });

    it("cuts the message at 200 characters in the event and the banner", async () => {
        const { execs, events, notify } = harness();
        await notify("Spinner", "x".repeat(300), "s1");
        expect(events[0]?.message).toHaveLength(200);
        expect(execs[0]?.args[1]).toContain(`"${"x".repeat(200)}"`);
    });

    it("stays silent, event included, when the fallback is silent_notifier", async () => {
        const { execs, events, state, notify } = harness("silent");
        state.desktop = 1;
        await notify("Spinner", "s7: merged", "s007-pay");
        expect(events).toEqual([]);
        expect(execs).toEqual([]);
    });

    it("refuses an empty title and an empty session directory", async () => {
        const { events, notify } = harness();
        await expect(notify("", "text", "s1")).rejects.toThrow(/title/);
        await expect(notify("Spinner", "text", "")).rejects.toThrow(/session/);
        expect(events).toEqual([]);
    });
});

describe("bound_notifier", () => {
    it("runs the first at once and the newest after the quiet minute", async () => {
        const calls: string[] = [];
        let now = 5_000;
        const due: { at: number; run: () => void }[] = [];
        const clock: BoundClock = {
            now: () => now,
            later(ms, run) {
                due.push({ at: now + ms, run });
            },
        };
        const notify = bound_notifier(async (_title, message) => {
            calls.push(message);
        }, clock);
        await notify("Pay", "first", "s1");
        await notify("Pay", "second", "s1");
        await notify("Pay", "third", "s1");
        expect(calls).toEqual(["first"]);
        expect(due[0]?.at).toBe(5_000 + NOTIFY_SESSION_GAP_MS);
        now = due[0]?.at ?? now;
        due[0]?.run();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(calls).toEqual(["first", "third"]);
    });
});

describe("applescript_string", () => {
    it("escapes quotes and backslashes", () => {
        expect(applescript_string('a "b" \\c')).toBe('"a \\"b\\" \\\\c"');
    });
});

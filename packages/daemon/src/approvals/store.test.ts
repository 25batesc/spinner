// Goal: an approval takes one answer, once, is there after a daemon restart, expires when
// its time passes, and asks for the typed phrase when one is set. The plugin that asked is
// handed the answer once, and again only when the first hand-over was not taken. The plugin
// that asked can take a waiting approval back, and nothing answers it after that. Method:
// the store on a temporary home with a clock the test moves and a `deliver` it records.
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalView, PluginApprovalRequest, SpinnerEvent } from "@spinner/protocol";
import { EventBus } from "../event-bus.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { ApprovalRefusal, ApprovalStore } from "./store.js";

const PLUGIN = { id: "tracker", label: "Tracker" };

let root: string;
let home: SpinnerHome;
let now: Date;
let delivered: ApprovalView[];
let taken: boolean;
let events: SpinnerEvent[];
let refreshed: string[];
let logged: string[];

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spinner-approvals-"));
    home = resolve_home({ SPINNER_HOME: root, SPINNER_SESSION_IDS: "home" });
    now = new Date("2026-12-04T12:00:00Z");
    delivered = [];
    taken = true;
    events = [];
    refreshed = [];
    logged = [];
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function store(): ApprovalStore {
    const bus = new EventBus();
    bus.subscribe((event) => events.push(event));
    return new ApprovalStore({
        home, bus, now: () => now,
        log: (line) => logged.push(line),
        deliver: (approval) => {
            delivered.push(approval);
            return Promise.resolve(taken);
        },
        refresh: (session) => refreshed.push(session),
    });
}

function request(change: Partial<PluginApprovalRequest> = {}): PluginApprovalRequest {
    return {
        project: "acme", key: "ticket-7", title: "Close ticket 7 of acme",
        summary: "One ticket closes.", items: [{ kind: "remove", text: "ticket 7" }],
        commands: ["tracker close 7"], act: "Close", expires_in_s: 600, ...change,
    };
}

/** Lets the hand-over, which is asynchronous, run to its end. */
async function settled(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("an approval", () => {
    it("waits with what the plugin asked, in a file that is the operator's alone", () => {
        const approvals = store();
        const asked = approvals.ask(PLUGIN, request({ session: "s1-x" }));
        expect(asked).toMatchObject({
            id: "a-1", plugin: "tracker", plugin_label: "Tracker", project: "acme",
            session: "s1-x", key: "ticket-7", state: "waiting",
            asked: "2026-12-04T12:00:00.000Z", expires: "2026-12-04T12:10:00.000Z",
        });
        expect(approvals.shown_of("s1-x").map((entry) => entry.id)).toEqual(["a-1"]);
        expect(statSync(join(root, "approvals.json")).mode & 0o777).toBe(0o600);
        expect(events.map((event) => event.type)).toEqual(["approval.changed"]);
        expect(refreshed).toEqual(["s1-x"]);
    });

    it("takes one answer, once, and hands it to the plugin once", async () => {
        const approvals = store();
        const { id } = approvals.ask(PLUGIN, request());
        now = new Date("2026-12-04T12:03:00Z");
        expect(approvals.answer(id, "approved", undefined)).toMatchObject({
            state: "approved", answered: "2026-12-04T12:03:00.000Z", answered_by: "operator",
        });
        await settled();
        expect(delivered.map((entry) => [entry.id, entry.state])).toEqual([[id, "approved"]]);
        expect(() => approvals.answer(id, "refused", undefined)).toThrow(
            `Approval ${id} was approved at 2026-12-04T12:03:00.000Z. An approval takes one ` +
                "answer.",
        );
        await settled();
        expect(delivered).toHaveLength(1);
        expect(logged).toContain(`approvals: ${id} (tracker, acme) approved by the operator`);
    });

    it("refuses an unknown id with 404, and a refusal is an answer too", async () => {
        const approvals = store();
        const { id } = approvals.ask(PLUGIN, request());
        expect(() => approvals.answer("a-99", "approved", undefined))
            .toThrow(new ApprovalRefusal(404, "no approval a-99"));
        expect(approvals.answer(id, "refused", undefined).state).toBe("refused");
        await settled();
        expect(delivered.map((entry) => entry.state)).toEqual(["refused"]);
    });

    it("asks for the typed phrase, and takes a refusal without it", () => {
        const approvals = store();
        const first = approvals.ask(PLUGIN, request({ phrase: "prod" }));
        for (const typed of [undefined, "", "Prod", "prod "]) {
            expect(() => approvals.answer(first.id, "approved", typed))
                .toThrow("Type prod to approve this.");
        }
        expect(approvals.get(first.id)?.state).toBe("waiting");
        expect(approvals.answer(first.id, "approved", "prod").state).toBe("approved");
        const second = approvals.ask(PLUGIN, request({ phrase: "prod", key: "ticket-8" }));
        expect(approvals.answer(second.id, "refused", undefined).state).toBe("refused");
    });

    it("expires when its time passes, and an answer after that is refused", async () => {
        const approvals = store();
        const { id } = approvals.ask(PLUGIN, request({ expires_in_s: 60 }));
        now = new Date("2026-12-04T12:01:00Z");
        expect(() => approvals.answer(id, "approved", undefined))
            .toThrow(`Approval ${id} was expired at 2026-12-04T12:01:00.000Z.`);
        expect(approvals.get(id)).toMatchObject({ state: "expired", answered_by: "timer" });
        approvals.start();
        await settled();
        approvals.stop();
        expect(delivered.map((entry) => entry.state)).toEqual(["expired"]);
    });

    it("is there after a restart, and an answer that was not handed over is handed over "
        + "again", async () => {
        const first = store();
        const waiting = first.ask(PLUGIN, request());
        const answered = first.ask(PLUGIN, request({ key: "ticket-8" }));
        // The plugin is off: the answer waits for it.
        taken = false;
        first.answer(answered.id, "approved", undefined);
        await settled();
        expect(delivered).toHaveLength(1);
        const second = store();
        expect(second.list().map((entry) => [entry.id, entry.state]))
            .toEqual([[waiting.id, "waiting"], [answered.id, "approved"]]);
        taken = true;
        second.start();
        await settled();
        second.stop();
        expect(delivered.map((entry) => entry.id)).toEqual([answered.id, answered.id]);
        // Handed over: a third start hands nothing over.
        const third = store();
        third.start();
        await settled();
        third.stop();
        expect(delivered).toHaveLength(2);
        expect(third.answer(waiting.id, "refused", undefined).state).toBe("refused");
    });

    it("refuses a request past a bound, and a ninth that waits for one project", () => {
        const approvals = store();
        expect(() => approvals.ask(PLUGIN, request({ title: "" })))
            .toThrow("the approval was not asked: its title is not one line of 1 to 200");
        expect(() => approvals.ask(PLUGIN, request({ expires_in_s: 0 })))
            .toThrow("it must expire in 1 to 604800 seconds");
        expect(() => approvals.ask(PLUGIN, request({ items: [{ kind: "note", text: "a\nb" }] })))
            .toThrow("an item that is not one line");
        for (let index = 0; index < 8; index += 1) {
            approvals.ask(PLUGIN, request({ key: `ticket-${index}` }));
        }
        expect(() => approvals.ask(PLUGIN, request()))
            .toThrow("8 approvals of Tracker wait for acme already; answer one first");
        // SAFETY: the store wrote the file as JSON.
        const file = JSON.parse(readFileSync(join(root, "approvals.json"), "utf8")) as {
            version: number; approvals: unknown[];
        };
        expect([file.version, file.approvals.length]).toEqual([1, 8]);
    });
});

describe("an approval the plugin withdraws", () => {
    it("is withdrawn with who, when and why, says so to an answer, and is handed to nobody",
        async () => {
            const approvals = store();
            const asked = approvals.ask(PLUGIN, request({ session: "s1-x" }));
            events = [];
            now = new Date("2026-12-04T12:01:00Z");
            const withdrawn = approvals.withdraw("tracker", asked.id, "replaced by ticket 8");
            expect(withdrawn).toMatchObject({
                state: "withdrawn", answered: "2026-12-04T12:01:00.000Z", answered_by: "plugin",
                reason: "replaced by ticket 8",
            });
            // The event takes the card away at once, and the session's view is read again.
            expect(events.map((event) => [event.type, event.session])).toEqual([
                ["approval.changed", "s1-x"],
            ]);
            expect(refreshed).toContain("s1-x");
            for (const answer of ["approved", "refused"] as const) {
                expect(() => approvals.answer(asked.id, answer, undefined)).toThrow(
                    new ApprovalRefusal(409, `Approval ${asked.id} was withdrawn by Tracker at ` +
                        "2026-12-04T12:01:00.000Z (replaced by ticket 8), so it takes no " +
                        "answer and nothing ran."),
                );
            }
            await Promise.resolve();
            expect(delivered).toEqual([]);
            expect(approvals.get(asked.id)?.state).toBe("withdrawn");
        });

    it("is never approved after a restart, and its line leaves the session's view in time",
        () => {
            const first = store();
            const asked = first.ask(PLUGIN, request({ session: "s1-x" }));
            first.withdraw("tracker", asked.id, "replaced by ticket 8");
            const second = store();
            expect(second.get(asked.id)).toMatchObject({ state: "withdrawn" });
            expect(() => second.answer(asked.id, "approved", undefined)).toThrow(ApprovalRefusal);
            expect(second.shown_of("s1-x").map((entry) => entry.state)).toEqual(["withdrawn"]);
            now = new Date(now.getTime() + 121_000);
            expect(second.shown_of("s1-x")).toEqual([]);
            // The timer leaves it alone: it does not expire, and nothing is handed over.
            second.start();
            second.stop();
            expect(second.get(asked.id)?.state).toBe("withdrawn");
            expect(delivered).toEqual([]);
        });

    it("refuses another plugin's approval, a reason past its bound, and one that has its "
        + "answer", () => {
        const approvals = store();
        const asked = approvals.ask(PLUGIN, request());
        expect(() => approvals.withdraw("other", asked.id, "mine now"))
            .toThrow(`no approval ${asked.id}`);
        expect(() => approvals.withdraw("tracker", asked.id, "x".repeat(121)))
            .toThrow(`the reason to withdraw ${asked.id} is not one line of 1 to 120 characters`);
        expect(() => approvals.withdraw("tracker", asked.id, "")).toThrow("is not one line");
        approvals.answer(asked.id, "approved", undefined);
        expect(() => approvals.withdraw("tracker", asked.id, "too late")).toThrow(
            `Approval ${asked.id} was approved at 2026-12-04T12:00:00.000Z; it cannot be ` +
            "withdrawn.",
        );
        expect(approvals.get(asked.id)?.state).toBe("approved");
    });

    it("loads a file written before there was a withdrawal, as it was", () => {
        const first = store();
        const asked = first.ask(PLUGIN, request());
        first.answer(asked.id, "refused", undefined);
        const file = join(root, "approvals.json");
        expect(readFileSync(file, "utf8")).not.toContain("reason");
        expect(store().get(asked.id)).toMatchObject({ state: "refused", answered_by: "operator" });
    });
});

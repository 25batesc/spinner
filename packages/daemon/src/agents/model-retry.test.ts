// Goal: a turn that ended on a model error is said in the view and started again by the
// daemon on a bounded schedule; pi's own waits show; an error pi does not try again is not
// tried here; his message, his Stop and `stop trying` end the tries; the two hours end
// them with one notification; a restart keeps them; and nothing is ever aborted. The
// operator, 2026-12-07: "i asked for something and it just worked and then went idle".
// Method: the fake pi, whose model calls fail as pi reports it, a clock seam, and
// `tick_retries`.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    MODEL_RETRY_PROMPT,
    MODEL_RETRY_SPAN_MS,
    type AgentActivity,
    type SpinnerEvent,
} from "@spinner/protocol";
import { EventBus } from "../event-bus.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { create_session } from "../store/session-store.js";
import { PiRpcHarness } from "./harness.js";
import { AgentManager } from "./manager.js";
import {
    after_failure,
    empty_calls,
    end_tries,
    read_refusal,
    retry_due,
    tried,
    MODEL_RETRY_WAITS_MINUTES,
    MODEL_TRIES_MAX,
    type ModelCalls,
    type Refusal,
} from "./model-retry.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PI = resolve(here, "..", "..", "test", "fixtures", "fake-pi.ts");
const MINUTE = 60_000;
const START = Date.parse("2026-12-07T10:00:00.000Z");
/** The fake pi tries a failed call three more times: four failures end a turn. */
const GIVES_UP = "outage 4";

let home: SpinnerHome;
let now = 0;
let aborts = "";
let outage = "";

beforeEach(() => {
    chmodSync(FAKE_PI, 0o755);
    home = resolve_home({ SPINNER_HOME: mkdtempSync(join(tmpdir(), "spinner-refused-")) });
    now = START;
    aborts = join(home.root, "aborts");
    outage = join(home.root, "outage");
    process.env["FAKE_PI_ABORTS_FILE"] = aborts;
    process.env["FAKE_PI_OUTAGE_FILE"] = outage;
});

afterEach(() => {
    delete process.env["FAKE_PI_ABORTS_FILE"];
    delete process.env["FAKE_PI_OUTAGE_FILE"];
    delete process.env["FAKE_PI_RETRY_MS"];
    rmSync(home.root, { recursive: true, force: true });
});

interface Rig {
    agents: AgentManager;
    events: SpinnerEvent[];
    notices: string[];
    /** True while the session counts as paused at its spending limit. */
    paused: { on: boolean };
}

function manager(): Rig {
    const bus = new EventBus();
    const events: SpinnerEvent[] = [];
    bus.subscribe((event) => events.push(event));
    const notices: string[] = [];
    const paused = { on: false };
    const agents = new AgentManager(home, new PiRpcHarness({ pi: () => FAKE_PI }), bus, {
        now: () => new Date(now),
        watch_ms: 0,
        log: () => undefined,
    });
    agents.set_blocks_wake(() => paused.on);
    agents.set_notifier((title, message) => notices.push(`${title}: ${message}`));
    return { agents, events, notices, paused };
}

/** fake-pi's stdout is a real child. 5 s covers scheduling on a loaded machine. */
async function until(check: () => boolean): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > 5_000) {
            throw new Error("condition not met");
        }
        await new Promise((resolve_) => setTimeout(resolve_, 10));
    }
}

async function add(agents: AgentManager): Promise<string> {
    const summary = create_session(home, { title: "Refund flow" });
    await agents.add(summary, { name: "lead", brief: "# lead\n" });
    return summary.dir;
}

/** The texts of the user messages pi recorded, oldest first. */
function prompts(events: readonly SpinnerEvent[]): string[] {
    const texts: string[] = [];
    for (const event of events) {
        if (event.type !== "agent.event" || event.event.type !== "message_end") {
            continue;
        }
        const message = event.event.message;
        if (message.role === "user" && Array.isArray(message.content)) {
            texts.push(JSON.stringify(message.content));
        }
    }
    return texts;
}

function answers(events: readonly SpinnerEvent[]): number {
    return events.filter((event) =>
        event.type === "agent.event" &&
        event.event.type === "message_end" &&
        JSON.stringify(event.event.message).includes("echo: ")).length;
}

function lead(agents: AgentManager, dir: string): AgentActivity | undefined {
    return agents.activity(dir)["lead"];
}

/** A session whose lead's turn ended on a rate limit that pi gave up on. */
async function refused(rig: Rig, prompt = GIVES_UP): Promise<string> {
    const dir = await add(rig.agents);
    await rig.agents.get(dir, "lead")?.prompt(prompt);
    await until(() => lead(rig.agents, dir)?.kind === "refused");
    return dir;
}

async function close(agents: AgentManager): Promise<void> {
    await agents.stop_all();
    agents.close_watch();
}

function failed(first_at: number, gave_up = true): ModelCalls {
    return { ...empty_calls(), failed: 4, first_at, error: "429 rate limit", gave_up };
}

describe("the schedule of the daemon's tries", () => {
    it("waits 5, 10, 20, 30 and 30 minutes, and never past two hours", () => {
        let record = after_failure(null, failed(START), START, MINUTE, {});
        const waits: number[] = [];
        let at = START;
        for (let turn = 0; turn < 10 && "next_at" in record; turn += 1) {
            waits.push((Date.parse(record.next_at) - at) / MINUTE);
            at = Date.parse(record.next_at);
            if (retry_due(record, at) !== "try") {
                break;
            }
            // The try fails at once: the earliest the next wait can start.
            record = after_failure(tried(record, at, MINUTE), failed(at), at, MINUTE, {});
        }
        expect(waits).toEqual([...MODEL_RETRY_WAITS_MINUTES, 30, 25]);
        expect(at - START).toBe(MODEL_RETRY_SPAN_MS);
        expect(record.tries).toBe(MODEL_TRIES_MAX);
        expect(retry_due(record, at)).toBe("give_up");
    });

    it("gives a machine that slept through the two hours one last try", () => {
        // One try was made at 5 minutes and failed; then the machine slept for 9 hours.
        const first = after_failure(null, failed(START), START, MINUTE, {});
        const at_five = START + 5 * MINUTE;
        const tried_once = tried(first, at_five, MINUTE);
        const slept = after_failure(tried_once, failed(at_five), at_five, MINUTE, {});
        expect(slept.tries).toBe(1);
        const woke = START + 9 * 60 * MINUTE;
        expect(retry_due(slept, woke)).toBe("try");
        // That try is the last: when it fails too, the next tick ends the tries.
        const last = after_failure(tried(slept, woke, MINUTE), failed(woke), woke, MINUTE, {});
        expect(last.tries).toBe(MODEL_TRIES_MAX);
        expect(retry_due(last, woke)).toBe("give_up");
    });

    it("tries an error pi tried, and not one pi did not", () => {
        const passing = after_failure(null, failed(START), START + 4 * MINUTE, MINUTE, {});
        expect(passing).toMatchObject({
            first_at: new Date(START).toISOString(),
            next_at: new Date(START + 9 * MINUTE).toISOString(),
            tries: 0,
        });
        const final = after_failure(null, failed(START, false), START, MINUTE, {});
        expect(final).toMatchObject({ why: "not_retried" });
        expect(retry_due(final, START + MODEL_RETRY_SPAN_MS)).toBe("wait");
    });

    it("keeps a row he stopped or that passed two hours as it is", () => {
        const first = after_failure(null, failed(START), START, MINUTE, {});
        for (const why of ["stopped", "gave_up"] as const) {
            const held: Refusal = end_tries(first, why);
            const again = after_failure(held, failed(START + MINUTE), START + MINUTE, MINUTE, {});
            expect(again).toMatchObject({ why, first_at: first.first_at });
        }
        // A new failure after a pause or an error that was final is a new row.
        const paused = end_tries(first, "paused");
        const later = START + 30 * MINUTE;
        expect(after_failure(paused, failed(later), later, MINUTE, {})).toMatchObject({
            first_at: new Date(later).toISOString(),
            next_at: new Date(later + 5 * MINUTE).toISOString(),
        });
    });

    it("cuts and redacts the error it keeps", () => {
        const calls = { ...failed(START), error: `401 key sk-secret-1 ${"x".repeat(400)}` };
        const record = after_failure(null, calls, START, MINUTE, { ACME_API_KEY: "sk-secret-1" });
        expect(record.error).not.toContain("sk-secret-1");
        expect(record.error.length).toBe(300);
    });
});

describe("a turn that ends on a model error", () => {
    it("shows pi's wait between tries, and a try that answers leaves nothing", async () => {
        process.env["FAKE_PI_RETRY_MS"] = "250";
        const rig = manager();
        const dir = await add(rig.agents);
        await rig.agents.get(dir, "lead")?.prompt("outage 2");
        await until(() => lead(rig.agents, dir)?.model_error !== undefined);
        const waiting = lead(rig.agents, dir);
        expect(waiting?.kind).toBe("model");
        expect(waiting?.model_error).toMatchObject({
            state: "retrying", attempt: 1, attempts: 3,
            at: new Date(START + 250).toISOString(),
        });
        expect(waiting?.model_error?.error).toContain("rate_limit_error");
        await until(() => !rig.agents.is_busy(dir, "lead"));
        expect(answers(rig.events)).toBe(1);
        expect(lead(rig.agents, dir)).toBeUndefined();
        expect(read_refusal(join(home.sessions, dir), "lead")).toBeNull();
        expect(existsSync(aborts)).toBe(false);
        await close(rig.agents);
    });

    it("says so and is started again after the wait, with the note alone", async () => {
        const rig = manager();
        // Four calls fail and pi gives up; the two left over fail in the daemon's try.
        const dir = await refused(rig, "outage 6");
        const said = lead(rig.agents, dir);
        expect(said).toMatchObject({
            kind: "refused",
            since: new Date(START).toISOString(),
            model_error: { state: "scheduled", at: new Date(START + 5 * MINUTE).toISOString() },
        });
        expect(read_refusal(join(home.sessions, dir), "lead")).toMatchObject({ tries: 0 });
        // A notice that waits for his next prompt must not ride on the daemon's try.
        rig.agents.queue_for_next_prompt(dir, "lead", "MISSION.md changed by bot");
        now += 5 * MINUTE - 1;
        await rig.agents.tick_retries();
        expect(prompts(rig.events)).toHaveLength(1);
        now += 1;
        await rig.agents.tick_retries();
        await until(() => answers(rig.events) === 1);
        await until(() => !rig.agents.is_busy(dir, "lead"));
        const sent = prompts(rig.events);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toBe(JSON.stringify([{ type: "text", text: MODEL_RETRY_PROMPT }]));
        expect(rig.agents.pending_for(dir, "lead")).toEqual(["MISSION.md changed by bot"]);
        expect(lead(rig.agents, dir)).toBeUndefined();
        expect(read_refusal(join(home.sessions, dir), "lead")).toBeNull();
        expect(rig.notices).toEqual([]);
        expect(existsSync(aborts)).toBe(false);
        await close(rig.agents);
    });

    it("is not started again after an error pi did not try again", async () => {
        const rig = manager();
        const dir = await refused(rig, "bad-request");
        expect(lead(rig.agents, dir)?.model_error).toMatchObject({
            state: "ended", why: "not_retried",
        });
        now += MODEL_RETRY_SPAN_MS + MINUTE;
        await rig.agents.tick_retries();
        expect(prompts(rig.events)).toHaveLength(1);
        expect(rig.notices).toEqual([]);
        // `try again` is the only way, and it starts a turn that answers.
        expect(await rig.agents.retry_now(dir, "lead")).toBe("started");
        await until(() => answers(rig.events) === 1);
        expect(lead(rig.agents, dir)).toBeUndefined();
        await close(rig.agents);
    });

    it("is not started again after his message, his Stop or stop trying", async () => {
        const rig = manager();
        const spoke = await refused(rig);
        rig.agents.operator_spoke(spoke, "lead");
        expect(lead(rig.agents, spoke)).toBeUndefined();
        expect(read_refusal(join(home.sessions, spoke), "lead")).toBeNull();
        const held = await refused(rig);
        rig.agents.operator_hold(held, "lead");
        const told = await refused(rig);
        rig.agents.stop_retry(told, "lead");
        for (const dir of [held, told]) {
            expect(lead(rig.agents, dir)?.model_error).toMatchObject({
                state: "ended", why: "stopped",
            });
        }
        now += MODEL_RETRY_SPAN_MS;
        await rig.agents.tick_retries();
        expect(prompts(rig.events)).toHaveLength(3);
        expect(rig.notices).toEqual([]);
        await close(rig.agents);
    });

    it("is not started again after his Stop while pi waits between tries", async () => {
        process.env["FAKE_PI_RETRY_MS"] = "60000";
        const rig = manager();
        const dir = await add(rig.agents);
        await rig.agents.get(dir, "lead")?.prompt(GIVES_UP);
        await until(() => lead(rig.agents, dir)?.model_error?.state === "retrying");
        // The abort route: the hold, then pi's abort.
        rig.agents.operator_hold(dir, "lead");
        await rig.agents.get(dir, "lead")?.abort();
        await until(() => lead(rig.agents, dir)?.kind === "refused");
        expect(lead(rig.agents, dir)?.model_error).toMatchObject({
            state: "ended", why: "stopped",
        });
        now += MODEL_RETRY_SPAN_MS;
        await rig.agents.tick_retries();
        expect(prompts(rig.events)).toHaveLength(1);
        await close(rig.agents);
    });

    it("stops at a spending pause and while a turn runs starts nothing", async () => {
        const rig = manager();
        const dir = await refused(rig);
        rig.paused.on = true;
        await rig.agents.tick_retries();
        expect(lead(rig.agents, dir)?.model_error).toMatchObject({ state: "ended", why: "paused" });
        await expect(rig.agents.retry_now(dir, "lead")).rejects.toThrow("spending limit");
        rig.paused.on = false;
        const busy = await refused(rig);
        await rig.agents.get(busy, "lead")?.notify("hold");
        await until(() => rig.agents.is_busy(busy, "lead"));
        now += MODEL_RETRY_SPAN_MS;
        await rig.agents.tick_retries();
        await expect(rig.agents.retry_now(busy, "lead")).rejects.toThrow("in a turn");
        expect(prompts(rig.events).filter((text) => text.includes(MODEL_RETRY_PROMPT))).toEqual([]);
        expect(rig.notices).toEqual([]);
        await close(rig.agents);
    });

    it("gives up after two hours with one notification, and stays so", async () => {
        const rig = manager();
        writeFileSync(outage, "503 {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\"}}");
        const dir = await refused(rig, "what is the refund rule?");
        const tried_so_far = (): number =>
            read_refusal(join(home.sessions, dir), "lead")?.tries ?? 0;
        for (let minute = 0; minute <= 121; minute += 1) {
            now = START + minute * MINUTE;
            const before = tried_so_far();
            await rig.agents.tick_retries();
            if (tried_so_far() > before) {
                await until(() => prompts(rig.events).length === before + 2);
                await until(() => lead(rig.agents, dir)?.kind === "refused");
            }
        }
        const tries = tried_so_far();
        expect(tries).toBe(MODEL_TRIES_MAX);
        expect(lead(rig.agents, dir)?.model_error).toMatchObject({
            state: "ended", why: "gave_up",
        });
        expect(rig.notices).toEqual(["Refund flow: the model has refused for 2 h"]);
        // His own try fails too: no schedule starts and he is not told a second time.
        await rig.agents.retry_now(dir, "lead");
        await until(() => prompts(rig.events).length === tries + 2);
        await until(() => !rig.agents.is_busy(dir, "lead"));
        now += MODEL_RETRY_SPAN_MS;
        await rig.agents.tick_retries();
        expect(lead(rig.agents, dir)?.model_error).toMatchObject({
            state: "ended", why: "gave_up",
        });
        expect(rig.notices).toHaveLength(1);
        expect(prompts(rig.events)).toHaveLength(tries + 2);
        expect(existsSync(aborts)).toBe(false);
        await close(rig.agents);
    });

    it("keeps the schedule over a restart of the daemon", async () => {
        const first = manager();
        const dir = await refused(first);
        const at = new Date(START + 5 * MINUTE).toISOString();
        await close(first.agents);
        const file = join(home.sessions, dir, "agents", "lead", "model-retry.json");
        expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ next_at: at, tries: 0 });
        const second = manager();
        expect(await second.agents.adopt_all()).toEqual([`${dir}/lead`]);
        expect(lead(second.agents, dir)).toMatchObject({
            kind: "refused",
            since: new Date(START).toISOString(),
            model_error: { state: "scheduled", at },
        });
        now += 5 * MINUTE;
        await second.agents.tick_retries();
        await until(() => answers(second.events) === 1);
        expect(prompts(second.events)).toEqual([
            JSON.stringify([{ type: "text", text: MODEL_RETRY_PROMPT }]),
        ]);
        expect(existsSync(file)).toBe(false);
        await close(second.agents);
    });
});

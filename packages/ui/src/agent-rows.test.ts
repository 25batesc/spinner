import type { AgentSpec, GoldfishView, RosterRow, SessionView } from "@spinner/protocol";
import { GOLDFISH_RUNS_MAX } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { initialWorkSessions, SEEDED_DIR, subagentsDemoView } from "../fixture/data.ts";
import {
    agentRows,
    avatarOf,
    headState,
    hostedState,
    latestSaid,
    nextSwitchIndex,
    rowCount,
    rowOf,
    shortModel,
    SUBAGENT_FINISHED_SHOWN,
    switchItems,
    type RowGroup,
} from "./agent-rows.ts";
import { emptyTranscript, type Transcript } from "./transcript.ts";

const MODEL = "anthropic/claude-opus-5-5";

function spec(partial: Partial<AgentSpec> = {}): AgentSpec {
    return { harness: "tty", model: MODEL, process: "idle", ...partial };
}

function seeded(): SessionView {
    const view = initialWorkSessions().find((item) => item.summary.dir === SEEDED_DIR);
    if (view === undefined) {
        throw new Error("no seeded session in the fixture");
    }
    return view;
}

function withAgents(
    view: SessionView,
    agents: Record<string, AgentSpec>,
    running: string[],
): SessionView {
    const session = { ...view.summary.session, agents };
    return { ...view, summary: { ...view.summary, session }, agents_running: running };
}

function withoutFish(view: SessionView): SessionView {
    return { ...view, subagents: [] };
}

/** `name state`, the rows then `| finished` rows, per group. */
function shape(groups: RowGroup[]): Record<string, string[]> {
    return Object.fromEntries(groups.map((group) => [group.id, [
        ...group.rows.map((row) => `${row.name} ${row.state}`),
        ...group.finished.map((row) => `| ${row.name} ${row.state}`),
    ]]));
}

describe("shortModel", () => {
    it("keeps the last path part without the claude- prefix", () => {
        expect(shortModel("anthropic/claude-opus-5-5")).toBe("opus-5-5");
        expect(shortModel("openrouter/openai/gpt-6-luna")).toBe("gpt-6-luna");
        expect(shortModel("default")).toBe("default");
    });
});

describe("hostedState", () => {
    it("reads working and idle while hosted, and the exit record once not", () => {
        expect(hostedState(spec({ process: "running" }), true)).toBe("working");
        expect(hostedState(spec(), true)).toBe("idle");
        expect(hostedState(spec({ process: "exited" }), false)).toBe("stopped");
        const at = "2026-11-04T10:00:00Z";
        const ended = (code: number | null, by?: "operator") =>
            spec({ process: "exited", ended: by === undefined ? { code, at } : { code, by, at } });
        expect(hostedState(ended(1, "operator"), false)).toBe("stopped");
        expect(hostedState(ended(0), false)).toBe("done");
        expect(hostedState(ended(1), false)).toBe("failed");
        expect(hostedState(ended(null), false)).toBe("failed");
    });
});

describe("agentRows", () => {
    it("groups the seeded session's agents and puts subagents newest-first", () => {
        expect(shape(agentRows(seeded(), {}, []))).toEqual({
            session: [
                "lead working", "engine working", "ui idle",
                "| docs stopped", "| api done", "| ops failed",
            ],
            // Running above queued, then finished newest-first.
            goldfish: [
                "design working", "critic working", "readiness queued",
                "| security failed", "| comprehension stopped", "| zoom_out done",
            ],
        });
    });

    it("finds the agent in focus among every row, and counts the agents", () => {
        const groups = agentRows(seeded(), {}, []);
        expect(rowOf(groups, "agent:lead")?.name).toBe("lead");
        // A finished agent can be in focus too: its row is behind the fold.
        expect(rowOf(groups, "agent:docs")?.state).toBe("stopped");
        expect(rowOf(groups, "agent:nobody")).toBeNull();
        expect(rowOf(groups, null)).toBeNull();
        expect(rowCount(groups)).toBe(12);
    });

    it("puts the lead first, then the agents at work, then the idle ones in record order", () => {
        const names = (view: SessionView) =>
            agentRows(view, {}, [])[0]?.rows.map((row) => row.name);
        const hosted = ["ui", "lead", "ops", "engine"];
        const quiet = withAgents(seeded(), {
            ui: spec(), lead: spec(), ops: spec(), engine: spec(),
        }, hosted);
        // Nobody works: the lead, then the record's order.
        expect(names(quiet)).toEqual(["lead", "ui", "ops", "engine"]);
        const busy = withAgents(seeded(), {
            ui: spec(), lead: spec(), ops: spec({ process: "running" }),
            engine: spec({ process: "running" }),
        }, hosted);
        // The two at work come up, in the record's order; an idle lead still leads.
        expect(names(busy)).toEqual(["lead", "ops", "engine", "ui"]);
    });

    it("puts the subagents at work before the queued ones", () => {
        const fish = agentRows(seeded(), {}, []).find((group) => group.id === "goldfish");
        expect(fish?.rows.map((row) => `${row.name} ${row.state}`)).toEqual([
            "design working", "critic working", "readiness queued",
        ]);
    });

    it("gives each agent an avatar of its initials", () => {
        expect(avatarOf("lead", "lead")).toEqual({ initials: "S" });
        expect(avatarOf("bot2", "worker").initials).toBe("b2");
        expect(avatarOf("bot", "worker").initials).toBe("b");
        expect(avatarOf("zoom_out", "goldfish").initials).toBe("ZO");
        expect(avatarOf("backend-api", "worker").initials).toBe("BA");
    });

    it("says what the agent does: the running tool, else the Roster, else —", () => {
        const view = seeded();
        const transcript: Transcript = {
            ...emptyTranscript,
            running: true,
            entries: [
                { kind: "tool", id: "t1", name: "read", args: { path: "a.ts" }, state: "ok" },
                { kind: "tool", id: "t2", name: "bash", args: { command: "pnpm test" },
                    state: "running" },
            ],
        };
        const roster: RosterRow[] = [
            { agent: "lead", owns: "", doing: "coordinating", blocked: "no", updated: "" },
            { agent: "engine", owns: "", doing: "#5 filters.ts", blocked: "no", updated: "" },
        ];
        const rows = agentRows(view, { engine: transcript }, roster)[0]?.rows ?? [];
        const doing = Object.fromEntries(rows.map((row) => [row.name, row.doing]));
        expect(doing).toEqual({ lead: "coordinating", engine: "bash pnpm test", ui: "—" });
        // After a reload the transcript is empty: the Roster line stands in.
        const reloaded = agentRows(view, {}, roster)[0]?.rows ?? [];
        expect(reloaded.find((row) => row.name === "engine")?.doing).toBe("#5 filters.ts");
    });

    it("says a tool call's own time, not the time since the daemon started again", () => {
        const now = Date.now();
        const asked = now - (21 * 60 + 14) * 60_000 - 30_000;
        const view: SessionView = {
            ...seeded(),
            activity: {
                engine: {
                    kind: "tool", since: new Date(now - 11 * 60_000).toISOString(),
                    tool: "bash", summary: "node look.mjs",
                },
            },
        };
        const call: Transcript = {
            ...emptyTranscript,
            entries: [{
                kind: "tool", id: "t1", name: "bash", args: { command: "node look.mjs" },
                state: "running", ts: asked,
            }],
        };
        const row = (transcripts: Record<string, Transcript>) =>
            agentRows(view, transcripts, [])[0]?.rows.find((one) => one.name === "engine")?.doing;
        expect(row({ engine: call })).toBe("bash node look.mjs · 21 h 14 min");
        // A chat nobody opened has no transcript: the row has the daemon's figure alone.
        expect(row({})).toBe("bash node look.mjs · 11 min");
    });

    it("says the call's start as the daemon says it, also for a chat nobody opened", () => {
        const now = Date.now();
        const ago = (ms: number) => new Date(now - ms).toISOString();
        const call = {
            kind: "tool", since: ago(11 * 60_000), tool: "bash", summary: "node look.mjs",
            step_since: ago((21 * 60 + 14) * 60_000 + 30_000),
        } as const;
        const doing = (view: SessionView) =>
            agentRows(view, {}, [])[0]?.rows.find((one) => one.name === "engine")?.doing;
        expect(doing({ ...seeded(), activity: { engine: call } }))
            .toBe("bash node look.mjs · 21 h 14 min");
        const idle = { ...call, step: { kind: "idle", since: ago(16 * 60_000 + 30_000) } } as const;
        expect(doing({ ...seeded(), activity: { engine: idle } }))
            .toBe("step idle 16 min: bash node look.mjs");
    });

    it("says an agent compacts only while its transcript does and the daemon hosts it", () => {
        const compacting = (transcripts: Record<string, Transcript>) => Object.fromEntries(
            agentRows(seeded(), transcripts, [])
                .flatMap((group) => [...group.rows, ...group.finished])
                .map((row) => [row.name, row.compacting]),
        );
        expect(Object.values(compacting({})).some((value) => value)).toBe(false);
        const pressed = { ...emptyTranscript, compacting: true };
        // `engine` is hosted; `docs` is stopped, so a stale flag shows no press.
        expect(compacting({ engine: pressed, docs: pressed }))
            .toMatchObject({ engine: true, docs: false, lead: false });
    });

    it("offers the actions that apply to each state", () => {
        const groups = agentRows(seeded(), {}, []);
        const all = groups.flatMap((group) => [...group.rows, ...group.finished]);
        const actions = Object.fromEntries(all.map((row) => [row.name, row.actions]));
        expect(actions).toMatchObject({
            // lead under 40 %: no compact; engine at 52 % and ui at 81 %: compact.
            lead: [],
            engine: ["compact"],
            ui: ["compact"],
            docs: ["resume"],
            api: ["resume"],
            ops: ["resume"],
            zoom_out: [],
        });
    });

    it("shows the model, the context figure and the cost", () => {
        const lead = agentRows(seeded(), {}, [])[0]?.rows[0];
        expect(lead?.context).toEqual({
            label: "30 %", tone: "plain", title: "30 % of 1M context (300k tokens)",
        });
        expect(lead?.usd).toBeGreaterThan(0);
        const fish = agentRows(seeded(), {}, [])[1]?.rows.find((row) => row.name === "critic");
        expect(fish).toMatchObject({
            key: "fish:e5f6a7b8/0", roleLabel: "subagent", model: "opus-5-5",
            context: null, tokens: 24_600, usd: 0.45,
        });
        expect(fish?.doing).toContain("running");
        expect(fish?.headDetail).toContain("read-only");
    });

    it("leaves out an empty group", () => {
        expect(agentRows(withoutFish(withAgents(seeded(), {}, [])), {}, [])).toEqual([]);
    });

    it("keeps a second line only when the loaded transcript says more than `doing`", () => {
        const transcript: Transcript = {
            ...emptyTranscript,
            entries: [
                { kind: "assistant", text: "The filters need a cap.", thinking: "", done: true },
                { kind: "tool", id: "t2", name: "bash", args: { command: "pnpm test" },
                    state: "running" },
            ],
        };
        const engine = agentRows(seeded(), { engine: transcript }, [])[0]?.rows
            .find((row) => row.name === "engine");
        expect(engine?.doing).toBe("bash pnpm test");
        expect(engine?.said).toBe("The filters need a cap.");
        const unloaded = agentRows(seeded(), {}, [])[0]?.rows
            .find((row) => row.name === "engine");
        expect(unloaded?.said).toBeNull();
        expect(latestSaid([], "bash pnpm test")).toBeNull();
    });
});

describe("the agent menu and the strip", () => {
    const groups = () => agentRows(seeded(), {}, []);

    it("lists session agents behind finished fold and shows up to 6 subagents directly", () => {
        const closed = switchItems(groups(), new Set()).map((item) => item.id);
        expect(closed).toEqual([
            "agent:lead", "agent:engine", "agent:ui", "fold:session", "add",
            "fish:e5f6a7b8/1", "fish:e5f6a7b8/0", "fish:e5f6a7b8/3",
            "fish:e5f6a7b8/2", "fish:a1b2c3d4/1", "fish:a1b2c3d4/0",
        ]);
        const open = switchItems(groups(), new Set(["session"])).map((item) => item.id);
        expect(open.indexOf("agent:docs")).toBe(open.indexOf("fold:session") + 1);
        expect(open.indexOf("add")).toBe(open.indexOf("agent:ops") + 1);
    });

    it("folds finished subagents past 6 under an `n earlier` line and opens the rest", () => {
        const now = new Date(2026, 11, 7, 15, 0, 0);
        const demo = subagentsDemoView(now.getTime());
        const demoGroups = agentRows(demo, {}, [], now);
        const closed = switchItems(demoGroups, new Set());
        const fold = closed.find((item) => item.kind === "fold" && item.group === "goldfish");
        expect(fold).toMatchObject({
            kind: "fold", id: "fold:goldfish", count: 4, open: false, label: "4 earlier",
        });
        // 1 running + 6 newest finished show directly before `4 earlier`.
        const visibleFish = closed.filter(
            (item) => item.kind === "row" && item.row.role === "goldfish",
        );
        expect(visibleFish).toHaveLength(1 + SUBAGENT_FINISHED_SHOWN);
        expect(visibleFish[0]?.id).toBe("fish:sub-live/0");
        expect(visibleFish[1]?.id).toBe("fish:sub-t2/0");
        expect(visibleFish[2]?.id).toBe("fish:sub-t1/0");

        const opened = switchItems(demoGroups, new Set(["goldfish"]));
        const allFish = opened.filter(
            (item) => item.kind === "row" && item.row.role === "goldfish",
        );
        expect(allFish).toHaveLength(11);
        expect(allFish.at(-1)?.id).toBe("fish:sub-o1/0");
    });

    it("shows no fold at exactly 6 finished subagents and marks the 200-run bound", () => {
        const makeFish = (index: number): GoldfishView => ({
            run: `r-${String(index).padStart(3, "0")}`, step: 0, agent: "builder", persona: null,
            state: "done", model: "google/gemini-4-neon", tokens: 1000, usd: 0.05,
            started: new Date(Date.UTC(2026, 11, 7, 10, index)).toISOString(),
            ended: new Date(Date.UTC(2026, 11, 7, 10, index + 1)).toISOString(),
            last_activity: null, transcript: false,
        });
        const six = {
            ...withoutFish(seeded()),
            subagents: Array.from({ length: 6 }, (_, i) => makeFish(i)),
        };
        const sixItems = switchItems(agentRows(six, {}, []), new Set());
        expect(sixItems.some((item) => item.kind === "fold" && item.group === "goldfish"))
            .toBe(false);

        const capped = {
            ...withoutFish(seeded()),
            subagents: Array.from({ length: GOLDFISH_RUNS_MAX }, (_, i) => makeFish(i)),
        };
        const cappedGroup = agentRows(capped, {}, []).find((g) => g.id === "goldfish");
        expect(cappedGroup?.runsCapped).toBe(true);
    });

    it("moves the arrow to the next line and stays at the ends", () => {
        expect(nextSwitchIndex(4, 1, "ArrowDown")).toBe(2);
        expect(nextSwitchIndex(4, 0, "ArrowUp")).toBe(0);
        expect(nextSwitchIndex(4, 3, "ArrowDown")).toBe(3);
        expect(nextSwitchIndex(4, -1, "ArrowUp")).toBe(3);
        expect(nextSwitchIndex(0, 0, "ArrowDown")).toBe(-1);
    });
});

describe("headState", () => {
    it("reads working while lead works, waiting with running subagents, idle otherwise", () => {
        const withRunningSub = subagentsDemoView(Date.UTC(2026, 11, 7, 15, 0, 0));
        // Lead idle + subagent running -> waiting.
        expect(headState({ role: "lead", state: "idle" }, withRunningSub)).toEqual({
            state: "waiting", label: "waiting", title: "Waiting for running subagents",
        });
        // Lead working + subagent running -> working.
        expect(headState({ role: "lead", state: "working" }, withRunningSub)).toEqual({
            state: "working", label: "working",
        });
        // All idle -> idle.
        const allIdle = { ...withRunningSub, subagents: [] };
        expect(headState({ role: "lead", state: "idle" }, allIdle)).toEqual({
            state: "idle", label: "idle",
        });
        // Stopped lead stays stopped even if a subagent is still running.
        expect(headState({ role: "lead", state: "stopped" }, withRunningSub)).toEqual({
            state: "stopped", label: "stopped",
        });
        // Subagent running reads running in its own head.
        expect(headState({ role: "goldfish", state: "working" }, withRunningSub)).toEqual({
            state: "working", label: "running",
        });
    });
});

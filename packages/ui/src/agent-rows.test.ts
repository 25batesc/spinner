import type { AgentSpec, RosterRow, SessionView } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import { initialWorkSessions, SEEDED_DIR } from "../fixture/data.ts";
import {
    agentRows,
    avatarOf,
    hostedState,
    LEAD_HUE,
    rowCount,
    rowOf,
    shortModel,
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
    it("groups the seeded session's agents and folds the finished ones", () => {
        expect(shape(agentRows(seeded(), {}, []))).toEqual({
            session: [
                "lead working", "engine working", "ui idle",
                "| docs stopped", "| api done", "| ops failed",
            ],
            // The oldest run first, so a new run lands at the end.
            goldfish: [
                "critic working", "design working", "readiness queued",
                "| zoom_out done", "| comprehension stopped", "| security failed",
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
            "critic working", "design working", "readiness queued",
        ]);
    });

    it("gives each agent an avatar: its initials and a colour of its own", () => {
        expect(avatarOf("lead", "lead")).toEqual({ initials: "R", hue: LEAD_HUE });
        expect(avatarOf("bot2", "worker").initials).toBe("b2");
        expect(avatarOf("bot", "worker").initials).toBe("b");
        expect(avatarOf("zoom_out", "goldfish").initials).toBe("ZO");
        expect(avatarOf("backend-api", "worker").initials).toBe("BA");
        // The same name is the same colour; another name is very likely another.
        expect(avatarOf("bot2", "worker").hue).toBe(avatarOf("bot2", "worker").hue);
        expect(avatarOf("bot2", "worker").hue).not.toBe(avatarOf("bot3", "worker").hue);
        const hue = avatarOf("engine", "worker").hue;
        expect(hue >= 0 && hue < 360).toBe(true);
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

    it("offers the actions that apply to each state", () => {
        const groups = agentRows(seeded(), {}, []);
        const all = groups.flatMap((group) => [...group.rows, ...group.finished]);
        const actions = Object.fromEntries(all.map((row) => [row.name, row.actions]));
        expect(actions).toMatchObject({
            // lead under 40 %: no compact; engine at 52 % and ui at 81 %: compact.
            lead: ["interrupt", "stop"],
            engine: ["interrupt", "compact", "stop"],
            ui: ["compact", "stop"],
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
            context: null, usd: 0.45, doing: "—",
        });
    });

    it("leaves out an empty group", () => {
        expect(agentRows(withoutFish(withAgents(seeded(), {}, [])), {}, [])).toEqual([]);
    });
});

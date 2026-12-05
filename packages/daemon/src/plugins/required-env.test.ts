// Goal: a plugin that marks its `agent_env` hook as required stops the start of an agent
// when the hook throws or the base refuses its answer, and a hook that is not marked keeps
// the old behaviour: the agent starts with the daemon's environment. Method: the plugin
// test kit's bed with one plugin whose hook fails on demand, and the fake pi, which reports
// each start. The four starts are the lead of a new session, a worker, a resume and the
// restore after a daemon restart.
import { afterEach, describe, expect, it } from "vitest";
import type {
    DaemonPlugin, ErrorResponse, IntegrationsResponse, JobResponse, PluginAgentEnv,
} from "@spinner/protocol";
import { plugin_bed, type PluginBed } from "../plugin-testing.js";

let bed: PluginBed;

afterEach(async () => {
    await bed.close();
});

type Failure = "none" | "throws" | "refused";

/** A plugin whose `agent_env` answers one variable, throws, or answers a base's name. */
function gatekeeper(required: boolean): { plugin: DaemonPlugin; fail(how: Failure): void } {
    let failure: Failure = "none";
    const answer = (): PluginAgentEnv => {
        if (failure === "throws") {
            throw new Error("its store is unreadable");
        }
        return failure === "refused"
            ? { set: { SPINNER_AGENT: "x" }, unset: [] }
            : { set: { GATE_OPEN: "yes" }, unset: [] };
    };
    const plugin: DaemonPlugin = {
        id: "gatekeeper",
        label: "Gatekeeper",
        env: [],
        start: () => ({ agent_env: answer, ...(required ? { agent_env_required: true } : {}) }),
    };
    return { plugin, fail: (how) => { failure = how; } };
}

function bed_with(plugin: DaemonPlugin): PluginBed {
    bed = plugin_bed({ plugins: [{ plugin, default_enabled: true }], report_env: ["GATE_"] });
    return bed;
}

async function row_problem(base: string): Promise<string | undefined> {
    // SAFETY: `GET /integrations` answers an `IntegrationsResponse`.
    const body = (await (await fetch(`${base}/integrations`)).json()) as IntegrationsResponse;
    return body.integrations[0]?.agents?.problem;
}

async function add_agent(base: string, dir: string, name: string): Promise<[number, string]> {
    const response = await fetch(`${base}/sessions/${dir}/agents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
    });
    // SAFETY: a refused start answers an `ErrorResponse`.
    const body = (await response.json()) as Partial<ErrorResponse>;
    return [response.status, body.error ?? ""];
}

function sentence(agent: string, why: string): string {
    return `The Gatekeeper plugin could not set the variables of ${agent} (${why}), so the ` +
        "agent was not started.";
}

describe("a required agent-environment hook", () => {
    it("fails the start of the lead of a new session, in the job's error and on the row",
        async () => {
            const gate = gatekeeper(true);
            const base = await bed_with(gate.plugin).serve();
            gate.fail("throws");
            const started = await fetch(`${base}/sessions`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ title: "Blocked", text: "go" }),
            });
            // SAFETY: `POST /sessions` answers the job that makes the session.
            const { job } = (await started.json()) as JobResponse;
            await expect.poll(async () => {
                const response = await fetch(`${base}/jobs/${job.id}`);
                // SAFETY: `GET /jobs/:id` answers the job.
                return ((await response.json()) as JobResponse).job.error;
            }).toContain(sentence("lead", "its store is unreadable"));
            expect(bed.agent_starts()).toEqual([]);
            expect(await row_problem(base)).toContain(
                "its store is unreadable; the agent was not started",
            );
        });

    it("fails the start of a worker and of a resume, and names a refused answer", async () => {
        const gate = gatekeeper(true);
        const base = await bed_with(gate.plugin).serve();
        const dir = await bed.start_lead("Open");
        expect(bed.agent_starts().map((start) => start.env)).toEqual([{ GATE_OPEN: "yes" }]);
        gate.fail("refused");
        expect(await add_agent(base, dir, "builder")).toEqual([
            500, sentence("builder", "SPINNER_AGENT is the base's (SPINNER_*)"),
        ]);
        await fetch(`${base}/sessions/${dir}/agents/lead/stop`, { method: "POST" });
        gate.fail("throws");
        expect(await add_agent(base, dir, "lead"))
            .toEqual([500, sentence("lead", "its store is unreadable")]);
        expect(bed.agent_starts()).toHaveLength(1);
        // The hook answers again: the same resume starts the agent.
        gate.fail("none");
        expect((await add_agent(base, dir, "lead"))[0]).toBe(201);
        expect(bed.agent_starts()).toHaveLength(2);
        expect(await row_problem(base)).toBeUndefined();
    });

    it("does not restore an agent after a daemon restart while the hook fails", async () => {
        const gate = gatekeeper(true);
        await bed_with(gate.plugin).serve();
        const dir = await bed.start_lead("Restored");
        gate.fail("throws");
        await bed.restart();
        const base = await bed.serve();
        expect(bed.agent_starts()).toHaveLength(1);
        expect(bed.logged).toContain(
            `adopt ${dir}/lead: resume failed: ${sentence("lead", "its store is unreadable")}`,
        );
        expect(await row_problem(base)).toContain("the agent was not started");
    });
});

describe("an agent-environment hook that is not marked", () => {
    it.each(["throws", "refused"] as const)(
        "starts the agent with the daemon's environment when it %s",
        async (how) => {
            const gate = gatekeeper(false);
            const base = await bed_with(gate.plugin).serve();
            gate.fail(how);
            await bed.start_lead("Lenient");
            expect(bed.agent_starts().map((start) => start.env)).toEqual([{}]);
            expect(await row_problem(base)).toContain("the agent started without them");
        },
    );
});

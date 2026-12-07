// Goal: the rename dialog asks the daemon again exactly when something a blocker reads
// changed, and `Rename` is off until the daemon said nothing blocks and the field holds
// another name. Method: the pure helpers of `project-rename.ts` on built views.
import { describe, expect, it } from "vitest";

import type { Job, SessionView } from "@spinner/protocol";

import { session, stackView, view } from "../fixture/data.ts";
import { renameOff, renameWatch } from "./project-rename.ts";
import { initialState, reduce, type UiState } from "./state.ts";

function made(dir: string, project: string, change: Partial<SessionView> = {}): SessionView {
    const base = session({ id: dir, slug: "x", title: `Title of ${dir}` });
    return { ...view(dir, { ...base, project }, stackView(dir, "none")), ...change };
}

function stateOf(views: SessionView[], jobs: Job[] = []): UiState {
    return {
        ...initialState,
        sessions: Object.fromEntries(views.map((item) => [item.summary.dir, item])),
        jobs: Object.fromEntries(jobs.map((job) => [job.id, job])),
    };
}

const JOB: Job = {
    id: "j-1", action: "up", session: "s2", state: "running", started: "2026-12-07T10:00:00Z",
    finished: null, log: [], error: null,
};

describe("renameWatch", () => {
    const rest = stateOf([made("s1", "webshop"), made("s2", "atlas")]);

    it("changes when an agent of the project starts or ends a turn", () => {
        const since = "2026-12-07T10:00:00Z";
        const working = stateOf([
            made("s1", "webshop", { activity: { lead: { kind: "model", since } } }),
            made("s2", "atlas"),
        ]);
        expect(renameWatch(working, "webshop")).not.toBe(renameWatch(rest, "webshop"));
        // The same turn a line of output later is the same string: nothing is asked.
        const later = stateOf([
            made("s1", "webshop", {
                activity: { lead: { kind: "model", since: "2026-12-07T10:00:05Z" } },
            }),
            made("s2", "atlas"),
        ]);
        expect(renameWatch(later, "webshop")).toBe(renameWatch(working, "webshop"));
    });

    it("changes when a stack of the project comes up, and when a job starts or ends", () => {
        const up = stateOf([
            { ...made("s1", "webshop"), stack: stackView("s1", "up") }, made("s2", "atlas"),
        ]);
        expect(renameWatch(up, "webshop")).not.toBe(renameWatch(rest, "webshop"));
        const running = { ...rest, jobs: { [JOB.id]: JOB } };
        expect(renameWatch(running, "webshop")).not.toBe(renameWatch(rest, "webshop"));
        const ended = { ...rest, jobs: { [JOB.id]: { ...JOB, state: "ok" as const } } };
        expect(renameWatch(ended, "webshop")).toBe(renameWatch(rest, "webshop"));
    });

    it("changes when an agent of the project compacts, and not for another project", () => {
        const event = {
            type: "agent.event" as const, ts: "2026-12-07T10:00:00Z", agent: "lead", seq: 1,
            event: { type: "compaction_start" as const, reason: "manual" as const },
        };
        const own = reduce(rest, { kind: "event", event: { ...event, session: "s1" } });
        expect(renameWatch(own, "webshop")).not.toBe(renameWatch(rest, "webshop"));
        const other = reduce(rest, { kind: "event", event: { ...event, session: "s2" } });
        expect(renameWatch(other, "webshop")).toBe(renameWatch(rest, "webshop"));
    });
});

describe("renameOff", () => {
    it("is off until the daemon answered, while something blocks, and for the same name", () => {
        expect(renameOff("webshop", "storefront", undefined)).toBe("asking");
        expect(renameOff("webshop", "storefront", ["The stack is up."])).toBe("blocked");
        expect(renameOff("webshop", "webshop", [])).toBe("same");
        expect(renameOff("webshop", "  ", [])).toBe("same");
        expect(renameOff("webshop", " storefront ", [])).toBeNull();
    });
});

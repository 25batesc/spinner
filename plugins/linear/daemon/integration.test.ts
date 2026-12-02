// Goal: the Linear row's three state lines while the plugin is on, and a count of stored
// tickets that does not depend on a live Linear call. Method: the pure function, with the
// facts passed in.
import { describe, expect, it } from "vitest";
import type { SessionLinear } from "../protocol/linear.js";
import {
    LINEAR_KEY_HINT, LINEAR_NO_PROJECT, linear_projects, linear_status, synced_tickets,
} from "./integration.js";

const ON = { api_key: true, teams: ["GKA"], tickets: 3, mappings: [] };
const KNIT = "working In Progress \u00b7 staged In Dev Env \u00b7 done Done \u00b7 production main";

describe("linear_status", () => {
    it("names the three states, and a missing key wins over a project with no block", () => {
        expect(linear_status({ ...ON, api_key: false, teams: [] })).toEqual({
            state: "no-key", detail: LINEAR_KEY_HINT,
        });
        expect(linear_status({ ...ON, teams: [] })).toEqual({
            state: "no-project", detail: LINEAR_NO_PROJECT,
        });
        expect(linear_status(ON)).toEqual({ state: "on", detail: "team GKA, 3 tickets synced" });
    });

    it("says the mapping of the projects in the same line, each mapping once", () => {
        const knit = { team: "GKA", line: KNIT };
        expect(linear_status({ ...ON, mappings: [knit] }).detail)
            .toBe(`team GKA, 3 tickets synced \u00b7 ${KNIT}`);
        const summaries = [
            { team: "GKA", labels: {}, mapping: KNIT },
            { team: "GKA", labels: { api: "API" }, mapping: KNIT },
            // A summary of a build before 2026-12-01 has no mapping.
            { team: "WEB", labels: {} },
        ];
        expect(linear_projects({ project_summaries: () => summaries }))
            .toEqual({ teams: ["GKA", "WEB"], mappings: [knit] });
        // Projects that differ: each mapping with its team.
        const simple = { team: "WEB", line: "working Doing \u00b7 done Done" };
        const both = { ...ON, teams: ["GKA", "WEB"], mappings: [knit, simple] };
        expect(linear_status(both).detail).toBe(
            `teams GKA, WEB, 3 tickets synced \u00b7 GKA: ${KNIT} \u00b7 WEB: ${simple.line}`,
        );
    });

    it("pluralises teams and a single ticket", () => {
        expect(linear_status({ ...ON, teams: ["GKA", "WEB"], tickets: 1 }).detail)
            .toBe("teams GKA, WEB, 1 ticket synced");
    });
});

describe("synced_tickets", () => {
    it("counts stored pull-request tickets and parents, and ignores a session with none", () => {
        const stored: SessionLinear = {
            prs: {
                a: {
                    id: "1", identifier: "GKA-1", url: "https://linear.app/x", title: "A",
                    state: "In Review", parent: null, synced: "",
                },
                b: {
                    id: "2", identifier: "GKA-2", url: "https://linear.app/y", title: "B",
                    state: "In Review", parent: null, synced: "",
                },
            },
            parents: {
                g: {
                    id: "3", identifier: "GKA-3", url: "https://linear.app/z", title: "G",
                    state: "In Review", parent: null, synced: "",
                },
            },
        };
        expect(synced_tickets([stored, undefined])).toBe(3);
        expect(synced_tickets([])).toBe(0);
    });
});

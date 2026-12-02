// Goal: the Linear row's three state lines while the plugin is on, and a count of stored
// tickets that does not depend on a live Linear call. Method: the pure function, with the
// facts passed in.
import { describe, expect, it } from "vitest";
import type { SessionLinear } from "../protocol/linear.js";
import {
    LINEAR_KEY_HINT, LINEAR_NO_PROJECT, linear_status, synced_tickets,
} from "./integration.js";

const ON = { api_key: true, teams: ["GKA"], tickets: 3 };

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

// Goal: the start box's picker lists `No project` and then the projects in the order he
// used them, says in words what each holds, finds one by a part of its name, never draws
// more than its bound, and its button names what `Start` will send. A menu in another
// order, or a button that named another project than the draft's, would fail these.
import { describe, expect, it } from "vitest";
import type { ProjectView } from "@spinner/protocol";

import {
    NO_PROJECT_ROW, PICKER_ROWS_MAX, boundRows, chosenIndex, factLine, filterRows, menuSide,
    pickerLabel, pickerRows,
} from "./project-picker.ts";
import type { ProjectUse } from "./projects-hub.ts";

function project(partial: Partial<ProjectView> & Pick<ProjectView, "name">): ProjectView {
    return {
        path: `/home/projects/${partial.name}/spinner.yaml`,
        source: "home",
        repos: [],
        services: [],
        ...partial,
    };
}

const SAMPLE = project({
    name: "sample-stack", source: "examples", repos: ["web", "api"], services: ["web", "api"],
});
const ATLAS = project({
    name: "atlas", repos: ["app", "api", "infra"],
    services: ["web", "api", "db", "queue", "worker", "mail"],
});
const NOTES = project({ name: "notes", repos: ["notes"] });
const ARCADE = project({ name: "arcade", repos: ["game"], services: ["web"] });
const PROJECTS = [SAMPLE, ATLAS, NOTES, ARCADE];

const USES: ProjectUse[] = [
    { project: "notes", at: "2026-11-28T10:00:00Z" },
    { project: "atlas", at: "2026-11-20T10:00:00Z" },
    { project: "atlas", at: "2026-11-30T10:00:00Z" },
    { project: undefined, at: "2026-12-01T10:00:00Z" },
];

describe("the fact line of a row", () => {
    it("says the repos and the services in words, one of each in the singular", () => {
        expect(factLine(ATLAS)).toBe("3 repos · 6 services");
        expect(factLine(ARCADE)).toBe("1 repo · 1 service");
    });

    it("leaves out what the project has none of", () => {
        expect(factLine(NOTES)).toBe("1 repo");
        expect(factLine(project({ name: "bare" }))).toBe("");
    });

    it("marks the project that came with Spinner as the example", () => {
        expect(factLine(SAMPLE)).toBe("example · 2 repos · 2 services");
    });
});

describe("the menu's rows", () => {
    it("start with No project, then the last used first, then the unused by name", () => {
        const rows = pickerRows(PROJECTS, USES);
        expect(rows.map((row) => row.name))
            .toEqual(["No project", "atlas", "notes", "arcade", "sample-stack"]);
        expect(rows[0]).toBe(NO_PROJECT_ROW);
        expect(NO_PROJECT_ROW.fact).toBe("a script, a report, files");
    });

    it("carry the spec's path as the value Start sends, and the fact line", () => {
        expect(pickerRows([ATLAS], [])[1]).toEqual({
            value: "/home/projects/atlas/spinner.yaml", name: "atlas",
            fact: "3 repos · 6 services",
        });
    });

    it("are by name alone while no session has used a project", () => {
        expect(pickerRows(PROJECTS, []).map((row) => row.name))
            .toEqual(["No project", "arcade", "atlas", "notes", "sample-stack"]);
    });

    it("are No project alone on a home without a project", () => {
        expect(pickerRows([], USES)).toEqual([NO_PROJECT_ROW]);
    });
});

describe("the search", () => {
    const rows = pickerRows(PROJECTS, USES);

    it("keeps the rows whose name holds the text, whatever its case", () => {
        expect(filterRows(rows, "  TLA ").map((row) => row.name)).toEqual(["atlas"]);
        expect(filterRows(rows, "no").map((row) => row.name)).toEqual(["No project", "notes"]);
    });

    it("keeps every row for an empty box and none for a miss", () => {
        expect(filterRows(rows, " ")).toEqual(rows);
        expect(filterRows(rows, "zebra")).toEqual([]);
    });

    it("reads the name only: a repo count does not match", () => {
        expect(filterRows(rows, "repos")).toEqual([]);
    });
});

describe("the bound", () => {
    it("shows every row up to the bound and counts none as hidden", () => {
        const rows = pickerRows(PROJECTS, USES);
        expect(boundRows(rows)).toEqual({ shown: rows, hidden: 0 });
    });

    it("shows the first rows of a long list and counts the rest", () => {
        const many = Array.from({ length: PICKER_ROWS_MAX + 12 }, (_, index) => (
            project({ name: `p${String(index).padStart(3, "0")}` })
        ));
        const { shown, hidden } = boundRows(pickerRows(many, []));
        expect(shown).toHaveLength(PICKER_ROWS_MAX);
        expect(shown[0]).toBe(NO_PROJECT_ROW);
        expect(shown.at(-1)?.name).toBe("p198");
        expect(hidden).toBe(13);
    });
});

describe("the chosen row and the button", () => {
    const rows = pickerRows(PROJECTS, USES);

    it("is the row whose value is the draft's project", () => {
        expect(chosenIndex(rows, ATLAS.path)).toBe(1);
        expect(chosenIndex(rows, "")).toBe(0);
        expect(chosenIndex(rows, "/gone/spinner.yaml")).toBe(-1);
    });

    it("reads the chosen project's name, and No project for none", () => {
        expect(pickerLabel(rows, NOTES.path)).toBe("notes");
        expect(pickerLabel(rows, "")).toBe("No project");
    });

    it("reads the folder of the spec until the projects arrive", () => {
        expect(pickerLabel([NO_PROJECT_ROW], ATLAS.path)).toBe("atlas");
        expect(pickerLabel([NO_PROJECT_ROW], "atlas")).toBe("atlas");
    });
});

describe("the side the menu opens on", () => {
    it("is below while the menu fits there", () => {
        expect(menuSide(500, 320, 300)).toBe("below");
    });

    it("is above when it does not fit below and there is more room above", () => {
        expect(menuSide(500, 200, 300)).toBe("above");
    });

    it("stays below when above is no better", () => {
        expect(menuSide(150, 200, 300)).toBe("below");
    });
});

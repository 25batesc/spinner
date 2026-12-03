// The start box's project picker as data: the menu's rows from the projects and their use,
// the filter, the bound, the chosen row, the button's label and the side the menu opens on.
// `ProjectPicker.tsx` draws the result.
import type { ProjectView } from "@spinner/protocol";

import type { ProjectUse } from "./projects-hub.ts";

export interface PickerRow {
    /** What the draft holds: the spec's path, or "" for no project. */
    value: string;
    name: string;
    /** The dim line at the right of the row. */
    fact: string;
}

export const NO_PROJECT_ROW: PickerRow = {
    value: "", name: "No project", fact: "a script, a report, files",
};

/** The rows the menu draws at most; the rest are counted in one line under them. */
export const PICKER_ROWS_MAX = 200;

function counted(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** `example · 2 repos · 2 services`: what the project holds, and that it came with Spinner. */
export function factLine(project: ProjectView): string {
    const parts: string[] = [];
    if (project.source === "examples") {
        parts.push("example");
    }
    if (project.repos.length > 0) {
        parts.push(counted(project.repos.length, "repo"));
    }
    if (project.services.length > 0) {
        parts.push(counted(project.services.length, "service"));
    }
    return parts.join(" · ");
}

/**
 * The menu's rows: `No project` first, then the projects, the one a session used last
 * first. A project no session uses sorts after those, by name, as on the Projects page.
 */
export function pickerRows(
    projects: readonly ProjectView[],
    uses: readonly ProjectUse[],
): PickerRow[] {
    const last = new Map<string, string>();
    for (const use of uses) {
        if (use.project !== undefined && use.at > (last.get(use.project) ?? "")) {
            last.set(use.project, use.at);
        }
    }
    const sorted = [...projects].sort((a, b) => (
        (last.get(b.name) ?? "").localeCompare(last.get(a.name) ?? "")
        || a.name.localeCompare(b.name)
    ));
    const rows = [NO_PROJECT_ROW];
    for (const project of sorted) {
        rows.push({ value: project.path, name: project.name, fact: factLine(project) });
    }
    return rows;
}

/** The rows whose name holds the query, whatever its case. An empty query keeps them all. */
export function filterRows(rows: readonly PickerRow[], query: string): PickerRow[] {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => row.name.toLowerCase().includes(needle));
}

/** The first `PICKER_ROWS_MAX` rows, and how many the menu leaves out. */
export function boundRows(rows: readonly PickerRow[]): { shown: PickerRow[]; hidden: number } {
    return {
        shown: rows.slice(0, PICKER_ROWS_MAX),
        hidden: Math.max(0, rows.length - PICKER_ROWS_MAX),
    };
}

/** The index of the draft's project among the rows; -1 when no row is it. */
export function chosenIndex(rows: readonly PickerRow[], value: string): number {
    return rows.findIndex((row) => row.value === value);
}

/**
 * What the button reads: the chosen row's name. Before the projects arrive the draft's
 * path has no row yet, and the folder of its `spinner.yaml` stands in for the name.
 */
export function pickerLabel(rows: readonly PickerRow[], value: string): string {
    return rows[chosenIndex(rows, value)]?.name ?? value.split("/").at(-2) ?? value;
}

/** Under the button when the menu fits there or the room above is no larger; else above. */
export function menuSide(above: number, below: number, height: number): "above" | "below" {
    return height > below && above > below ? "above" : "below";
}

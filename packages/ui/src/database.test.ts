// Goal: the Database panel's rules hold without a browser: what a session without a
// database says, how the tables are listed and filtered, what a click on a header and the
// filter box ask of the daemon, how pages join, how each kind of value is drawn, and what
// the query box's up key recalls. Method: the pure functions of `database.ts`.
import { DATABASE_CELL_CHARS_MAX } from "@spinner/protocol";
import type { DatabaseResponse, DatabaseRowsResponse, DatabaseTable } from "@spinner/protocol";
import { describe, expect, it } from "vitest";

import {
    HISTORY_MAX, absenceLines, appendPage, copyText, countText, drawCell, filterOf, historyKey,
    nextSort, pushHistory, readHistory, recall, rowQuery, rowsQuery, sortMark, stepTable,
    tableGroups, tookText, wholeValue,
} from "./database.ts";

const table = (schema: string, name: string, rows: number | null = 10): DatabaseTable => ({
    schema, name, kind: "table", rows_estimate: rows,
});

function database(state: DatabaseResponse["state"], error: string | null = null): DatabaseResponse {
    const there = state === "none" ? null : "spinner_s17";
    return { state, name: there, server: null, error, tables: [], tables_cut: false };
}

describe("a session without a database to show", () => {
    it("says so in two plain lines, and what makes one", () => {
        expect(absenceLines(database("none"))).toEqual([
            "This session has no database.",
            "A project gets one from the database block of its project file " +
                "(docs/STACK_SPEC.md).",
        ]);
        expect(absenceLines(database("absent"))).toEqual([
            "The database spinner_s17 is not made yet.",
            "The stack's spin up makes it from the project's template.",
        ]);
    });

    it("shows the daemon's sentence for a server that does not answer, and none when ready", () => {
        expect(absenceLines(database("unreachable", "The server did not answer.")))
            .toEqual(["The server did not answer."]);
        expect(absenceLines(database("ready"))).toEqual([]);
    });
});

describe("the list of tables", () => {
    const one = [table("public", "items"), table("public", "Players")];
    const two = [table("audit", "events"), ...one];

    it("has no heading for one schema, and one per schema for several", () => {
        expect(tableGroups(one, "")).toEqual([{ schema: null, tables: one }]);
        expect(tableGroups(two, "").map((group) => group.schema)).toEqual(["audit", "public"]);
    });

    it("keeps the names that hold the filter's text, in any case", () => {
        expect(tableGroups(two, " play ")).toEqual([{ schema: "public", tables: [one[1]] }]);
        expect(tableGroups(two, "zzz")).toEqual([]);
    });

    it("marks an estimate with `~` and a count with nothing", () => {
        expect(countText(table("public", "items", 1204), undefined)).toBe("~1,204");
        expect(countText(table("public", "items", 1204), 1198)).toBe("1,198");
        expect(countText(table("public", "items", null), undefined)).toBe("~?");
        expect(countText({ ...table("public", "v", null), kind: "view" }, undefined)).toBe("view");
    });

    it("moves by one with an arrow key and stops at either end", () => {
        const groups = tableGroups(two, "");
        expect(stepTable(groups, null, 1)).toEqual(two[0]);
        expect(stepTable(groups, two[0] ?? null, 1)).toEqual(two[1]);
        expect(stepTable(groups, two[2] ?? null, 1)).toEqual(two[2]);
        expect(stepTable(groups, two[0] ?? null, -1)).toEqual(two[0]);
        expect(stepTable([], null, 1)).toBeNull();
    });
});

describe("the grid's ask", () => {
    it("sorts a column upward, then downward, then not at all", () => {
        const up = nextSort(null, "name");
        expect(up).toEqual({ column: "name", descending: false });
        const down = nextSort(up, "name");
        expect(down).toEqual({ column: "name", descending: true });
        expect(nextSort(down, "name")).toBeNull();
        expect(nextSort(down, "id")).toEqual({ column: "id", descending: false });
        expect([sortMark(up, "name"), sortMark(down, "name"), sortMark(up, "id")])
            .toEqual(["↑", "↓", ""]);
    });

    it("has no filter for an empty `contains`, and one for an empty `equals`", () => {
        expect(filterOf("name", "contains", "")).toBeNull();
        expect(filterOf("", "equals", "x")).toBeNull();
        expect(filterOf("name", "equals", "")).toEqual({ column: "name", op: "equals", value: "" });
    });

    it("writes the sort, the filter and the start into the query", () => {
        expect(rowsQuery({ sort: null, filter: null }, 0)).toBe("offset=0");
        expect(rowsQuery({
            sort: { column: "Match Log", descending: true },
            filter: { column: "what", op: "contains", value: `50% "off" & more` },
        }, 100)).toBe(
            "offset=100&sort=Match+Log&dir=desc&filter_column=what&filter_op=contains" +
                "&filter_value=50%25+%22off%22+%26+more",
        );
        expect(rowQuery(["a", "b"], ["1", "x y"])).toBe("column=a&value=1&column=b&value=x+y");
    });
});

describe("the pages", () => {
    const page = (offset: number, ids: string[], more: boolean): DatabaseRowsResponse => ({
        columns: [], columns_cut: false, key: ["id"], rows: ids.map((id) => [id]),
        row_keys: ids.map((id) => [id]), offset, more, rows_cut: false,
    });

    it("start with the first page and grow by each `more`", () => {
        const first = appendPage(null, page(0, ["1", "2"], true));
        expect(first).toEqual({ rows: [["1"], ["2"]], keys: [["1"], ["2"]], more: true });
        const second = appendPage(first, page(2, ["3"], false));
        expect(second).toEqual({
            rows: [["1"], ["2"], ["3"]], keys: [["1"], ["2"], ["3"]], more: false,
        });
    });

    it("start again when the first page is read again", () => {
        const shown = appendPage(null, page(0, ["1", "2"], true));
        expect(appendPage(shown, page(0, ["9"], false)).rows).toEqual([["9"]]);
    });

    it("have more after a page that lost rows to the answer's size", () => {
        expect(appendPage(null, { ...page(0, ["1"], false), rows_cut: true }).more).toBe(true);
    });
});

describe("a value", () => {
    it("is a dim word for what is not a value", () => {
        expect(drawCell(null, false)).toEqual({ text: "null", dim: true, cut: false });
        expect(drawCell("", false)).toEqual({ text: '""', dim: true, cut: false });
        expect(drawCell({ bytes: 5 }, false)).toEqual({ text: "5 B", dim: true, cut: false });
        expect(drawCell({ bytes: 3 * 1024 * 1024 }, false).text).toBe("3.0 MiB");
    });

    it("is itself for a boolean, a number and a time", () => {
        for (const text of ["true", "7.50", "2026-01-01 05:00:00+00", "null"]) {
            expect(drawCell(text, false)).toEqual({ text, dim: false, cut: false });
        }
    });

    it("is `hidden` in a secret-looking column, and NULL still shows as NULL there", () => {
        expect(drawCell("s3cret", true)).toEqual({ text: "hidden", dim: true, cut: false });
        expect(drawCell(null, true).text).toBe("null");
    });

    it("is cut at 300 characters, whether the daemon cut it or the result held it whole", () => {
        const long = "x".repeat(DATABASE_CELL_CHARS_MAX + 50);
        const cut = `${"x".repeat(DATABASE_CELL_CHARS_MAX)}…`;
        expect(drawCell(long, false)).toEqual({ text: cut, dim: false, cut: true });
        expect(drawCell({ cut: long.slice(0, DATABASE_CELL_CHARS_MAX) }, false))
            .toEqual({ text: cut, dim: false, cut: true });
        expect(drawCell("x".repeat(DATABASE_CELL_CHARS_MAX), false).cut).toBe(false);
    });

    it("is whole in the opened row, with JSON on several lines", () => {
        const long = "y".repeat(5_000);
        expect(wholeValue(long, "text")).toEqual({ text: long, dim: false, cut: false });
        expect(wholeValue('{"a": [1, 2]}', "json").text).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
        expect(wholeValue("{not json", "json").text).toBe("{not json");
        expect(wholeValue({ cut: "abc" }, "json"))
            .toEqual({ text: "abc…", dim: false, cut: true });
        expect(wholeValue(null, "text").text).toBe("null");
        expect(wholeValue("", "text").text).toBe('""');
    });

    it("copies as its text, and not at all for NULL and for bytes", () => {
        expect(copyText("a")).toBe("a");
        expect(copyText("")).toBe("");
        expect(copyText({ cut: "abc" })).toBe("abc");
        expect(copyText(null)).toBeNull();
        expect(copyText({ bytes: 3 })).toBeNull();
    });
});

describe("the query box's history", () => {
    it("is kept per session", () => {
        expect(historyKey("s17-refund-flow")).toBe("spinner.database.history.s17-refund-flow");
    });

    it("reads what was stored, and nothing from a value of another shape", () => {
        expect(readHistory(null)).toEqual([]);
        expect(readHistory("{")).toEqual([]);
        expect(readHistory('{"a":1}')).toEqual([]);
        expect(readHistory('["select 1", 2, "", "select 2"]')).toEqual(["select 1", "select 2"]);
    });

    it("keeps the last 20 statements, each once, the newest last", () => {
        let history: string[] = [];
        for (let index = 0; index < HISTORY_MAX + 5; index += 1) {
            history = pushHistory(history, `select ${index}`);
        }
        expect(history).toHaveLength(HISTORY_MAX);
        expect(history[0]).toBe("select 5");
        expect(pushHistory(history, " select 7 ").at(-1)).toBe("select 7");
        expect(pushHistory(history, "select 7")).toHaveLength(HISTORY_MAX);
        expect(pushHistory(history, "   ")).toEqual(history);
        expect(readHistory(JSON.stringify([...history, ...history]))).toHaveLength(HISTORY_MAX);
    });

    it("walks back with the up key and forward to the box's own text", () => {
        expect(recall(0, null, -1)).toBeNull();
        expect(recall(3, null, -1)).toBe(2);
        expect(recall(3, 2, -1)).toBe(1);
        expect(recall(3, 0, -1)).toBe(0);
        expect(recall(3, 1, 1)).toBe(2);
        expect(recall(3, 2, 1)).toBeNull();
        expect(recall(3, null, 1)).toBeNull();
    });

    it("says how long a statement took", () => {
        expect([tookText(12), tookText(1234)]).toEqual(["12 ms", "1.2 s"]);
    });
});

// Goal: the statements of the database viewer's grid hold every name as a quoted identifier
// and every value as a bound parameter, and an answer is cut to its bound cells first.
// Method: the pure functions of `sql.ts`, called with names and values a hand-built
// statement would trip on; `viewer.test.ts` runs the same statements on a real Postgres.
import { describe, expect, it } from "vitest";
import type { DatabaseCell, DatabaseColumn } from "@spinner/protocol";
import {
    fit_rows, like_literal, page_statement, quote_identifier, result_cell, row_statement,
    value_kind, type TableFacts,
} from "./sql.js";

function column(name: string, kind: DatabaseColumn["kind"] = "text"): DatabaseColumn {
    return { name, type: "text", kind, primary: false, references: null, secret: false };
}

const TABLE: TableFacts = {
    schema: "public",
    name: 'Match "Log"',
    columns: [column("select"), column("blob", "bytes")],
    key: ["ctid"],
};

describe("quote_identifier", () => {
    it("quotes a keyword, a capital, a space and a quote as plain characters", () => {
        expect(quote_identifier("select")).toBe('"select"');
        expect(quote_identifier("Match Log")).toBe('"Match Log"');
        expect(quote_identifier('a"b')).toBe('"a""b"');
        expect(quote_identifier('x"; DROP TABLE t; --')).toBe('"x""; DROP TABLE t; --"');
    });

    it("is a programmer error for a name Postgres cannot hold", () => {
        expect(() => quote_identifier("")).toThrow("not empty");
        expect(() => quote_identifier("a\0b")).toThrow("NUL");
    });
});

describe("the grid's statements", () => {
    const from = 'FROM "public"."Match ""Log"""';
    const select = '"public"."Match ""Log"""."select"';

    it("reads a page with the value of the filter and the offset bound", () => {
        const statement = page_statement(TABLE, {
            offset: 200,
            sort: { column: "select", descending: true },
            filter: { column: "select", op: "contains", value: "50%_'x'" },
        });
        expect(statement.values).toEqual(["%50\\%\\_'x'%", "200"]);
        expect(statement.text).toBe(
            `SELECT left(${select}::text, 301), octet_length("public"."Match ""Log"""."blob")` +
                `::text, "public"."Match ""Log"""."ctid"::text ${from} ` +
                `WHERE ${select}::text ILIKE $1 ESCAPE '\\' ` +
                `ORDER BY ${select} DESC NULLS LAST, "public"."Match ""Log"""."ctid" ` +
                "LIMIT 101 OFFSET $2",
        );
        expect(statement.text).not.toContain("50%");
    });

    it("compares for `equals` without a pattern, and orders a view by nothing", () => {
        const view: TableFacts = { ...TABLE, key: [] };
        const statement = page_statement(view, {
            offset: 0, sort: null, filter: { column: "select", op: "equals", value: "a%" },
        });
        expect(statement.values).toEqual(["a%", "0"]);
        expect(statement.text).toContain(`WHERE ${select}::text = $1 LIMIT 101 OFFSET $2`);
    });

    it("reads one row by bound values", () => {
        const statement = row_statement(TABLE, [["select", "x' OR '1'='1"]]);
        expect(statement.values).toEqual(["x' OR '1'='1"]);
        expect(statement.text).toContain(`${from} WHERE ${select} = $1 LIMIT 1`);
    });

    it("escapes what LIKE reads as a pattern", () => {
        expect(like_literal("100%_\\")).toBe("100\\%\\_\\\\");
    });
});

describe("a value's kind and text", () => {
    it("is told by the type's oid", () => {
        expect([16, 17, 114, 3802, 23, 1700, 25, 1184].map(value_kind)).toEqual([
            "boolean", "bytes", "json", "json", "number", "number", "text", "text",
        ]);
    });

    it("turns a result's boolean and bytea into what the grid draws", () => {
        expect(result_cell("t", "boolean")).toBe("true");
        expect(result_cell("f", "boolean")).toBe("false");
        expect(result_cell("\\xabcdef", "bytes")).toEqual({ bytes: 3 });
        expect(result_cell(null, "text")).toBeNull();
        expect(result_cell("", "text")).toBe("");
    });
});

describe("fit_rows", () => {
    it("leaves rows that fit as they are", () => {
        const rows: DatabaseCell[][] = [["a", null, { bytes: 4 }]];
        expect(fit_rows(rows, 1_000)).toEqual({ rows, rows_cut: false });
    });

    it("cuts the long cells first and keeps every row", () => {
        const rows: DatabaseCell[][] = [["x".repeat(5_000), "short"], ["y".repeat(5_000), null]];
        const fitted = fit_rows(rows, 4_000);
        expect(fitted.rows_cut).toBe(false);
        expect(fitted.rows).toEqual([
            [{ cut: "x".repeat(1_953) }, "short"], [{ cut: "y".repeat(1_953) }, null],
        ]);
    });

    it("leaves rows out when the shortest cells do not fit", () => {
        const rows: DatabaseCell[][] = [];
        for (let index = 0; index < 100; index += 1) {
            rows.push(["z".repeat(100)]);
        }
        const fitted = fit_rows(rows, 1_000);
        expect(fitted.rows_cut).toBe(true);
        expect(fitted.rows).toHaveLength(12);
        expect(fitted.rows[0]).toEqual([{ cut: "z".repeat(61) }]);
    });
});

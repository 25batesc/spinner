// The statements of the database viewer's grid, as text with bound values. Nothing here
// connects. Every identifier in a statement is a name the catalog returned for this table
// (`TableFacts`), quoted by `quote_identifier`; a name from a request is only ever looked up
// in that list. Every value from a request is a bound parameter.
import assert from "node:assert/strict";
import {
    DATABASE_CELL_CHARS_MAX,
    DATABASE_PAGE_ROWS,
    DATABASE_VALUE_CHARS_MAX,
} from "@spinner/protocol";
import type {
    DatabaseCell,
    DatabaseColumn,
    DatabaseFilterOp,
    DatabaseValueKind,
} from "@spinner/protocol";

/** A table as the catalog describes it; the only source of identifiers. */
export interface TableFacts {
    schema: string;
    name: string;
    columns: DatabaseColumn[];
    /** The primary key in its own order, `ctid` for a table without one, none for a view. */
    key: string[];
}

export interface PageAsk {
    offset: number;
    sort: { column: string; descending: boolean } | null;
    filter: { column: string; op: DatabaseFilterOp; value: string } | null;
}

export interface Statement {
    text: string;
    values: string[];
}

/** The system column that names a row's place; the key of a table without a primary key. */
export const ROW_PLACE = "ctid";

/**
 * A name as a quoted SQL identifier: in double quotes, with each double quote doubled, so a
 * capital, a space, a keyword and a quote are all plain characters of the name.
 */
export function quote_identifier(name: string): string {
    assert.ok(name.length > 0, "an identifier is not empty");
    assert.ok(!name.includes("\0"), "an identifier holds no NUL");
    return `"${name.replaceAll('"', '""')}"`;
}

function quote_table(table: TableFacts): string {
    return `${quote_identifier(table.schema)}.${quote_identifier(table.name)}`;
}

/**
 * A column of the table, named through the table. A bare name in `ORDER BY` would mean the
 * select list's column of that name first, which here is the column cast to text.
 */
function quote_column(table: TableFacts, name: string): string {
    return `${quote_table(table)}.${quote_identifier(name)}`;
}

/** `text` as a LIKE pattern that matches it literally: `%`, `_` and `\` are escaped. */
export function like_literal(text: string): string {
    return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Type oids of `pg_type`, which are fixed: the kinds a value is drawn by. */
const BOOLEAN_OID = 16;
const BYTES_OID = 17;
const JSON_OIDS: readonly number[] = [114, 3802];
/** int8, int2, int4, oid, float4, float8, numeric. */
const NUMBER_OIDS: readonly number[] = [20, 21, 23, 26, 700, 701, 1700];

export function value_kind(type_oid: number): DatabaseValueKind {
    if (type_oid === BOOLEAN_OID) {
        return "boolean";
    }
    if (type_oid === BYTES_OID) {
        return "bytes";
    }
    if (JSON_OIDS.includes(type_oid)) {
        return "json";
    }
    return NUMBER_OIDS.includes(type_oid) ? "number" : "text";
}

/**
 * One column as text, or a `bytea` as its size. The text is read one character past
 * `chars`, so a value that was cut is told from one that fits.
 */
function cell_expression(table: TableFacts, column: DatabaseColumn, chars: number): string {
    const name = quote_column(table, column.name);
    return column.kind === "bytes"
        ? `octet_length(${name})::text`
        : `left(${name}::text, ${chars + 1})`;
}

function key_expressions(table: TableFacts): string[] {
    return table.key.map((name) => `${quote_column(table, name)}::text`);
}

/**
 * One page: each column's cell, then the key's values; one row more than the page, so the
 * caller knows whether another follows. The order is the sort, then the key, so a page's rows do
 * not move between two reads: a table without a primary key pages by `ctid`, and a view
 * pages in the order Postgres returns it unless a sort names a column.
 */
export function page_statement(table: TableFacts, ask: PageAsk): Statement {
    const cells = table.columns.map((column) => (
        cell_expression(table, column, DATABASE_CELL_CHARS_MAX)
    ));
    const from = ` FROM ${quote_table(table)}`;
    const values: string[] = [];
    let where = "";
    if (ask.filter !== null) {
        const column = `${quote_column(table, ask.filter.column)}::text`;
        if (ask.filter.op === "contains") {
            values.push(`%${like_literal(ask.filter.value)}%`);
            where = ` WHERE ${column} ILIKE $1 ESCAPE '\\'`;
        } else {
            values.push(ask.filter.value);
            where = ` WHERE ${column} = $1`;
        }
    }
    const order: string[] = [];
    if (ask.sort !== null) {
        const direction = ask.sort.descending ? "DESC" : "ASC";
        order.push(`${quote_column(table, ask.sort.column)} ${direction} NULLS LAST`);
    }
    order.push(...table.key.map((name) => quote_column(table, name)));
    values.push(String(ask.offset));
    return {
        text:
            `SELECT ${[...cells, ...key_expressions(table)].join(", ")}` + from + where +
            (order.length === 0 ? "" : ` ORDER BY ${order.join(", ")}`) +
            ` LIMIT ${DATABASE_PAGE_ROWS + 1} OFFSET $${values.length}`,
        values,
    };
}

/**
 * One row, whole, by the columns named: the comparison is the column's own, so the key's
 * index answers it, and a value that is not of the column's type is Postgres's sentence.
 */
export function row_statement(table: TableFacts, pairs: readonly [string, string][]): Statement {
    assert.ok(pairs.length > 0, "a row is named by at least one column");
    const cells = table.columns.map((column) => (
        cell_expression(table, column, DATABASE_VALUE_CHARS_MAX)
    ));
    const tests = pairs.map(([name], index) => `${quote_column(table, name)} = $${index + 1}`);
    return {
        text:
            `SELECT ${cells.join(", ")} FROM ${quote_table(table)} ` +
            `WHERE ${tests.join(" AND ")} LIMIT 1`,
        values: pairs.map(([, value]) => value),
    };
}

export function count_statement(table: TableFacts): Statement {
    return { text: `SELECT count(*)::text FROM ${quote_table(table)}`, values: [] };
}

/** A cell of the grid's own statements: the text Postgres returned, by the column's kind. */
export function grid_cell(
    text: string | null, column: DatabaseColumn, chars: number,
): DatabaseCell {
    if (text === null) {
        return null;
    }
    if (column.kind === "bytes") {
        return { bytes: Number(text) };
    }
    return text.length > chars ? { cut: text.slice(0, chars) } : text;
}

/** A cell of a query's result, where Postgres prints a boolean as `t` and `bytea` as hex. */
export function result_cell(text: string | null, kind: DatabaseValueKind): DatabaseCell {
    if (text === null) {
        return null;
    }
    if (kind === "boolean") {
        return text === "t" ? "true" : "false";
    }
    // `\x` and two hex digits per byte.
    return kind === "bytes" ? { bytes: (text.length - 2) / 2 } : text;
}

/** No cell is cut shorter than this to make an answer fit; rows are left out instead. */
const FIT_CHARS_MIN = 32;

function cut_cell(cell: DatabaseCell, chars: number): DatabaseCell {
    if (cell === null || (typeof cell !== "string" && !("cut" in cell))) {
        return cell;
    }
    const text = typeof cell === "string" ? cell : cell.cut;
    return text.length > chars ? { cut: text.slice(0, chars) } : cell;
}

function json_bytes(rows: DatabaseCell[][]): number {
    return Buffer.byteLength(JSON.stringify(rows), "utf8");
}

/**
 * The rows cut to `bytes_max` bytes of JSON: cells first (the longest allowed cell halves
 * from `DATABASE_VALUE_CHARS_MAX` down to `FIT_CHARS_MIN`, 15 rounds at most), then rows
 * from the end (the count halves, so 8 rounds for 200 rows).
 */
export function fit_rows(
    rows: DatabaseCell[][], bytes_max: number,
): { rows: DatabaseCell[][]; rows_cut: boolean } {
    let fitted = rows;
    let chars = DATABASE_VALUE_CHARS_MAX;
    while (json_bytes(fitted) > bytes_max && chars >= FIT_CHARS_MIN) {
        const limit = chars;
        fitted = fitted.map((row) => row.map((cell) => cut_cell(cell, limit)));
        chars = Math.floor(chars / 2);
    }
    let count = fitted.length;
    while (count > 0 && json_bytes(fitted.slice(0, count)) > bytes_max) {
        count = Math.floor(count / 2);
    }
    return { rows: fitted.slice(0, count), rows_cut: count < rows.length };
}

// The rules of the Database panel (the operator, 2026-12-07: "a very lightweight DB viewer
// ... to quickly view the tables and data inside in a lightweight way"), so `DatabasePanel.tsx`
// only draws: the lines of a session without a database, the list of tables and its filter,
// the grid's sort, filter and pages, how a value is drawn, and the query box's history. The
// panel reads and never writes; the daemon holds that (docs/DAEMON_API.md, "The database
// viewer"). No React, no DOM.
import { DATABASE_CELL_CHARS_MAX, DATABASE_QUERY_CHARS_MAX } from "@spinner/protocol";
import type {
    DatabaseCell,
    DatabaseFilterOp,
    DatabaseResponse,
    DatabaseRowsResponse,
    DatabaseTable,
    DatabaseValueKind,
} from "@spinner/protocol";

/**
 * What the panel says instead of tables: one or two plain lines, or none when the database
 * is there. The first says what is; the second, what makes a database.
 */
export function absenceLines(database: DatabaseResponse): string[] {
    if (database.state === "none") {
        return [
            "This session has no database.",
            "A project gets one from the database block of its project file " +
                "(docs/STACK_SPEC.md).",
        ];
    }
    if (database.state === "absent") {
        return [
            `The database ${database.name ?? ""} is not made yet.`,
            "The stack's spin up makes it from the project's template.",
        ];
    }
    if (database.state === "unreachable") {
        return [database.error ?? "The server does not answer."];
    }
    return [];
}

export interface TableRef {
    schema: string;
    name: string;
}

export function tableKey(table: TableRef): string {
    return `${table.schema}.${table.name}`;
}

export interface TableGroup {
    /** The schema's name, or null when the database has one user schema: no heading. */
    schema: string | null;
    tables: DatabaseTable[];
}

/**
 * The list of tables: those whose name holds the filter's text, in any case, under their
 * schema only when the database has more than one user schema.
 */
export function tableGroups(tables: readonly DatabaseTable[], filter: string): TableGroup[] {
    const several = new Set(tables.map((table) => table.schema)).size > 1;
    const needle = filter.trim().toLowerCase();
    const groups: TableGroup[] = [];
    for (const table of tables) {
        if (needle !== "" && !table.name.toLowerCase().includes(needle)) {
            continue;
        }
        const schema = several ? table.schema : null;
        const last = groups[groups.length - 1];
        if (last !== undefined && last.schema === schema) {
            last.tables.push(table);
        } else {
            groups.push({ schema, tables: [table] });
        }
    }
    return groups;
}

/** `~1,204` for the planner's estimate, `1,204` for a count, `~?` before an analyze. */
export function countText(table: DatabaseTable, exact: number | undefined): string {
    if (exact !== undefined) {
        return exact.toLocaleString("en-US");
    }
    if (table.kind === "view") {
        return "view";
    }
    return table.rows_estimate === null ? "~?" : `~${table.rows_estimate.toLocaleString("en-US")}`;
}

/** The table the list moves to with an arrow key; the same one at either end. */
export function stepTable(
    groups: readonly TableGroup[], current: TableRef | null, step: 1 | -1,
): TableRef | null {
    const all = groups.flatMap((group) => group.tables);
    const at = current === null
        ? -1
        : all.findIndex((table) => tableKey(table) === tableKey(current));
    const next = all[Math.min(all.length - 1, Math.max(0, at + step))];
    return next ?? current;
}

export interface GridSort {
    column: string;
    descending: boolean;
}

export interface GridFilter {
    column: string;
    op: DatabaseFilterOp;
    value: string;
}

/** What the grid asks of a table: its sort and its one filter. */
export interface GridAsk {
    sort: GridSort | null;
    filter: GridFilter | null;
}

/** A click on a header: that column upward, then downward, then the table's own order. */
export function nextSort(sort: GridSort | null, column: string): GridSort | null {
    if (sort === null || sort.column !== column) {
        return { column, descending: false };
    }
    return sort.descending ? null : { column, descending: true };
}

/** `↑` or `↓` beside the sorted column's name; empty for the others. */
export function sortMark(sort: GridSort | null, column: string): string {
    if (sort === null || sort.column !== column) {
        return "";
    }
    return sort.descending ? "↓" : "↑";
}

/** The query of `GET …/rows` for an ask and a start. */
export function rowsQuery(ask: GridAsk, offset: number): string {
    const params = new URLSearchParams({ offset: String(offset) });
    if (ask.sort !== null) {
        params.set("sort", ask.sort.column);
        params.set("dir", ask.sort.descending ? "desc" : "asc");
    }
    if (ask.filter !== null) {
        params.set("filter_column", ask.filter.column);
        params.set("filter_op", ask.filter.op);
        params.set("filter_value", ask.filter.value);
    }
    return params.toString();
}

/** The filter the box makes: none while it holds no text, since `contains ""` is every row. */
export function filterOf(column: string, op: DatabaseFilterOp, value: string): GridFilter | null {
    return column === "" || (value === "" && op === "contains") ? null : { column, op, value };
}

/** The pages of one table read so far, as one list. */
export interface GridRows {
    rows: DatabaseCell[][];
    keys: string[][];
    more: boolean;
}

/** The rows after `more`: the next page under the ones already shown. */
export function appendPage(shown: GridRows | null, page: DatabaseRowsResponse): GridRows {
    // A page that lost rows to the answer's size still has rows after it.
    const more = page.more || page.rows_cut;
    if (shown === null || page.offset === 0) {
        return { rows: page.rows, keys: page.row_keys, more };
    }
    return {
        rows: [...shown.rows, ...page.rows],
        keys: [...shown.keys, ...page.row_keys],
        more,
    };
}

/** The pairs of `column` and `value` that name a row, as the query of `GET …/row`. */
export function rowQuery(key: readonly string[], values: readonly string[]): string {
    const params = new URLSearchParams();
    key.forEach((column, index) => {
        params.append("column", column);
        params.append("value", values[index] ?? "");
    });
    return params.toString();
}

/** A drawn cell: its text, whether it is a quiet word and not a value, and whether cut. */
export interface DrawnCell {
    text: string;
    dim: boolean;
    cut: boolean;
}

function bytesText(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    const kib = bytes / 1024;
    return kib < 1024 ? `${kib.toFixed(1)} KiB` : `${(kib / 1024).toFixed(1)} MiB`;
}

/**
 * A cell of the grid. NULL is a dim `null` and an empty string a dim `""`, so neither is
 * taken for the other or for a blank; a `bytea` is its size; a secret-looking column is
 * `hidden` until its eye is pressed; a long value is cut and the opened row has the whole.
 */
export function drawCell(cell: DatabaseCell, hidden: boolean): DrawnCell {
    if (cell === null) {
        return { text: "null", dim: true, cut: false };
    }
    if (hidden) {
        return { text: "hidden", dim: true, cut: false };
    }
    if (typeof cell !== "string" && "bytes" in cell) {
        return { text: bytesText(cell.bytes), dim: true, cut: false };
    }
    const text = typeof cell === "string" ? cell : cell.cut;
    if (text === "") {
        return { text: '""', dim: true, cut: false };
    }
    const cut = typeof cell !== "string" || text.length > DATABASE_CELL_CHARS_MAX;
    return {
        text: cut ? `${text.slice(0, DATABASE_CELL_CHARS_MAX)}…` : text,
        dim: false,
        cut,
    };
}

/**
 * A value of the opened row, whole: JSON on several lines, everything else as it is. A
 * value the daemon cut ends in `…`; cut JSON does not parse and stays as it came.
 */
export function wholeValue(cell: DatabaseCell, kind: DatabaseValueKind): DrawnCell {
    if (cell === null || (typeof cell !== "string" && "bytes" in cell)) {
        return drawCell(cell, false);
    }
    if (typeof cell !== "string") {
        return { text: `${cell.cut}…`, dim: false, cut: true };
    }
    if (cell === "") {
        return drawCell(cell, false);
    }
    return { text: kind === "json" ? prettyJson(cell) : cell, dim: false, cut: false };
}

function prettyJson(text: string): string {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}

/** What `copy` puts on the clipboard: the value's text; nothing for NULL and for bytes. */
export function copyText(cell: DatabaseCell): string | null {
    if (cell === null) {
        return null;
    }
    if (typeof cell === "string") {
        return cell;
    }
    return "cut" in cell ? cell.cut : null;
}

/** The statements kept for recall, per session. */
export const HISTORY_MAX = 20;

export function historyKey(dir: string): string {
    return `spinner.database.history.${dir}`;
}

/** The kept statements, newest last. A stored value of another shape is no history. */
export function readHistory(raw: string | null): string[] {
    if (raw === null) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed
            .filter((entry): entry is string => typeof entry === "string" && entry !== "")
            .slice(-HISTORY_MAX);
    } catch {
        return [];
    }
}

/** The history after a statement ran: it is the newest, once, and the oldest drop. */
export function pushHistory(history: readonly string[], sql: string): string[] {
    const statement = sql.trim().slice(0, DATABASE_QUERY_CHARS_MAX);
    if (statement === "") {
        return [...history];
    }
    return [...history.filter((entry) => entry !== statement), statement].slice(-HISTORY_MAX);
}

/**
 * The place in the history the up or the down key moves to. `at` is the entry shown, or
 * null for the box's own text; up from there is the newest, and down past the newest is
 * the box's own text again.
 */
export function recall(count: number, at: number | null, step: 1 | -1): number | null {
    if (count === 0) {
        return null;
    }
    if (at === null) {
        return step === -1 ? count - 1 : null;
    }
    const next = at + step;
    if (next >= count) {
        return null;
    }
    return Math.max(0, next);
}

/** `12 ms`, `1.2 s`. */
export function tookText(ms: number): string {
    return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

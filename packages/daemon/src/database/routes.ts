// The routes of the database viewer (docs/DAEMON_API.md, "The database viewer"), behind the
// gate like every route. Each parses its request, finds the session and answers what
// `viewer.ts` read; a refusal is one sentence the panel shows. The query is a POST because
// its statement is a body; it changes nothing, and the UI does not count it as a change the
// operator made to the session.
import type { Context, Hono } from "hono";
import {
    DATABASE_FILTER_CHARS_MAX,
    DATABASE_FILTER_OPS,
    DATABASE_KEY_COLUMNS_MAX,
    DATABASE_OFFSET_MAX,
    DATABASE_QUERY_CHARS_MAX,
} from "@spinner/protocol";
import type { DatabaseFilterOp, ErrorResponse, SessionSummary } from "@spinner/protocol";
import type { SpinnerHome } from "../home.js";
import { find_session } from "../store/session-store.js";
import type { PageAsk } from "./sql.js";
import {
    DatabaseRefusal, database_state, run_query, table_count, table_row, table_rows,
} from "./viewer.js";

function error_body(error: string): ErrorResponse {
    return { error };
}

function refuse(message: string): never {
    throw new DatabaseRefusal(message, 400);
}

function is_filter_op(value: string): value is DatabaseFilterOp {
    return DATABASE_FILTER_OPS.some((op) => op === value);
}

/** The page a request asks for: its start, its sort and its one filter. */
function parse_page(c: Context): PageAsk {
    const offset = Number(c.req.query("offset") ?? "0");
    if (!Number.isInteger(offset) || offset < 0 || offset > DATABASE_OFFSET_MAX) {
        refuse(
            `\`offset\` must be a whole number from 0 to ${DATABASE_OFFSET_MAX}; ` +
                "narrow the rows with the filter to read further.",
        );
    }
    const sort = c.req.query("sort");
    const direction = c.req.query("dir") ?? "asc";
    if (direction !== "asc" && direction !== "desc") {
        refuse("`dir` must be `asc` or `desc`.");
    }
    const column = c.req.query("filter_column");
    const op = c.req.query("filter_op") ?? "contains";
    const value = c.req.query("filter_value") ?? "";
    if (!is_filter_op(op)) {
        return refuse("`filter_op` must be `contains` or `equals`.");
    }
    if (value.length > DATABASE_FILTER_CHARS_MAX) {
        refuse(`\`filter_value\` is longer than ${DATABASE_FILTER_CHARS_MAX} characters.`);
    }
    return {
        offset,
        sort: sort === undefined ? null : { column: sort, descending: direction === "desc" },
        filter: column === undefined ? null : { column, op, value },
    };
}

/** The pairs of `column` and `value` that name a row. */
function parse_pairs(c: Context): [string, string][] {
    const columns = c.req.queries("column") ?? [];
    const values = c.req.queries("value") ?? [];
    const count = columns.length;
    if (count === 0 || count !== values.length || count > DATABASE_KEY_COLUMNS_MAX) {
        refuse(
            "A row is named by 1 to " + String(DATABASE_KEY_COLUMNS_MAX) +
                " pairs of `column` and `value`.",
        );
    }
    return columns.map((column, index): [string, string] => [column, values[index] ?? ""]);
}

async function parse_sql(c: Context): Promise<string> {
    const body: { sql?: unknown } | null = await c.req.json().catch(() => null);
    const sql = body?.sql;
    if (typeof sql !== "string" || sql.trim() === "") {
        return refuse("The body must be JSON with `sql`, one statement.");
    }
    if (sql.length > DATABASE_QUERY_CHARS_MAX) {
        refuse(`The statement is longer than ${DATABASE_QUERY_CHARS_MAX} characters.`);
    }
    return sql;
}

export function mount_database_routes(app: Hono, home: SpinnerHome): void {
    const answered = async <Body extends object>(
        c: Context, read: (summary: SessionSummary) => Promise<Body>,
    ): Promise<Response> => {
        const dir = c.req.param("dir") ?? "";
        const summary = find_session(home, dir);
        if (summary === null) {
            return c.json(error_body(`no session ${dir}`), 404);
        }
        try {
            return c.json(await read(summary));
        } catch (error) {
            if (error instanceof DatabaseRefusal) {
                return c.json(error_body(error.message), error.status);
            }
            throw error;
        }
    };
    const table = "/sessions/:dir/database/tables/:schema/:table";

    app.get("/sessions/:dir/database", (c) => answered(c, database_state));
    app.get(`${table}/rows`, (c) => answered(c, (summary) => (
        table_rows(summary, c.req.param("schema"), c.req.param("table"), parse_page(c))
    )));
    app.get(`${table}/row`, (c) => answered(c, (summary) => (
        table_row(summary, c.req.param("schema"), c.req.param("table"), parse_pairs(c))
    )));
    app.get(`${table}/count`, (c) => answered(c, (summary) => (
        table_count(summary, c.req.param("schema"), c.req.param("table"))
    )));
    app.post("/sessions/:dir/database/query", (c) => answered(c, async (summary) => (
        run_query(summary, await parse_sql(c))
    )));
}

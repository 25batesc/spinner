// The database viewer (the operator, 2026-12-07: "a very lightweight DB viewer that can
// connect to a spinner project to quickly read the projects db"): the `Database` panel of a
// session reads the session's own Postgres database through the daemon. It reads and never
// writes: every statement runs in a read-only transaction on a connection opened for the
// request (docs/DAEMON_API.md, "The database viewer"). This file holds the shapes and the
// bounds the daemon and the UI must agree on; it uses no `node:` module.

/** Tables and views one list holds; a database with more says so. */
export const DATABASE_TABLES_MAX = 500;
/** Columns of one table, and of one query's result, that are read. */
export const DATABASE_COLUMNS_MAX = 200;
/** Rows of one page of a table. */
export const DATABASE_PAGE_ROWS = 100;
/** The furthest row a page may start at; past it the filter or the query box narrows. */
export const DATABASE_OFFSET_MAX = 100_000;
/** Rows of a query's result that are shown. */
export const DATABASE_QUERY_ROWS_MAX = 200;
/** Bytes of the rows of one answer. Cells are cut first, then rows are left out. */
export const DATABASE_ANSWER_BYTES_MAX = 2 * 1024 * 1024;
/** Postgres ends a statement of the viewer after this long. */
export const DATABASE_STATEMENT_MS = 5_000;
/** Postgres ends a wait for a lock after this long. */
export const DATABASE_LOCK_MS = 2_000;
/** A server that has not answered a connection after this long does not answer. */
export const DATABASE_CONNECT_MS = 3_000;
/** A cell of a page is cut at this many characters; the opened row holds the whole value. */
export const DATABASE_CELL_CHARS_MAX = 300;
/** One value of an opened row is read up to this many characters. */
export const DATABASE_VALUE_CHARS_MAX = 1_000_000;
/** The statement of the query box, and the text of a filter. */
export const DATABASE_QUERY_CHARS_MAX = 10_000;
export const DATABASE_FILTER_CHARS_MAX = 500;
/** Columns of a row's key (Postgres allows 32 in a primary key). */
export const DATABASE_KEY_COLUMNS_MAX = 32;
/**
 * Statements that run at one time on one session's database, and requests that wait for a
 * turn. Two, so a slow count or query does not hold the grid's next page; not more, because
 * the database belongs to the session's services and the viewer is a guest on it.
 */
export const DATABASE_RUNNING_MAX = 2;
export const DATABASE_WAITING_MAX = 8;

/**
 * `ready`: the database is there. `none`: the session has no project, or its stack spec has
 * no `database` block. `absent`: the block is there and the database is not made yet (the
 * stack was never spun up). `unreachable`: the server did not answer; `error` says why.
 */
export type DatabaseState = "ready" | "none" | "absent" | "unreachable";

export interface DatabaseTable {
    schema: string;
    name: string;
    kind: "table" | "view";
    /** The planner's estimate (`pg_class.reltuples`); null for a view and before an analyze. */
    rows_estimate: number | null;
}

/** `GET /sessions/:dir/database`. */
export interface DatabaseResponse {
    state: DatabaseState;
    /** The session's database, `spinner_<session id>`; null when `state` is `none`. */
    name: string | null;
    /** `host:port` of the server the stack spec names; null when `state` is `none`. */
    server: string | null;
    /** One sentence when `state` is `unreachable`, else null. It never holds a password. */
    error: string | null;
    /** The user tables and views, by schema then name; empty unless `state` is `ready`. */
    tables: DatabaseTable[];
    /** True when the database has more than `DATABASE_TABLES_MAX`. */
    tables_cut: boolean;
}

/** How a value is drawn; from the column's type. Everything that is none of these is text. */
export type DatabaseValueKind = "text" | "number" | "boolean" | "json" | "bytes";

export interface DatabaseReference {
    schema: string;
    table: string;
    column: string;
}

export interface DatabaseColumn {
    name: string;
    /** The type as Postgres writes it: `character varying(40)`, `timestamp with time zone`. */
    type: string;
    kind: DatabaseValueKind;
    /** Part of the primary key. */
    primary: boolean;
    /** The column a foreign key of this one points at, or null. */
    references: DatabaseReference | null;
    /** The name looks like a secret's (`is_secret_column`): the panel shows `hidden`. */
    secret: boolean;
}

/** A value longer than the bound: its first characters. The opened row has the whole. */
export interface DatabaseCellCut {
    cut: string;
}

/** A `bytea` value: its size, never its bytes. */
export interface DatabaseCellBytes {
    bytes: number;
}

/**
 * One value. Null is SQL's NULL. A string is the value as Postgres prints it (a boolean is
 * `true` or `false`), and may be empty.
 */
export type DatabaseCell = string | null | DatabaseCellCut | DatabaseCellBytes;

export const DATABASE_FILTER_OPS = ["contains", "equals"] as const;
export type DatabaseFilterOp = (typeof DATABASE_FILTER_OPS)[number];

/**
 * `GET /sessions/:dir/database/tables/:schema/:table/rows`. Query: `offset`, `sort` and
 * `dir` (`asc`, `desc`), `filter_column`, `filter_op` and `filter_value`.
 */
export interface DatabaseRowsResponse {
    columns: DatabaseColumn[];
    /** True when the table has more than `DATABASE_COLUMNS_MAX` columns. */
    columns_cut: boolean;
    /**
     * The columns that name one row: the primary key, or `ctid` (the row's place in the
     * table's file) for a table without one, or none for a view.
     */
    key: string[];
    /** At most `DATABASE_PAGE_ROWS` rows; one cell per column. */
    rows: DatabaseCell[][];
    /** Each row's values of `key`, as text; a row's is empty when `key` is. */
    row_keys: string[][];
    offset: number;
    /** True when a row follows the last one of this page. */
    more: boolean;
    /** True when rows were left out to keep the answer under `DATABASE_ANSWER_BYTES_MAX`. */
    rows_cut: boolean;
}

/** `GET /sessions/:dir/database/tables/:schema/:table/row`: pairs of `column` and `value`. */
export interface DatabaseRowResponse {
    columns: DatabaseColumn[];
    /** The first row whose columns equal the values, whole; null when there is none. */
    row: DatabaseCell[] | null;
}

/** `GET /sessions/:dir/database/tables/:schema/:table/count`. */
export interface DatabaseCountResponse {
    count: number;
}

/** `POST /sessions/:dir/database/query`. */
export interface DatabaseQueryRequest {
    sql: string;
}

export interface DatabaseQueryColumn {
    name: string;
    kind: DatabaseValueKind;
    secret: boolean;
}

/** The statement ran, or Postgres refused it: then `error` is Postgres's sentence. */
export interface DatabaseQueryResponse {
    error: string | null;
    /** Milliseconds from the statement's start to its answer. */
    ms: number;
    columns: DatabaseQueryColumn[];
    /** At most `DATABASE_QUERY_ROWS_MAX` rows. */
    rows: DatabaseCell[][];
    /** True when the result has more rows, or rows were left out for the answer's size. */
    rows_cut: boolean;
}

/** Words of a column's name that mark a secret. */
const SECRET_COLUMN_WORDS: readonly string[] = [
    "password", "passwd", "secret", "token", "hash", "salt", "apikey",
];

/** Pairs of words that do: `api_key`, `private_key`, `access_key`. */
const SECRET_COLUMN_KEYS: readonly string[] = ["api", "private", "access"];

/**
 * True when a column's name looks like a secret's. It is `is_secret_name` (`redact.ts`) for
 * a column: that one reads the suffix of an environment variable, this one reads the words
 * of a name in any case (`password_hash`, `apiKey`, `reset-token`), so `hashtags` and
 * `tokens_used` are not secrets.
 */
export function is_secret_column(name: string): boolean {
    const words = name
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .toLowerCase()
        .split(/[^a-z0-9]+/);
    return words.some((word, index) => (
        SECRET_COLUMN_WORDS.includes(word)
        || (word === "key" && SECRET_COLUMN_KEYS.includes(words[index - 1] ?? ""))
    ));
}

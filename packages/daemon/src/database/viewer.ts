// The reads of the database viewer (docs/DAEMON_API.md, "The database viewer"): the session's
// own database on the server its stack spec names. Read-only is held by Postgres, not by
// this file: every request opens a connection of its own whose default is a read-only
// transaction, with a statement and a lock timeout, runs inside `BEGIN READ ONLY` and closes
// the connection, which ends the transaction. Nothing is pooled and nothing stays connected,
// so the viewer never holds the database against a drop or a clone.
import { existsSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import {
    DATABASE_ANSWER_BYTES_MAX,
    DATABASE_CELL_CHARS_MAX,
    DATABASE_COLUMNS_MAX,
    DATABASE_CONNECT_MS,
    DATABASE_LOCK_MS,
    DATABASE_PAGE_ROWS,
    DATABASE_QUERY_ROWS_MAX,
    DATABASE_RUNNING_MAX,
    DATABASE_STATEMENT_MS,
    DATABASE_TABLES_MAX,
    DATABASE_VALUE_CHARS_MAX,
    DATABASE_WAITING_MAX,
    is_secret_column,
} from "@spinner/protocol";
import type {
    DatabaseColumn,
    DatabaseCountResponse,
    DatabaseQueryResponse,
    DatabaseResponse,
    DatabaseRowResponse,
    DatabaseRowsResponse,
    DatabaseTable,
    SessionSummary,
} from "@spinner/protocol";
import { assert_identifier, server_address, type ServerAddress } from "../stack/postgres.js";
import { SESSION_SPEC, read_session_spec, session_db } from "../stack/runner.js";
import {
    ROW_PLACE,
    count_statement,
    fit_rows,
    grid_cell,
    page_statement,
    result_cell,
    row_statement,
    value_kind,
    type PageAsk,
    type Statement,
    type TableFacts,
} from "./sql.js";

/** A request the viewer does not answer; `message` is one sentence for the panel. */
export class DatabaseRefusal extends Error {
    constructor(
        message: string,
        readonly status: 400 | 404 | 409 | 429 | 502,
    ) {
        super(message);
    }
}

/** The session's database: where it is and what it is called. */
interface Target {
    address: ServerAddress;
    database: string;
}

/**
 * The database of the session, or null when it has none: no stack spec (a session with no
 * project and no stack of its own) or a spec without a `database` block.
 */
function target_of(summary: SessionSummary): Target | null {
    if (!existsSync(join(summary.path, SESSION_SPEC))) {
        return null;
    }
    const { spec } = read_session_spec(summary);
    if (spec.database === undefined) {
        return null;
    }
    const database = session_db(summary.session.id);
    assert_identifier(database);
    return { address: server_address(spec.database), database };
}

function server_of(target: Target): string {
    return `${target.address.host}:${target.address.port}`;
}

/** Postgres's code for a database that does not exist. */
const NO_SUCH_DATABASE = "3D000";

/** The client waits this much longer than Postgres's own timeout before it gives up. */
const CLIENT_GRACE_MS = 2_000;
/** A server that does not close its side is left after this long. */
const END_WAIT_MS = 1_000;

/** Every value arrives as the text Postgres prints, whatever its type. */
const AS_TEXT: pg.CustomTypesConfig = {
    getTypeParser: () => (value: string | Buffer) => value.toString(),
};

/**
 * Statements at one time on one database: `DATABASE_RUNNING_MAX` run, at most
 * `DATABASE_WAITING_MAX` wait for a turn, and the next is refused.
 */
class Turns {
    private running = 0;
    private readonly waiting: (() => void)[] = [];

    get idle(): boolean {
        return this.running === 0;
    }

    async take<Answer>(work: () => Promise<Answer>): Promise<Answer> {
        if (this.running < DATABASE_RUNNING_MAX) {
            this.running += 1;
        } else {
            if (this.waiting.length >= DATABASE_WAITING_MAX) {
                throw new DatabaseRefusal(
                    "The database viewer has too many reads of this database waiting; " +
                        "try again in a moment.",
                    429,
                );
            }
            // The one that finishes hands its turn over, so `running` stays as it is.
            await new Promise<void>((resolve) => this.waiting.push(resolve));
        }
        try {
            return await work();
        } finally {
            const next = this.waiting.shift();
            if (next === undefined) {
                this.running -= 1;
            } else {
                next();
            }
        }
    }
}

/** One entry per database with a read in flight; an idle one is removed. */
const turns = new Map<string, Turns>();

async function in_turn<Answer>(target: Target, work: () => Promise<Answer>): Promise<Answer> {
    const key = `${server_of(target)}/${target.database}`;
    const held = turns.get(key) ?? new Turns();
    turns.set(key, held);
    try {
        return await held.take(work);
    } finally {
        if (held.idle) {
            turns.delete(key);
        }
    }
}

function end_quietly(client: pg.Client): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, END_WAIT_MS);
        client.end().catch(() => {}).finally(() => {
            clearTimeout(timer);
            resolve();
        });
    });
}

/**
 * Runs `work` on a connection of its own, inside a read-only transaction. The settings are
 * startup options, so no statement of the connection runs without them. The first `SELECT`
 * takes the transaction's snapshot: after it Postgres refuses to make the transaction
 * read-write ("transaction read-write mode must be set before any query").
 */
async function read_only<Answer>(
    target: Target, work: (client: pg.Client) => Promise<Answer>,
): Promise<Answer> {
    const client = new pg.Client({
        host: target.address.host,
        port: target.address.port,
        user: target.address.user,
        password: target.address.password,
        database: target.database,
        application_name: "spinner database viewer",
        connectionTimeoutMillis: DATABASE_CONNECT_MS,
        query_timeout: DATABASE_STATEMENT_MS + CLIENT_GRACE_MS,
        types: AS_TEXT,
        options:
            "-c default_transaction_read_only=on " +
            `-c statement_timeout=${DATABASE_STATEMENT_MS} ` +
            `-c lock_timeout=${DATABASE_LOCK_MS}`,
    });
    // A connection the server ends is an event of the client; the statement's own promise
    // already carries the failure.
    client.on("error", () => {});
    return in_turn(target, async () => {
        await client.connect();
        try {
            await client.query("BEGIN READ ONLY");
            await client.query("SELECT 1");
            return await work(client);
        } finally {
            await end_quietly(client);
        }
    });
}

/** Postgres's own sentence for a statement it refused, or null for any other failure. */
function postgres_sentence(error: unknown): string | null {
    return error instanceof pg.DatabaseError ? error.message : null;
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Why a connection failed, without the user or the password. */
function unreachable_sentence(target: Target, error: unknown): string {
    const where = `The Postgres server at ${server_of(target)}`;
    const said = postgres_sentence(error);
    if (said !== null) {
        return `${where} answered: ${said}`;
    }
    const reason = describe(error);
    if (reason.includes("timeout")) {
        return `${where} did not answer within ${DATABASE_CONNECT_MS / 1000} s.`;
    }
    return `${where} does not answer (${reason}).`;
}

function is_absent(error: unknown): boolean {
    return error instanceof pg.DatabaseError && error.code === NO_SUCH_DATABASE;
}

/** True for a failure of the connection, not of a statement on it. */
function connect_failed(error: unknown): boolean {
    return !(error instanceof pg.DatabaseError)
        // Classes 08 (connection), 28 (authorization) and 53 (too many connections).
        || /^(08|28|53)/.test(error.code ?? "");
}

/** The session's database, or the refusal of a session that has none. */
function target_or_refuse(summary: SessionSummary): Target {
    const target = target_of(summary);
    if (target === null) {
        throw new DatabaseRefusal(`${summary.dir} has no database.`, 409);
    }
    return target;
}

/**
 * The refusal for a failure that is not a statement's own: a database that is not there is
 * a 409, a server that does not answer a 502. Null for a statement Postgres refused.
 */
function connection_refusal(target: Target, error: unknown): DatabaseRefusal | null {
    if (error instanceof DatabaseRefusal) {
        return error;
    }
    if (is_absent(error)) {
        return new DatabaseRefusal(`The database ${target.database} is not made yet.`, 409);
    }
    return connect_failed(error)
        ? new DatabaseRefusal(unreachable_sentence(target, error), 502)
        : null;
}

/** The grid's reads: a statement Postgres refused is a 400 with its sentence. */
async function grid_read<Answer>(
    summary: SessionSummary, work: (client: pg.Client) => Promise<Answer>,
): Promise<Answer> {
    const target = target_or_refuse(summary);
    try {
        return await read_only(target, work);
    } catch (error) {
        throw connection_refusal(target, error) ?? new DatabaseRefusal(describe(error), 400);
    }
}

async function rows_of(client: pg.Client, statement: Statement): Promise<(string | null)[][]> {
    const result = await client.query<(string | null)[]>({
        text: statement.text,
        values: statement.values,
        rowMode: "array",
    });
    return result.rows;
}

/**
 * What the viewer lists: tables, partitioned tables, views and materialized views the user
 * may read, outside Postgres's own schemas, and neither made by an extension nor in a
 * schema an extension made. A partition shows as its parent.
 */
const LISTED =
    "c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition " +
    "AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%' " +
    "AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT') " +
    "AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.deptype = 'e' AND (" +
    "(d.classid = 'pg_class'::regclass AND d.objid = c.oid) OR " +
    "(d.classid = 'pg_namespace'::regclass AND d.objid = n.oid)))";

const TABLES_SQL =
    "SELECT n.nspname, c.relname, c.relkind, c.reltuples::bigint::text " +
    "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
    `WHERE ${LISTED} ORDER BY n.nspname, c.relname LIMIT ${DATABASE_TABLES_MAX + 1}`;

function table_of(row: (string | null)[]): DatabaseTable {
    const [schema, name, relkind, estimate] = row;
    const kind = relkind === "v" || relkind === "m" ? "view" : "table";
    // Postgres keeps -1 for a table it has not analyzed yet, and a view has no rows of its own.
    const known = kind === "table" && Number(estimate) >= 0;
    return {
        schema: schema ?? "",
        name: name ?? "",
        kind,
        rows_estimate: known ? Number(estimate) : null,
    };
}

/** The state of the session's database and its tables. Never throws for a state it names. */
export async function database_state(summary: SessionSummary): Promise<DatabaseResponse> {
    const target = target_of(summary);
    const none = { name: null, server: null, error: null, tables: [], tables_cut: false };
    if (target === null) {
        return { state: "none", ...none };
    }
    const found = { ...none, name: target.database, server: server_of(target) };
    try {
        const rows = await read_only(target, (client) => rows_of(client, {
            text: TABLES_SQL, values: [],
        }));
        return {
            ...found,
            state: "ready",
            tables: rows.slice(0, DATABASE_TABLES_MAX).map(table_of),
            tables_cut: rows.length > DATABASE_TABLES_MAX,
        };
    } catch (error) {
        if (error instanceof DatabaseRefusal) {
            throw error;
        }
        if (is_absent(error)) {
            return { ...found, state: "absent" };
        }
        return { ...found, state: "unreachable", error: unreachable_sentence(target, error) };
    }
}

const RELATION_SQL =
    "SELECT c.oid::text, c.relkind FROM pg_class c " +
    "JOIN pg_namespace n ON n.oid = c.relnamespace " +
    `WHERE n.nspname = $1 AND c.relname = $2 AND ${LISTED}`;

/**
 * Each column with its type, its place in the primary key and the column its foreign key
 * points at (of the foreign key with the fewest columns, when it is part of several).
 */
const COLUMNS_SQL =
    "SELECT a.attname, format_type(a.atttypid, a.atttypmod), " +
    "(CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END)::text, " +
    "array_position(pk.conkey, a.attnum)::text, fk.nspname, fk.relname, fk.attname " +
    "FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid " +
    "LEFT JOIN pg_constraint pk ON pk.conrelid = a.attrelid AND pk.contype = 'p' " +
    "LEFT JOIN LATERAL (" +
    "SELECT fn.nspname, fc.relname, fa.attname FROM pg_constraint k " +
    "JOIN pg_class fc ON fc.oid = k.confrelid " +
    "JOIN pg_namespace fn ON fn.oid = fc.relnamespace " +
    "JOIN pg_attribute fa ON fa.attrelid = k.confrelid " +
    "AND fa.attnum = k.confkey[array_position(k.conkey, a.attnum)] " +
    "WHERE k.conrelid = a.attrelid AND k.contype = 'f' AND a.attnum = ANY (k.conkey) " +
    "ORDER BY cardinality(k.conkey), k.oid LIMIT 1) fk ON true " +
    "WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped " +
    `ORDER BY a.attnum LIMIT ${DATABASE_COLUMNS_MAX + 1}`;

interface Described {
    table: TableFacts;
    columns_cut: boolean;
}

/** The table as the catalog has it, or a 404. The names it returns are the ones SQL gets. */
async function describe_table(client: pg.Client, schema: string, name: string): Promise<Described> {
    const relation = (await rows_of(client, { text: RELATION_SQL, values: [schema, name] }))[0];
    const oid = relation?.[0] ?? null;
    if (relation === undefined || oid === null) {
        throw new DatabaseRefusal(`The database has no table ${schema}.${name}.`, 404);
    }
    const rows = await rows_of(client, { text: COLUMNS_SQL, values: [oid] });
    const columns: DatabaseColumn[] = [];
    const key: [number, string][] = [];
    for (const row of rows.slice(0, DATABASE_COLUMNS_MAX)) {
        const column = row[0] ?? "";
        const key_place = row[3] ?? null;
        if (key_place !== null) {
            key.push([Number(key_place), column]);
        }
        const [schema_to, table_to, column_to] = [row[4] ?? null, row[5] ?? null, row[6] ?? null];
        const referenced = schema_to !== null && table_to !== null && column_to !== null;
        columns.push({
            name: column,
            type: row[1] ?? "",
            kind: value_kind(Number(row[2])),
            primary: key_place !== null,
            references: referenced
                ? { schema: schema_to, table: table_to, column: column_to }
                : null,
            secret: is_secret_column(column),
        });
    }
    const primary = key.sort((a, b) => a[0] - b[0]).map(([, column]) => column);
    const is_view = relation[1] === "v" || relation[1] === "m";
    return {
        table: {
            schema,
            name,
            columns,
            key: primary.length > 0 ? primary : is_view ? [] : [ROW_PLACE],
        },
        columns_cut: rows.length > DATABASE_COLUMNS_MAX,
    };
}

function known_column(table: TableFacts, name: string): string {
    const column = table.columns.find((entry) => entry.name === name);
    if (column === undefined) {
        throw new DatabaseRefusal(`${table.schema}.${table.name} has no column ${name}.`, 400);
    }
    return column.name;
}

/** A table's columns and one page of its rows. */
export function table_rows(
    summary: SessionSummary, schema: string, name: string, ask: PageAsk,
): Promise<DatabaseRowsResponse> {
    return grid_read(summary, async (client) => {
        const { table, columns_cut } = await describe_table(client, schema, name);
        const checked: PageAsk = {
            offset: ask.offset,
            sort: ask.sort === null
                ? null
                : { ...ask.sort, column: known_column(table, ask.sort.column) },
            filter: ask.filter === null
                ? null
                : { ...ask.filter, column: known_column(table, ask.filter.column) },
        };
        const read = await rows_of(client, page_statement(table, checked));
        const width = table.columns.length;
        const page = read.slice(0, DATABASE_PAGE_ROWS);
        const cells = page.map((row) => table.columns.map((column, index) => (
            grid_cell(row[index] ?? null, column, DATABASE_CELL_CHARS_MAX)
        )));
        const fitted = fit_rows(cells, DATABASE_ANSWER_BYTES_MAX);
        return {
            columns: table.columns,
            columns_cut,
            key: table.key,
            rows: fitted.rows,
            row_keys: page.slice(0, fitted.rows.length)
                .map((row) => row.slice(width).map((value) => value ?? "")),
            offset: ask.offset,
            more: read.length > DATABASE_PAGE_ROWS,
            rows_cut: fitted.rows_cut,
        };
    });
}

/** One row, whole, by the values of some of its columns (its key, or a foreign key's target). */
export function table_row(
    summary: SessionSummary, schema: string, name: string, pairs: readonly [string, string][],
): Promise<DatabaseRowResponse> {
    return grid_read(summary, async (client) => {
        const { table } = await describe_table(client, schema, name);
        const checked = pairs.map(([column, value]): [string, string] => [
            column === ROW_PLACE && table.key.includes(ROW_PLACE)
                ? ROW_PLACE
                : known_column(table, column),
            value,
        ]);
        const read = (await rows_of(client, row_statement(table, checked)))[0];
        if (read === undefined) {
            return { columns: table.columns, row: null };
        }
        const cells = table.columns.map((column, index) => (
            grid_cell(read[index] ?? null, column, DATABASE_VALUE_CHARS_MAX)
        ));
        return {
            columns: table.columns,
            row: fit_rows([cells], DATABASE_ANSWER_BYTES_MAX).rows[0] ?? null,
        };
    });
}

/** The exact count of a table's rows; Postgres ends it at the statement timeout. */
export function table_count(
    summary: SessionSummary, schema: string, name: string,
): Promise<DatabaseCountResponse> {
    return grid_read(summary, async (client) => {
        const { table } = await describe_table(client, schema, name);
        const read = await rows_of(client, count_statement(table));
        return { count: Number(read[0]?.[0] ?? 0) };
    });
}

/**
 * pg's own query, through the extended protocol with a row limit on the portal. Postgres
 * takes one statement there and refuses a string with two ("cannot insert multiple commands
 * into a prepared statement"), and it stops sending at the limit. pg would ask for the next
 * rows when the portal is suspended; this one ends the read instead.
 */
class BoundedQuery extends pg.Query<(string | null)[]> {
    cut = false;

    /** The portal's row limit; pg reads it as the query's `rows` option. */
    readonly rows = DATABASE_QUERY_ROWS_MAX + 1;

    constructor(text: string, done: (error: Error | undefined, result: BoundedResult) => void) {
        const config: pg.QueryArrayConfig = { text, rowMode: "array", types: AS_TEXT };
        super(config, done);
    }

    handlePortalSuspended(connection: pg.Connection): void {
        this.cut = true;
        connection.sync();
    }
}

type BoundedResult = pg.ResultBuilder<(string | null)[]>;

/** The statement's result, and whether Postgres had more rows than the portal's limit. */
function run_bounded(
    client: pg.Client, text: string,
): Promise<{ result: BoundedResult; cut: boolean }> {
    return new Promise((resolve, reject) => {
        // The callback, not the query's events: the client's own timeout wraps it.
        const query = new BoundedQuery(text, (error, result) => {
            if (error instanceof Error) {
                reject(error);
            } else {
                resolve({ result, cut: query.cut });
            }
        });
        client.query(query);
    });
}

/**
 * The query box: one statement, as he typed it, in the read-only transaction. Unlike the
 * grid's reads, which are this file's own statements with bound values and names from the
 * catalog, the text here is his. Postgres refuses every change to the database's data and
 * schema, for every role. It does not take from a superuser what is not such a change:
 * `COPY … TO PROGRAM`, `COPY … TO` a server file, `lo_export`, `pg_terminate_backend`.
 * The viewer adds no rule of its own on the text (docs/DAEMON_API.md says so): a caller of
 * this route can already read the same user and password in the stack spec.
 */
export async function run_query(
    summary: SessionSummary, sql: string,
): Promise<DatabaseQueryResponse> {
    const target = target_or_refuse(summary);
    const started = performance.now();
    const elapsed = (): number => Math.round(performance.now() - started);
    const empty = { columns: [], rows: [], rows_cut: false };
    try {
        return await read_only(target, async (client) => {
            const { result, cut } = await run_bounded(client, sql);
            const fields = result.fields.slice(0, DATABASE_COLUMNS_MAX);
            const columns = fields.map((field) => ({
                name: field.name,
                kind: value_kind(field.dataTypeID),
                secret: is_secret_column(field.name),
            }));
            const shown = result.rows.slice(0, DATABASE_QUERY_ROWS_MAX);
            const cells = shown.map((row) => columns.map((column, index) => (
                result_cell(row[index] ?? null, column.kind)
            )));
            const fitted = fit_rows(cells, DATABASE_ANSWER_BYTES_MAX);
            const more = cut || result.rows.length > DATABASE_QUERY_ROWS_MAX;
            return {
                error: null,
                ms: elapsed(),
                columns,
                rows: fitted.rows,
                rows_cut: more || fitted.rows_cut,
            };
        });
    } catch (error) {
        const refusal = connection_refusal(target, error);
        if (refusal !== null) {
            throw refusal;
        }
        return { ...empty, error: describe(error), ms: elapsed() };
    }
}

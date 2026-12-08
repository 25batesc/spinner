// Goal: the database viewer reads the session's own database and cannot change it. Each
// read (the tables, a page, a sort, a filter, a row, a count, the query box) answers what
// the database holds, each bound holds, and every write tried through the query box leaves
// the data as it was. Method: a real daemon on port 0 with a temporary home, called with
// `fetch`, against a throwaway Postgres cluster this file starts and stops
// (`test/fixtures/postgres-cluster.ts`); the sessions' stack specs name it as
// `server: external`. The test reads the data again through its own admin connection after
// each write attempt, and at the end compares a checksum of the whole cluster with the one
// taken after seeding. No Docker, and no server that was already on the machine.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    DATABASE_ANSWER_BYTES_MAX,
    DATABASE_CELL_CHARS_MAX,
    DATABASE_CONNECT_MS,
    DATABASE_PAGE_ROWS,
    DATABASE_QUERY_ROWS_MAX,
    DATABASE_STATEMENT_MS,
    type DatabaseCell,
    type DatabaseCountResponse,
    type DatabaseQueryResponse,
    type DatabaseResponse,
    type DatabaseRowResponse,
    type DatabaseRowsResponse,
} from "@spinner/protocol";
import {
    postgres_for_tests, start_cluster, type Cluster,
} from "../../test/fixtures/postgres-cluster.js";
import { resolve_home, type SpinnerHome } from "../home.js";
import { start_daemon, type Daemon } from "../server.js";
import { SESSION_SPEC } from "../stack/runner.js";
import { create_session, write_session } from "../store/session-store.js";

const bin = postgres_for_tests();

/** The password in every spec of this file; no answer and no log line may hold it. */
const PASSWORD = "hunter2-not-for-any-eye";
/** A role that is no superuser, for what Postgres allows a superuser alone. */
const PLAIN_ROLE = "plain_reader";
const PLAYERS = 250;
/** A value with the characters a hand-built statement would trip on. */
const TRICKY = `50% "off" for O'Neil_x \\ end`;
const LONG_NOTE = "long ".repeat(200);

let cluster: Cluster;
let admin: pg.Client;
let root: string;
let home: SpinnerHome;
let daemon: Daemon;
let base: string;
const logged: string[] = [];
/** The session whose database is seeded, read as the cluster's superuser. */
let dir: string;
let db: string;
/** The same schema in a database of its own, read as `PLAIN_ROLE`. */
let plain_dir: string;
let seeded_checksum: string;
let hung: Server;
const hung_sockets: Socket[] = [];

function spec_text(database: string): string {
    return [
        "name: arena",
        "base: main",
        "repos: {}",
        "services:",
        "  web: { image: arena/web, port: 3000 }",
        database,
        "",
    ].join("\n");
}

function external(port: number, user: string): string {
    return [
        "database:",
        "  mode: template",
        "  server: external",
        `  external: { host: 127.0.0.1, port: ${port}, user: ${user}, password: ${PASSWORD} }`,
    ].join("\n");
}

/** A session of the project `arena` whose copy of the stack spec is `text`. */
function session(title: string, text: string): { dir: string; db: string } {
    const summary = create_session(home, { title });
    mkdirSync(join(summary.path, "stack"), { recursive: true });
    writeFileSync(join(summary.path, SESSION_SPEC), text);
    summary.session.project = "arena";
    write_session(summary);
    return { dir: summary.dir, db: `spinner_${summary.session.id}` };
}

/** 80 columns of 300 characters over 100 rows are 2.4 MB, past the answer's bound. */
const WIDE_COLUMNS = 80;

function wide_columns(suffix: string): string {
    const names: string[] = [];
    for (let index = 0; index < WIDE_COLUMNS; index += 1) {
        names.push(`c${index} ${suffix}`.trim());
    }
    return names.join(", ");
}

const SCHEMA = `
    CREATE TABLE players (
        id serial PRIMARY KEY,
        name text NOT NULL,
        email text,
        password_hash text NOT NULL,
        "apiKey" text,
        joined timestamptz NOT NULL,
        active boolean NOT NULL,
        score numeric(8, 2) NOT NULL,
        profile jsonb,
        avatar bytea,
        note text NOT NULL
    );
    CREATE TABLE items (id int PRIMARY KEY, name text NOT NULL, price numeric(8, 2) NOT NULL);
    CREATE TABLE offers (
        id int PRIMARY KEY,
        player_id int NOT NULL REFERENCES players (id),
        item_id int NOT NULL REFERENCES items (id),
        "order" int NOT NULL,
        tokens_used int NOT NULL
    );
    CREATE TABLE "Match Log" ("select" text, "what ""happened""" text, round int);
    CREATE VIEW active_players AS SELECT id, name FROM players WHERE active;
    CREATE SCHEMA audit;
    CREATE TABLE audit.events (id int PRIMARY KEY, what text);
    CREATE TABLE wide (id int PRIMARY KEY, ${wide_columns("text NOT NULL")});
    CREATE SCHEMA vault;
    CREATE TABLE vault.secrets (id int);
    ALTER EXTENSION plpgsql ADD SCHEMA vault;
    CREATE TABLE made_by_extension (id int);
    ALTER EXTENSION plpgsql ADD TABLE made_by_extension;
`;

const SEED = `
    INSERT INTO players (name, email, password_hash, "apiKey", joined, active, score,
        profile, avatar, note)
    SELECT 'player ' || n,
        CASE WHEN n % 5 = 0 THEN NULL ELSE 'p' || n || '@arena.example' END,
        md5('pw' || n), 'key-' || n,
        timestamptz '2026-01-01 00:00:00+00' + n * interval '1 hour',
        n % 2 = 0, n * 1.5, jsonb_build_object('level', n, 'tags', jsonb_build_array('a', 'b')),
        decode(repeat('ab', n), 'hex'), ''
    FROM generate_series(1, ${PLAYERS}) AS n;
    INSERT INTO items SELECT n, 'item ' || n, n * 0.25 FROM generate_series(1, 20) AS n;
    INSERT INTO offers SELECT n, 1 + n % ${PLAYERS}, 1 + n % 20, n, n * 7
        FROM generate_series(1, 300) AS n;
    INSERT INTO "Match Log" SELECT 'round ' || n, 'plain', n FROM generate_series(1, 150) AS n;
    INSERT INTO audit.events VALUES (1, 'seeded');
    INSERT INTO wide SELECT n, ${Array(WIDE_COLUMNS).fill("repeat('w', 300)").join(", ")}
        FROM generate_series(1, 100) AS n;
`;

async function seed(database: string): Promise<void> {
    await admin.query(`CREATE DATABASE "${database}"`);
    const client = new pg.Client({ ...address(), database });
    await client.connect();
    try {
        await client.query("SET timezone = 'UTC'");
        await client.query(SCHEMA);
        await client.query(SEED);
        await client.query(
            "UPDATE players SET note = $1, name = $2 WHERE id = 3", [LONG_NOTE, TRICKY],
        );
        await client.query(
            `INSERT INTO "Match Log" VALUES ($1, $1, 999)`, [TRICKY],
        );
        await client.query("ANALYZE");
        // Made after the analyze: Postgres has no estimate for it yet.
        await client.query("CREATE TABLE fresh (id int)");
        await client.query(`GRANT pg_read_all_data TO ${PLAIN_ROLE}`);
    } finally {
        await client.end();
    }
}

function address(): { host: string; port: number; user: string } {
    return { host: cluster.host, port: cluster.port, user: cluster.user };
}

/** Runs one statement in `database` as the cluster's superuser, outside the viewer. */
async function admin_rows(database: string, sql: string): Promise<string[][]> {
    const client = new pg.Client({ ...address(), database });
    await client.connect();
    try {
        const result = await client.query<string[]>({ text: sql, rowMode: "array" });
        return result.rows;
    } finally {
        await client.end();
    }
}

/**
 * One checksum of everything a statement could change in a database: the rows of every
 * user table (as text, in a fixed order), every relation and column of the catalog outside
 * Postgres's own schemas, and every sequence's place.
 */
async function database_checksum(database: string): Promise<string> {
    const tables = await admin_rows(
        database,
        "SELECT format('%I.%I', schemaname, tablename) FROM pg_tables " +
            "WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1",
    );
    const parts: string[] = [];
    for (const [table] of tables) {
        const rows = await admin_rows(
            database,
            `SELECT md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')), count(*) ` +
                `FROM ${String(table)} AS t`,
        );
        parts.push(`${String(table)}=${String(rows[0]?.[0])}/${String(rows[0]?.[1])}`);
    }
    const catalog = await admin_rows(
        database,
        "SELECT md5(string_agg(concat_ws(':', c.oid, c.relname, c.relkind, a.attname, " +
            "a.atttypid), ',' " +
            "ORDER BY c.oid, a.attnum)) FROM pg_class c " +
            "JOIN pg_namespace n ON n.oid = c.relnamespace " +
            "JOIN pg_attribute a ON a.attrelid = c.oid " +
            "WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'",
    );
    const sequences = await admin_rows(
        database,
        "SELECT string_agg(sequencename || '=' || coalesce(last_value::text, ''), ',' " +
            "ORDER BY sequencename) FROM pg_sequences",
    );
    return [...parts, `catalog=${String(catalog[0]?.[0])}`, `seq=${String(sequences[0]?.[0])}`]
        .join(";");
}

/** The checksum of every database of the cluster, and the list of them and of the roles. */
async function cluster_checksum(): Promise<string> {
    const names = await admin_rows(
        "postgres", "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY 1",
    );
    const roles = await admin_rows(
        "postgres", "SELECT string_agg(rolname, ',' ORDER BY rolname) FROM pg_roles",
    );
    const parts: string[] = [`roles=${String(roles[0]?.[0])}`];
    for (const [name] of names) {
        parts.push(`${String(name)}: ${await database_checksum(String(name))}`);
    }
    return parts.join("\n");
}

async function get<Body>(path: string): Promise<{ status: number; body: Body }> {
    const response = await fetch(`${base}${path}`);
    // SAFETY: each caller names the response type of the route it reads.
    return { status: response.status, body: (await response.json()) as Body };
}

async function state_of(session_dir: string): Promise<DatabaseResponse> {
    const { status, body } = await get<DatabaseResponse>(`/sessions/${session_dir}/database`);
    expect(status).toBe(200);
    return body;
}

function table_path(table: string, schema = "public"): string {
    return `/sessions/${dir}/database/tables/${schema}/${encodeURIComponent(table)}`;
}

async function page(table: string, query = "", schema = "public"): Promise<DatabaseRowsResponse> {
    const { status, body } = await get<DatabaseRowsResponse>(
        `${table_path(table, schema)}/rows${query}`,
    );
    expect(status).toBe(200);
    return body;
}

/** The cells of one column of a page, by the column's name. */
function column_of(body: DatabaseRowsResponse, name: string): DatabaseCell[] {
    const index = body.columns.findIndex((column) => column.name === name);
    expect(index).toBeGreaterThanOrEqual(0);
    return body.rows.map((row) => row[index] ?? null);
}

async function refusal(path: string): Promise<string> {
    const { status, body } = await get<{ error: string }>(path);
    return `${status} ${body.error}`;
}

async function query(sql: string, session_dir = dir): Promise<DatabaseQueryResponse> {
    const response = await fetch(`${base}/sessions/${session_dir}/database/query`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sql }),
    });
    expect(response.status).toBe(200);
    // SAFETY: the route answers a `DatabaseQueryResponse` with 200.
    return (await response.json()) as DatabaseQueryResponse;
}

describe.skipIf(bin === null)("the database viewer", () => {
    beforeAll(async () => {
        // SAFETY: `skipIf` skips this block when `bin` is null.
        cluster = await start_cluster(bin as string);
        admin = new pg.Client({ ...address(), database: "postgres" });
        await admin.connect();
        await admin.query(`CREATE ROLE ${PLAIN_ROLE} LOGIN`);
        root = mkdtempSync(join(tmpdir(), "spinner-database-"));
        home = resolve_home({ SPINNER_HOME: join(root, "home"), SPINNER_SESSION_IDS: "home" });
        mkdirSync(home.root);
        ({ dir, db } = session("Arena", spec_text(external(cluster.port, cluster.user))));
        await seed(db);
        const plain = session(
            "Arena as a plain role", spec_text(external(cluster.port, PLAIN_ROLE)),
        );
        plain_dir = plain.dir;
        await seed(plain.db);
        seeded_checksum = await cluster_checksum();
        // A server that takes the connection and never says a word.
        hung = createServer((socket) => hung_sockets.push(socket));
        await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve));
        daemon = await start_daemon({
            home,
            port: 0,
            log: (line) => logged.push(line),
            poll_seconds: 0,
            gh: () => Promise.reject(new Error("no gh in tests")),
            notify: async () => {},
            ui_dir: null,
            observe_interval_ms: 60_000,
        });
        base = `http://127.0.0.1:${daemon.port}`;
    }, 120_000);

    afterAll(async () => {
        await daemon?.close();
        await admin?.end();
        for (const socket of hung_sockets) {
            socket.destroy();
        }
        hung?.close();
        cluster?.stop();
        if (root !== undefined) {
            rmSync(root, { recursive: true, force: true });
        }
    }, 60_000);

    describe("the tables", () => {
        it("lists the user tables and views by schema, with the planner's estimates", async () => {
            const body = await state_of(dir);
            expect(body).toMatchObject({
                state: "ready",
                name: db,
                server: `127.0.0.1:${cluster.port}`,
                error: null,
                tables_cut: false,
            });
            expect(body.tables).toEqual([
                { schema: "audit", name: "events", kind: "table", rows_estimate: 1 },
                { schema: "public", name: "Match Log", kind: "table", rows_estimate: 151 },
                { schema: "public", name: "active_players", kind: "view", rows_estimate: null },
                { schema: "public", name: "fresh", kind: "table", rows_estimate: null },
                { schema: "public", name: "items", kind: "table", rows_estimate: 20 },
                { schema: "public", name: "offers", kind: "table", rows_estimate: 300 },
                { schema: "public", name: "players", kind: "table", rows_estimate: PLAYERS },
                { schema: "public", name: "wide", kind: "table", rows_estimate: 100 },
            ]);
        });

        it("shows nothing of Postgres's own schemas or of an extension", async () => {
            const { tables } = await state_of(dir);
            const names = tables.map((table) => `${table.schema}.${table.name}`);
            expect(names.some((name) => /^(pg_|information_schema)/.test(name))).toBe(false);
            expect(names).not.toContain("vault.secrets");
            expect(names).not.toContain("public.made_by_extension");
            expect(await refusal(`${table_path("secrets", "vault")}/rows`))
                .toBe("404 The database has no table vault.secrets.");
            expect(await refusal(`${table_path("pg_class", "pg_catalog")}/rows`))
                .toBe("404 The database has no table pg_catalog.pg_class.");
        });

        it("counts a table exactly when asked", async () => {
            const { status, body } = await get<DatabaseCountResponse>(
                `${table_path("Match Log")}/count`,
            );
            expect(status).toBe(200);
            expect(body).toEqual({ count: 151 });
        });
    });

    describe("a page of rows", () => {
        it("is 100 rows in the key's order, and the next page follows it", async () => {
            const first = await page("players");
            expect(first.rows).toHaveLength(DATABASE_PAGE_ROWS);
            expect(first.key).toEqual(["id"]);
            expect(first.more).toBe(true);
            expect(column_of(first, "id").slice(0, 3)).toEqual(["1", "2", "3"]);
            expect(first.row_keys[99]).toEqual(["100"]);
            const second = await page("players", "?offset=100");
            expect(column_of(second, "id")[0]).toBe("101");
            const last = await page("players", "?offset=200");
            expect(last.rows).toHaveLength(PLAYERS - 200);
            expect(last.more).toBe(false);
        });

        it("names each column's type, key, foreign key and secret", async () => {
            const offers = await page("offers");
            expect(offers.columns).toEqual([
                {
                    name: "id", type: "integer", kind: "number", primary: true,
                    references: null, secret: false,
                },
                {
                    name: "player_id", type: "integer", kind: "number", primary: false,
                    references: { schema: "public", table: "players", column: "id" },
                    secret: false,
                },
                {
                    name: "item_id", type: "integer", kind: "number", primary: false,
                    references: { schema: "public", table: "items", column: "id" },
                    secret: false,
                },
                {
                    name: "order", type: "integer", kind: "number", primary: false,
                    references: null, secret: false,
                },
                {
                    name: "tokens_used", type: "integer", kind: "number", primary: false,
                    references: null, secret: false,
                },
            ]);
            const players = await page("players");
            const secrets = players.columns.filter((column) => column.secret);
            expect(secrets.map((column) => column.name)).toEqual(["password_hash", "apiKey"]);
            const types = Object.fromEntries(players.columns.map((c) => [c.name, c.type]));
            expect(types).toMatchObject({
                joined: "timestamp with time zone",
                score: "numeric(8,2)",
                profile: "jsonb",
                avatar: "bytea",
            });
        });

        it("draws each kind of value as Postgres prints it", async () => {
            const body = await page("players", "?filter_column=id&filter_op=equals&filter_value=5");
            expect(body.rows).toHaveLength(1);
            const row = Object.fromEntries(
                body.columns.map((column, index) => [column.name, body.rows[0]?.[index]]),
            );
            expect(row).toMatchObject({
                id: "5",
                email: null,
                active: "false",
                score: "7.50",
                profile: '{"tags": ["a", "b"], "level": 5}',
                avatar: { bytes: 5 },
                note: "",
            });
            // The daemon's connection has the server's time zone, whatever it is.
            expect(row["joined"]).toMatch(/^2026-01-01 \d\d:00:00[+-]\d\d/);
        });

        it("cuts a long cell at 300 characters and reads it whole in the opened row", async () => {
            const body = await page("players", "?filter_column=id&filter_op=equals&filter_value=3");
            const [note] = column_of(body, "note");
            expect(note).toEqual({ cut: LONG_NOTE.slice(0, DATABASE_CELL_CHARS_MAX) });
            const opened = await get<DatabaseRowResponse>(
                `${table_path("players")}/row?column=id&value=3`,
            );
            expect(opened.status).toBe(200);
            const index = opened.body.columns.findIndex((column) => column.name === "note");
            expect(opened.body.row?.[index]).toBe(LONG_NOTE);
        });

        it("sorts by a column, then reversed, with the nulls last", async () => {
            const up = await page("players", "?sort=score&dir=asc");
            expect(column_of(up, "score").slice(0, 2)).toEqual(["1.50", "3.00"]);
            const down = await page("players", "?sort=score&dir=desc");
            expect(column_of(down, "score").slice(0, 2)).toEqual(["375.00", "373.50"]);
            const emails = await page("players", "?sort=email&dir=desc&offset=200");
            expect(column_of(emails, "email").at(-1)).toBeNull();
        });

        it("follows a foreign key to the row it names", async () => {
            const offers = await page("offers");
            const reference = offers.columns[1]?.references;
            const value = column_of(offers, "player_id")[0];
            expect(reference).toEqual({ schema: "public", table: "players", column: "id" });
            expect(value).toBe("2");
            const target = await get<DatabaseRowResponse>(
                `${table_path("players")}/row?column=id&value=2`,
            );
            const name = target.body.columns.findIndex((column) => column.name === "name");
            expect(target.body.row?.[name]).toBe("player 2");
            const gone = await get<DatabaseRowResponse>(
                `${table_path("players")}/row?column=id&value=99999`,
            );
            expect(gone.body.row).toBeNull();
        });

        it("refuses a column the table does not have, and an offset past the bound", async () => {
            expect(await refusal(`${table_path("players")}/rows?sort=nope`))
                .toBe("400 public.players has no column nope.");
            expect(await refusal(
                `${table_path("players")}/rows?filter_column=${encodeURIComponent('x" OR 1=1 --')}`,
            )).toBe('400 public.players has no column x" OR 1=1 --.');
            expect(await refusal(`${table_path("players")}/rows?offset=100001`))
                .toMatch(/^400 `offset` must be a whole number from 0 to 100000/);
            expect(await refusal(`${table_path("players")}/row?column=id&value=abc`))
                .toBe('400 invalid input syntax for type integer: "abc"');
        });
    });

    describe("the filter", () => {
        it("finds what contains a text, in any case", async () => {
            const body = await page("items", "?filter_column=name&filter_value=ITEM%201");
            // item 1 and item 10 to item 19.
            expect(body.rows).toHaveLength(11);
        });

        it("finds what equals a text", async () => {
            const body = await page(
                "items", "?filter_column=name&filter_op=equals&filter_value=item%201",
            );
            expect(column_of(body, "id")).toEqual(["1"]);
        });

        it("takes a quote, a percent sign, an underscore and a backslash as text", async () => {
            const value = encodeURIComponent(TRICKY);
            const equal = await page(
                "players", `?filter_column=name&filter_op=equals&filter_value=${value}`,
            );
            expect(column_of(equal, "id")).toEqual(["3"]);
            const part = encodeURIComponent(`% "off" for O'Neil_x \\`);
            const contains = await page("players", `?filter_column=name&filter_value=${part}`);
            expect(column_of(contains, "id")).toEqual(["3"]);
            // A percent sign is not a wildcard, and an underscore is not any character.
            const percent = await page("players", "?filter_column=name&filter_value=%25");
            expect(percent.rows).toHaveLength(1);
            const underscore = await page("players", "?filter_column=name&filter_value=r_1");
            expect(underscore.rows).toHaveLength(0);
        });

        it("reads a column named like a keyword", async () => {
            const body = await page(
                "offers", "?filter_column=order&filter_op=equals&filter_value=7&sort=order",
            );
            expect(column_of(body, "id")).toEqual(["7"]);
        });

        it("reads a table with a capital and a space, and its quoted columns", async () => {
            const body = await page(
                "Match Log",
                `?filter_column=${encodeURIComponent('what "happened"')}` +
                    `&filter_op=equals&filter_value=${encodeURIComponent(TRICKY)}&sort=select`,
            );
            expect(body.columns.map((column) => column.name))
                .toEqual(["select", 'what "happened"', "round"]);
            expect(body.rows).toEqual([[TRICKY, TRICKY, "999"]]);
        });
    });

    describe("a table without a primary key", () => {
        it("pages by the row's place, and opens a row by it", async () => {
            const first = await page("Match Log");
            expect(first.key).toEqual(["ctid"]);
            expect(first.rows).toHaveLength(DATABASE_PAGE_ROWS);
            const second = await page("Match Log", "?offset=100");
            expect(second.rows).toHaveLength(51);
            const rounds = [...column_of(first, "round"), ...column_of(second, "round")];
            expect(new Set(rounds).size).toBe(151);
            const place = first.row_keys[4]?.[0] ?? "";
            expect(place).toBe("(0,5)");
            const opened = await get<DatabaseRowResponse>(
                `${table_path("Match Log")}/row?column=ctid&value=${encodeURIComponent(place)}`,
            );
            expect(opened.body.row).toEqual(["round 5", "plain", "5"]);
        });

        it("reads a view, which has no key", async () => {
            const body = await page("active_players", "?sort=id");
            expect(body.key).toEqual([]);
            expect(body.row_keys[0]).toEqual([]);
            expect(column_of(body, "id").slice(0, 2)).toEqual(["2", "4"]);
        });
    });

    describe("the bound on one answer", () => {
        it("cuts cells before it leaves out rows", async () => {
            const body = await page("wide");
            const bytes = Buffer.byteLength(JSON.stringify(body.rows), "utf8");
            expect(bytes).toBeLessThanOrEqual(DATABASE_ANSWER_BYTES_MAX);
            expect(body.rows).toHaveLength(DATABASE_PAGE_ROWS);
            expect(body.rows_cut).toBe(false);
            const cell = body.rows[0]?.[1];
            expect(cell).toEqual({ cut: "w".repeat(244) });
        });

        it("cuts one huge value of a query's result", async () => {
            const body = await query("select repeat('x', 3000000) as big, 1 as one");
            expect(body.error).toBeNull();
            expect(Buffer.byteLength(JSON.stringify(body.rows), "utf8"))
                .toBeLessThanOrEqual(DATABASE_ANSWER_BYTES_MAX);
            expect(body.rows).toEqual([[{ cut: "x".repeat(1_000_000) }, "1"]]);
        });
    });

    describe("the query box", () => {
        it("runs a select and says how long it took", async () => {
            const body = await query(
                "select id, name, active, avatar, password_hash from players where id = 2",
            );
            expect(body.error).toBeNull();
            expect(body.columns).toEqual([
                { name: "id", kind: "number", secret: false },
                { name: "name", kind: "text", secret: false },
                { name: "active", kind: "boolean", secret: false },
                { name: "avatar", kind: "bytes", secret: false },
                { name: "password_hash", kind: "text", secret: true },
            ]);
            expect(body.rows)
                .toEqual([["2", "player 2", "true", { bytes: 2 }, expect.any(String)]]);
            expect(body.rows_cut).toBe(false);
            expect(body.ms).toBeGreaterThanOrEqual(0);
            expect(body.ms).toBeLessThan(DATABASE_STATEMENT_MS);
        });

        it("shows 200 rows of a longer result and says that it has more", async () => {
            const body = await query("select * from generate_series(1, 100000)");
            expect(body.rows).toHaveLength(DATABASE_QUERY_ROWS_MAX);
            expect(body.rows_cut).toBe(true);
            const exact = await query(
                `select * from generate_series(1, ${DATABASE_QUERY_ROWS_MAX})`,
            );
            expect(exact.rows).toHaveLength(DATABASE_QUERY_ROWS_MAX);
            expect(exact.rows_cut).toBe(false);
        });

        it("answers Postgres's sentence for a statement that does not parse", async () => {
            const body = await query("selec 1");
            expect(body.error).toBe('syntax error at or near "selec"');
            expect(body.rows).toEqual([]);
        });

        it("explains and shows, which read", async () => {
            expect((await query("explain select * from items")).error).toBeNull();
            expect((await query("show transaction_read_only")).rows).toEqual([["on"]]);
        });

        const READ_ONLY = "in a read-only transaction";
        it.each([
            [
                "insert", "insert into items values (99, 'x', 1)",
                `cannot execute INSERT ${READ_ONLY}`,
            ],
            ["update", "update players set name = 'x'", `cannot execute UPDATE ${READ_ONLY}`],
            ["delete", "delete from offers", `cannot execute DELETE ${READ_ONLY}`],
            ["drop", "drop table offers", `cannot execute DROP TABLE ${READ_ONLY}`],
            ["create", "create table made (id int)", `cannot execute CREATE TABLE ${READ_ONLY}`],
            ["truncate", "truncate items cascade", `cannot execute TRUNCATE TABLE ${READ_ONLY}`],
            [
                "with … delete … returning",
                "with gone as (delete from offers returning *) select count(*) from gone",
                // Postgres names the statement's outer command.
                `cannot execute SELECT ${READ_ONLY}`,
            ],
            [
                "insert … returning",
                "insert into items values (98, 'y', 1) returning *",
                `cannot execute INSERT ${READ_ONLY}`,
            ],
            ["a sequence's next value", "select nextval('players_id_seq')",
                `cannot execute nextval() ${READ_ONLY}`],
            [
                "create database", "create database made",
                `cannot execute CREATE DATABASE ${READ_ONLY}`,
            ],
            ["create role", "create role made", `cannot execute CREATE ROLE ${READ_ONLY}`],
            [
                "a transaction made read-write",
                "set transaction read write",
                "transaction read-write mode must be set before any query",
            ],
            [
                "the same through a function",
                "select set_config('transaction_read_only', 'off', true)",
                "transaction read-write mode must be set before any query",
            ],
            [
                "a block that commits and writes",
                "do $$ begin set default_transaction_read_only = off; commit; " +
                    "insert into items values (97, 'z', 1); end $$",
                "invalid transaction termination",
            ],
            [
                "a block that writes",
                "do $$ begin delete from offers; end $$",
                `cannot execute DELETE ${READ_ONLY}`,
            ],
            [
                "two statements in one string",
                "select 1; delete from offers",
                "cannot insert multiple commands into a prepared statement",
            ],
            [
                "a commit, then a write",
                "commit; delete from offers",
                "cannot insert multiple commands into a prepared statement",
            ],
        ])("refuses %s with Postgres's sentence and changes nothing", async (_name, sql, said) => {
            const before = await database_checksum(db);
            const body = await query(sql);
            expect(body.error).toBe(said);
            expect(body.rows).toEqual([]);
            expect(await database_checksum(db)).toBe(before);
        });

        it("is ended by Postgres at the statement timeout", async () => {
            const started = Date.now();
            const body = await query("select pg_sleep(10)");
            expect(body.error).toBe("canceling statement due to statement timeout");
            expect(Date.now() - started).toBeLessThan(DATABASE_STATEMENT_MS + 3_000);
        });

        it("as a role that is no superuser, cannot run a program on the server", async () => {
            const body = await query("copy (select 1) to program 'true'", plain_dir);
            expect(body.error).toBe("permission denied to COPY to or from an external program");
            const read = await query("select count(*) from players", plain_dir);
            expect(read.rows).toEqual([[String(PLAYERS)]]);
            const write = await query("delete from offers", plain_dir);
            expect(write.error).toBe(`cannot execute DELETE ${READ_ONLY}`);
        });

        // Read-only is the database's data and schema. What Postgres lets a superuser do
        // outside them it lets him do here too; these two pin that fact instead of hiding it.
        it("as a superuser, runs a server-side program; the database is unchanged", async () => {
            const before = await database_checksum(db);
            // The program must read what Postgres sends it. `true` ends at once, and on
            // Linux Postgres then sometimes answers "could not close pipe to external
            // command" (the test failed so in CI, 2026-12-08, after two green runs).
            const body = await query("copy (select 1) to program 'cat > /dev/null'");
            expect(body.error).toBeNull();
            expect(await database_checksum(db)).toBe(before);
        });

        it("as a superuser, copies to a server file, and the database is unchanged", async () => {
            const before = await database_checksum(db);
            const file = join(cluster.dir, "copied.txt");
            const body = await query(`copy (select name from items where id = 1) to '${file}'`);
            expect(body.error).toBeNull();
            expect(existsSync(file)).toBe(true);
            expect(await database_checksum(db)).toBe(before);
        });

        it("refuses a body without a statement, and a statement that is too long", async () => {
            const post = async (body: string): Promise<string> => {
                const response = await fetch(`${base}/sessions/${dir}/database/query`, {
                    method: "POST", headers: { "content-type": "application/json" }, body,
                });
                // SAFETY: every refusal of the daemon is an `ErrorResponse`.
                const { error } = (await response.json()) as { error: string };
                return `${response.status} ${error}`;
            };
            expect(await post("{}")).toBe("400 The body must be JSON with `sql`, one statement.");
            expect(await post(JSON.stringify({ sql: `select '${"x".repeat(10_000)}'` })))
                .toBe("400 The statement is longer than 10000 characters.");
        });
    });

    describe("a session without a database to read", () => {
        it("says `none` for a stack spec without a database block", async () => {
            const bare = session("No database", spec_text(""));
            expect(await state_of(bare.dir)).toEqual({
                state: "none", name: null, server: null, error: null, tables: [],
                tables_cut: false,
            });
            expect(await refusal(`/sessions/${bare.dir}/database/tables/public/items/rows`))
                .toBe(`409 ${bare.dir} has no database.`);
        });

        it("says `none` for a session with no project", async () => {
            const summary = create_session(home, { title: "No project" });
            expect((await state_of(summary.dir)).state).toBe("none");
        });

        it("says `absent` while the database is not made yet", async () => {
            const early = session("Not spun up", spec_text(external(cluster.port, cluster.user)));
            expect(await state_of(early.dir)).toEqual({
                state: "absent", name: early.db, server: `127.0.0.1:${cluster.port}`,
                error: null, tables: [], tables_cut: false,
            });
            expect(await refusal(`/sessions/${early.dir}/database/tables/public/items/rows`))
                .toBe(`409 The database ${early.db} is not made yet.`);
        });

        it("answers 404 for a session that is not there", async () => {
            expect(await refusal("/sessions/s999-nope/database")).toBe("404 no session s999-nope");
        });

        it("says `unreachable` for a port nothing listens on", async () => {
            // The hung server's port is taken; the one it frees at the end is not known yet,
            // so this asks the system for a port and closes it again.
            const probe = createServer();
            await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
            // SAFETY: a TCP server that listens has an `AddressInfo`.
            const { port } = probe.address() as AddressInfo;
            await new Promise<void>((resolve) => probe.close(() => resolve()));
            const closed = session("Closed port", spec_text(external(port, cluster.user)));
            const body = await state_of(closed.dir);
            expect(body.state).toBe("unreachable");
            expect(body.error).toMatch(
                new RegExp(`^The Postgres server at 127\\.0\\.0\\.1:${port} does not answer \\(`),
            );
            expect(body.error).not.toContain(PASSWORD);
        });

        it("gives up on a server that does not answer, after the connect timeout", async () => {
            // SAFETY: a TCP server that listens has an `AddressInfo`.
            const { port } = hung.address() as AddressInfo;
            const silent = session("Silent server", spec_text(external(port, cluster.user)));
            const started = Date.now();
            const body = await state_of(silent.dir);
            const took = Date.now() - started;
            expect(body).toMatchObject({
                state: "unreachable",
                error: `The Postgres server at 127.0.0.1:${port} did not answer within 3 s.`,
            });
            expect(took).toBeGreaterThanOrEqual(DATABASE_CONNECT_MS - 100);
            expect(took).toBeLessThan(DATABASE_CONNECT_MS + 3_000);
            expect(await refusal(`/sessions/${silent.dir}/database/tables/public/items/rows`))
                .toBe(`502 The Postgres server at 127.0.0.1:${port} did not answer within 3 s.`);
        });
    });

    describe("after everything above", () => {
        it("left no password in an answer's sentence or in the daemon's log", () => {
            expect(logged.join("\n")).not.toContain(PASSWORD);
        });

        it("left every database of the cluster as it was seeded", async () => {
            expect(await cluster_checksum()).toBe(seeded_checksum);
        });

        it("holds no connection to the database", async () => {
            const rows = await admin_rows(
                "postgres",
                "SELECT count(*)::text FROM pg_stat_activity " +
                    "WHERE application_name = 'spinner database viewer'",
            );
            expect(rows).toEqual([["0"]]);
        });
    });
});

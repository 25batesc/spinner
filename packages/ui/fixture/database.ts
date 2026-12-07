// The fixture's side of the Database panel: a small in-memory database of three tables of a
// game (players, items, offers), so the panel shows and is developed without Postgres. It
// answers the daemon's routes in the daemon's shapes: the tables, a page with its sort and
// filter, one row, a count and the query box. A session with no project has no database,
// as on the daemon. The query box knows three answers: rows for a `select`, Postgres's
// read-only sentence for a write, and a syntax error for anything else.
import type { ServerResponse } from "node:http";

import {
    DATABASE_CELL_CHARS_MAX,
    DATABASE_PAGE_ROWS,
    DATABASE_QUERY_ROWS_MAX,
    is_secret_column,
    type DatabaseCell,
    type DatabaseColumn,
    type DatabaseQueryResponse,
    type DatabaseResponse,
    type DatabaseRowResponse,
    type DatabaseRowsResponse,
    type DatabaseValueKind,
} from "@spinner/protocol";

interface FixtureTable {
    name: string;
    key: string;
    columns: DatabaseColumn[];
    /** Every value whole; a page cuts its cells as the daemon does. */
    rows: DatabaseCell[][];
}

const ROUTE = new RegExp(
    "^/sessions/([^/]+)/database(?:/(query)|/tables/([^/]+)/([^/]+)/(rows|row|count))?$",
);

function column(
    name: string, type: string, kind: DatabaseValueKind, target?: string,
): DatabaseColumn {
    return {
        name,
        type,
        kind,
        primary: name === "id",
        references: target === undefined ? null : { schema: "public", table: target, column: "id" },
        secret: is_secret_column(name),
    };
}

const PLAYERS = 240;
const BIO = "Plays the long game: trades every morning, keeps a ledger of each offer. ";

function two(value: number): string {
    return String(value).padStart(2, "0");
}

function players(): FixtureTable {
    const rows: DatabaseCell[][] = [];
    for (let id = 1; id <= PLAYERS; id += 1) {
        rows.push([
            String(id),
            `player ${id}`,
            id % 5 === 0 ? null : `p${id}@arena.example`,
            `$2b$12$${String(id).padStart(4, "0")}fixturehashfixturehash`,
            `2026-11-${two(1 + (id % 28))} 09:${two(id % 60)}:00+00`,
            id % 3 === 0 ? "false" : "true",
            (id * 12.5).toFixed(2),
            JSON.stringify({ level: 1 + (id % 40), guild: id % 7 === 0 ? null : `g${id % 7}` }),
            id % 4 === 0 ? "" : BIO.repeat(1 + (id % 6)),
            { bytes: 2048 + id },
        ]);
    }
    return {
        name: "players",
        key: "id",
        columns: [
            column("id", "integer", "number"),
            column("name", "text", "text"),
            column("email", "text", "text"),
            column("password_hash", "text", "text"),
            column("joined", "timestamp with time zone", "text"),
            column("active", "boolean", "boolean"),
            column("gold", "numeric(10,2)", "number"),
            column("profile", "jsonb", "json"),
            column("bio", "text", "text"),
            column("avatar", "bytea", "bytes"),
        ],
        rows,
    };
}

function items(): FixtureTable {
    const names = ["sword", "shield", "potion", "map", "lantern", "rope", "bow", "arrow",
        "helm", "ring", "cloak", "boots"];
    return {
        name: "items",
        key: "id",
        columns: [
            column("id", "integer", "number"),
            column("name", "text", "text"),
            column("price", "numeric(10,2)", "number"),
        ],
        rows: names.map((name, index) => [String(index + 1), name, ((index + 1) * 4.5).toFixed(2)]),
    };
}

function offers(): FixtureTable {
    const rows: DatabaseCell[][] = [];
    for (let id = 1; id <= 60; id += 1) {
        rows.push([
            String(id), String(1 + (id * 7) % PLAYERS), String(1 + (id % 12)), String(1 + (id % 9)),
            id % 6 === 0 ? null : "open",
        ]);
    }
    return {
        name: "offers",
        key: "id",
        columns: [
            column("id", "integer", "number"),
            column("player_id", "integer", "number", "players"),
            column("item_id", "integer", "number", "items"),
            column("quantity", "integer", "number"),
            column("state", "text", "text"),
        ],
        rows,
    };
}

function text_of(cell: DatabaseCell): string | null {
    return typeof cell === "string" ? cell : null;
}

function cut(cell: DatabaseCell): DatabaseCell {
    return typeof cell === "string" && cell.length > DATABASE_CELL_CHARS_MAX
        ? { cut: cell.slice(0, DATABASE_CELL_CHARS_MAX) }
        : cell;
}

function send(response: ServerResponse, body: object, status = 200): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
}

export class DatabaseFixture {
    private readonly tables: FixtureTable[] = [items(), offers(), players()];

    private state(has: boolean): DatabaseResponse {
        const none = { error: null, tables: [], tables_cut: false };
        if (!has) {
            return { state: "none", name: null, server: null, ...none };
        }
        return {
            ...none,
            state: "ready",
            name: "spinner_s201",
            server: "127.0.0.1:55432",
            tables: this.tables.map((table) => ({
                schema: "public", name: table.name, kind: "table", rows_estimate: table.rows.length,
            })),
        };
    }

    private page(table: FixtureTable, params: URLSearchParams): DatabaseRowsResponse {
        const at = (name: string | null) => table.columns.findIndex((entry) => entry.name === name);
        const filter = at(params.get("filter_column"));
        const needle = params.get("filter_value") ?? "";
        const equals = params.get("filter_op") === "equals";
        let rows = table.rows.filter((row) => {
            if (filter < 0) {
                return true;
            }
            const text = text_of(row[filter] ?? null);
            return text !== null && (equals
                ? text === needle
                : text.toLowerCase().includes(needle.toLowerCase()));
        });
        const sort = at(params.get("sort"));
        if (sort >= 0) {
            const numeric = table.columns[sort]?.kind === "number";
            const sign = params.get("dir") === "desc" ? -1 : 1;
            rows = [...rows].sort((a, b) => {
                const left = text_of(a[sort] ?? null);
                const right = text_of(b[sort] ?? null);
                if (left === null || right === null) {
                    return left === right ? 0 : left === null ? 1 : -1;
                }
                return sign * (numeric ? Number(left) - Number(right) : left.localeCompare(right));
            });
        }
        const offset = Number(params.get("offset") ?? "0");
        const shown = rows.slice(offset, offset + DATABASE_PAGE_ROWS);
        return {
            columns: table.columns,
            columns_cut: false,
            key: [table.key],
            rows: shown.map((row) => row.map(cut)),
            row_keys: shown.map((row) => [text_of(row[0] ?? null) ?? ""]),
            offset,
            more: rows.length > offset + DATABASE_PAGE_ROWS,
            rows_cut: false,
        };
    }

    private row(table: FixtureTable, params: URLSearchParams): DatabaseRowResponse {
        const at = table.columns.findIndex((entry) => entry.name === params.get("column"));
        const found = table.rows.find((row) => text_of(row[at] ?? null) === params.get("value"));
        return { columns: table.columns, row: found ?? null };
    }

    private query(sql: string): DatabaseQueryResponse {
        const empty = { columns: [], rows: [], rows_cut: false };
        const word = /^\s*([a-z]+)/i.exec(sql)?.[1]?.toLowerCase() ?? "";
        if (word === "select") {
            const table = this.tables.find((entry) => sql.includes(entry.name)) ?? this.tables[0];
            const rows = table?.rows ?? [];
            return {
                error: null,
                ms: 3,
                columns: (table?.columns ?? [])
                    .map(({ name, kind, secret }) => ({ name, kind, secret })),
                rows: rows.slice(0, DATABASE_QUERY_ROWS_MAX),
                rows_cut: rows.length > DATABASE_QUERY_ROWS_MAX,
            };
        }
        if (["insert", "update", "delete", "truncate", "drop", "create"].includes(word)) {
            const error = `cannot execute ${word.toUpperCase()} in a read-only transaction`;
            return { ...empty, error, ms: 1 };
        }
        return { ...empty, error: `syntax error at or near "${word}"`, ms: 1 };
    }

    /** Answers a route of the database viewer; false for any other path. */
    handle(
        method: string, path: string, params: URLSearchParams, body: Record<string, unknown>,
        has: boolean | undefined, response: ServerResponse,
    ): boolean {
        const match = ROUTE.exec(path);
        if (match === null) {
            return false;
        }
        if (has === undefined) {
            send(response, { error: `no session ${match[1] ?? ""}` }, 404);
            return true;
        }
        if (match[2] === "query" && method === "POST") {
            send(response, this.query(String(body["sql"] ?? "")));
            return true;
        }
        if (method !== "GET") {
            return false;
        }
        if (match[5] === undefined) {
            send(response, this.state(has));
            return true;
        }
        const name = decodeURIComponent(match[4] ?? "");
        const table = has ? this.tables.find((entry) => entry.name === name) : undefined;
        if (table === undefined) {
            send(response, { error: `The database has no table public.${name}.` }, 404);
        } else if (match[5] === "rows") {
            send(response, this.page(table, params));
        } else if (match[5] === "row") {
            send(response, this.row(table, params));
        } else {
            send(response, { count: table.rows.length });
        }
        return true;
    }
}

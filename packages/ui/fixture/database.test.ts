// The fixture's database routes over HTTP, so the Database panel's states stay reachable
// without Postgres: the tables, a page with a sort and a filter, a row, a count, the query
// box's three answers, and a session with no project, which has no database.
import type { AddressInfo } from "node:net";

import type {
    DatabaseCountResponse, DatabaseQueryResponse, DatabaseResponse, DatabaseRowResponse,
    DatabaseRowsResponse,
} from "@spinner/protocol";
import { afterEach, expect, it } from "vitest";

import { startFixture } from "./server.ts";

const servers: ReturnType<typeof startFixture>[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
        server.closeAllConnections();
    }
});

async function start(): Promise<string> {
    const server = startFixture(0, [], null);
    servers.push(server);
    const port = await new Promise<number>((resolve) => {
        server.on("listening", () => resolve((server.address() as AddressInfo).port));
    });
    return `http://127.0.0.1:${port}/sessions`;
}

async function get<T>(url: string): Promise<T> {
    return (await (await fetch(url)).json()) as T;
}

async function query(base: string, sql: string): Promise<DatabaseQueryResponse> {
    const response = await fetch(`${base}/s17-refund-flow/database/query`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ sql }),
    });
    return (await response.json()) as DatabaseQueryResponse;
}

it("lists three tables for a session of a project, and none for one without", async () => {
    const base = await start();
    const ready = await get<DatabaseResponse>(`${base}/s17-refund-flow/database`);
    expect(ready.state).toBe("ready");
    expect(ready.tables.map((table) => `${table.name} ${table.rows_estimate}`))
        .toEqual(["items 12", "offers 60", "players 240"]);
    expect((await get<DatabaseResponse>(`${base}/s210-csv-export/database`)).state).toBe("none");
    expect((await fetch(`${base}/s999-nope/database`)).status).toBe(404);
});

it("pages, sorts and filters a table, and opens and counts its rows", async () => {
    const base = await start();
    const table = `${base}/s17-refund-flow/database/tables/public`;
    const first = await get<DatabaseRowsResponse>(`${table}/players/rows`);
    expect(first.rows).toHaveLength(100);
    expect(first.more).toBe(true);
    expect(first.columns.filter((column) => column.secret).map((column) => column.name))
        .toEqual(["password_hash"]);
    const last = await get<DatabaseRowsResponse>(`${table}/players/rows?offset=200`);
    expect(last.rows).toHaveLength(40);
    expect(last.more).toBe(false);
    const sorted = await get<DatabaseRowsResponse>(`${table}/items/rows?sort=price&dir=desc`);
    expect(sorted.rows[0]?.[1]).toBe("boots");
    const found = await get<DatabaseRowsResponse>(
        `${table}/items/rows?filter_column=name&filter_op=contains&filter_value=RO`,
    );
    expect(found.rows.map((row) => row[1])).toEqual(["rope", "arrow"]);
    const row = await get<DatabaseRowResponse>(`${table}/players/row?column=id&value=7`);
    expect(row.row?.[1]).toBe("player 7");
    expect(await get<DatabaseCountResponse>(`${table}/offers/count`)).toEqual({ count: 60 });
    expect((await fetch(`${table}/nope/rows`)).status).toBe(404);
});

it("answers the query box: rows, the read-only sentence, a syntax error", async () => {
    const base = await start();
    const rows = await query(base, "select * from items");
    expect(rows.error).toBeNull();
    expect(rows.rows).toHaveLength(12);
    expect((await query(base, "update players set gold = 0")).error)
        .toBe("cannot execute UPDATE in a read-only transaction");
    expect((await query(base, "selec 1")).error).toBe('syntax error at or near "selec"');
});

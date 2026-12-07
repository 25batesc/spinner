// The Database panel's reads of the daemon (docs/DAEMON_API.md, "The database viewer"). A
// refusal rejects with the daemon's own sentence, which the panel shows as it is.
import type {
    DatabaseCountResponse,
    DatabaseQueryResponse,
    DatabaseResponse,
    DatabaseRowResponse,
    DatabaseRowsResponse,
} from "@spinner/protocol";

import { rowQuery, rowsQuery, type GridAsk, type TableRef } from "./database.ts";
import { postFailure } from "./events-client.ts";
import { reportWrite, untilAnswered } from "./session-writes.ts";

async function answer<Body>(path: string, response: Response): Promise<Body> {
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
    // SAFETY: the route at `path` answers `Body` with 200 (`ROUTES` in the protocol).
    return (await response.json()) as Body;
}

async function read<Body>(path: string, signal?: AbortSignal): Promise<Body> {
    return answer<Body>(path, await fetch(path, signal === undefined ? {} : { signal }));
}

function tablePath(dir: string, table: TableRef): string {
    const schema = encodeURIComponent(table.schema);
    return `/sessions/${dir}/database/tables/${schema}/${encodeURIComponent(table.name)}`;
}

export function fetchDatabase(dir: string, signal?: AbortSignal): Promise<DatabaseResponse> {
    return read(`/sessions/${dir}/database`, signal);
}

export function fetchRows(
    dir: string, table: TableRef, ask: GridAsk, offset: number, signal?: AbortSignal,
): Promise<DatabaseRowsResponse> {
    return read(`${tablePath(dir, table)}/rows?${rowsQuery(ask, offset)}`, signal);
}

export function fetchRow(
    dir: string, table: TableRef, key: readonly string[], values: readonly string[],
): Promise<DatabaseRowResponse> {
    return read(`${tablePath(dir, table)}/row?${rowQuery(key, values)}`);
}

export function fetchCount(dir: string, table: TableRef): Promise<DatabaseCountResponse> {
    return read(`${tablePath(dir, table)}/count`);
}

/** The query box's statement. Postgres's refusal of it is in the answer, not a rejection. */
export async function runQuery(dir: string, sql: string): Promise<DatabaseQueryResponse> {
    const path = `/sessions/${dir}/database/query`;
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sql }),
    }));
    const body = await answer<DatabaseQueryResponse>(path, response);
    reportWrite("POST", path);
    return body;
}

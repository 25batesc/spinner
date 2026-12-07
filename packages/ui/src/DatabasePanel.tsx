// The Database panel: the session's own Postgres database, read-only (the operator,
// 2026-12-07: "a very lightweight DB viewer that can connect to a spinner project to
// quickly read the projects db"). A head line, the tables at the left, the chosen table's
// rows at the right, and a query box that is folded until asked for. It reads when it shows
// a thing and on `Refresh`, and never by itself. The rules are in `database.ts`; the daemon
// holds read-only (docs/DAEMON_API.md, "The database viewer").
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { DATABASE_FILTER_OPS, DATABASE_QUERY_CHARS_MAX } from "@spinner/protocol";
import type {
    DatabaseCell,
    DatabaseFilterOp,
    DatabaseQueryResponse,
    DatabaseReference,
    DatabaseResponse,
    DatabaseRowsResponse,
    SessionView,
} from "@spinner/protocol";

import {
    absenceLines,
    appendPage,
    countText,
    filterOf,
    historyKey,
    nextSort,
    pushHistory,
    readHistory,
    recall,
    stepTable,
    tableGroups,
    tableKey,
    tookText,
    type GridAsk,
    type GridRows,
    type TableRef,
} from "./database.ts";
import { fetchCount, fetchDatabase, fetchRow, fetchRows, runQuery } from "./database-remote.ts";
import { RowSheet, RowsGrid, type GridColumn } from "./DatabaseGrid.tsx";
import { usePanelShown } from "./DockArea.tsx";
import { StateMark } from "./StateMark.tsx";

import "./database.css";

function sentence(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** A row opened as a list: its columns, its values and the line that names it. */
interface Opened {
    title: string;
    columns: readonly GridColumn[];
    cells: readonly DatabaseCell[];
}

/** Where a foreign key leads: the other table, narrowed to the rows that hold the value. */
interface Follow {
    table: TableRef;
    column: string;
    value: string;
}

function useRevealed(): [ReadonlySet<string>, (column: string) => void] {
    const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
    const toggle = useCallback((column: string) => {
        setRevealed((old) => {
            const next = new Set(old);
            if (!next.delete(column)) {
                next.add(column);
            }
            return next;
        });
    }, []);
    return [revealed, toggle];
}

/** The chosen table: its filter line, its rows a page at a time, and a row opened. */
function TableRows(props: {
    dir: string;
    table: TableRef;
    /** Moves at `Refresh`: the first page is read again. */
    revision: number;
    follow: Follow | null;
    onFollow: (follow: Follow) => void;
}) {
    const { dir, table, follow } = props;
    const followed = follow === null
        ? null
        : { column: follow.column, op: "equals" as const, value: follow.value };
    const [ask, setAsk] = useState<GridAsk>({ sort: null, filter: followed });
    const [draft, setDraft] = useState({
        column: followed?.column ?? "",
        op: followed?.op ?? DATABASE_FILTER_OPS[0],
        value: followed?.value ?? "",
    });
    const [page, setPage] = useState<DatabaseRowsResponse | null>(null);
    const [rows, setRows] = useState<GridRows | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [reading, setReading] = useState(false);
    const [opened, setOpened] = useState<Opened | null>(null);
    const [revealed, reveal] = useRevealed();

    useEffect(() => {
        const abort = new AbortController();
        setReading(true);
        fetchRows(dir, table, ask, 0, abort.signal)
            .then((body) => {
                setPage(body);
                setRows(appendPage(null, body));
                setFailure(null);
                setReading(false);
            })
            .catch((error: unknown) => {
                if (!abort.signal.aborted) {
                    setFailure(sentence(error));
                    setReading(false);
                }
            });
        return () => abort.abort();
    }, [dir, table, ask, props.revision]);

    const more = () => {
        if (rows === null || reading) {
            return;
        }
        setReading(true);
        fetchRows(dir, table, ask, rows.rows.length)
            .then((body) => {
                setRows((old) => appendPage(old, body));
                setFailure(null);
            })
            .catch((error: unknown) => setFailure(sentence(error)))
            .finally(() => setReading(false));
    };
    const open = (index: number) => {
        if (page === null || rows === null) {
            return;
        }
        const cells = rows.rows[index] ?? [];
        const values = rows.keys[index] ?? [];
        const named = page.key.map((name, at) => `${name} ${values[at] ?? ""}`).join(", ");
        // The place of a row in the table's file names it for Postgres, not for a person.
        const title = page.key.length === 0 || page.key[0] === "ctid"
            ? `${table.name}, row ${index + 1}`
            : `${table.name}, ${named}`;
        setOpened({ title, columns: page.columns, cells });
        if (page.key.length === 0) {
            return;
        }
        // The page's cells are cut; the row's own read has each value whole.
        fetchRow(dir, table, page.key, values)
            .then((body) => {
                if (body.row !== null) {
                    setOpened({ title, columns: body.columns, cells: body.row });
                }
            })
            .catch((error: unknown) => setFailure(sentence(error)));
    };
    const followTo = (reference: DatabaseReference, value: string) => {
        props.onFollow({
            table: { schema: reference.schema, name: reference.table },
            column: reference.column,
            value,
        });
    };
    const apply = (next: typeof draft) => {
        setDraft(next);
        setAsk((old) => ({ ...old, filter: filterOf(next.column, next.op, next.value) }));
    };

    if (opened !== null) {
        return (
            <RowSheet
                title={opened.title}
                columns={opened.columns}
                cells={opened.cells}
                revealed={revealed}
                onReveal={reveal}
                onClose={() => setOpened(null)}
                onFollow={followTo}
            />
        );
    }
    const columns = page?.columns ?? [];
    return (
        <>
            <form
                className="ui-toolbar db-filter"
                aria-label={`Filter ${table.name}`}
                onSubmit={(event) => {
                    event.preventDefault();
                    apply(draft);
                }}
            >
                <select
                    aria-label="Column"
                    value={draft.column}
                    onChange={(event) => apply({ ...draft, column: event.target.value })}
                >
                    <option value="">column</option>
                    {columns.map((column) => (
                        <option key={column.name} value={column.name}>{column.name}</option>
                    ))}
                </select>
                <select
                    aria-label="Contains or equals"
                    value={draft.op}
                    onChange={(event) => {
                        const chosen = event.target.value;
                        const op = DATABASE_FILTER_OPS.find((entry) => entry === chosen);
                        apply({ ...draft, op: op ?? draft.op });
                    }}
                >
                    {DATABASE_FILTER_OPS.map((op: DatabaseFilterOp) => (
                        <option key={op} value={op}>{op}</option>
                    ))}
                </select>
                <input
                    type="search"
                    aria-label="Value"
                    placeholder="value, then Enter"
                    value={draft.value}
                    onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                />
            </form>
            {failure !== null && (
                <p className="db-line" role="alert">
                    <StateMark state="failed" /> {failure}
                </p>
            )}
            <div className="db-scroll">
                {page !== null && rows !== null && (
                    <RowsGrid
                        label={`Rows of ${table.name}`}
                        columns={columns}
                        rows={rows.rows}
                        sort={ask.sort}
                        onSort={(column) => {
                            setAsk((old) => ({ ...old, sort: nextSort(old.sort, column) }));
                        }}
                        revealed={revealed}
                        onReveal={reveal}
                        onOpen={open}
                        onFollow={followTo}
                    />
                )}
                {rows !== null && rows.rows.length === 0 && failure === null && (
                    <p className="db-line db-dim">No rows.</p>
                )}
                {rows !== null && rows.more && (
                    <button
                        type="button"
                        className="ui-btn db-more"
                        disabled={reading}
                        onClick={more}
                    >
                        more
                    </button>
                )}
                {page?.columns_cut === true && (
                    <p className="db-line db-dim">
                        The table has more columns than the {columns.length} shown.
                    </p>
                )}
            </div>
        </>
    );
}

/** The query box's answer: the time, then Postgres's sentence or the rows. */
function QueryResult(props: { result: DatabaseQueryResponse; onClose: () => void }) {
    const { result } = props;
    const [opened, setOpened] = useState<number | null>(null);
    const [revealed, reveal] = useRevealed();
    if (opened !== null) {
        return (
            <RowSheet
                title={`Result, row ${opened + 1}`}
                columns={result.columns}
                cells={result.rows[opened] ?? []}
                revealed={revealed}
                onReveal={reveal}
                onClose={() => setOpened(null)}
            />
        );
    }
    const count = result.rows.length;
    return (
        <>
            <p className="db-line" role={result.error === null ? "status" : "alert"}>
                {result.error !== null && <StateMark state="failed" />}
                <span className="db-line-text">
                    {result.error ?? (
                        `${count} ${count === 1 ? "row" : "rows"}` +
                        (result.rows_cut ? ", and the result has more" : "")
                    )}
                </span>
                <span className="db-dim">{tookText(result.ms)}</span>
                <button type="button" className="ui-btn" onClick={props.onClose}>
                    Back to the table
                </button>
            </p>
            {result.error === null && result.columns.length > 0 && (
                <div className="db-scroll">
                    <RowsGrid
                        label="Result"
                        columns={result.columns}
                        rows={result.rows}
                        revealed={revealed}
                        onReveal={reveal}
                        onOpen={setOpened}
                    />
                </div>
            )}
        </>
    );
}

function DatabaseOf({ dir, shown }: { dir: string; shown: boolean }) {
    const [database, setDatabase] = useState<DatabaseResponse | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [reading, setReading] = useState(false);
    const [revision, setRevision] = useState(0);
    const [nameFilter, setNameFilter] = useState("");
    const [selected, setSelected] = useState<TableRef | null>(null);
    const [follow, setFollow] = useState<(Follow & { seq: number }) | null>(null);
    const [counts, setCounts] = useState<Readonly<Record<string, number>>>({});
    const [queryOpen, setQueryOpen] = useState(false);
    const [sql, setSql] = useState("");
    const [running, setRunning] = useState(false);
    const [result, setResult] = useState<DatabaseQueryResponse | null>(null);
    const history = useRef<string[]>([]);
    const historyAt = useRef<number | null>(null);
    const typed = useRef("");

    const read = useCallback(() => {
        setReading(true);
        fetchDatabase(dir)
            .then((body) => {
                setDatabase(body);
                setFailure(null);
                setCounts({});
                setSelected((old) => old ?? body.tables[0] ?? null);
                setRevision((old) => old + 1);
            })
            .catch((error: unknown) => setFailure(sentence(error)))
            .finally(() => setReading(false));
    }, [dir]);
    // The panel reads when it comes into view, and then only when he asks.
    useEffect(() => {
        if (shown) {
            read();
        }
    }, [shown, read]);
    useEffect(() => {
        history.current = readHistory(window.localStorage.getItem(historyKey(dir)));
    }, [dir]);

    const run = () => {
        const statement = sql.trim();
        if (statement === "" || running) {
            return;
        }
        history.current = pushHistory(history.current, statement);
        historyAt.current = null;
        window.localStorage.setItem(historyKey(dir), JSON.stringify(history.current));
        setRunning(true);
        runQuery(dir, statement)
            .then(setResult)
            .catch((error: unknown) => {
                const failed = { ms: 0, columns: [], rows: [], rows_cut: false };
                setResult({ ...failed, error: sentence(error) });
            })
            .finally(() => setRunning(false));
    };
    /** The up and the down key of the query box walk its history, and nothing else's. */
    const queryKey = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
            return;
        }
        event.preventDefault();
        if (historyAt.current === null) {
            typed.current = sql;
        }
        const step = event.key === "ArrowUp" ? -1 : 1;
        const at = recall(history.current.length, historyAt.current, step);
        historyAt.current = at;
        setSql(at === null ? typed.current : history.current[at] ?? "");
    };
    const count = (table: TableRef) => {
        fetchCount(dir, table)
            .then((body) => setCounts((old) => ({ ...old, [tableKey(table)]: body.count })))
            .catch((error: unknown) => setFailure(sentence(error)));
    };
    const choose = (table: TableRef) => {
        setSelected(table);
        setFollow(null);
        setResult(null);
    };

    const lines = database === null ? [] : absenceLines(database);
    const groups = tableGroups(database?.tables ?? [], nameFilter);
    const ready = database?.state === "ready";
    return (
        <section className="pane db-pane" aria-label="Database">
            <header className="ui-toolbar db-head">
                {/* A session without a database has no name here: the tab says the panel's. */}
                <span className="db-name">{database?.name ?? ""}</span>
                <span className="db-server">{database?.server ?? ""}</span>
                {ready && (
                    <button
                        type="button"
                        className="ui-btn"
                        aria-expanded={queryOpen}
                        onClick={() => setQueryOpen((old) => !old)}
                    >
                        Query
                    </button>
                )}
                <button type="button" className="ui-btn" disabled={reading} onClick={read}>
                    Refresh
                </button>
            </header>
            {failure !== null && (
                <p className="db-line" role="alert">
                    <StateMark state="failed" /> {failure}
                </p>
            )}
            {lines.length > 0 && (
                <div className="db-absent">
                    {lines.map((line) => <p key={line}>{line}</p>)}
                </div>
            )}
            {ready && queryOpen && (
                <form
                    className="ui-toolbar db-query"
                    aria-label="Query"
                    onSubmit={(event) => {
                        event.preventDefault();
                        run();
                    }}
                >
                    <input
                        type="text"
                        className="db-sql"
                        aria-label="One statement, run read-only"
                        placeholder="select … (one statement, read-only)"
                        spellCheck={false}
                        maxLength={DATABASE_QUERY_CHARS_MAX}
                        value={sql}
                        onChange={(event) => {
                            historyAt.current = null;
                            setSql(event.target.value);
                        }}
                        onKeyDown={queryKey}
                    />
                    <button type="submit" className="ui-btn" disabled={running}>Run</button>
                </form>
            )}
            {ready && (
                <div className="db-body">
                    <div className="db-tables">
                        <input
                            type="search"
                            aria-label="Filter the tables by name"
                            placeholder="tables"
                            value={nameFilter}
                            onChange={(event) => setNameFilter(event.target.value)}
                        />
                        <div
                            className="db-table-list"
                            role="listbox"
                            aria-label="Tables"
                            tabIndex={0}
                            onKeyDown={(event) => {
                                // The list's keys act only while the focus is in the list.
                                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                    event.preventDefault();
                                    const next = stepTable(
                                        groups, selected, event.key === "ArrowDown" ? 1 : -1,
                                    );
                                    if (next !== null) {
                                        choose(next);
                                    }
                                }
                            }}
                        >
                            {groups.map((group) => (
                                <div
                                    key={group.schema ?? ""}
                                    role="group"
                                    aria-label={group.schema ?? undefined}
                                >
                                    {group.schema !== null && (
                                        <div className="ui-label db-schema">{group.schema}</div>
                                    )}
                                    {group.tables.map((table) => {
                                        const key = tableKey(table);
                                        const on = result === null && selected !== null
                                            && tableKey(selected) === key;
                                        return (
                                            <div
                                                key={key}
                                                role="option"
                                                className="ui-row db-table"
                                                aria-selected={on}
                                                onClick={() => choose(table)}
                                            >
                                                <span className="db-table-name">{table.name}</span>
                                                <button
                                                    type="button"
                                                    className="db-count"
                                                    title="Count the rows exactly"
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        count(table);
                                                    }}
                                                >
                                                    {countText(table, counts[key])}
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            ))}
                            {database.tables_cut && (
                                <p className="db-line db-dim">
                                    The database has more tables than the{" "}
                                    {database.tables.length} listed.
                                </p>
                            )}
                            {database.tables.length === 0 && (
                                <p className="db-line db-dim">The database has no tables.</p>
                            )}
                        </div>
                    </div>
                    <div className="db-main">
                        {result !== null && (
                            <QueryResult result={result} onClose={() => setResult(null)} />
                        )}
                        {result === null && selected !== null && (
                            <TableRows
                                key={`${tableKey(selected)}#${follow?.seq ?? 0}`}
                                dir={dir}
                                table={selected}
                                revision={revision}
                                follow={follow}
                                onFollow={(next) => {
                                    setSelected(next.table);
                                    setFollow((old) => ({ ...next, seq: (old?.seq ?? 0) + 1 }));
                                }}
                            />
                        )}
                    </div>
                </div>
            )}
        </section>
    );
}

export function DatabasePanel({ view }: { view: SessionView | undefined }) {
    const shown = usePanelShown("database");
    if (view === undefined) {
        return (
            <section className="pane" aria-label="Database">
                <p className="ui-empty">No session selected.</p>
            </section>
        );
    }
    return <DatabaseOf key={view.summary.dir} dir={view.summary.dir} shown={shown} />;
}

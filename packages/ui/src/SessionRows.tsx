// The Sessions tab of the main view: one row per session, grouped by who has to act (the
// operator's answer of 2026-12-01). A click enters the session. The search and the filter
// stand above the rows; archived sessions are a filter, with restore and delete. What a
// row says is decided in `session-rows.ts`.
import { useEffect, useRef, useState, type MouseEvent } from "react";

import type { SessionView } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import { fetchForeignHome } from "./events-client.ts";
import { useLoaded } from "./remote.ts";
import { loadCards, saveCards, type ListedSession } from "./session-cards.ts";
import {
    ROW_FILTERS, ROW_SORTS, ROWS_KEY, rowCells, rowGroups, rowsChoice,
} from "./session-rows.ts";
import { useMinuteClock } from "./SessionsPane.tsx";
import { SessionTools } from "./SessionTools.tsx";

export interface SessionRowsProps {
    sessions: readonly [string, SessionView][];
    /** Archived sessions, shown only under the Archived filter. */
    archived: readonly ListedSession[];
    /** The session the operator was in last: its row carries the accent edge. */
    selected: string | undefined;
    onSelect: (dir: string) => void;
    /** A click on an archived row opens its read-only page. */
    onOpenArchive: (dir: string) => void;
    onRestore: (dir: string) => void;
    onDelete: (dir: string) => void;
    onArchive: (dir: string) => void;
    /** Moves when `⌘K` asks for the search box. */
    searchAsk: number;
}

function windowStorage(): Storage | undefined {
    try {
        return window.sessionStorage;
    } catch {
        return undefined;
    }
}

/** The column heads. A narrow page stacks `Now` under them, as each row does. */
function Heads() {
    return (
        <div className="mv-head ui-label">
            <span className="mv-title">Session</span>
            <span className="mv-now">Now</span>
            <span className="mv-prs">Pull requests</span>
            <span className="mv-stack">Stack</span>
            <span className="mv-cost">Cost</span>
            <span className="mv-ago">Worked</span>
        </div>
    );
}

function Row(props: {
    item: ListedSession;
    selected: boolean;
    now: Date;
    onOpen: () => void;
    onContext: (event: MouseEvent) => void;
}) {
    const cells = rowCells(props.item.view, props.now);
    return (
        <button
            type="button"
            className="mv-row"
            data-dir={props.item.dir}
            data-selected={props.selected ? "" : undefined}
            onClick={props.onOpen}
            onContextMenu={props.onContext}
        >
            <span className="mv-title">
                <strong>{cells.title}</strong>
                {cells.project !== null && <span className="muted">{cells.project}</span>}
            </span>
            <span
                className="mv-now"
                data-tone={cells.now?.warn === true ? "warn" : undefined}
                title={cells.now?.full}
            >
                {cells.now?.text}
            </span>
            <span className="mv-prs">
                {cells.prs.map((bit, index) => (
                    <span key={bit.text} data-tone={bit.tone}>
                        {index > 0 ? " · " : ""}{bit.count} {bit.text}
                    </span>
                ))}
            </span>
            <span className="mv-stack" data-state={cells.stack ?? undefined}>
                {cells.stack !== null && (
                    <>
                        <span className={cells.stack === "up" ? "dot dot-up" : "dot dot-failed"} />
                        {cells.stack}
                    </>
                )}
            </span>
            <span className="mv-cost" data-tone={cells.costWarn ? "warn" : undefined}>
                {cells.cost}
            </span>
            <span className="mv-ago">{cells.worked}</span>
        </button>
    );
}

function RowMenu(props: {
    x: number;
    y: number;
    archived: boolean;
    onArchive: () => void;
    onRestore: () => void;
    onDelete: () => void;
}) {
    return (
        <div
            className="sc-menu ui-menu"
            role="menu"
            style={{ left: props.x, top: props.y }}
            onMouseDown={(event) => event.stopPropagation()}
        >
            {props.archived ? (
                <>
                    <button type="button" role="menuitem" onClick={props.onRestore}>
                        Restore
                    </button>
                    <button type="button" role="menuitem" onClick={props.onDelete}>
                        Delete
                    </button>
                </>
            ) : (
                <button type="button" role="menuitem" onClick={props.onArchive}>
                    Archive
                </button>
            )}
        </div>
    );
}

export function SessionRows(props: SessionRowsProps) {
    const now = useMinuteClock();
    const foreignHome = useLoaded("foreign-home", fetchForeignHome).value ?? null;
    const [choice, setChoice] = useState(
        () => rowsChoice(loadCards(windowStorage(), ROWS_KEY)),
    );
    const [query, setQuery] = useState("");
    const [asking, setAsking] = useState<string | null>(null);
    const [menu, setMenu] = useState<{ item: ListedSession; x: number; y: number } | null>(null);
    const search = useRef<HTMLInputElement>(null);
    useEffect(() => {
        saveCards(windowStorage(), choice, ROWS_KEY);
    }, [choice]);
    useEffect(() => {
        if (props.searchAsk > 0) {
            search.current?.focus();
            search.current?.select();
        }
    }, [props.searchAsk]);
    useEffect(() => {
        if (menu === null) {
            return;
        }
        const close = () => setMenu(null);
        window.addEventListener("mousedown", close);
        window.addEventListener("scroll", close, true);
        return () => {
            window.removeEventListener("mousedown", close);
            window.removeEventListener("scroll", close, true);
        };
    }, [menu]);
    const live: ListedSession[] = props.sessions.map(([dir, view]) => ({
        dir, view, archived: false,
    }));
    const groups = rowGroups([...live, ...props.archived], choice, query);
    const act = (run: (dir: string) => void) => () => {
        if (menu !== null) {
            setMenu(null);
            run(menu.item.dir);
        }
    };
    return (
        <section className="mv-sessions" aria-label="Sessions">
            <div className="mv-tools">
                <SessionTools
                    query={query}
                    onQuery={setQuery}
                    placeholder="Search sessions, branches, PRs"
                    choice={choice}
                    sorts={ROW_SORTS}
                    filters={ROW_FILTERS}
                    onSort={(sort) => setChoice((old) => ({ ...old, sort }))}
                    onFilter={(filter) => setChoice((old) => ({ ...old, filter }))}
                    inputRef={search}
                />
            </div>
            {foreignHome !== null && (
                <p className="needs-human mv-note" title={foreignHome}>
                    This daemon reads {foreignHome}, not ~/.spinner. Your sessions are in the
                    other home: restart the daemon without SPINNER_HOME.
                </p>
            )}
            <div className="mv-rows">
                <Heads />
                {groups.map((group) => (
                    <div key={group.label} role="group" aria-label={group.label}>
                        <div className="mv-group">
                            <span className="ui-label">{group.label}</span>
                            <span className="mv-count">{group.items.length}</span>
                        </div>
                        {group.items.map((item) => (asking === item.dir ? (
                            <div
                                key={item.dir}
                                className="sc-confirm"
                                role="group"
                                aria-label="Confirm archive"
                            >
                                <p>{ARCHIVE_QUESTION}</p>
                                <span className="sc-confirm-actions">
                                    <button
                                        type="button"
                                        className="danger"
                                        onClick={() => {
                                            setAsking(null);
                                            props.onArchive(item.dir);
                                        }}
                                    >
                                        archive
                                    </button>
                                    <button type="button" onClick={() => setAsking(null)} autoFocus>
                                        cancel
                                    </button>
                                </span>
                            </div>
                        ) : (
                            <Row
                                key={item.dir}
                                item={item}
                                now={now}
                                selected={!item.archived && item.dir === props.selected}
                                onOpen={() => (item.archived
                                    ? props.onOpenArchive(item.dir)
                                    : props.onSelect(item.dir))}
                                onContext={(event) => {
                                    event.preventDefault();
                                    setMenu({ item, x: event.clientX, y: event.clientY });
                                }}
                            />
                        )))}
                    </div>
                ))}
                {groups.length === 0 && (
                    <p className="mv-none">
                        {choice.filter === "archived" ? "No archived sessions." : "No sessions."}
                    </p>
                )}
            </div>
            {menu !== null && (
                <RowMenu
                    x={menu.x}
                    y={menu.y}
                    archived={menu.item.archived}
                    onArchive={act(setAsking)}
                    onRestore={act(props.onRestore)}
                    onDelete={act(props.onDelete)}
                />
            )}
        </section>
    );
}

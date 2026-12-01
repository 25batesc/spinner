import { useEffect, useState, type MouseEvent } from "react";

import type { SessionView } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import { fetchForeignHome } from "./events-client.ts";
import { useLoaded } from "./remote.ts";
import {
    cardFace,
    loadCards,
    saveCards,
    visibleSessions,
    type CardFilter,
    type CardSort,
    type ListedSession,
} from "./session-cards.ts";
import { NewButton } from "./Sidebar.tsx";

export type { RunAction } from "./SessionForms.tsx";

export interface SessionsPaneProps {
    sessions: [string, SessionView][];
    /** Archived sessions, shown only under the Archived filter. */
    archived?: ListedSession[];
    selected: string | undefined;
    onSelect: (dir: string) => void;
    /** A click on an archived card opens its read-only page. */
    onOpenArchive?: (dir: string) => void;
    onRestore?: (dir: string) => void;
    onDelete?: (dir: string) => void;
    onArchive: (dir: string) => void;
    onNew: () => void;
    composing: boolean;
    /** An optimistic card pinned at the top while Start has not been answered. */
    pendingTitle?: string | null;
}

function windowStorage(): Storage | undefined {
    try {
        return window.sessionStorage;
    } catch {
        return undefined;
    }
}

function useMinuteClock(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 60_000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

function CardMenu(props: {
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

function SessionCard(props: {
    item: ListedSession;
    selected: boolean;
    now: Date;
    asking: boolean;
    onSelect: () => void;
    onContext: (event: MouseEvent) => void;
    onArchive: () => void;
    onCancel: () => void;
}) {
    const { item } = props;
    if (props.asking) {
        return (
            <li className="sc-item" data-dir={item.dir}>
                <div className="sc-confirm" role="group" aria-label="Confirm archive">
                    <p>{ARCHIVE_QUESTION}</p>
                    <span className="sc-confirm-actions">
                        <button type="button" className="danger" onClick={props.onArchive}>
                            archive
                        </button>
                        <button type="button" onClick={props.onCancel} autoFocus>
                            cancel
                        </button>
                    </span>
                </div>
            </li>
        );
    }
    const face = cardFace(item.view, props.now);
    const className = [
        "sc-card ui-card",
        props.selected ? "sc-selected" : "",
        item.archived ? "sc-archived" : "",
    ].filter((name) => name.length > 0).join(" ");
    return (
        <li className="sc-item" data-dir={item.dir}>
            <button
                type="button"
                className={className}
                data-selected={props.selected ? "true" : undefined}
                onClick={props.onSelect}
                onContextMenu={props.onContext}
                title={face.tooltip.length > 0 ? face.tooltip : undefined}
            >
                <span className="sc-line sc-title-row">
                    <strong className="sc-title">
                        {face.working && (
                            <span
                                className="dot session-working"
                                title="An agent is working"
                                aria-label="An agent is working"
                            />
                        )}
                        {face.title}
                    </strong>
                    {face.stack === "up" && (
                        <span className="sc-stack" title="stack up" aria-label="stack up">
                            <span className="dot dot-up" />
                        </span>
                    )}
                    {face.stack === "failed" && (
                        <span className="sc-stack" title="stack failed">
                            <span className="dot dot-failed" />
                            stack failed
                        </span>
                    )}
                </span>
                {(face.prs.length > 0 || face.branch !== null) && (
                    <span className="sc-line sc-quiet sc-line2">
                        {face.prs.length > 0 && (
                            <span className="sc-prs">
                                {face.prs.map((bit, index) => (
                                    <span key={bit.text} className={`sc-tone-${bit.tone}`}>
                                        {index > 0 ? " · " : ""}
                                        {bit.count} {bit.text}
                                    </span>
                                ))}
                            </span>
                        )}
                        {face.branch !== null && (
                            <span className="sc-branch" title={face.branch}>{face.branch}</span>
                        )}
                    </span>
                )}
                <span className="sc-line sc-quiet sc-line3">
                    <span className={face.costWarn ? "needs-human" : undefined}>
                        {face.cost ?? ""}
                    </span>
                    {face.ago !== null && <span className="sc-ago">{face.ago}</span>}
                </span>
            </button>
        </li>
    );
}

export function SessionsPane(props: SessionsPaneProps) {
    const now = useMinuteClock();
    const foreignHome = useLoaded("foreign-home", fetchForeignHome).value ?? null;
    const [choice, setChoice] = useState(() => loadCards(windowStorage()));
    const [query, setQuery] = useState("");
    const [asking, setAsking] = useState<string | null>(null);
    const [menu, setMenu] = useState<{ dir: string; x: number; y: number } | null>(null);
    useEffect(() => {
        saveCards(windowStorage(), choice);
    }, [choice]);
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
    const items = [...live, ...(props.archived ?? [])];
    const shown = visibleSessions(items, choice.filter, query, choice.sort);
    const setFilter = (filter: CardFilter) => setChoice((old) => ({ ...old, filter }));
    const setSort = (sort: CardSort) => setChoice((old) => ({ ...old, sort }));
    const open = (item: ListedSession) => {
        if (item.archived) {
            props.onOpenArchive?.(item.dir);
            return;
        }
        props.onSelect(item.dir);
    };
    return (
        <section className="pane sessions-pane" aria-label="Sessions">
            <div className="side-compose">
                <NewButton label="New session" active={props.composing} onClick={props.onNew} />
            </div>
            <div className="sc-tools">
                <input
                    className="ui-input"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Filter"
                    aria-label="Filter sessions"
                />
                <select
                    className="ui-select"
                    aria-label="Sort"
                    value={choice.sort}
                    onChange={(event) => setSort(event.target.value as CardSort)}
                >
                    <option value="worked">Last worked</option>
                    <option value="name">Name</option>
                    <option value="cost">Cost</option>
                    <option value="needs">Needs you first</option>
                </select>
                <select
                    className="ui-select"
                    aria-label="Show"
                    value={choice.filter}
                    onChange={(event) => setFilter(event.target.value as CardFilter)}
                >
                    <option value="active">Active</option>
                    <option value="up">Stack up</option>
                    <option value="needs">Needs you</option>
                    <option value="archived">Archived</option>
                </select>
            </div>
            {foreignHome !== null && (
                <p className="needs-human home-note" title={foreignHome}>
                    This daemon reads {foreignHome}, not ~/.spinner. Your sessions are in the
                    other home: restart the daemon without SPINNER_HOME.
                </p>
            )}
            <ul className="sc-list">
                {props.pendingTitle != null && props.pendingTitle.length > 0 && (
                    <li className="sc-item" data-dir="pending">
                        <div className="sc-card sc-selected" aria-label="Starting session">
                            <span className="sc-line sc-title-row">
                                <strong className="sc-title">
                                    <span className="dot session-working" title="Starting" />
                                    {props.pendingTitle}
                                </strong>
                            </span>
                        </div>
                    </li>
                )}
                {shown.map((item) => (
                    <SessionCard
                        key={item.dir}
                        item={item}
                        now={now}
                        selected={!item.archived && item.dir === props.selected}
                        asking={asking === item.dir}
                        onSelect={() => open(item)}
                        onContext={(event) => {
                            event.preventDefault();
                            setMenu({ dir: item.dir, x: event.clientX, y: event.clientY });
                        }}
                        onArchive={() => {
                            setAsking(null);
                            props.onArchive(item.dir);
                        }}
                        onCancel={() => setAsking(null)}
                    />
                ))}
                {shown.length === 0 && (
                    <li className="muted">
                        {choice.filter === "archived" ? "No archived sessions." : "No sessions."}
                    </li>
                )}
            </ul>
            {menu !== null && (
                <CardMenu
                    x={menu.x}
                    y={menu.y}
                    archived={shown.find((item) => item.dir === menu.dir)?.archived === true
                        || (props.archived ?? []).some((item) => item.dir === menu.dir)}
                    onArchive={() => {
                        const dir = menu.dir;
                        setMenu(null);
                        setAsking(dir);
                    }}
                    onRestore={() => {
                        const dir = menu.dir;
                        setMenu(null);
                        props.onRestore?.(dir);
                    }}
                    onDelete={() => {
                        const dir = menu.dir;
                        setMenu(null);
                        props.onDelete?.(dir);
                    }}
                />
            )}
        </section>
    );
}

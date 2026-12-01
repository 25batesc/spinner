import { useEffect, useState, type MouseEvent } from "react";

import type { SessionView } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import { fetchForeignHome } from "./events-client.ts";
import { useLoaded } from "./remote.ts";
import {
    CARD_FILTERS,
    CARD_SORTS,
    cardFace,
    cardsChanged,
    loadCards,
    saveCards,
    visibleSessions,
    type CardFilter,
    type CardsChoice,
    type CardSort,
    type ListedSession,
} from "./session-cards.ts";
import { Icon, IconButton } from "./PaneHead.tsx";
import { useMenu } from "./useMenu.ts";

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
                {face.activity !== null && (
                    <span
                        className={face.activity.warn
                            ? "sc-line sc-activity sc-tone-warn"
                            : "sc-line sc-activity"}
                        title={face.activity.full}
                    >
                        {face.activity.text}
                    </span>
                )}
                {face.prs.length > 0 && (
                    <span className="sc-line sc-prs-wrap">
                        {face.prs.map((bit, index) => (
                            <span key={bit.text} className={`sc-tone-${bit.tone}`}>
                                {index > 0 ? " · " : ""}
                                {bit.count} {bit.text}
                            </span>
                        ))}
                    </span>
                )}
                <span className="sc-line sc-quiet sc-line4">
                    <span className={face.costWarn ? "needs-human" : undefined}>
                        {face.cost ?? ""}
                    </span>
                    {face.ago !== null && <span className="sc-ago">{face.ago}</span>}
                </span>
            </button>
        </li>
    );
}

const SORT_LABELS: Record<CardSort, string> = {
    worked: "Last worked", name: "Name", cost: "Cost", needs: "Needs you first",
};
const FILTER_LABELS: Record<CardFilter, string> = {
    active: "Active", up: "Stack up", needs: "Needs you", archived: "Archived",
};

/**
 * The row above the cards: a search box, and the sort and the filter behind one small icon
 * (the operator's word of 2026-12-01: two selects took a row of their own for choices he
 * rarely changes). The icon is lit while a choice is not the default, so a filtered list
 * never looks like the whole list.
 */
function SessionTools(props: {
    query: string;
    onQuery: (query: string) => void;
    choice: CardsChoice;
    onSort: (sort: CardSort) => void;
    onFilter: (filter: CardFilter) => void;
}) {
    const { choice } = props;
    const menu = useMenu<HTMLDivElement>();
    const changed = cardsChanged(choice);
    const chosen = `${SORT_LABELS[choice.sort]}, ${FILTER_LABELS[choice.filter]}`;
    const item = (label: string, on: boolean, pick: () => void) => (
        <button
            key={label}
            type="button"
            className="ui-menu-item"
            role="menuitemradio"
            aria-checked={on}
            onClick={pick}
        >
            <span className="sc-check">{on && <Icon name="check" />}</span>
            {label}
        </button>
    );
    return (
        <div className="sc-tools" ref={menu.ref}>
            <label className="sc-search">
                <Icon name="search" />
                <input
                    type="search"
                    value={props.query}
                    onChange={(event) => props.onQuery(event.target.value)}
                    placeholder="Search"
                    aria-label="Search sessions"
                />
            </label>
            <IconButton
                icon="filter"
                label={changed ? `Sort and filter: ${chosen}` : "Sort and filter"}
                active={menu.open || changed}
                onClick={menu.toggle}
            />
            {menu.open && (
                <div className="ui-menu sc-sort-menu" role="menu">
                    <p className="ui-label">Sort</p>
                    {CARD_SORTS.map((sort) =>
                        item(SORT_LABELS[sort], choice.sort === sort, () => props.onSort(sort)))}
                    <p className="ui-label">Show</p>
                    {CARD_FILTERS.map((filter) =>
                        item(FILTER_LABELS[filter], choice.filter === filter,
                            () => props.onFilter(filter)))}
                </div>
            )}
        </div>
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
            <SessionTools
                query={query}
                onQuery={setQuery}
                choice={choice}
                onSort={setSort}
                onFilter={setFilter}
            />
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

/**
 * The pinned "+ New …" button that opens the composer in the working area (s038). It is
 * pressed while the composer it opens shows.
 */
function NewButton(props: { label: string; active: boolean; onClick: () => void }) {
    return (
        <button
            type="button"
            className="side-add ui-btn"
            onClick={props.onClick}
            aria-label={props.label}
            aria-pressed={props.active}
        >
            + {props.label}
        </button>
    );
}

// The sessions list: the one list of the window. A head with the search and the sort and
// filter, the row `+ New session`, then one row of the same height per session, grouped by
// who has to act. The window's drawer draws it beside the work (`SessionsDrawer.tsx`), and
// a pop-out window draws it alone (`?pane=sessions`). What a row says and in which order
// is decided in `session-list.ts`.
import {
    useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode,
} from "react";

import type { SessionView } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import type { Opened } from "./opened.ts";
import { Icon } from "./PaneHead.tsx";
import {
    CARD_FILTERS,
    CARD_SORTS,
    DEFAULT_CARDS,
    loadCards,
    saveCards,
    type CardFilter,
    type CardSort,
    type ListedSession,
} from "./session-cards.ts";
import { listGroups, listRow, ROW_PX } from "./session-list.ts";
import { SessionTools } from "./SessionTools.tsx";
import type { Seen } from "./sidebar.ts";

import "./session-list.css";

export type { RunAction } from "./SessionForms.tsx";

/** The archive, where the list has it: the drawer's. A pop-out lists live sessions only. */
export interface ListArchive {
    items: readonly ListedSession[];
    /** A click on an archived row opens its read-only page. */
    onOpen: (dir: string) => void;
    onRestore: (dir: string) => void;
    onDelete: (dir: string) => void;
}

export interface SessionsPaneProps {
    sessions: [string, SessionView][];
    selected: string | undefined;
    onSelect: (dir: string) => void;
    onArchive: (dir: string) => void;
    /** An optimistic row at the top while Start has not been answered. */
    pendingTitle?: string | null;
    /** Escape with nothing left to clear: the caller moves the focus back to the work. */
    onLeave?: (() => void) | undefined;
    /** When he last opened each session, for the sort `Last opened`. A pop-out has none. */
    opened?: Opened | undefined;
    /** The needs-you lines he has looked at: a row with another one carries the dot. */
    seen?: Seen | undefined;
    /** `+ New session`, the first row. A pop-out has none. */
    onNew?: (() => void) | undefined;
    /** Home shows: the first row is where he is. */
    atHome?: boolean | undefined;
    archive?: ListArchive | undefined;
    /** What the drawer puts before and after the search in the head: its toggle, its menu. */
    lead?: ReactNode;
    trail?: ReactNode;
    /** Moves when `⌘K` asks for the search box. */
    searchAsk?: number | undefined;
}

function windowStorage(): Storage | undefined {
    try {
        return window.sessionStorage;
    } catch {
        return undefined;
    }
}

/** The time, renewed each minute: the list's `4 min ago` follows it. */
export function useMinuteClock(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 60_000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

const NEVER_OPENED: Opened = {};
const NONE_SEEN: Seen = {};

/**
 * The record the sort `Last opened` reads. The list is on screen while he opens a session
 * from it, so the record of that very click would move the row away under his pointer.
 * The list keeps the order it has while the pointer or the focus is in it, and takes the
 * new one when he leaves it.
 */
function useSettled(opened: Opened, held: boolean): Opened {
    const [settled, setSettled] = useState(opened);
    useEffect(() => {
        if (!held) {
            setSettled(opened);
        }
    }, [opened, held]);
    return settled;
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

/**
 * One session: two lines at one height. The row is a button; its menu is a second button
 * beside it, drawn on hover and on focus, and the right-click of the row.
 */
function Row(props: {
    item: ListedSession;
    selected: boolean;
    now: Date;
    seen: Seen;
    onOpen: () => void;
    onMenu: (x: number, y: number) => void;
}) {
    const { item } = props;
    const row = listRow(item, props.now, props.seen);
    return (
        <li className="sl-item" data-dir={item.dir}>
            <button
                type="button"
                className="sl-row"
                style={{ height: ROW_PX }}
                data-selected={props.selected ? "" : undefined}
                aria-current={props.selected ? "true" : undefined}
                aria-label={row.label}
                onClick={props.onOpen}
                onContextMenu={(event: MouseEvent) => {
                    event.preventDefault();
                    props.onMenu(event.clientX, event.clientY);
                }}
            >
                <span className="sl-line">
                    <span className="sl-title" title={row.title}>{row.title}</span>
                    {row.working && <span className="dot session-working" title="Working" />}
                    {row.unseen && <span className="dot sl-unseen" title="Not seen yet" />}
                </span>
                <span className="sl-line sl-second">
                    <span
                        className="sl-state"
                        data-tone={row.state.tone}
                        title={row.state.tip === "" ? undefined : row.state.tip}
                    >
                        {row.state.text}
                    </span>
                    <span
                        className="sl-facts"
                        title={row.factsTip === "" ? undefined : row.factsTip}
                    >
                        {row.prs !== null && (
                            <span
                                className="sl-prs"
                                data-tone={row.prs.failing ? "fail" : undefined}
                            >
                                <Icon name="pull-request" />
                                {row.prs.open}
                            </span>
                        )}
                        {row.stack !== null && <span className={`dot dot-${row.stack}`} />}
                        {row.cost !== null && (
                            <span data-tone={row.costWarn ? "warn" : undefined}>{row.cost}</span>
                        )}
                    </span>
                </span>
            </button>
            <button
                type="button"
                className="icon-button sl-more"
                aria-label={`Actions for ${row.title}`}
                title="Actions"
                onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect();
                    props.onMenu(box.left, box.bottom);
                }}
            >
                <Icon name="more" />
            </button>
        </li>
    );
}

export function SessionsPane(props: SessionsPaneProps) {
    const now = useMinuteClock();
    const { archive } = props;
    const filters = archive === undefined
        ? CARD_FILTERS.filter((filter) => filter !== "archived")
        : CARD_FILTERS;
    const [choice, setChoice] = useState(() => {
        const stored = loadCards(windowStorage());
        return filters.includes(stored.filter)
            ? stored
            : { ...stored, filter: DEFAULT_CARDS.filter };
    });
    const [pointerIn, setPointerIn] = useState(false);
    const [focusIn, setFocusIn] = useState(false);
    const opened = useSettled(props.opened ?? NEVER_OPENED, pointerIn || focusIn);
    const [query, setQuery] = useState("");
    const [asking, setAsking] = useState<string | null>(null);
    const [menu, setMenu] = useState<{ item: ListedSession; x: number; y: number } | null>(null);
    const search = useRef<HTMLInputElement>(null);
    useEffect(() => {
        saveCards(windowStorage(), choice);
    }, [choice]);
    useEffect(() => {
        if (props.searchAsk !== undefined && props.searchAsk > 0) {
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
    const groups = listGroups([...live, ...(archive?.items ?? [])], choice, query, opened);
    const setFilter = (filter: CardFilter) => setChoice((old) => ({ ...old, filter }));
    const setSort = (sort: CardSort) => setChoice((old) => ({ ...old, sort }));
    // The keys of the search box and the rows. The filter's menu and an archive question
    // keep theirs.
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) {
            return;
        }
        const box = search.current;
        const row = target.closest<HTMLElement>("button.sl-row, button.sl-new");
        if (target !== box && row === null) {
            return;
        }
        if (event.key === "Escape") {
            if (target === box && query !== "") {
                setQuery("");
            } else if (props.onLeave !== undefined) {
                props.onLeave();
            } else {
                return;
            }
            // The window's own Escape (a maximized group, the way back from a page) is not
            // what he pressed it for here.
            event.stopPropagation();
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") {
            return;
        }
        // The Library's file browser takes the arrows and Enter of the whole window
        // (`file-browser-hooks.ts`): the list's own stop here, or a row's Enter would open
        // a file instead of the session.
        event.stopPropagation();
        if (event.key === "Enter") {
            return;
        }
        const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(
            "button.sl-row, button.sl-new",
        )];
        const at = row === null ? -1 : rows.indexOf(row);
        const next = at + (event.key === "ArrowDown" ? 1 : -1);
        const goal = next === -1 ? box : rows[next];
        if (goal !== null && goal !== undefined) {
            goal.focus();
            event.preventDefault();
        }
    };
    const fromMenu = (run: (dir: string) => void) => () => {
        if (menu !== null) {
            setMenu(null);
            run(menu.item.dir);
        }
    };
    return (
        <section
            className="pane sessions-pane"
            aria-label="Sessions"
            onKeyDown={onKeyDown}
            onPointerEnter={() => setPointerIn(true)}
            onPointerLeave={() => setPointerIn(false)}
            onFocus={() => setFocusIn(true)}
            onBlur={(event) => {
                if (!(event.relatedTarget instanceof Node)
                    || !event.currentTarget.contains(event.relatedTarget)) {
                    setFocusIn(false);
                }
            }}
        >
            <div className="sl-head">
                {props.lead}
                <SessionTools
                    query={query}
                    onQuery={setQuery}
                    placeholder="Search"
                    choice={choice}
                    sorts={CARD_SORTS}
                    filters={filters}
                    onSort={setSort}
                    onFilter={setFilter}
                    inputRef={search}
                />
                {props.trail}
            </div>
            <div className="sl-scroll">
                {props.onNew !== undefined && (
                    <button
                        type="button"
                        className="sl-new"
                        aria-current={props.atHome === true ? "page" : undefined}
                        title="New session (⌘N)"
                        onClick={props.onNew}
                    >
                        <Icon name="plus" />
                        New session
                    </button>
                )}
                {props.pendingTitle != null && props.pendingTitle.length > 0 && (
                    <div
                        className="sl-row sl-pending"
                        style={{ height: ROW_PX }}
                        data-selected=""
                        aria-label="Starting session"
                    >
                        <span className="sl-line">
                            <span className="sl-title">{props.pendingTitle}</span>
                            <span className="dot session-working" />
                        </span>
                        <span className="sl-line sl-second">
                            <span className="sl-state" data-tone="plain">starting</span>
                        </span>
                    </div>
                )}
                {groups.map((group) => (
                    <div key={group.label} role="group" aria-label={group.label}>
                        <div className="sl-group">
                            <span className="ui-label">{group.label}</span>
                            <span className="sl-count">{group.items.length}</span>
                        </div>
                        <ul className="sl-list">
                            {group.items.map((item) => (asking === item.dir ? (
                                <li key={item.dir} className="sl-item" data-dir={item.dir}>
                                    <div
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
                                            <button
                                                type="button"
                                                onClick={() => setAsking(null)}
                                                autoFocus
                                            >
                                                cancel
                                            </button>
                                        </span>
                                    </div>
                                </li>
                            ) : (
                                <Row
                                    key={item.dir}
                                    item={item}
                                    now={now}
                                    seen={props.seen ?? NONE_SEEN}
                                    selected={!item.archived && item.dir === props.selected}
                                    onOpen={() => (item.archived
                                        ? archive?.onOpen(item.dir)
                                        : props.onSelect(item.dir))}
                                    onMenu={(x, y) => setMenu({ item, x, y })}
                                />
                            )))}
                        </ul>
                    </div>
                ))}
                {groups.length === 0 && (
                    <p className="sl-none">
                        {choice.filter === "archived" ? "No archived sessions." : "No sessions."}
                    </p>
                )}
            </div>
            {menu !== null && (
                <RowMenu
                    x={menu.x}
                    y={menu.y}
                    archived={menu.item.archived}
                    onArchive={fromMenu(setAsking)}
                    onRestore={fromMenu((dir) => archive?.onRestore(dir))}
                    onDelete={fromMenu((dir) => archive?.onDelete(dir))}
                />
            )}
        </section>
    );
}

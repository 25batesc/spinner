// The sessions list: the one list of the window. A head with the search and the sort and
// filter, the row `+ New session`, then a row of the same height per session, in the order
// the sort menu says, under a header per project (the operator, 2026-12-03: "i like the
// idea of organizing sessions by project on the side bar"). `Group by project` off is the
// one flat list he asked for on 2026-12-02 instead of three groups by state. The window's
// drawer draws it beside the work (`SessionsDrawer.tsx`), and a pop-out window draws it
// alone (`?pane=sessions`). What a row says is decided in `session-list.ts`, which rows
// show and in which order in `session-cards.ts`, the groups in `session-groups.ts`.
import {
    useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent,
    type ReactNode,
} from "react";

import type { ProjectRenamedEvent, SessionView } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import { heldChanged, type Changed } from "./changed.ts";
import { MachineMark } from "./MachineMark.tsx";
import { Icon } from "./PaneHead.tsx";
import { droppedTip, fittedMarks, rowStateRoom } from "./pr-marks.ts";
import { MarkFace, PrMarks, useMarkPopovers, type MarkPopovers } from "./PrMarks.tsx";
import {
    CARD_FILTERS,
    CARD_SORTS,
    DEFAULT_CARDS,
    loadCards,
    saveCards,
    visibleSessions,
    type CardFilter,
    type CardSort,
    type ListedSession,
} from "./session-cards.ts";
import {
    foldedMarks, foldKey, GROUP_HEAD_PX, groupLabel, groupSessions, groupStop, listStops,
    loadFolds, NEW_STOP, newInLabel, nextStop, NO_PROJECT, pruneFolds, renameFold, rowStop,
    saveFolds,
    SEARCH_STOP, toggleFold, type Folds, type SessionGroup,
} from "./session-groups.ts";
import { fittedRowState, listRow, ROW_PX } from "./session-list.ts";
import { SessionTools } from "./SessionTools.tsx";
import type { Seen } from "./sidebar.ts";
import { StateMark } from "./StateMark.tsx";
import { storageOrUndefined } from "./useDock.ts";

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
    /** `n more in the PRs panel` of a mark's list. A pop-out has none. */
    onShowPrs?: ((dir: string) => void) | undefined;
    onArchive: (dir: string) => void;
    /** An optimistic row at the top while Start has not been answered. */
    pendingTitle?: string | null;
    /** Escape with nothing left to clear: the caller moves the focus back to the work. */
    onLeave?: (() => void) | undefined;
    /**
     * When he last changed something in each session, for the sort `Last changed by you`.
     * A pop-out has none.
     */
    changed?: Changed | undefined;
    /** The needs-you lines he has looked at: a row with another one carries the dot. */
    seen?: Seen | undefined;
    /** `+ New session`, the first row. A pop-out has none. */
    onNew?: (() => void) | undefined;
    /** Home shows: the first row is where he is. */
    atHome?: boolean | undefined;
    /** The names of the machine's projects; undefined until the daemon answered. */
    projects?: readonly string[] | undefined;
    /** The last rename of a project the window was told of: its group keeps its fold. */
    renamed?: ProjectRenamedEvent | null | undefined;
    /** A header's `+`: Home, with the group's project chosen. A pop-out has none. */
    onNewIn?: ((project: string) => void) | undefined;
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

const NEVER_CHANGED: Changed = {};
const NONE_SEEN: Seen = {};
const NONE_FOLDED: Folds = [];

/**
 * The record the sort `Last changed by you` reads. The list is on screen while he changes
 * a session, and a row that moved while his pointer rests on the list would move away
 * under it. The list keeps the order it has while the pointer or the focus is in it, and
 * takes the new one when he leaves it. A change he makes from the chat box, with the
 * pointer there, moves the row at once: the focus is in the dock. A session he starts
 * goes first at once even in a held list (`heldChanged`): he pressed `New session` in the
 * list, so his pointer is still there when its row arrives.
 */
function useSettled(changed: Changed, held: boolean, dirs: readonly string[]): Changed {
    const [settled, setSettled] = useState(changed);
    // The sessions the list had when its order last settled.
    const known = useRef(dirs);
    const listed = dirs.join("\n");
    useEffect(() => {
        if (held) {
            setSettled((old) => heldChanged(old, changed, known.current));
        } else {
            known.current = dirs;
            setSettled(changed);
        }
        // `listed` stands for `dirs`, which is a new array at each render.
    }, [changed, held, listed]);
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
 * beside it, drawn on hover and on focus, and the right-click of the row. The pull-request
 * marks are buttons too, so they stand beside the row's button and over it: the row keeps
 * their room on line 2 with a copy that is not drawn, and the layer over the row draws the
 * marks and keeps the room of the cost the same way. A running stack is a small label
 * after the title.
 */
function Row(props: {
    item: ListedSession;
    selected: boolean;
    now: Date;
    seen: Seen;
    /** The width of the list: a narrow one draws fewer marks. */
    width: number;
    popovers: MarkPopovers;
    onOpen: () => void;
    onShowPrs: (() => void) | undefined;
    onMenu: (x: number, y: number) => void;
}) {
    const { item } = props;
    const row = listRow(item, props.now, props.seen);
    const { shown, dropped } = fittedMarks(row.marks, {
        width: props.width, cost: row.cost,
    });
    const stateRoom = rowStateRoom(
        shown,
        { width: props.width, cost: row.cost },
        row.mark !== null || row.settingUp,
    );
    const state = fittedRowState(row, stateRoom);
    const factsTip = [row.factsTip, droppedTip(dropped)].filter((tip) => tip !== "").join("\n");
    const rest = row.cost !== null && (
        <span data-tone={row.costWarn ? "warn" : undefined}>{row.cost}</span>
    );
    return (
        <li className="sl-item" data-dir={item.dir}>
            <button
                type="button"
                className="sl-row"
                style={{ height: ROW_PX }}
                data-stop={rowStop(item.dir)}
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
                    {row.stack !== null && (
                        <span
                            className={`ui-badge sl-stack ${
                                row.stack === "up" ? "ui-badge-ok" : "ui-badge-warn"
                            }`}
                        >
                            <MachineMark
                                kind={row.stack === "up" ? "stack-up" : "stack-starting"}
                                size={10}
                                motion={row.stack === "up" ? undefined : "run"}
                            />
                            {row.stack === "up" ? "stack up" : "spinning up"}
                        </span>
                    )}
                    {row.working && <StateMark state="working" />}
                </span>
                <span className="sl-line sl-second">
                    {row.mark !== null && <StateMark state={row.mark} />}
                    {row.settingUp && <MachineMark kind="gear" />}
                    <span
                        className="sl-state"
                        data-tone={state.tone}
                        title={state.tip === "" ? undefined : state.tip}
                    >
                        {state.text}
                    </span>
                    <span className="sl-facts" title={factsTip === "" ? undefined : factsTip}>
                        {shown.length > 0 && (
                            <span className="sl-marks" aria-hidden="true">
                                {shown.map((mark) => (
                                    <span key={mark.state} className="sl-mark">
                                        <MarkFace mark={mark} />
                                    </span>
                                ))}
                            </span>
                        )}
                        {rest}
                    </span>
                </span>
            </button>
            {shown.length > 0 && (
                <span className="sl-facts sl-over">
                    <PrMarks
                        dir={item.dir}
                        view={item.view}
                        marks={shown}
                        popovers={props.popovers}
                        onMore={props.onShowPrs}
                    />
                    {rest}
                </span>
            )}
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

/**
 * A group's header: one line that folds the group, and `+` for a new session in its
 * project. Folded, it says what its rows would: the dot of a session that needs him, and
 * the edge of the session he is in. The button's name says open or folded in words, so it
 * carries no `aria-expanded` that would say it twice.
 */
function GroupHead(props: {
    group: SessionGroup;
    open: boolean;
    selected: string | undefined;
    seen: Seen;
    onFold: () => void;
    onNew: (() => void) | undefined;
}) {
    const { group, open } = props;
    const marks = foldedMarks(group, props.selected, props.seen);
    return (
        <div
            className="sl-group-head"
            style={{ height: GROUP_HEAD_PX }}
            data-current={!open && marks.current ? "" : undefined}
        >
            <button
                type="button"
                className="sl-group-fold"
                data-stop={groupStop(group.project)}
                aria-label={groupLabel(group, open, marks.needs)}
                onClick={props.onFold}
                onKeyDown={(event) => {
                    if (foldKey(event.key, open) !== null) {
                        props.onFold();
                        event.preventDefault();
                        event.stopPropagation();
                    }
                }}
            >
                <Icon name="chevron" />
                <span className="sl-group-name" title={group.name}>{group.name}</span>
                <span className="sl-count">{group.rows.length}</span>
                {!open && marks.needs > 0 && (
                    <StateMark
                        state="needs"
                        title={marks.needs === 1
                            ? "1 session needs you"
                            : `${marks.needs} sessions need you`}
                    />
                )}
            </button>
            {props.onNew !== undefined && (
                <button
                    type="button"
                    className="icon-button sl-group-new"
                    aria-label={newInLabel(group)}
                    title={newInLabel(group)}
                    onClick={props.onNew}
                >
                    <Icon name="plus" />
                </button>
            )}
        </div>
    );
}

export function SessionsPane(props: SessionsPaneProps) {
    const now = useMinuteClock();
    const { archive, onShowPrs, onNewIn } = props;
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
    const popovers = useMarkPopovers();
    const changed = useSettled(
        props.changed ?? NEVER_CHANGED,
        pointerIn || focusIn || popovers.open !== null,
        props.sessions.map(([dir]) => dir),
    );
    const pane = useRef<HTMLElement>(null);
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        const element = pane.current;
        if (element === null) {
            return;
        }
        const measure = () => setWidth(element.getBoundingClientRect().width);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const [query, setQuery] = useState("");
    // The folded groups, remembered across restarts as the dock's layout is. A search
    // shows every group open and leaves the record alone.
    const [folds, setFolds] = useState(() => loadFolds(storageOrUndefined()));
    const { renamed } = props;
    useEffect(() => {
        if (renamed === undefined || renamed === null) {
            return;
        }
        const next = renameFold(folds, renamed.from, renamed.to);
        // A window that did not have the group folded writes nothing: the stored record
        // is the one of the window that folded it.
        if (next !== folds) {
            setFolds(next);
            saveFolds(storageOrUndefined(), next);
        }
    }, [renamed]);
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
    const listed = [...live, ...(archive?.items ?? [])];
    const rows = visibleSessions(listed, choice.filter, query, choice.sort, changed);
    const groups = choice.grouped ? groupSessions(rows, props.projects) : null;
    const searching = query.trim() !== "";
    const shut = searching ? NONE_FOLDED : folds;
    const fold = (project: string) => {
        if (searching) {
            return;
        }
        const recorded = listed.map((item) => item.view.summary.session.project ?? NO_PROJECT);
        const known = props.projects === undefined
            ? undefined
            : [...props.projects, ...recorded];
        const next = pruneFolds(toggleFold(folds, project), known);
        setFolds(next);
        saveFolds(storageOrUndefined(), next);
    };
    const setFilter = (filter: CardFilter) => setChoice((old) => ({ ...old, filter }));
    const setSort = (sort: CardSort) => setChoice((old) => ({ ...old, sort }));
    const setGrouped = (grouped: boolean) => setChoice((old) => ({ ...old, grouped }));
    // The keys of the search box, the headers and the rows. The filter's menu, a header's
    // `+` and an archive question keep theirs.
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) {
            return;
        }
        const box = search.current;
        const row = target.closest<HTMLElement>("[data-stop]");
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
        // A row that shows its archive question has no button to stand on.
        const stops = listStops(props.onNew !== undefined, rows, groups, shut)
            .filter((stop) => asking === null || stop !== rowStop(asking));
        const next = nextStop(
            stops, row?.dataset["stop"] ?? null, event.key === "ArrowDown" ? 1 : -1,
        );
        const goal = next === SEARCH_STOP
            ? box
            : [...event.currentTarget.querySelectorAll<HTMLElement>("[data-stop]")]
                .find((element) => element.dataset["stop"] === next);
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
    const drawRow = (item: ListedSession) => (asking === item.dir ? (
        <li key={item.dir} className="sl-item" data-dir={item.dir}>
            <div className="sc-confirm" role="group" aria-label="Confirm archive">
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
            width={width}
            popovers={popovers}
            onOpen={() => (item.archived
                ? archive?.onOpen(item.dir)
                : props.onSelect(item.dir))}
            onShowPrs={item.archived || onShowPrs === undefined
                ? undefined
                : () => {
                    popovers.close();
                    onShowPrs(item.dir);
                }}
            onMenu={(x, y) => setMenu({ item, x, y })}
        />
    ));
    return (
        <section
            ref={pane}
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
                    onGrouped={setGrouped}
                    inputRef={search}
                />
                {props.trail}
            </div>
            <div className="sl-scroll">
                {props.onNew !== undefined && (
                    <button
                        type="button"
                        className="sl-new"
                        data-stop={NEW_STOP}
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
                            <StateMark state="working" />
                        </span>
                        <span className="sl-line sl-second">
                            <span className="sl-state" data-tone="plain">starting</span>
                        </span>
                    </div>
                )}
                {groups === null ? (
                    <ul className="sl-list">{rows.map(drawRow)}</ul>
                ) : groups.map((group) => {
                    const open = !shut.includes(group.project);
                    return (
                        <div
                            key={group.project}
                            className="sl-group"
                            role="group"
                            aria-label={group.name}
                            data-folded={open ? undefined : ""}
                        >
                            <GroupHead
                                group={group}
                                open={open}
                                selected={props.selected}
                                seen={props.seen ?? NONE_SEEN}
                                onFold={() => fold(group.project)}
                                onNew={onNewIn === undefined || !group.known
                                    ? undefined
                                    : () => onNewIn(group.project)}
                            />
                            {open && <ul className="sl-list">{group.rows.map(drawRow)}</ul>}
                        </div>
                    );
                })}
                {rows.length === 0 && (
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

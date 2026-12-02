// The docked Sessions panel of a session: the compact switcher (the operator's answer of
// 2026-12-01). Cards, a search box and a filter, beside the work. `+ New session` and the
// archive are the main view's (`SessionRows.tsx`); `Default` does not open this panel and
// `Working` does.
import { useEffect, useState, type MouseEvent } from "react";

import type { SessionView } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import {
    CARD_FILTERS,
    CARD_SORTS,
    cardFace,
    DEFAULT_CARDS,
    loadCards,
    saveCards,
    visibleSessions,
    type CardFilter,
    type CardSort,
    type ListedSession,
} from "./session-cards.ts";
import { SessionTools } from "./SessionTools.tsx";

export type { RunAction } from "./SessionForms.tsx";

export interface SessionsPaneProps {
    sessions: [string, SessionView][];
    selected: string | undefined;
    onSelect: (dir: string) => void;
    onArchive: (dir: string) => void;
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

/** The time, renewed each minute: the lists' `4 min ago` follows it. */
export function useMinuteClock(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 60_000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

function CardMenu(props: { x: number; y: number; onArchive: () => void }) {
    return (
        <div
            className="sc-menu ui-menu"
            role="menu"
            style={{ left: props.x, top: props.y }}
            onMouseDown={(event) => event.stopPropagation()}
        >
            <button type="button" role="menuitem" onClick={props.onArchive}>
                Archive
            </button>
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
    const className = props.selected ? "sc-card ui-card sc-selected" : "sc-card ui-card";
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

/** The docked panel lists live sessions only: the archive is a filter of the main view. */
const PANEL_FILTERS = CARD_FILTERS.filter((filter) => filter !== "archived");

export function SessionsPane(props: SessionsPaneProps) {
    const now = useMinuteClock();
    const [choice, setChoice] = useState(() => {
        const stored = loadCards(windowStorage());
        // The record is from before the two levels when it names the archive.
        return stored.filter === "archived" ? { ...stored, filter: DEFAULT_CARDS.filter } : stored;
    });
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
    const items: ListedSession[] = props.sessions.map(([dir, view]) => ({
        dir, view, archived: false,
    }));
    const shown = visibleSessions(items, choice.filter, query, choice.sort);
    const setFilter = (filter: CardFilter) => setChoice((old) => ({ ...old, filter }));
    const setSort = (sort: CardSort) => setChoice((old) => ({ ...old, sort }));
    return (
        <section className="pane sessions-pane" aria-label="Sessions">
            <SessionTools
                query={query}
                onQuery={setQuery}
                placeholder="Search"
                choice={choice}
                sorts={CARD_SORTS}
                filters={PANEL_FILTERS}
                onSort={setSort}
                onFilter={setFilter}
            />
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
                        selected={item.dir === props.selected}
                        asking={asking === item.dir}
                        onSelect={() => props.onSelect(item.dir)}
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
                {shown.length === 0 && <li className="muted">No sessions.</li>}
            </ul>
            {menu !== null && (
                <CardMenu
                    x={menu.x}
                    y={menu.y}
                    onArchive={() => {
                        const dir = menu.dir;
                        setMenu(null);
                        setAsking(dir);
                    }}
                />
            )}
        </section>
    );
}

// The window's sessions drawer (`drawer.ts`): a column at the window's edge, beside the work
// and outside the dock. Open it is the sessions list (`SessionsPane.tsx`) at a width he
// drags, with the pages of the work area as quiet rows at its foot. Closed it is a strip:
// the button that pulls it out, `+` for a new session, the count of the sessions that
// newly need the operator, two letters per session toned by its state, and one button
// with the pages. The list stays mounted behind the strip, so pulling it out finds its
// search and its place.
import { useLayoutEffect, useRef, useState } from "react";

import type { ProjectRenamedEvent, SessionView } from "@spinner/protocol";

import type { Changed } from "./changed.ts";
import {
    draggedWidth, DRAWER_KEY_STEP_PX, DRAWER_MAX_W, DRAWER_MIN_W, markLabel, markRoom,
    stripMarks, type DrawerSide,
} from "./drawer.ts";
import { Icon, IconButton } from "./PaneHead.tsx";
import { SessionsPane, type ListArchive } from "./SessionsPane.tsx";
import type { Seen } from "./sidebar.ts";
import type { DrawerApi } from "./useDrawer.ts";
import { useMenu } from "./useMenu.ts";

import "./drawer.css";

export interface SessionsDrawerProps {
    drawer: DrawerApi;
    /** A home without a session has nothing to list: the drawer draws nothing. */
    hidden: boolean;
    sessions: [string, SessionView][];
    /** The session the work area shows; undefined on Home and on a page. */
    current: string | undefined;
    /** When he last changed something in each session: the sort `Last changed by you`. */
    changed: Changed;
    /** The needs-you lines he has looked at: the dot of a row with another one. */
    seen: Seen;
    /** The other sessions that newly need him: the count at the top of the strip. */
    needs: number;
    onSelect: (dir: string) => void;
    /** `n more in the PRs panel` of a row's pull-request marks. */
    onShowPrs: (dir: string) => void;
    onArchive: (dir: string) => void;
    archive: ListArchive;
    pendingTitle: string | null;
    /** `+ New session`: Home, with the start box focused. */
    onNew: () => void;
    /** The `+` of a project's header in the list: Home, with that project chosen. */
    onNewIn: (project: string) => void;
    /** The names of the machine's projects; undefined until the daemon answered. */
    projects: readonly string[] | undefined;
    /** The last rename of a project: its group keeps its fold. */
    renamed: ProjectRenamedEvent | null;
    /** The work area shows Home. */
    atHome: boolean;
    /** Projects and each plugin's page, in the order of the foot. */
    pages: readonly DrawerPage[];
    /** Escape in the list with nothing left to clear. */
    onLeave: () => void;
    /** Moves when `⌘K` asks for the list's search box. */
    searchAsk: number;
}

/** The strip's marks, as many as its height holds. */
function Marks(props: {
    sessions: readonly [string, SessionView][];
    current: string | undefined;
    onSelect: (dir: string) => void;
    onMore: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState(0);
    useLayoutEffect(() => {
        const element = ref.current;
        if (element === null) {
            return;
        }
        const measure = () => setHeight(element.getBoundingClientRect().height);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const { marks, more } = stripMarks(props.sessions, markRoom(height));
    return (
        <div className="drawer-marks" ref={ref}>
            {marks.map((mark) => (
                <button
                    key={mark.dir}
                    type="button"
                    className="drawer-mark"
                    data-dir={mark.dir}
                    data-state={mark.state}
                    aria-current={mark.dir === props.current ? "true" : undefined}
                    aria-label={markLabel(mark)}
                    title={markLabel(mark)}
                    onClick={() => props.onSelect(mark.dir)}
                >
                    {mark.initials}
                </button>
            ))}
            {more > 0 && (
                <button
                    type="button"
                    className="drawer-mark"
                    title={`${more} more sessions: show the list`}
                    onClick={props.onMore}
                >
                    +{more}
                </button>
            )}
        </div>
    );
}

/** The list's inner edge: a drag or an arrow key sets its width, as a divider of the dock. */
function Divider(props: { side: DrawerSide; width: number; onResize: (width: number) => void }) {
    const start = useRef<{ at: number; width: number } | null>(null);
    return (
        <div
            className="dock-divider drawer-divider"
            data-direction="row"
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize the sessions"
            aria-valuenow={props.width}
            aria-valuemin={DRAWER_MIN_W}
            aria-valuemax={DRAWER_MAX_W}
            onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                start.current = { at: event.clientX, width: props.width };
            }}
            onPointerMove={(event) => {
                const from = start.current;
                if (from !== null) {
                    props.onResize(draggedWidth(props.side, from.width, event.clientX - from.at));
                }
            }}
            onPointerUp={() => {
                start.current = null;
            }}
            onKeyDown={(event) => {
                const sign = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (sign === 0) {
                    return;
                }
                props.onResize(draggedWidth(props.side, props.width, sign * DRAWER_KEY_STEP_PX));
                event.preventDefault();
            }}
        />
    );
}

function EdgeMenu(props: { side: DrawerSide; onMove: (side: DrawerSide) => void }) {
    const menu = useMenu<HTMLSpanElement>();
    const other: DrawerSide = props.side === "right" ? "left" : "right";
    return (
        <span className="toolbar-menu drawer-menu" ref={menu.ref}>
            <IconButton
                icon="more"
                label="Sessions menu"
                active={menu.open}
                onClick={menu.toggle}
            />
            {menu.open && (
                <div className="menu" role="menu" aria-label="Sessions menu">
                    <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                            menu.close();
                            props.onMove(other);
                        }}
                    >
                        Move to the {other} edge
                    </button>
                </div>
            )}
        </span>
    );
}

/** A page of the work area, as the drawer's foot names it. */
export interface DrawerPage {
    id: string;
    label: string;
    count: number | undefined;
    /** The work area shows this page. */
    current: boolean;
    onOpen: () => void;
}

/** The pages at the foot of the open drawer: quiet labelled rows. */
function PageRows({ pages }: { pages: readonly DrawerPage[] }) {
    return (
        <nav className="drawer-foot" aria-label="Pages">
            {pages.map((page) => (
                <button
                    key={page.id}
                    type="button"
                    className="ui-row drawer-page"
                    aria-current={page.current ? "page" : undefined}
                    onClick={page.onOpen}
                >
                    {page.label}
                    {page.count !== undefined && <span className="sl-count">{page.count}</span>}
                </button>
            ))}
        </nav>
    );
}

/** The pages at the foot of the strip: one button with a menu, above the Settings gear. */
function PageMenu({ pages }: { pages: readonly DrawerPage[] }) {
    const menu = useMenu<HTMLSpanElement>();
    return (
        <span className="toolbar-menu drawer-pages" ref={menu.ref}>
            <IconButton
                icon="projects"
                label="Pages"
                active={menu.open || pages.some((page) => page.current)}
                onClick={menu.toggle}
            />
            {menu.open && (
                <div className="menu" role="menu" aria-label="Pages">
                    {pages.map((page) => (
                        <button
                            key={page.id}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                menu.close();
                                page.onOpen();
                            }}
                        >
                            {page.label}
                            {page.count !== undefined && (
                                <span className="sl-count">{page.count}</span>
                            )}
                        </button>
                    ))}
                </div>
            )}
        </span>
    );
}

export function SessionsDrawer(props: SessionsDrawerProps) {
    const { drawer } = props;
    const toggle = (
        <button
            type="button"
            className="icon-button drawer-toggle"
            aria-label="Sessions"
            aria-expanded={drawer.open}
            title={drawer.open ? "Hide the sessions (⌘B)" : "Show the sessions (⌘B)"}
            onClick={drawer.toggle}
        >
            <Icon name="sessions" />
        </button>
    );
    return (
        <aside
            className="sessions-drawer"
            aria-label="Sessions drawer"
            data-side={drawer.side}
            data-open={drawer.open ? "" : undefined}
            hidden={props.hidden}
            style={{ width: drawer.space }}
        >
            {drawer.open ? (
                <Divider side={drawer.side} width={drawer.width} onResize={drawer.resize} />
            ) : (
                // The strip has a set width: a hairline only, as beside a minimized group.
                <div className="dock-divider drawer-divider" data-direction="row" data-fixed="" />
            )}
            {!drawer.open && (
                <>
                    <header className="drawer-head">{toggle}</header>
                    <IconButton
                        icon="plus"
                        label="New session (⌘N)"
                        className="drawer-new"
                        active={props.atHome}
                        onClick={props.onNew}
                    />
                    {props.needs > 0 && (
                        <span
                            className="drawer-count"
                            title={props.needs === 1
                                ? "1 session newly needs you"
                                : `${props.needs} sessions newly need you`}
                        >
                            {props.needs}
                        </span>
                    )}
                    <Marks
                        sessions={props.sessions}
                        current={props.current}
                        onSelect={props.onSelect}
                        onMore={drawer.toggle}
                    />
                    <PageMenu pages={props.pages} />
                </>
            )}
            <div className="drawer-list" hidden={!drawer.open}>
                <SessionsPane
                    sessions={props.sessions}
                    selected={props.current}
                    onSelect={props.onSelect}
                    onShowPrs={props.onShowPrs}
                    onArchive={props.onArchive}
                    pendingTitle={props.pendingTitle}
                    onLeave={props.onLeave}
                    changed={props.changed}
                    seen={props.seen}
                    onNew={props.onNew}
                    onNewIn={props.onNewIn}
                    projects={props.projects}
                    renamed={props.renamed}
                    atHome={props.atHome}
                    archive={props.archive}
                    lead={toggle}
                    trail={<EdgeMenu side={drawer.side} onMove={drawer.move} />}
                    searchAsk={props.searchAsk}
                />
                <PageRows pages={props.pages} />
            </div>
        </aside>
    );
}

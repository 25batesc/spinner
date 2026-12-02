// The window's sessions drawer (`drawer.ts`): a column at the window's edge, beside the work
// and outside the dock. Closed it is a strip: the button that pulls it out, the count of
// the sessions that newly need the operator, and two letters per session, toned by its
// state. Open it is the compact list (`SessionsPane.tsx`), at a width he drags. The list
// stays mounted behind the strip, so pulling it out finds its search and its place.
import { useLayoutEffect, useRef, useState } from "react";

import type { SessionView } from "@spinner/protocol";

import {
    draggedWidth, DRAWER_KEY_STEP_PX, DRAWER_MAX_W, DRAWER_MIN_W, markLabel, markRoom,
    stripMarks, type DrawerSide,
} from "./drawer.ts";
import { Icon, IconButton } from "./PaneHead.tsx";
import { SessionsPane } from "./SessionsPane.tsx";
import type { DrawerApi } from "./useDrawer.ts";
import { useMenu } from "./useMenu.ts";

import "./drawer.css";

export interface SessionsDrawerProps {
    drawer: DrawerApi;
    /** The main view's Sessions tab shows: the page is the list, so the drawer draws nothing. */
    hidden: boolean;
    sessions: [string, SessionView][];
    /** The session he is in, or at the main view the one he was in last. */
    current: string | undefined;
    /** The other sessions that newly need him: the count at the top of the strip. */
    needs: number;
    onSelect: (dir: string) => void;
    onArchive: (dir: string) => void;
    pendingTitle: string | null;
    /** `+ New session`. Undefined at the main view, whose title row has the button. */
    onNew: (() => void) | undefined;
    /** Escape in the list with nothing left to clear. */
    onLeave: () => void;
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

export function SessionsDrawer(props: SessionsDrawerProps) {
    const { drawer } = props;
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
            <header className="drawer-head">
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
                {drawer.open && props.onNew !== undefined && (
                    <button type="button" className="ui-btn drawer-new" onClick={props.onNew}>
                        + New session
                    </button>
                )}
                {drawer.open && <EdgeMenu side={drawer.side} onMove={drawer.move} />}
            </header>
            {!drawer.open && props.needs > 0 && (
                <span
                    className="drawer-count"
                    title={props.needs === 1
                        ? "1 session newly needs you"
                        : `${props.needs} sessions newly need you`}
                >
                    {props.needs}
                </span>
            )}
            {!drawer.open && (
                <Marks
                    sessions={props.sessions}
                    current={props.current}
                    onSelect={props.onSelect}
                    onMore={drawer.toggle}
                />
            )}
            <div className="drawer-list" hidden={!drawer.open}>
                <SessionsPane
                    sessions={props.sessions}
                    selected={props.current}
                    onSelect={props.onSelect}
                    onArchive={props.onArchive}
                    pendingTitle={props.pendingTitle}
                    onLeave={props.onLeave}
                />
            </div>
        </aside>
    );
}

// One group's tab row: the shared tabs, the group's icon buttons, and the keyboard
// row. A pointer drag starts here; the drop zones live in `DockArea`.
import { useRef, type KeyboardEvent, type PointerEvent } from "react";

import { startDrag, updateDrag, type DragSession } from "./dock-drag.ts";
import { panelLabel, type DockGroup, type PanelId } from "./dock.ts";
import type { MinimizeTo } from "./dock-geom.ts";
import { Icon, IconButton, type IconName } from "./PaneHead.tsx";
import { StateMark } from "./StateMark.tsx";

const MINIMIZE_ICONS: Record<MinimizeTo, IconName> = {
    left: "collapse-left", right: "collapse-right", row: "minimize",
};

/** The words of the control that minimizes a group: they say where the group goes. */
export function minimizeLabel(to: MinimizeTo): string {
    return to === "row" ? "Minimize to tabs" : "Collapse to the side";
}

export interface DockTabsProps {
    group: DockGroup;
    focused: boolean;
    maximized: boolean;
    /** Set while the group is minimized: its tabs stand upright in a strip, or lie in a row. */
    minimized?: "strip" | "row" | undefined;
    /** What minimizing would give; null for the last open group, which cannot be minimized. */
    minimizeTo: MinimizeTo | null;
    showPopOut: boolean;
    /** A quiet dot, for a panel that has something waiting while it is not the active tab. */
    marks?: Partial<Record<PanelId, boolean>> | undefined;
    /** A tab whose label says more than the panel's name: `Terminal · web`. */
    labels?: Partial<Record<PanelId, string>> | undefined;
    onActivate: (panel: PanelId) => void;
    onClose: (panel: PanelId) => void;
    onDrag: (session: DragSession | null) => void;
    onMenu: (panel: PanelId, x: number, y: number) => void;
    onToggleMax: () => void;
    onToggleMin: () => void;
    /** The bar's `+`: opens the New tab in this group. */
    onNewTab: () => void;
    onPopOut?: (() => void) | undefined;
}

export function DockTabs(props: DockTabsProps) {
    const { group, onActivate, onClose, onDrag, onMenu } = props;
    const drag = useRef<DragSession | null>(null);
    const onKey = (event: KeyboardEvent<HTMLButtonElement>, panel: PanelId) => {
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            const dir = event.key === "ArrowRight" ? 1 : -1;
            const index = group.panels.indexOf(panel);
            const next = group.panels[(index + dir + group.panels.length) % group.panels.length];
            if (next !== undefined) {
                onActivate(next);
                const row = event.currentTarget.parentElement;
                queueMicrotask(() => {
                    row?.querySelector<HTMLElement>(`[data-dock-tab="${next}"]`)?.focus();
                });
            }
            event.preventDefault();
            return;
        }
        if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
            const rect = event.currentTarget.getBoundingClientRect();
            onMenu(panel, rect.left, rect.bottom);
            event.preventDefault();
        }
    };
    const onPointerDown = (event: PointerEvent<HTMLButtonElement>, panel: PanelId) => {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = startDrag(panel, event.clientX, event.clientY, event.pointerId);
    };
    const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
        const current = drag.current;
        if (current === null || current.pointerId !== event.pointerId) {
            return;
        }
        const next = updateDrag(current, event.clientX, event.clientY);
        drag.current = next;
        if (next.active) {
            onDrag(next);
        }
    };
    const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
        const current = drag.current;
        drag.current = null;
        if (current === null) {
            return;
        }
        if (current.active) {
            onDrag(updateDrag(current, event.clientX, event.clientY));
            onDrag(null);
            return;
        }
        onActivate(current.panel);
    };
    return (
        <div
            className="dock-tabs ui-pane-head"
            role="tablist"
            aria-label="Panels"
            data-focused={props.focused ? "" : undefined}
            onDoubleClick={(event) => {
                // Anywhere on the bar, a tab or the bare part (the operator's ask). The bar's
                // own buttons keep their double click, and a minimized group has no size to
                // fill the window from: its first click opens it.
                const target = event.target instanceof Element ? event.target : null;
                const onButton = target?.closest(
                    ".pane-controls, .dock-tab-close, .dock-add",
                ) != null;
                if (!onButton && props.minimized === undefined) {
                    props.onToggleMax();
                }
            }}
        >
            <div className="ui-tabs">
                {group.panels.map((panel) => {
                    const selected = panel === group.active;
                    return (
                        <button
                            key={panel}
                            type="button"
                            role="tab"
                            aria-selected={selected}
                            tabIndex={selected ? 0 : -1}
                            className="tab ui-tab dock-tab"
                            data-dock-tab={panel}
                            data-view={panel}
                            onKeyDown={(event) => onKey(event, panel)}
                            onPointerDown={(event) => onPointerDown(event, panel)}
                            onPointerMove={onPointerMove}
                            onPointerUp={onPointerUp}
                            onAuxClick={(event) => {
                                if (event.button === 1) {
                                    event.preventDefault();
                                    onClose(panel);
                                }
                            }}
                            onContextMenu={(event) => {
                                event.preventDefault();
                                onMenu(panel, event.clientX, event.clientY);
                            }}
                        >
                            {props.labels?.[panel] ?? panelLabel(panel)}
                            {props.marks?.[panel] === true && (
                                <StateMark state="needs" size={10} label="Waiting" />
                            )}
                            <span
                                className="dock-tab-close"
                                role="button"
                                aria-label={`Close ${panelLabel(panel)}`}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onClose(panel);
                                }}
                            >
                                <Icon name="close" />
                            </span>
                        </button>
                    );
                })}
                {props.minimized === undefined && (
                    <button
                        type="button"
                        className="dock-add"
                        aria-label="New tab"
                        title="New tab (⌘T)"
                        onClick={props.onNewTab}
                    >
                        <Icon name="plus" />
                    </button>
                )}
            </div>
            {props.minimized !== undefined ? (
                <span className="pane-controls">
                    <IconButton icon="expand" label="Open panels" onClick={props.onToggleMin} />
                </span>
            ) : (
                <span className="pane-controls">
                    <IconButton
                        icon={props.maximized ? "shrink" : "expand"}
                        label={props.maximized ? "Restore" : "Maximize"}
                        active={props.maximized}
                        onClick={props.onToggleMax}
                    />
                    {props.showPopOut && props.onPopOut !== undefined && (
                        <IconButton
                            icon="pop-out" label="Pop out previews" onClick={props.onPopOut}
                        />
                    )}
                    {/* Last, at the group's far end: for the group at the window's edge that
                        is where the side it folds to is (the operator, 2026-12-05: "i really
                        miss the collapse to side on the right panel […] its not on the far
                        right"). */}
                    {props.minimizeTo !== null && !props.maximized && (
                        <IconButton
                            icon={MINIMIZE_ICONS[props.minimizeTo]}
                            label={minimizeLabel(props.minimizeTo)}
                            onClick={props.onToggleMin}
                        />
                    )}
                </span>
            )}
        </div>
    );
}

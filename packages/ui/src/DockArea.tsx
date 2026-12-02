// Draws the dock tree: absolutely placed groups from `fit`, dividers, and one host
// per panel. A move re-attaches a host; it does not render the panel again.
import {
    createContext,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { DOCK_LAYOUT_EVENT, type DragSession } from "./dock-drag.ts";
import { DockTabs } from "./DockTabs.tsx";
import { adjacentGroup, dropTarget, fit, hitToTarget } from "./dock-geom.ts";
import {
    allPanels,
    panelLabel,
    groupNode,
    nudgeSizes,
    sizesAt,
    PANELS,
    visibleTree,
    walk,
    type DockTree,
    type DropHit,
    type Edge,
    type GroupFrame,
    type HitRects,
    type MoveTarget,
    type PanelId,
} from "./dock.ts";

import "./dock.css";

const ShownContext = createContext<ReadonlySet<PanelId>>(new Set(PANELS));

export function usePanelShown(panel: PanelId): boolean {
    return useContext(ShownContext).has(panel);
}

/** One row of a group's `+`: a closed panel, or a new Terminal panel (`fresh`). */
export interface AddEntry {
    panel: PanelId;
    label: string;
    fresh: boolean;
}

export interface DockAreaProps {
    tree: DockTree;
    maximized: string | null;
    focused: string | null;
    /** A page covers the work area: hosts stay mounted and hidden. */
    covered?: boolean | undefined;
    sideHidden?: boolean | undefined;
    /** Group ids minimized to their tabs. */
    minimized?: readonly string[] | undefined;
    marks?: Partial<Record<PanelId, boolean>> | undefined;
    labels?: Partial<Record<PanelId, string>> | undefined;
    notice?: ReactNode;
    panels: Record<PanelId, ReactNode>;
    onActivate: (panel: PanelId) => void;
    onMove: (panel: PanelId, target: MoveTarget) => string | undefined;
    onResize: (path: number[], sizes: number[]) => void;
    onToggleMax: (groupId: string) => void;
    onToggleMin?: ((groupId: string) => void) | undefined;
    /** What a group's `+` offers, and how an entry opens in that group. */
    addable?: readonly AddEntry[] | undefined;
    onOpenIn?: ((entry: AddEntry, groupId: string) => void) | undefined;
    onClose: (panel: PanelId) => void;
    onFocus: (groupId: string) => void;
    onPopOut?: (() => void) | undefined;
    onReset?: (() => void) | undefined;
    onPanels?: (() => void) | undefined;
    onShown?: ((shown: ReadonlySet<PanelId>) => void) | undefined;
}

interface MenuState {
    panel: PanelId;
    x: number;
    y: number;
}

/** One host element per panel of this build, made when the panel is first drawn. */
type Hosts = Map<PanelId, HTMLDivElement>;

function hostOf(hosts: Hosts, id: PanelId): HTMLDivElement {
    const known = hosts.get(id);
    if (known !== undefined) {
        return known;
    }
    const element = document.createElement("div");
    element.className = "dock-host";
    element.dataset.panel = id;
    hosts.set(id, element);
    return element;
}

function useHosts(): Hosts {
    const [hosts] = useState<Hosts>(() => new Map());
    return hosts;
}

function Slot(props: { host: HTMLDivElement; hidden: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const parent = ref.current;
        if (parent === null) {
            return;
        }
        // Attach only when the host is somewhere else. An `appendChild` of a node that is
        // already here still takes it out and puts it back: a press that started inside it
        // then never becomes a click, its scrollers jump to the top and an iframe reloads.
        if (props.host.parentElement !== parent) {
            parent.appendChild(props.host);
        }
        props.host.hidden = props.hidden;
    });
    return <div ref={ref} className="dock-slot" hidden={props.hidden} />;
}

function Park(props: { hosts: Hosts; placed: ReadonlySet<string> }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const parent = ref.current;
        if (parent === null) {
            return;
        }
        for (const id of allPanels()) {
            if (!props.placed.has(id)) {
                const host = hostOf(props.hosts, id);
                if (host.parentElement !== parent) {
                    parent.appendChild(host);
                }
                host.hidden = true;
            }
        }
    });
    return <div ref={ref} hidden />;
}

function rectStyle(frame: { x: number; y: number; width: number; height: number }) {
    return {
        left: frame.x,
        top: frame.y,
        width: Math.max(0, frame.width),
        height: Math.max(0, frame.height),
    };
}

export function DockArea(props: DockAreaProps) {
    const { tree, maximized, panels, onActivate, onMove, onResize, onToggleMax, onFocus } = props;
    const covered = props.covered === true;
    const hosts = useHosts();
    const areaRef = useRef<HTMLDivElement>(null);
    const [box, setBox] = useState({ width: 0, height: 0 });
    const [drag, setDrag] = useState<DragSession | null>(null);
    const [menu, setMenu] = useState<MenuState | null>(null);
    const [addMenu, setAddMenu] = useState<{ group: string; x: number; y: number } | null>(null);
    const addable = props.addable ?? [];
    const [note, setNote] = useState<string | null>(null);
    const dragRef = useRef<DragSession | null>(null);
    const drawn = visibleTree(tree, props.sideHidden === true);
    const minimized = props.minimized ?? [];
    const frames = fit(drawn, box.width, box.height, new Set(minimized));
    // The last open group of what is drawn stays open: strips alone show nothing.
    const openGroups = frames.groups.filter((frame) => frame.minimized === undefined).length;
    const toggleMin = (groupId: string) => {
        onFocus(groupId);
        props.onToggleMin?.(groupId);
    };
    // A move can shift a panel without resizing its box (two groups of a column swapped, a
    // panel moved between two groups of one size), and a ResizeObserver does not see that. The
    // desktop's native preview is placed from its box's rectangle, so every change of the
    // tree, the frames or the hidden side column is announced and the preview measures again.
    const framesKey = JSON.stringify([tree, props.sideHidden === true, frames]);
    // The main view covering the dock, and leaving it, is such a change too.
    useEffect(() => {
        window.dispatchEvent(new Event(DOCK_LAYOUT_EVENT));
    }, [framesKey, maximized, covered]);
    const maxGroup = maximized === null ? undefined : groupNode(tree, maximized);

    useEffect(() => {
        const element = areaRef.current;
        if (element === null || typeof ResizeObserver === "undefined") {
            return;
        }
        const measure = () => {
            const rect = element.getBoundingClientRect();
            setBox({ width: rect.width, height: rect.height });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (note === null) {
            return;
        }
        const timer = window.setTimeout(() => setNote(null), 4000);
        return () => window.clearTimeout(timer);
    }, [note]);

    useEffect(() => {
        if (drag === null && menu === null) {
            return;
        }
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") {
                return;
            }
            dragRef.current = null;
            setDrag(null);
            setMenu(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [drag, menu]);

    const refuse = (reason: string | undefined) => {
        if (reason !== undefined) {
            setNote(reason);
        }
    };
    const focusTab = (panel: PanelId) => {
        queueMicrotask(() => {
            areaRef.current?.querySelector<HTMLElement>(`[data-dock-tab="${panel}"]`)?.focus();
        });
    };
    const applyMove = (panel: PanelId, target: MoveTarget) => {
        refuse(onMove(panel, target));
        focusTab(panel);
    };
    const onDrag = (session: DragSession | null) => {
        if (session === null) {
            const last = dragRef.current;
            dragRef.current = null;
            setDrag(null);
            if (last?.active) {
                const hit = hitAt(areaRef, frames, last.x, last.y);
                if (hit !== null) {
                    applyMove(last.panel, hitToTarget(hit));
                }
            }
            return;
        }
        dragRef.current = session;
        setDrag(session);
    };

    const shown = covered ? new Set<PanelId>() : shownPanels(tree, maximized, frames);
    const shownKey = [...shown].sort().join(",");
    useEffect(() => {
        props.onShown?.(shown);
    }, [shownKey]);
    const placed = new Set<string>();
    const groups = maximized !== null && maxGroup !== undefined
        ? [maxGroup]
        : walk(tree).groups;
    const groupFrames = maximized !== null && maxGroup !== undefined
        ? [{ id: maxGroup.id, x: 0, y: 0, width: box.width, height: box.height, collapsed: false }]
        : frames.groups;

    return (
        <ShownContext.Provider value={shown}>
            <div
                ref={areaRef}
                className={drag?.active ? "dock-area dock-dragging" : "dock-area"}
                onPointerDown={(event) => {
                    const group = groupIdOf(event.target);
                    if (group !== null) {
                        onFocus(group);
                    }
                }}
            >
                {groups.map((group) => {
                    const frame = groupFrames.find((entry) => entry.id === group.id);
                    if (frame === undefined) {
                        return null;
                    }
                    for (const panel of group.panels) {
                        placed.add(panel);
                    }
                    return (
                        <GroupBox
                            key={group.id}
                            groupId={group.id}
                            frame={frame}
                            focused={props.focused === group.id}
                            collapsed={frame.collapsed}
                            minimized={frame.minimized}
                            maximized={maximized === group.id}
                            notice={group.panels.includes("previews") ? props.notice : undefined}
                            tabs={
                                <DockTabs
                                    group={group}
                                    focused={props.focused === group.id}
                                    maximized={maximized === group.id}
                                    minimized={frame.minimized}
                                    canMinimize={openGroups > 1}
                                    showPopOut={group.active === "previews"}
                                    marks={props.marks}
                                    labels={props.labels}
                                    onActivate={(panel) => {
                                        onFocus(group.id);
                                        onActivate(panel);
                                    }}
                                    onClose={props.onClose}
                                    onDrag={onDrag}
                                    onMenu={(panel, x, y) => setMenu({ panel, x, y })}
                                    onToggleMax={() => onToggleMax(group.id)}
                                    onToggleMin={() => toggleMin(group.id)}
                                    onAddMenu={addable.length === 0 ? undefined : (x, y) => {
                                        setAddMenu({ group: group.id, x, y });
                                    }}
                                    onPopOut={props.onPopOut}
                                />
                            }
                        >
                            {group.panels.map((panel) => (
                                <Slot
                                    key={panel}
                                    host={hostOf(hosts, panel)}
                                    hidden={
                                        covered || group.active !== panel || frame.collapsed
                                    }
                                />
                            ))}
                        </GroupBox>
                    );
                })}
                {maximized === null && frames.dividers.map((divider) => (
                    divider.fixed ? (
                        // Beside a minimized group there is nothing to drag: a hairline only.
                        <div
                            key={`${divider.path.join(".")}:${divider.index}`}
                            className="dock-divider"
                            data-direction={divider.direction}
                            data-fixed=""
                            style={rectStyle(divider)}
                        />
                    ) : (
                        <Divider
                            key={`${divider.path.join(".")}:${divider.index}`}
                            direction={divider.direction}
                            index={divider.index}
                            sizes={sizesAt(tree, divider.path) ?? []}
                            span={divider.unit}
                            style={rectStyle(divider)}
                            onResize={(sizes) => onResize(divider.path, sizes)}
                        />
                    )
                ))}
                {groups.length === 0 && (
                    <div className="dock-empty">
                        <p>No panels are open.</p>
                        <button type="button" onClick={props.onReset}>Default layout</button>
                        <button type="button" onClick={props.onPanels}>Open panels…</button>
                    </div>
                )}
                <Park hosts={hosts} placed={placed} />
                {allPanels().map((id) => createPortal(panels[id], hostOf(hosts, id)))}
                {drag?.active && (
                    <DragLayer area={areaRef} frames={frames} drag={drag} />
                )}
                {menu !== null && (
                    <TabMenu
                        tree={tree}
                        menu={menu}
                        maximized={maximized}
                        minimized={minimized.includes(groupOfPanel(tree, menu.panel) ?? "")}
                        canMinimize={openGroups > 1}
                        onToggleMin={() => {
                            const id = groupOfPanel(tree, menu.panel);
                            if (id !== undefined) {
                                toggleMin(id);
                            }
                            setMenu(null);
                        }}
                        onClose={() => setMenu(null)}
                        onMove={(target) => {
                            applyMove(menu.panel, target);
                            setMenu(null);
                        }}
                        onToggleMax={() => {
                            const id = groupOfPanel(tree, menu.panel);
                            if (id !== undefined) {
                                onToggleMax(id);
                            }
                            setMenu(null);
                        }}
                        onClosePanel={() => {
                            props.onClose(menu.panel);
                            setMenu(null);
                        }}
                        onPopOut={menu.panel === "previews" ? props.onPopOut : undefined}
                    />
                )}
                {addMenu !== null && (
                    <AddMenu
                        at={addMenu}
                        entries={addable}
                        onClose={() => setAddMenu(null)}
                        onPick={(entry) => {
                            onFocus(addMenu.group);
                            props.onOpenIn?.(entry, addMenu.group);
                            setAddMenu(null);
                        }}
                    />
                )}
                {note !== null && <div className="dock-note" data-dock-note="">{note}</div>}
            </div>
        </ShownContext.Provider>
    );
}

function GroupBox(props: {
    groupId: string;
    frame: GroupFrame;
    focused: boolean;
    collapsed: boolean;
    minimized?: "strip" | "row" | undefined;
    maximized: boolean;
    notice?: ReactNode;
    tabs: ReactNode;
    children: ReactNode;
}) {
    return (
        <section
            className="dock-group"
            data-dock-group={props.groupId}
            data-focused={props.focused ? "" : undefined}
            data-collapsed={props.collapsed ? "" : undefined}
            data-minimized={props.maximized ? undefined : props.minimized}
            style={props.maximized
                ? { left: 0, top: 0, width: "100%", height: "100%" }
                : rectStyle(props.frame)}
        >
            {props.tabs}
            {!props.collapsed && props.notice}
            <div className="dock-body" hidden={props.collapsed}>{props.children}</div>
        </section>
    );
}

function Divider(props: {
    direction: "row" | "column";
    index: number;
    sizes: number[];
    span: number;
    style: { left: number; top: number; width: number; height: number };
    onResize: (sizes: number[]) => void;
}) {
    const start = useRef<{ at: number; sizes: number[] } | null>(null);
    const horizontal = props.direction === "row";
    const nudge = (delta: number) => {
        const origin = start.current;
        if (origin === null || props.span <= 0) {
            return;
        }
        props.onResize(nudgeSizes(origin.sizes, props.index, delta / props.span));
    };
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const current = start.current;
        if (current === null) {
            return;
        }
        const at = horizontal ? event.clientX : event.clientY;
        nudge(at - current.at);
    };
    return (
        <div
            className="dock-divider"
            data-direction={props.direction}
            role="separator"
            tabIndex={0}
            aria-orientation={horizontal ? "vertical" : "horizontal"}
            aria-label="Resize panels"
            style={props.style}
            onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                start.current = {
                    at: horizontal ? event.clientX : event.clientY,
                    sizes: props.sizes,
                };
            }}
            onPointerMove={move}
            onPointerUp={() => {
                start.current = null;
            }}
            onKeyDown={(event) => {
                const sign = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
                    : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
                if (sign === 0) {
                    return;
                }
                const axis = horizontal
                    ? event.key === "ArrowLeft" || event.key === "ArrowRight"
                    : event.key === "ArrowUp" || event.key === "ArrowDown";
                if (!axis) {
                    return;
                }
                start.current = { at: 0, sizes: props.sizes };
                nudge(sign * 24);
                start.current = null;
                event.preventDefault();
            }}
        />
    );
}

function DragLayer(props: {
    area: RefObject<HTMLDivElement | null>;
    frames: ReturnType<typeof fit>;
    drag: DragSession;
}) {
    const hit = hitAt(props.area, props.frames, props.drag.x, props.drag.y);
    const group = hit !== null && "group" in hit
        ? props.frames.groups.find((entry) => entry.id === hit.group)
        : undefined;
    return (
        <>
            <div className="dock-shield" />
            {(["left", "right", "up", "down"] as const).map((edge) => (
                <div
                    key={edge}
                    className={`dock-outer dock-outer-${edge}`}
                    data-hot={hit?.kind === "outer" && hit.edge === edge ? "" : undefined}
                />
            ))}
            {group !== undefined && hit !== null && hit.kind !== "outer" && (
                <Zones frame={group} hit={hit} />
            )}
            <div className="dock-ghost" style={{ left: props.drag.x + 12, top: props.drag.y + 12 }}>
                {panelLabel(props.drag.panel)}
            </div>
        </>
    );
}

function Zones(props: { frame: GroupFrame; hit: DropHit }) {
    const { frame, hit } = props;
    const hot = (edge: Edge | "centre") => (
        (edge === "centre" && hit.kind === "join")
        || (hit.kind === "split" && hit.edge === edge)
        || (hit.kind === "reorder" && edge === "centre")
    );
    return (
        <div className="dock-zones" style={rectStyle(frame)}>
            <div className="dock-zone dock-zone-up" data-hot={hot("up") ? "" : undefined} />
            <div className="dock-zone dock-zone-down" data-hot={hot("down") ? "" : undefined} />
            <div className="dock-zone dock-zone-left" data-hot={hot("left") ? "" : undefined} />
            <div className="dock-zone dock-zone-right" data-hot={hot("right") ? "" : undefined} />
            <div className="dock-zone dock-zone-centre" data-hot={hot("centre") ? "" : undefined} />
            {hit.kind === "reorder" && (
                <div className="dock-insert" style={{ left: insertLeft(frame, hit.index) }} />
            )}
        </div>
    );
}

function insertLeft(frame: GroupFrame, index: number): number {
    return 8 + index * 72;
}

const MOVE_EDGES: { edge: Edge; label: string }[] = [
    { edge: "right", label: "Move to the group at the right" },
    { edge: "left", label: "Move to the group at the left" },
    { edge: "up", label: "Move to the group above" },
    { edge: "down", label: "Move to the group below" },
];

const SPLITS: { edge: Edge; label: string }[] = [
    { edge: "right", label: "Split right" },
    { edge: "down", label: "Split down" },
    { edge: "left", label: "Split left" },
    { edge: "up", label: "Split up" },
];

/** The closed panels, at a group's `+`: a pick opens the panel as that group's last tab. */
function AddMenu(props: {
    at: { x: number; y: number };
    entries: readonly AddEntry[];
    onClose: () => void;
    onPick: (entry: AddEntry) => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const close = (event: PointerEvent | KeyboardEvent) => {
            const target = event.target;
            const outside = target instanceof Node && !ref.current?.contains(target);
            if (event instanceof KeyboardEvent ? event.key === "Escape" : outside) {
                props.onClose();
            }
        };
        document.addEventListener("pointerdown", close, true);
        document.addEventListener("keydown", close, true);
        return () => {
            document.removeEventListener("pointerdown", close, true);
            document.removeEventListener("keydown", close, true);
        };
    }, [props]);
    return (
        <div
            ref={ref}
            className="menu dock-menu"
            role="menu"
            aria-label="Add a panel"
            style={{ left: props.at.x, top: props.at.y }}
        >
            {props.entries.map((entry) => (
                <button
                    key={entry.panel}
                    type="button"
                    role="menuitem"
                    onClick={() => props.onPick(entry)}
                >
                    {entry.label}
                </button>
            ))}
        </div>
    );
}

function TabMenu(props: {
    tree: DockTree;
    menu: MenuState;
    maximized: string | null;
    minimized: boolean;
    canMinimize: boolean;
    onClose: () => void;
    onMove: (target: MoveTarget) => void;
    onToggleMax: () => void;
    onToggleMin: () => void;
    onClosePanel: () => void;
    onPopOut?: (() => void) | undefined;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const groupId = groupOfPanel(props.tree, props.menu.panel);
    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && !ref.current?.contains(target)) {
                props.onClose();
            }
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [props]);
    if (groupId === undefined) {
        return null;
    }
    const moves = MOVE_EDGES.flatMap((entry) => {
        const id = adjacentGroup(props.tree, groupId, entry.edge);
        return id === undefined ? [] : [{ ...entry, id }];
    });
    return (
        <div
            ref={ref}
            className="menu dock-menu"
            role="menu"
            style={{ left: props.menu.x, top: props.menu.y }}
        >
            {moves.map((entry) => (
                <button
                    key={entry.edge}
                    type="button"
                    role="menuitem"
                    onClick={() => props.onMove({ group: entry.id, index: 999 })}
                >
                    {entry.label}
                </button>
            ))}
            {SPLITS.map((entry) => (
                <button
                    key={entry.label}
                    type="button"
                    role="menuitem"
                    onClick={() => props.onMove({ group: groupId, edge: entry.edge })}
                >
                    {entry.label}
                </button>
            ))}
            <button type="button" role="menuitem" onClick={props.onToggleMax}>
                {props.maximized === groupId ? "Restore" : "Maximize"}
            </button>
            {(props.minimized || props.canMinimize) && (
                <button type="button" role="menuitem" onClick={props.onToggleMin}>
                    {props.minimized ? "Open panels" : "Minimize to tabs"}
                </button>
            )}
            <button type="button" role="menuitem" onClick={props.onClosePanel}>
                Close
            </button>
            {props.onPopOut !== undefined && (
                <button type="button" role="menuitem" onClick={() => {
                    props.onPopOut?.();
                    props.onClose();
                }}
                >
                    Pop out
                </button>
            )}
        </div>
    );
}

function hitAt(
    area: RefObject<HTMLDivElement | null>,
    frames: ReturnType<typeof fit>,
    x: number,
    y: number,
): DropHit | null {
    const element = area.current;
    if (element === null) {
        return null;
    }
    const origin = element.getBoundingClientRect();
    const point = { x: x - origin.left, y: y - origin.top };
    const rects: HitRects = {
        area: { x: 0, y: 0, width: origin.width, height: origin.height },
        groups: frames.groups.map((frame) => ({
            id: frame.id,
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
            tabs: tabsOf(element, frame.id, origin),
        })),
    };
    return dropTarget(rects, point);
}

function tabsOf(root: HTMLElement, groupId: string, origin: DOMRect) {
    const group = root.querySelector(`[data-dock-group="${groupId}"]`);
    const tabs = group?.querySelectorAll<HTMLElement>("[data-dock-tab]") ?? [];
    const hits = [];
    for (const tab of tabs) {
        const named = panelId(tab.dataset["dockTab"]);
        if (named === undefined) {
            continue;
        }
        const rect = tab.getBoundingClientRect();
        hits.push({
            panel: named,
            x: rect.left - origin.left,
            y: rect.top - origin.top,
            width: rect.width,
            height: rect.height,
        });
    }
    return hits;
}

function panelId(value: string | undefined): PanelId | undefined {
    return allPanels().find((panel) => panel === value);
}

function groupIdOf(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) {
        return null;
    }
    return target.closest<HTMLElement>("[data-dock-group]")?.dataset["dockGroup"] ?? null;
}

function groupOfPanel(tree: DockTree, panel: PanelId): string | undefined {
    return walk(tree).groups.find((group) => group.panels.includes(panel))?.id;
}

function shownPanels(
    tree: DockTree,
    maximized: string | null,
    frames: ReturnType<typeof fit>,
): Set<PanelId> {
    const shown = new Set<PanelId>();
    for (const group of walk(tree).groups) {
        if (maximized !== null && group.id !== maximized) {
            continue;
        }
        const frame = frames.groups.find((entry) => entry.id === group.id);
        // A maximized group covers the work area, whatever its own frame would be: in a
        // narrow window that frame is collapsed, and its panel is still the one on screen.
        if (maximized === null && frame?.collapsed) {
            continue;
        }
        shown.add(group.active);
    }
    return shown;
}


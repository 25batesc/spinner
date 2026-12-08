// One Terminal dock panel: the selected session's shells of ITS slot, one xterm each.
// With one shell the dock tab names it and no inner strip is drawn; with more the strip
// shows them. Closing the panel hides it and ends nothing: the shells keep running in
// the terminal host. Changing session drops the xterm instances; a hidden tab does not.
import { useEffect, useState } from "react";

import type { TerminalInfo, TerminalPlace } from "@spinner/protocol";

import { usePanelShown } from "./DockArea.tsx";
import {
    inSlot,
    keptScreens,
    LIVE_SCREENS_MAX,
    lowestUnusedSlot,
    moveTargets,
    placeIndex,
    slotLabel,
    startsByItself,
    tabTitle,
    terminalSocketUrl,
    type ScreenStatus,
} from "./terminal.ts";
import { terminals, useTerminals } from "./terminalStore.ts";

import "./terminal.css";

export interface TerminalPanelProps {
    slot: string;
    /** The Terminal panels the dock shows now. */
    openSlots: ReadonlySet<string>;
    /** Opens another Terminal panel, after a terminal moved there. */
    onOpenSlot: (slot: string) => void;
}

const OLDER_HOST =
    "These terminals run in an older Spinner terminal host. End them to use new terminals.";

/** What the operator is asked before a shell stops. */
type Ask = { kind: "one"; id: string } | { kind: "all" };

export function TerminalPanel(props: TerminalPanelProps) {
    const { slot } = props;
    const shown = usePanelShown(slot);
    const store = useTerminals();
    const [selected, setSelected] = useState<string | null>(null);
    const [status, setStatus] = useState<Record<string, ScreenStatus>>({});
    const [bumps, setBumps] = useState<Record<string, number>>({});
    const [menu, setMenu] = useState(false);
    const [ask, setAsk] = useState<Ask | null>(null);
    const dir = store.dir;
    const mine = inSlot(store.terminals, slot);
    const active = mine.find((item) => item.id === selected) ?? mine[0];
    const activeId = active?.id;

    useEffect(() => {
        if (shown) {
            terminals.needScreen();
        }
    }, [shown]);
    useEffect(() => {
        if (shown && activeId !== undefined) {
            terminals.shown(activeId);
        }
    }, [shown, activeId]);
    useEffect(() => {
        setSelected(null);
        setStatus({});
        setAsk(null);
        setMenu(false);
    }, [dir]);
    const selfStart = dir !== undefined && props.openSlots.has(slot) && startsByItself({
        shown,
        listed: store.listed,
        count: mine.length,
        blocked: store.error !== null || store.olderHost !== null,
        had: terminals.had(dir, slot),
    });
    // While the shell he did not have to ask for starts, the pane does not offer one.
    const [starting, setStarting] = useState(false);
    useEffect(() => {
        if (selfStart) {
            setStarting(true);
            void terminals.create(slot).then((id) => {
                setSelected(id);
                setStarting(false);
            });
        }
    }, [selfStart, slot]);

    if (!props.openSlots.has(slot)) {
        // A closed panel keeps no xterm. Its shells run on in the terminal host.
        return null;
    }
    if (dir === undefined) {
        return (
            <section className="term-pane" aria-label={slotLabel(slot)}>
                <p className="term-line">No session selected.</p>
            </section>
        );
    }
    const create = (where?: string) => {
        setMenu(false);
        void terminals.create(slot, where ?? active?.where).then(setSelected);
    };
    const end = (item: TerminalInfo) => {
        setMenu(false);
        if (item.state === "running") {
            // The question says "this terminal": the one asked about is the one in front.
            setSelected(item.id);
            setAsk({ kind: "one", id: item.id });
        } else {
            void terminals.end(item.id);
        }
    };
    const move = (target: string | null) => {
        setMenu(false);
        if (active === undefined || target === null) {
            return;
        }
        void terminals.move(active.id, target).then((moved) => {
            if (moved) {
                props.onOpenSlot(target);
            }
        });
    };
    const Screen = store.Screen;
    const kept = keptScreens(store.recency, LIVE_SCREENS_MAX);
    const strip = mine.length > 1;
    const count = store.olderHost ?? store.total;
    return (
        <section className="term-pane" aria-label={slotLabel(slot)}>
            {strip && (
                <Strip
                    terminals={mine}
                    all={store.terminals}
                    titles={store.titles}
                    active={activeId}
                    onSelect={setSelected}
                    onEnd={end}
                    onCreate={() => create()}
                />
            )}
            <div className="term-screen">
                <button
                    type="button"
                    className={strip ? "term-more term-more-strip" : "term-more"}
                    aria-label="Terminal menu"
                    aria-expanded={menu}
                    onClick={() => setMenu((value) => !value)}
                >
                    ▾
                </button>
                {menu && (
                    <PanelMenu
                        places={store.places}
                        active={active}
                        strip={strip}
                        targets={moveTargets(slot, props.openSlots, store.terminals)}
                        fresh={lowestUnusedSlot(props.openSlots, store.terminals)}
                        endAll={count > 0 || store.error !== null}
                        onPlace={create}
                        onMove={move}
                        onEnd={end}
                        onEndAll={() => {
                            setMenu(false);
                            setAsk({ kind: "all" });
                        }}
                    />
                )}
                {ask !== null && (
                    <Confirm
                        ask={ask}
                        count={count}
                        onCancel={() => setAsk(null)}
                        onConfirm={() => {
                            setAsk(null);
                            void (ask.kind === "all" ? terminals.endAll() : terminals.end(ask.id));
                        }}
                    />
                )}
                {store.error !== null && store.olderHost === null && (
                    <p className="term-line">{store.error}</p>
                )}
                {store.olderHost !== null ? (
                    <p className="term-line">
                        {OLDER_HOST}
                        <button
                            type="button"
                            className="ui-btn"
                            onClick={() => setAsk({ kind: "all" })}
                        >
                            End all terminals
                        </button>
                    </p>
                ) : mine.length === 0 && store.error === null && store.listed && !selfStart
                    && !starting ? (
                    <p className="term-line">
                        No terminal in this session.
                        <button type="button" className="ui-btn" onClick={() => create()}>
                            New terminal
                        </button>
                    </p>
                ) : null}
                {Screen !== null && mine.map((item) => {
                    const front = item.id === activeId;
                    if (!kept.has(item.id) && !(front && shown)) {
                        return null;
                    }
                    return (
                        <div key={item.id} hidden={!front} className="term-host">
                            <Screen
                                key={bumps[item.id] ?? 0}
                                url={terminalSocketUrl(dir, item.id)}
                                shown={shown && front}
                                onTitle={(title) => terminals.title(item.id, title)}
                                typed={() => terminals.takeTyped(item.id)}
                                onStatus={(next) => {
                                    setStatus((prev) => ({ ...prev, [item.id]: next }));
                                    if (next === "exited") {
                                        terminals.exited(item.id);
                                    } else if (next === "ended" || next === "disconnected") {
                                        // The list says if the terminal is still there.
                                        void terminals.refresh();
                                    }
                                }}
                            />
                        </div>
                    );
                })}
                {active !== undefined && (
                    <Overlay
                        status={status[active.id] ?? "live"}
                        onReconnect={() => setBumps((prev) => ({
                            ...prev,
                            [active.id]: (prev[active.id] ?? 0) + 1,
                        }))}
                    />
                )}
            </div>
        </section>
    );
}

function Strip(props: {
    terminals: TerminalInfo[];
    all: TerminalInfo[];
    titles: Record<string, string>;
    active: string | undefined;
    onSelect: (id: string) => void;
    onEnd: (item: TerminalInfo) => void;
    onCreate: () => void;
}) {
    return (
        <div className="term-strip">
            <div className="term-tabs" role="tablist">
                {props.terminals.map((item) => (
                    <div
                        key={item.id}
                        role="tab"
                        className={item.state === "exited" ? "term-tab term-tab-dim" : "term-tab"}
                        aria-selected={item.id === props.active}
                        onClick={() => props.onSelect(item.id)}
                    >
                        <span className="term-tab-label">
                            {tabTitle(
                                item.where,
                                placeIndex(props.all, item.id),
                                props.titles[item.id] ?? null,
                            )}
                        </span>
                        <button
                            type="button"
                            className="term-tab-x"
                            aria-label={`End ${item.where}`}
                            onClick={(event) => {
                                event.stopPropagation();
                                props.onEnd(item);
                            }}
                        >
                            ×
                        </button>
                    </div>
                ))}
            </div>
            <button
                type="button"
                className="term-add"
                aria-label="Add terminal"
                onClick={props.onCreate}
            >
                +
            </button>
        </div>
    );
}

/** The panel's one menu: a new terminal by place, the active one's moves, and the ends. */
function PanelMenu(props: {
    places: TerminalPlace[];
    active: TerminalInfo | undefined;
    strip: boolean;
    targets: string[];
    fresh: string | null;
    /** True when there is something to end, or the host does not answer and may hold some. */
    endAll: boolean;
    onPlace: (where: string) => void;
    onMove: (slot: string | null) => void;
    onEnd: (item: TerminalInfo) => void;
    onEndAll: () => void;
}) {
    const active = props.active;
    return (
        <div className="menu term-menu" role="menu" aria-label="Terminal menu">
            <p className="ui-label">New terminal in</p>
            {props.places.map((item) => (
                <button
                    key={item.where}
                    type="button"
                    role="menuitem"
                    onClick={() => props.onPlace(item.where)}
                >
                    {item.label}
                </button>
            ))}
            {active !== undefined && (props.targets.length > 0 || props.fresh !== null) && (
                <p className="ui-label">Move to</p>
            )}
            {active !== undefined && props.targets.map((target) => (
                <button
                    key={target}
                    type="button"
                    role="menuitem"
                    onClick={() => props.onMove(target)}
                >
                    {slotLabel(target)}
                </button>
            ))}
            {active !== undefined && props.fresh !== null && (
                <button type="button" role="menuitem" onClick={() => props.onMove(props.fresh)}>
                    New terminal panel
                </button>
            )}
            {(active !== undefined && !props.strip) || props.endAll
                ? <p className="ui-label">End</p>
                : null}
            {active !== undefined && !props.strip && (
                <button type="button" role="menuitem" onClick={() => props.onEnd(active)}>
                    End terminal
                </button>
            )}
            {props.endAll && (
                <button type="button" role="menuitem" onClick={props.onEndAll}>
                    End all terminals
                </button>
            )}
        </div>
    );
}

function Confirm(props: {
    ask: Ask;
    count: number;
    onCancel: () => void;
    onConfirm: () => void;
}) {
    const all = props.ask.kind === "all";
    // The count is unknown while the host does not answer; the question still stands.
    const counted = props.count === 0 ? "" : `${props.count} `;
    const plural = props.count === 1 ? "terminal" : "terminals";
    return (
        <p className="term-line term-ask" role="alertdialog" aria-label="Confirm">
            {all
                ? `End all ${counted}${plural}? Every shell in every session stops.`
                : "End this terminal? Its shell and what runs in it stop."}
            <button type="button" className="ui-btn" onClick={props.onConfirm}>
                {all ? "End all terminals" : "End terminal"}
            </button>
            <button type="button" className="ui-btn" onClick={props.onCancel}>Cancel</button>
        </p>
    );
}

function Overlay(props: { status: ScreenStatus; onReconnect: () => void }) {
    if (props.status === "live" || props.status === "exited") {
        return null;
    }
    if (props.status === "ended") {
        return <p className="term-line term-over">This terminal has ended.</p>;
    }
    if (props.status === "disconnected") {
        return (
            <p className="term-line term-over">
                Disconnected.
                <button type="button" className="ui-btn" onClick={props.onReconnect}>
                    reconnect
                </button>
            </p>
        );
    }
    return <p className="term-line term-over">Disconnected. Reconnecting…</p>;
}

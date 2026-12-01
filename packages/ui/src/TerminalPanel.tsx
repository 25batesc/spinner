// The Terminal dock panel: a strip of shells for the selected session, and one
// xterm each. xterm loads the first time the panel is shown. Closing the panel
// or changing session drops those instances; a hidden tab does not.
import { useEffect, useState, type ReactNode } from "react";

import type { TerminalInfo, TerminalPlace, TerminalsResponse } from "@spinner/protocol";

import { usePanelShown } from "./DockArea.tsx";
import { isOpen, type DockTree } from "./dock.ts";
import {
    placeIndex,
    tabTitle,
    terminalSocketUrl,
    type ScreenStatus,
} from "./terminal.ts";

import "./terminal.css";

export interface TerminalPanelProps {
    dir: string | undefined;
    tree: DockTree;
}

interface ListState {
    terminals: TerminalInfo[];
    places: TerminalPlace[];
    error: string | null;
}

const EMPTY: ListState = { terminals: [], places: [], error: null };

type TermScreen = (props: {
    url: string;
    shown: boolean;
    onTitle: (title: string) => void;
    onStatus: (status: ScreenStatus, code?: number) => void;
}) => ReactNode;

export function TerminalPanel(props: TerminalPanelProps) {
    const shown = usePanelShown("terminal");
    const open = isOpen(props.tree, "terminal");
    const [list, setList] = useState<ListState>(EMPTY);
    const [selected, setSelected] = useState<string | null>(null);
    const [titles, setTitles] = useState<Record<string, string>>({});
    const [status, setStatus] = useState<Record<string, ScreenStatus>>({});
    const [bumps, setBumps] = useState<Record<string, number>>({});
    const [Screen, setScreen] = useState<TermScreen | null>(null);
    const [menu, setMenu] = useState(false);
    const [revision, setRevision] = useState(0);
    const dir = props.dir;

    useEffect(() => {
        if (!shown || Screen !== null) {
            return;
        }
        let cancelled = false;
        void import("./TerminalScreen.tsx").then((loaded) => {
            if (!cancelled) {
                setScreen(() => loaded.TerminalScreen);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [shown, Screen]);

    useEffect(() => {
        // A closed panel asks the daemon nothing: most sessions never open a terminal.
        if (dir === undefined || !open) {
            return;
        }
        const controller = new AbortController();
        void loadTerminals(dir, controller.signal).then((next) => {
            if (!controller.signal.aborted) {
                setList(next);
            }
        });
        return () => controller.abort();
    }, [dir, revision, open]);

    useEffect(() => {
        setSelected(null);
        setTitles({});
        setStatus({});
    }, [dir]);

    if (dir === undefined) {
        return (
            <section className="term-pane" aria-label="Terminal">
                <p className="term-line">No session selected.</p>
            </section>
        );
    }
    const active = list.terminals.find((item) => item.id === selected) ?? list.terminals[0];
    const place = active?.where
        ?? list.places.find((item) => item.where !== "session")?.where
        ?? "session";
    const refresh = () => setRevision((value) => value + 1);
    const create = (where: string) => {
        setMenu(false);
        void createTerminal(dir, where).then((error) => {
            if (error !== null) {
                setList((prev) => ({ ...prev, error }));
                return;
            }
            refresh();
        });
    };
    return (
        <section className="term-pane" aria-label="Terminal">
            <Strip
                terminals={list.terminals}
                titles={titles}
                active={active?.id}
                menu={menu}
                places={list.places}
                onSelect={setSelected}
                onClose={(id) => {
                    void deleteTerminal(dir, id).then(refresh);
                }}
                onCreate={() => create(place)}
                onMenu={() => setMenu((value) => !value)}
                onPlace={create}
            />
            <div className="term-screen">
                {list.error !== null ? (
                    <p className="term-line">{list.error}</p>
                ) : list.terminals.length === 0 ? (
                    <p className="term-line">
                        No terminal in this session.
                        <button type="button" className="ui-btn" onClick={() => create(place)}>
                            New terminal
                        </button>
                    </p>
                ) : null}
                {Screen !== null && open && list.error === null && list.terminals.map((item) => (
                    <div key={item.id} hidden={item.id !== active?.id} className="term-host">
                        <Screen
                            key={bumps[item.id] ?? 0}
                            url={terminalSocketUrl(dir, item.id)}
                            shown={shown && item.id === active?.id}
                            onTitle={(title) => {
                                setTitles((prev) => ({ ...prev, [item.id]: title }));
                            }}
                            onStatus={(next) => {
                                setStatus((prev) => ({ ...prev, [item.id]: next }));
                                if (next === "exited") {
                                    setList((prev) => ({
                                        ...prev,
                                        terminals: prev.terminals.map((row) =>
                                            row.id === item.id ? { ...row, state: "exited" } : row),
                                    }));
                                }
                            }}
                        />
                    </div>
                ))}
                {active !== undefined && (
                    <Overlay
                        status={status[active.id] ?? "live"}
                        onNew={() => create(place)}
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
    titles: Record<string, string>;
    active: string | undefined;
    menu: boolean;
    places: TerminalPlace[];
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    onCreate: () => void;
    onMenu: () => void;
    onPlace: (where: string) => void;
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
                                placeIndex(props.terminals, item.id),
                                props.titles[item.id] ?? null,
                            )}
                        </span>
                        <button
                            type="button"
                            className="term-tab-x"
                            aria-label={`Close ${item.where}`}
                            onClick={(event) => {
                                event.stopPropagation();
                                props.onClose(item.id);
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
            <button
                type="button"
                className="term-places"
                aria-label="Terminal places"
                onClick={props.onMenu}
            >
                ▾
            </button>
            {props.menu && (
                <div className="menu term-menu" role="menu">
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
                </div>
            )}
        </div>
    );
}

function Overlay(props: {
    status: ScreenStatus;
    onNew: () => void;
    onReconnect: () => void;
}) {
    if (props.status === "live" || props.status === "exited") {
        return null;
    }
    if (props.status === "ended") {
        return (
            <p className="term-line">
                This terminal ended when Spinner restarted.
                <button type="button" className="ui-btn" onClick={props.onNew}>New terminal</button>
            </p>
        );
    }
    if (props.status === "disconnected") {
        return (
            <p className="term-line">
                Disconnected.
                <button type="button" className="ui-btn" onClick={props.onReconnect}>
                    reconnect
                </button>
            </p>
        );
    }
    return <p className="term-line">Disconnected. Reconnecting…</p>;
}

async function loadTerminals(dir: string, signal: AbortSignal): Promise<ListState> {
    const response = await fetch(`/sessions/${encodeURIComponent(dir)}/terminals`, { signal });
    if (!response.ok) {
        return { terminals: [], places: [], error: await sentence(response) };
    }
    const body = (await response.json()) as TerminalsResponse;
    return { terminals: body.terminals, places: body.places, error: null };
}

async function createTerminal(dir: string, where: string): Promise<string | null> {
    const response = await fetch(`/sessions/${encodeURIComponent(dir)}/terminals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ where }),
    });
    return response.ok ? null : sentence(response);
}

async function deleteTerminal(dir: string, id: string): Promise<void> {
    await fetch(`/sessions/${encodeURIComponent(dir)}/terminals/${id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
    });
}

async function sentence(response: Response): Promise<string> {
    try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === "string" && body.error !== "") {
            return body.error;
        }
    } catch {
        // A non-JSON body still needs a sentence the operator can read.
    }
    return `The terminal could not be listed (${response.status}).`;
}

// The session's name in the title bar, which is the switcher: the way to another session
// without a trip to the main view. `⌘K` opens it from anywhere in a session. Its rows are
// grouped as the main view's are and say the same one line, the box filters as he types,
// Enter switches and Escape closes.
import { useEffect, useRef, useState } from "react";

import type { SessionView } from "@spinner/protocol";

import { Icon } from "./PaneHead.tsx";
import { rowCells, type RowCells } from "./session-rows.ts";
import { STATE_LABELS, stepIndex, switchGroups } from "./switching.ts";
import { useMenu } from "./useMenu.ts";

export interface SessionSwitchProps {
    /** The open session's title; the word Spinner while the window holds none. */
    title: string | undefined;
    sessions: readonly [string, SessionView][];
    current: string | undefined;
    onPick: (dir: string) => void;
    /** Moves when `⌘K` asks for the switcher. */
    openAsk: number;
}

function SwitchRow(props: {
    dir: string;
    cells: RowCells;
    current: boolean;
    marked: boolean;
    onPick: () => void;
}) {
    const { now } = props.cells;
    return (
        <button
            type="button"
            className="sw-row"
            role="menuitemradio"
            aria-checked={props.current}
            data-dir={props.dir}
            data-marked={props.marked ? "" : undefined}
            onClick={props.onPick}
        >
            <span className="sw-title">{props.cells.title}</span>
            {now !== null && (
                <span className="sw-now" data-tone={now.warn ? "warn" : undefined}>
                    {now.text}
                </span>
            )}
        </button>
    );
}

export function SessionSwitch(props: SessionSwitchProps) {
    const [query, setQuery] = useState("");
    const [marked, setMarked] = useState(0);
    const menu = useMenu<HTMLSpanElement>(() => {
        setQuery("");
        setMarked(0);
    });
    const box = useRef<HTMLInputElement>(null);
    // `⌘K` opens the switcher, and pressed again it closes it, as the name's click does.
    useEffect(() => {
        if (props.openAsk > 0) {
            menu.toggle();
        }
    }, [props.openAsk]);
    useEffect(() => {
        if (menu.open) {
            box.current?.focus();
        }
    }, [menu.open]);
    const groups = menu.open ? switchGroups(props.sessions, query) : [];
    const dirs = groups.flatMap((group) => group.items.map(([dir]) => dir));
    const pick = (dir: string | undefined) => {
        if (dir !== undefined) {
            menu.close();
            props.onPick(dir);
        }
    };
    const now = new Date();
    return (
        <span className="toolbar-menu session-switch" ref={menu.ref}>
            <button
                type="button"
                className="context-title"
                aria-haspopup="menu"
                aria-expanded={menu.open}
                title="Switch session (⌘K)"
                onClick={menu.toggle}
            >
                {props.title ?? "Spinner"}
                <Icon name="chevron" />
            </button>
            {menu.open && (
                <div className="menu sw-menu" role="menu" aria-label="Sessions">
                    <div className="sw-find">
                        <input
                            ref={box}
                            className="ui-input"
                            placeholder="Switch session"
                            aria-label="Filter sessions"
                            value={query}
                            onChange={(event) => {
                                setQuery(event.target.value);
                                setMarked(0);
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    pick(dirs[marked]);
                                } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                    event.preventDefault();
                                    const step = event.key === "ArrowDown" ? 1 : -1;
                                    setMarked((old) => stepIndex(old, step, dirs.length));
                                }
                            }}
                        />
                        <kbd className="ui-kbd">⌘K</kbd>
                    </div>
                    <div className="sw-rows">
                        {groups.map((group) => (
                            <div key={group.state} role="group">
                                <p className="ui-label">{STATE_LABELS[group.state]}</p>
                                {group.items.map(([dir, view]) => (
                                    <SwitchRow
                                        key={dir}
                                        dir={dir}
                                        cells={rowCells(view, now)}
                                        current={dir === props.current}
                                        marked={dirs[marked] === dir}
                                        onPick={() => pick(dir)}
                                    />
                                ))}
                            </div>
                        ))}
                        {dirs.length === 0 && <p className="sw-none">No session matches.</p>}
                    </div>
                    <p className="sw-foot">
                        <span><kbd className="ui-kbd">⌘J</kbd>next session that needs you</span>
                        <span><kbd className="ui-kbd">⌘⇧H</kbd>main view</span>
                    </p>
                </div>
            )}
        </span>
    );
}

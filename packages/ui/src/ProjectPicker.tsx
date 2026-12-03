// The project of a new session, in the start box's footer row: a quiet button that reads
// the chosen project, and on it a menu with a search box, `No project`, the projects (the
// last used first) and, at its foot, the two ways to a project that is not there yet. The
// menu is the session switcher's (`SessionSwitch.tsx`): it filters as he types, Up and Down
// move, Enter chooses and Escape closes.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { Icon } from "./PaneHead.tsx";
import {
    boundRows, chosenIndex, filterRows, menuSide, pickerLabel, type PickerRow,
} from "./project-picker.ts";
import { stepIndex } from "./switching.ts";
import { useMenu } from "./useMenu.ts";
import "./project-picker.css";

export interface ProjectPickerProps {
    rows: readonly PickerRow[];
    /** The draft's project: a spec's path, or "" for none. */
    value: string;
    onChange: (value: string) => void;
    /** The menu closed: the caller puts the focus back in the text. */
    onDone: () => void;
    onImport: () => void;
    /** Asks Spinner to set up a project, as the Projects page does. */
    onAsk: () => void;
}

interface FootAction {
    label: string;
    run: () => void;
}

function PickerMenu(props: {
    rows: readonly PickerRow[];
    value: string;
    actions: readonly FootAction[];
    anchor: RefObject<HTMLSpanElement | null>;
    onPick: (value: string) => void;
    onClose: () => void;
}) {
    const [query, setQuery] = useState("");
    const { shown, hidden } = boundRows(filterRows(props.rows, query));
    const [marked, setMarked] = useState(() => Math.max(0, chosenIndex(shown, props.value)));
    const [side, setSide] = useState<"above" | "below">("below");
    const popup = useRef<HTMLDivElement>(null);
    const box = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        // The pane scrolls what passes its edge, so the room is the pane's, not the window's.
        const pane = props.anchor.current?.closest(".pane")?.getBoundingClientRect();
        const anchor = props.anchor.current?.getBoundingClientRect();
        const menu = popup.current?.getBoundingClientRect();
        if (pane !== undefined && anchor !== undefined && menu !== undefined) {
            const gap = menu.top - anchor.bottom;
            const above = anchor.top - pane.top - gap;
            setSide(menuSide(above, pane.bottom - menu.top, menu.height));
        }
        box.current?.focus();
    }, []);
    // Escape in the open menu closes the menu and nothing else. The window's own Escape (back
    // to the session he came from, `useWindowKeys.ts`) must not run as well, so the key is
    // taken on the window before it reaches the page.
    useEffect(() => {
        const hold = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.stopPropagation();
                props.onClose();
            }
        };
        window.addEventListener("keydown", hold, true);
        return () => window.removeEventListener("keydown", hold, true);
    }, []);
    useEffect(() => {
        popup.current?.querySelector("[data-marked]")?.scrollIntoView({ block: "nearest" });
    }, [marked]);
    const count = shown.length + props.actions.length;
    const run = (index: number) => {
        const row = shown[index];
        if (row !== undefined) {
            props.onPick(row.value);
        } else {
            props.actions[index - shown.length]?.run();
        }
    };
    return (
        <div
            ref={popup}
            className="pp-menu ui-menu"
            role="menu"
            aria-label="Project"
            data-side={side}
        >
            <div className="sw-find">
                <input
                    ref={box}
                    className="ui-input"
                    placeholder="Find a project"
                    aria-label="Find a project"
                    value={query}
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setMarked(0);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            // The box stands in the start form: Enter must not submit it.
                            event.preventDefault();
                            run(marked);
                        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                            event.preventDefault();
                            const step = event.key === "ArrowDown" ? 1 : -1;
                            setMarked((old) => stepIndex(old, step, count));
                        }
                    }}
                />
            </div>
            <div className="pp-rows">
                {shown.map((row, index) => (
                    <button
                        key={row.value}
                        type="button"
                        className="pp-row ui-menu-item"
                        role="menuitemradio"
                        aria-checked={row.value === props.value}
                        data-marked={index === marked ? "" : undefined}
                        onClick={() => props.onPick(row.value)}
                    >
                        <span className="pp-name">{row.name}</span>
                        <span className="pp-fact">{row.fact}</span>
                    </button>
                ))}
                {shown.length === 0 && (
                    <p className="sw-none">No project matches “{query.trim()}”.</p>
                )}
                {hidden > 0 && (
                    <p className="sw-none">{hidden} more not shown. Type to find one.</p>
                )}
            </div>
            <div className="pp-foot">
                {props.actions.map((action, index) => (
                    <button
                        key={action.label}
                        type="button"
                        className="ui-menu-item"
                        role="menuitem"
                        data-marked={shown.length + index === marked ? "" : undefined}
                        onClick={action.run}
                    >
                        {action.label}
                    </button>
                ))}
            </div>
        </div>
    );
}

export function ProjectPicker(props: ProjectPickerProps) {
    const menu = useMenu<HTMLSpanElement>(props.onDone);
    const leave = (then: () => void) => () => {
        menu.close();
        then();
    };
    const actions: FootAction[] = [
        { label: "Import a project file…", run: leave(props.onImport) },
        { label: "Ask Spinner to set up a project", run: leave(props.onAsk) },
    ];
    const label = pickerLabel(props.rows, props.value);
    return (
        <span className="pp" ref={menu.ref}>
            <button
                type="button"
                className="pp-button"
                aria-haspopup="menu"
                aria-expanded={menu.open}
                aria-label={`Project: ${label}`}
                title="Project"
                onClick={menu.toggle}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && !menu.open) {
                        event.preventDefault();
                        menu.toggle();
                    }
                }}
            >
                <span className="pp-label">{label}</span>
                <Icon name="chevron" />
            </button>
            {menu.open && (
                <PickerMenu
                    rows={props.rows}
                    value={props.value}
                    actions={actions}
                    anchor={menu.ref}
                    onClose={menu.close}
                    onPick={(value) => {
                        props.onChange(value);
                        menu.close();
                    }}
                />
            )}
        </span>
    );
}

// The picker menu: a quiet button that reads what is chosen and, on it, a menu with a search
// box, rows under optional group labels and a foot of actions. The project picker of the
// start box (`ProjectPicker.tsx`) and the model picker (`ModelPicker.tsx`) are this with
// their own rows. It filters as he types, Up and Down move through the rows and the foot,
// Enter chooses and Escape closes. Each part carries `<name>-…` beside its `pk-…` class,
// for the rules that are one picker's own.
import {
    useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent,
    type ReactNode, type RefObject,
} from "react";

import { Icon } from "./PaneHead.tsx";
import {
    markedKey, menuShift, menuSide, walkKey, PICKER_EDGE_PX, type PickerList,
} from "./picker-menu.ts";
import type { Menu } from "./useMenu.ts";
import "./picker-menu.css";

export interface PickerAction {
    key: string;
    label: string;
    disabled?: boolean;
    run: () => void;
}

export interface PickerMenuProps<Row> {
    /** `pp`, `mp`: the prefix of this picker's own classes. */
    name: string;
    /** What is picked, for a screen reader: `Project`. */
    label: string;
    /** The search box's placeholder: `Find a project`. */
    find: string;
    list: (query: string) => PickerList<Row>;
    rowKey: (row: Row) => string;
    chosen: (row: Row) => boolean;
    row: (row: Row) => ReactNode;
    title?: (row: Row) => string;
    /** A line over the foot's actions. */
    status?: ReactNode;
    actions: readonly PickerAction[];
    anchor: RefObject<HTMLElement | null>;
    onPick: (row: Row) => void;
    onClose: () => void;
}

interface Place {
    side: "above" | "below";
    style: CSSProperties | undefined;
}

/** The ancestors looked at for the one that clips; a page is far shallower. */
const CLIP_DEPTH_MAX = 64;

/**
 * The box the menu must stay in: the nearest ancestor that scrolls or clips what passes
 * its edge (a pane, the agent's body), so the room is that one's and not the window's.
 */
function roomOf(anchor: HTMLElement): DOMRect {
    let node = anchor.parentElement;
    for (let depth = 0; node !== null && depth < CLIP_DEPTH_MAX; depth += 1) {
        if (getComputedStyle(node).overflowX !== "visible") {
            return node.getBoundingClientRect();
        }
        node = node.parentElement;
    }
    return document.documentElement.getBoundingClientRect();
}

/** Where the menu fits: the side with room, and moved or narrowed to stay in its pane. */
function placeOf(anchor: HTMLElement | null, menu: HTMLElement | null): Place {
    if (anchor === null || menu === null) {
        return { side: "below", style: undefined };
    }
    const pane = roomOf(anchor);
    const from = anchor.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    const gap = box.top - from.bottom;
    const side = menuSide(from.top - pane.top - gap, pane.bottom - box.top, box.height);
    const width = Math.min(box.width, pane.width - 2 * PICKER_EDGE_PX);
    const shift = menuShift(box.left, width, pane.left, pane.right);
    if (shift === 0 && width === box.width) {
        return { side, style: undefined };
    }
    return { side, style: { left: shift, width } };
}

/**
 * Escape in the open menu closes the menu and nothing else. The window's own Escape (back
 * to the session he came from, `useWindowKeys.ts`) must not run as well, so the key is
 * taken on the window before it reaches the page.
 */
function useEscape(onClose: () => void): void {
    useEffect(() => {
        const hold = (event: globalThis.KeyboardEvent) => {
            if (event.key === "Escape") {
                event.stopPropagation();
                onClose();
            }
        };
        window.addEventListener("keydown", hold, true);
        return () => window.removeEventListener("keydown", hold, true);
    }, []);
}

/**
 * The menu's place, measured once it is drawn; the search box takes the focus there. The
 * focus follows the place: a box focused where the menu first stood, past the pane's edge,
 * would scroll the pane sideways.
 */
function usePlace(
    anchor: RefObject<HTMLElement | null>,
    popup: RefObject<HTMLElement | null>,
    box: RefObject<HTMLInputElement | null>,
): Place | null {
    const [place, setPlace] = useState<Place | null>(null);
    useLayoutEffect(() => setPlace(placeOf(anchor.current, popup.current)), []);
    useLayoutEffect(() => {
        if (place !== null) {
            box.current?.focus();
        }
    }, [place]);
    return place;
}

export function PickerMenu<Row>(props: PickerMenuProps<Row>) {
    const [query, setQuery] = useState("");
    const { groups, notes } = props.list(query);
    const rows = groups.flatMap((group) => group.rows);
    const keys = [...rows.map(props.rowKey), ...props.actions.map((action) => action.key)];
    const [mark, setMark] = useState<string | null>(() => {
        const chosen = rows.find(props.chosen);
        return chosen === undefined ? null : props.rowKey(chosen);
    });
    const marked = markedKey(keys, mark);
    const popup = useRef<HTMLDivElement>(null);
    const box = useRef<HTMLInputElement>(null);
    const place = usePlace(props.anchor, popup, box);
    useEscape(props.onClose);
    // Not before the menu has its place, for the same reason as the focus.
    useEffect(() => {
        if (place !== null) {
            popup.current?.querySelector("[data-marked]")?.scrollIntoView({ block: "nearest" });
        }
    }, [marked, place]);
    const run = () => {
        const row = rows.find((candidate) => props.rowKey(candidate) === marked);
        const action = props.actions.find((candidate) => candidate.key === marked);
        if (row !== undefined) {
            props.onPick(row);
        } else if (action !== undefined && action.disabled !== true) {
            action.run();
        }
    };
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") {
            // The box may stand in a form: Enter must not submit it.
            event.preventDefault();
            run();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setMark(walkKey(keys, mark, event.key === "ArrowDown" ? 1 : -1));
        }
    };
    const name = props.name;
    return (
        <div
            ref={popup}
            className={`${name}-menu pk-menu ui-menu`}
            role="menu"
            aria-label={props.label}
            data-side={place?.side ?? "below"}
            style={place?.style}
        >
            <div className="sw-find">
                <input
                    ref={box}
                    className="ui-input"
                    placeholder={props.find}
                    aria-label={props.find}
                    value={query}
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setMark(null);
                    }}
                    onKeyDown={onKeyDown}
                />
            </div>
            <div className={`${name}-rows pk-rows`}>
                {groups.map((group) => (
                    <PickerRows key={group.label ?? ""} {...props} group={group} marked={marked} />
                ))}
                {notes.map((note) => <p key={note} className="sw-none">{note}</p>)}
            </div>
            <PickerFoot
                name={name}
                status={props.status}
                actions={props.actions}
                marked={marked}
                box={box}
            />
        </div>
    );
}

function PickerFoot(props: {
    name: string;
    status: ReactNode;
    actions: readonly PickerAction[];
    marked: string | null;
    box: RefObject<HTMLInputElement | null>;
}) {
    return (
        <div className={`${props.name}-foot pk-foot`}>
            {props.status}
            {props.actions.map((action) => (
                <button
                    key={action.key}
                    type="button"
                    className="ui-menu-item"
                    role="menuitem"
                    disabled={action.disabled === true}
                    data-marked={action.key === props.marked ? "" : undefined}
                    onClick={() => {
                        // An action that keeps the menu open leaves the keys in the box.
                        props.box.current?.focus();
                        action.run();
                    }}
                >
                    {action.label}
                </button>
            ))}
        </div>
    );
}

function PickerRows<Row>(props: PickerMenuProps<Row> & {
    group: PickerList<Row>["groups"][number];
    marked: string | null;
}) {
    const name = props.name;
    return (
        <>
            {props.group.label !== null && (
                <p className={`${name}-group pk-group ui-label`}>{props.group.label}</p>
            )}
            {props.group.rows.map((row) => (
                <button
                    key={props.rowKey(row)}
                    type="button"
                    className={`${name}-row pk-row ui-menu-item`}
                    role="menuitemradio"
                    aria-checked={props.chosen(row)}
                    title={props.title?.(row)}
                    data-marked={props.rowKey(row) === props.marked ? "" : undefined}
                    onClick={() => props.onPick(row)}
                >
                    {props.row(row)}
                </button>
            ))}
        </>
    );
}

/** The button a picker's menu hangs on; `children` is the menu, drawn while it is open. */
export function PickerButton(props: {
    name: string;
    menu: Menu<HTMLSpanElement>;
    /** What the button reads: the chosen row. */
    label: string;
    /** For a screen reader: `Project: webshop`. */
    ariaLabel: string;
    title: string;
    disabled?: boolean;
    children: ReactNode;
}) {
    const { name, menu } = props;
    return (
        <span className={name} data-picker="" ref={menu.ref}>
            <button
                type="button"
                className={`${name}-button pk-button`}
                aria-haspopup="menu"
                aria-expanded={menu.open}
                aria-label={props.ariaLabel}
                title={props.title}
                disabled={props.disabled === true}
                onClick={menu.toggle}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && !menu.open) {
                        event.preventDefault();
                        // The key is the picker's: a window listener (the Library's row
                        // keys) must not act on it as well.
                        event.stopPropagation();
                        menu.toggle();
                    }
                }}
            >
                <span className={`${name}-label pk-label`}>{props.label}</span>
                <Icon name="chevron" />
            </button>
            {menu.open && props.children}
        </span>
    );
}

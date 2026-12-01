// The Agents view as profiles (the operator's ask of 2026-11-30: "more like swapping
// profiles"). The chat takes the whole pane. The list of agents drops from the avatar and
// the name in the head, instead of a column beside the chat: "I would prefer if the agents
// list dropped down when clicking the Spinner icon." A strip of the others, and a peek on
// each, is how he sees what they are doing without switching to them.
import {
    useLayoutEffect, useRef, useState,
    type CSSProperties, type KeyboardEvent, type ReactNode,
} from "react";

import {
    nextSwitchIndex,
    otherStrip,
    peekOf,
    stateWord,
    switchItems,
    avatarOf,
    type AgentRow,
    type RowAction,
    type RowGroup,
    type RowTarget,
    type SwitchItem,
} from "./agent-rows.ts";
import { agentLabel } from "./agent-view.ts";
import { formatUsd } from "./costs.ts";
import { Icon } from "./PaneHead.tsx";
import { useMenu } from "./useMenu.ts";

import "./agent-rows.css";

/** The agent's colour, on the avatar only. The card no longer takes a hue (2026-11-30). */
export function hueStyle(row: AgentRow): CSSProperties {
    // SAFETY: CSS custom properties are not in CSSProperties' index signature.
    return { "--agent-hue": String(avatarOf(row.name, row.role).hue) } as CSSProperties;
}

/** The round mark of an agent: its initials on its colour, a dot for its state. */
export function Avatar(props: {
    row: AgentRow;
    size: "strip" | "small" | "medium" | "large";
}) {
    const { row, size } = props;
    const avatar = avatarOf(row.name, row.role);
    return (
        <span className={`av av-${size}`} style={hueStyle(row)} data-state={row.state}>
            <span className="av-initials" aria-hidden="true">{avatar.initials}</span>
            <span className="av-dot" title={stateWord(row.state)} />
        </span>
    );
}

const ACTION_TITLES: Record<RowAction, string> = {
    interrupt: "End the current turn; the agent stays up",
    compact: "Send pi's /compact: summarise the conversation to free the window",
    stop: "Stop the agent's process; its transcript stays",
    resume: "Start the agent again on its transcript",
};

/**
 * The agent's buttons. Each one waits for the daemon's answer, so a double click sends once;
 * `stop` asks for a second click, and a click elsewhere takes the question back.
 */
function ProfileActions(props: {
    row: AgentRow;
    onAction: (name: string, action: RowAction) => Promise<void>;
}) {
    const { row, onAction } = props;
    const [sending, setSending] = useState<RowAction | null>(null);
    const [confirming, setConfirming] = useState(false);
    const send = (action: RowAction) => {
        setSending(action);
        void onAction(row.name, action).finally(() => setSending(null));
    };
    return (
        <span className="pf-actions">
            {row.actions.map((action) => {
                const asks = action === "stop" && confirming;
                return (
                    <button
                        key={action}
                        type="button"
                        className={asks ? "pf-action pf-confirm" : `pf-action pf-${action}`}
                        aria-label={asks ? `Confirm stop ${row.name}` : `${action} ${row.name}`}
                        title={asks ? "Click again to stop the agent" : ACTION_TITLES[action]}
                        disabled={sending !== null}
                        onBlur={() => setConfirming(false)}
                        onClick={() => {
                            if (action === "stop" && !confirming) {
                                setConfirming(true);
                                return;
                            }
                            setConfirming(false);
                            send(action);
                        }}
                    >
                        {asks ? "stop?" : action}
                    </button>
                );
            })}
        </span>
    );
}

/** The small card on a strip avatar: who, what they do now, and the figures the head hides. */
function PeekCard({ row }: { row: AgentRow }) {
    const peek = peekOf(row, new Date());
    return (
        <span className="sw-peek" role="tooltip">
            <span className="sw-peek-name">{peek.name}</span>
            <span className="sw-peek-state">{peek.state}</span>
            {peek.doing !== null && <span className="sw-peek-doing">{peek.doing}</span>}
            <span className="sw-peek-facts muted">
                {[peek.model, peek.context, peek.cost, peek.changed].filter((part) => part !== null)
                    .join(" · ")}
            </span>
        </span>
    );
}

function OthersStrip(props: {
    groups: RowGroup[];
    focusKey: string;
    onPick: (target: RowTarget) => void;
    onMore: () => void;
}) {
    const strip = otherStrip(props.groups, props.focusKey);
    const [peek, setPeek] = useState<string | null>(null);
    if (strip.shown.length === 0) {
        return null;
    }
    return (
        <span className="sw-others" aria-label="Other agents">
            {strip.shown.map((row) => (
                <button
                    key={row.key}
                    type="button"
                    className="sw-other"
                    aria-label={`${agentLabel(row.name)}, ${stateWord(row.state)}`}
                    onMouseEnter={() => setPeek(row.key)}
                    onMouseLeave={() => setPeek(null)}
                    onFocus={() => setPeek(row.key)}
                    onBlur={() => setPeek(null)}
                    onClick={() => props.onPick(row.target)}
                >
                    <Avatar row={row} size="strip" />
                    {peek === row.key && <PeekCard row={row} />}
                </button>
            ))}
            {strip.more > 0 && (
                <button
                    type="button"
                    className="sw-more"
                    aria-label={`${strip.more} more agents`}
                    onClick={props.onMore}
                >
                    {`+${strip.more}`}
                </button>
            )}
        </span>
    );
}

function lineDetail(row: AgentRow): string | null {
    return row.doing === "—" ? null : row.doing;
}

function SwitchLine(props: {
    item: SwitchItem;
    selected: boolean;
    tabIndex: number;
    onPick: (item: SwitchItem) => void;
    onFocus: () => void;
    buttonRef: (node: HTMLButtonElement | null) => void;
}) {
    const { item, selected, tabIndex, onPick, onFocus, buttonRef } = props;
    if (item.kind === "fold") {
        return (
            <button
                type="button"
                role="menuitem"
                className="sw-fold"
                ref={buttonRef}
                tabIndex={tabIndex}
                aria-expanded={item.open}
                onFocus={onFocus}
                onClick={() => onPick(item)}
            >
                <span className="sw-fold-mark" aria-hidden="true">{item.open ? "▾" : "▸"}</span>
                {`${item.count} finished`}
            </button>
        );
    }
    if (item.kind === "add") {
        return (
            <button
                type="button"
                role="menuitem"
                className="sw-add"
                ref={buttonRef}
                tabIndex={tabIndex}
                onFocus={onFocus}
                onClick={() => onPick(item)}
            >
                <span className="sw-add-mark" aria-hidden="true">+</span>
                add agent
            </button>
        );
    }
    const { row } = item;
    const activity = lineDetail(row);
    const name = agentLabel(row.name);
    return (
        <button
            type="button"
            role="menuitem"
            className={selected ? "sw-line sw-on" : "sw-line"}
            ref={buttonRef}
            tabIndex={tabIndex}
            data-key={row.key}
            data-state={row.state}
            aria-current={selected ? "true" : undefined}
            onFocus={onFocus}
            onClick={() => onPick(item)}
        >
            <Avatar row={row} size={row.role === "goldfish" ? "small" : "medium"} />
            <span className="sw-text">
                <span className="sw-name">
                    <span className="sw-who">{name}</span>
                    {row.role === "lead" && <span className="sw-role">{row.roleLabel}</span>}
                </span>
                {activity !== null && <span className="sw-doing muted">{activity}</span>}
                {row.said !== null && <span className="sw-said muted">{row.said}</span>}
            </span>
            <span className="sw-meta">
                {row.context !== null && row.context.tone !== "plain" && (
                    <span
                        className={`sw-context pill pill-${row.context.tone}`}
                        title={row.context.title}
                    >
                        {row.context.label}
                    </span>
                )}
                {row.usd !== null && <span className="sw-cost muted">{formatUsd(row.usd)}</span>}
            </span>
        </button>
    );
}

const GROUP_TITLES: Record<RowGroup["id"], string> = { session: "Agents", goldfish: "Subagents" };

function heldOpen(
    groups: readonly RowGroup[], key: string, open: ReadonlySet<string>,
): Set<string> {
    const next = new Set(open);
    for (const group of groups) {
        if (group.finished.some((row) => row.key === key)) {
            next.add(group.id);
        }
    }
    return next;
}

function inGroup(item: SwitchItem, group: RowGroup): boolean {
    if (item.kind === "add") {
        return group.id === "session";
    }
    if (item.kind === "fold") {
        return item.group === group.id;
    }
    const keys = [...group.rows, ...group.finished].map((row) => row.key);
    return keys.includes(item.id);
}

function SwitchMenu(props: {
    groups: RowGroup[];
    items: SwitchItem[];
    focusKey: string;
    cursor: number;
    onPick: (item: SwitchItem) => void;
    onCursor: (index: number) => void;
    onKey: (event: KeyboardEvent<HTMLElement>) => void;
    buttonRef: (index: number, node: HTMLButtonElement | null) => void;
}) {
    const { groups, items, focusKey, cursor, onPick, onCursor, onKey, buttonRef } = props;
    return (
        <div
            className="sw-menu ui-menu"
            id="sw-menu"
            role="menu"
            aria-label="Agents"
            onKeyDown={onKey}
        >
            {groups.map((group) => {
                const groupItems = items.filter((item) => inGroup(item, group));
                if (groupItems.length === 0) {
                    return null;
                }
                return (
                    <div key={group.id} className="sw-group" data-group={group.id}>
                        <p className="sw-heading">{GROUP_TITLES[group.id]}</p>
                        {groupItems.map((item) => {
                            const index = items.indexOf(item);
                            return (
                                <SwitchLine
                                    key={item.id}
                                    item={item}
                                    selected={item.kind === "row" && item.id === focusKey}
                                    tabIndex={index === cursor ? 0 : -1}
                                    onPick={onPick}
                                    onFocus={() => onCursor(index)}
                                    buttonRef={(node) => buttonRef(index, node)}
                                />
                            );
                        })}
                    </div>
                );
            })}
        </div>
    );
}

function useSwitchMenu(
    row: AgentRow,
    groups: RowGroup[],
    onPick: (target: RowTarget) => void,
    onAdd: () => void,
) {
    const menu = useMenu<HTMLDivElement>();
    const buttonRef = useRef<HTMLButtonElement | null>(null);
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const [folds, setFolds] = useState<ReadonlySet<string>>(() => new Set());
    const [cursor, setCursor] = useState(0);
    const items = switchItems(groups, heldOpen(groups, row.key, folds));
    const restore = useRef(false);
    // Layout, not effect: the line has to hold focus before the next key, and a later
    // render must not have cleared the refs this reads.
    useLayoutEffect(() => {
        if (!menu.open) {
            if (restore.current) {
                restore.current = false;
                buttonRef.current?.focus();
            }
            return;
        }
        // A fold toggle must not pull focus back to the line that was current when it opened.
        const selected = items.findIndex((item) => item.kind === "row" && item.id === row.key);
        const at = selected < 0 ? 0 : selected;
        setCursor(at);
        itemRefs.current[at]?.focus();
        const onKey = (event: globalThis.KeyboardEvent) => {
            if (event.key === "Escape") {
                restore.current = true;
            }
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, [menu.open, row.key]);
    const pick = (item: SwitchItem) => {
        if (item.kind === "fold") {
            setFolds((old) => {
                const next = new Set(heldOpen(groups, row.key, old));
                if (!next.delete(item.group)) {
                    next.add(item.group);
                }
                return next;
            });
            return;
        }
        menu.close();
        if (item.kind === "add") {
            onAdd();
        } else {
            onPick(item.row.target);
        }
    };
    const onMenuKey = (event: KeyboardEvent<HTMLElement>) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = nextSwitchIndex(items.length, cursor, event.key);
            setCursor(next);
            itemRefs.current[next]?.focus();
            return;
        }
        // A menuitem does not click itself on Enter. The focused line is the one to pick.
        if (event.key !== "Enter") {
            return;
        }
        event.preventDefault();
        const index = itemRefs.current.findIndex((node) => node === document.activeElement);
        const item = items[index >= 0 ? index : cursor];
        if (item !== undefined) {
            pick(item);
        }
    };
    return { menu, buttonRef, items, cursor, setCursor, pick, onMenuKey, itemRefs };
}

/**
 * The avatar and the name are one button. The menu lays over the chat: it must not push it.
 * Arrow keys move the lines; Enter picks, because each line is a button. Escape and a click
 * outside close it (`useMenu`); so does focus leaving the button and the menu.
 */
function AgentSwitch(props: {
    row: AgentRow;
    groups: RowGroup[];
    onPick: (target: RowTarget) => void;
    onAdd: () => void;
}) {
    const { row, groups, onPick, onAdd } = props;
    const switcher = useSwitchMenu(row, groups, onPick, onAdd);
    const { menu } = switcher;
    const openMenu = () => {
        if (!menu.open) {
            menu.toggle();
        }
    };
    return (
        <div
            className="sw"
            ref={menu.ref}
            onBlur={(event) => {
                const next = event.relatedTarget;
                if (next instanceof Node && event.currentTarget.contains(next)) {
                    return;
                }
                const node = event.currentTarget;
                window.setTimeout(() => {
                    if (!node.contains(document.activeElement)) {
                        menu.close();
                    }
                }, 0);
            }}
        >
            <button
                type="button"
                className="sw-button"
                ref={switcher.buttonRef}
                aria-haspopup="menu"
                aria-expanded={menu.open}
                aria-controls={menu.open ? "sw-menu" : undefined}
                title="Agents"
                onClick={menu.toggle}
                onKeyDown={(event) => {
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
                        return;
                    }
                    event.preventDefault();
                    if (!menu.open) {
                        menu.toggle();
                        return;
                    }
                    switcher.onMenuKey(event);
                }}
            >
                <Avatar row={row} size="large" />
                <span className="pf-name">{agentLabel(row.name)}</span>
                <span
                    className={menu.open ? "sw-chevron sw-chevron-open" : "sw-chevron"}
                    aria-hidden="true"
                >
                    <Icon name="chevron" />
                </span>
            </button>
            <OthersStrip
                groups={groups}
                focusKey={row.key}
                onPick={(target) => {
                    menu.close();
                    onPick(target);
                }}
                onMore={openMenu}
            />
            {menu.open && (
                <SwitchMenu
                    groups={groups}
                    items={switcher.items}
                    focusKey={row.key}
                    cursor={switcher.cursor}
                    onPick={switcher.pick}
                    onCursor={switcher.setCursor}
                    onKey={switcher.onMenuKey}
                    buttonRef={(index, node) => {
                        switcher.itemRefs.current[index] = node;
                    }}
                />
            )}
        </div>
    );
}

export interface ProfileHeadProps {
    /** The agent in focus; null while the add form shows or the session has no agent. */
    row: AgentRow | null;
    groups: RowGroup[];
    /** What the head says without a row: `New agent`, or that there is none. */
    empty: string;
    onPick: (target: RowTarget) => void;
    onAdd: () => void;
    onAction: (name: string, action: RowAction) => Promise<void>;
    /** The `chat` and `context` tabs of an agent; none for a subagent. */
    children?: ReactNode;
}

/**
 * A flat header on the pane, the same hairline as the other panes. The agent's colour stays
 * on the avatars. The operator (2026-11-30) found the coloured card strange next to the
 * previews, which get straight to the content.
 */
export function ProfileHead(props: ProfileHeadProps) {
    const { row, empty, onAction, children } = props;
    if (row === null) {
        return (
            <header className="pf-head pf-head-empty">
                <span className="pf-name">{empty}</span>
            </header>
        );
    }
    const context = row.context;
    const activity = row.doing === "—" ? null : row.doing;
    return (
        <header className="pf-head" data-state={row.state} data-key={row.key}>
            <div className="pf-who">
                <AgentSwitch
                    row={row}
                    groups={props.groups}
                    onPick={props.onPick}
                    onAdd={props.onAdd}
                />
                <span className="pf-role">{row.roleLabel}</span>
                <span className="pf-state" data-state={row.state}>{stateWord(row.state)}</span>
            </div>
            <div className="pf-facts">
                <span className="pf-model muted" title={row.modelTitle}>{row.model}</span>
                {context !== null && (
                    <span
                        className={context.tone === "plain"
                            ? "pf-context"
                            : `pf-context pill pill-${context.tone}`}
                        data-tone={context.tone}
                        title={context.title}
                    >
                        {context.label}
                    </span>
                )}
                {row.usd !== null && <span className="pf-cost muted">{formatUsd(row.usd)}</span>}
                <ProfileActions row={row} onAction={onAction} />
            </div>
            {activity !== null && (
                <div className="pf-doing muted" title={row.doingTitle}>{activity}</div>
            )}
            {children !== undefined && <div className="pf-tabs">{children}</div>}
        </header>
    );
}

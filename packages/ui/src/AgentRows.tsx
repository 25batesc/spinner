// The Agents view as profiles (the operator's ask of 2026-11-30: "more like swapping
// profiles"). The chat takes the whole pane. The list of agents drops from the avatar and
// the name in the head, instead of a column beside the chat: "I would prefer if the agents
// list dropped down when clicking the Spinner icon." A strip of the other agents' faces with
// a hover card stood beside the name for a day; he found it "super hard to use and small and
// overlapping other stuff" (2026-12-01), so the menu is the one way to see and pick them.
import {
    useLayoutEffect, useRef, useState,
    type KeyboardEvent, type ReactNode,
} from "react";

import {
    foldedRowsOf,
    nextSwitchIndex,
    stateWord,
    switchItems,
    avatarOf,
    type AgentRow,
    type HeadState,
    type RowAction,
    type RowGroup,
    type RowGroupId,
    type RowTarget,
    type SwitchItem,
} from "./agent-rows.ts";
import { agentLabel } from "./agent-view.ts";
import { formatTokens, formatUsd } from "./costs.ts";
import type { RunningIndicator } from "./goldfish.ts";
import { PressMark } from "./MachineMark.tsx";
import { Icon } from "./PaneHead.tsx";
import { StateMark, type MarkState } from "./StateMark.tsx";
import { useMenu } from "./useMenu.ts";

import "./agent-rows.css";

/** An agent's state as its face's mark. One that compacts shows its press, not a turn. */
const FACE_MARKS: Record<AgentRow["state"], MarkState> = {
    working: "ok", done: "ok", failed: "failed", queued: "plain", idle: "plain", stopped: "plain",
};

function contextBadge(tone: string): string {
    if (tone === "warn") {
        return "ui-badge ui-badge-warn";
    }
    if (tone === "fail") {
        return "ui-badge ui-badge-fail";
    }
    return "ui-badge";
}

/**
 * A square face: the initial, neutral unless this is the lead, and the state's mark over its
 * corner. While the agent's turn runs the mark turns; while it compacts, the press beside its
 * context figure says so and the mark is still.
 */
export function Avatar(props: {
    row: AgentRow;
    size: "small" | "medium" | "large";
    /** True where no word beside the face says the state: the mark then has it as its name. */
    named?: boolean;
}) {
    const { row, size } = props;
    const named = props.named === true;
    const avatar = avatarOf(row.name, row.role);
    const lead = row.role === "lead" ? " ui-avatar-lead" : "";
    return (
        <span className={`ui-avatar av av-${size}${lead}`} data-state={row.state}>
            <span className="av-initials" aria-hidden="true">{avatar.initials}</span>
            {row.state === "working" && !row.compacting
                ? <StateMark state="working" label={named ? stateWord(row.state) : undefined} />
                : (
                    <StateMark
                        state={FACE_MARKS[row.state]}
                        label={named ? stateWord(row.state) : undefined}
                        title={stateWord(row.state)}
                    />
                )}
        </span>
    );
}

const ACTION_TITLES: Record<RowAction, string> = {
    compact: "Send pi's /compact: summarise the conversation to free the window",
    resume: "Start the agent again on its transcript",
};

/** The agent's buttons. Each one waits for the daemon's answer, so a double click sends once. */
function ProfileActions(props: {
    row: AgentRow;
    onAction: (name: string, action: RowAction) => Promise<void>;
}) {
    const { row, onAction } = props;
    const [sending, setSending] = useState<RowAction | null>(null);
    const send = (action: RowAction) => {
        setSending(action);
        void onAction(row.name, action).finally(() => setSending(null));
    };
    return (
        <span className="pf-actions">
            {row.actions.map((action) => (
                <button
                    key={action}
                    type="button"
                    className="ui-btn pf-action"
                    aria-label={`${action} ${row.name}`}
                    title={ACTION_TITLES[action]}
                    disabled={sending !== null}
                    onClick={() => send(action)}
                >
                    {action}
                </button>
            ))}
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
                className="ui-row sw-fold"
                ref={buttonRef}
                tabIndex={tabIndex}
                aria-expanded={item.open}
                onFocus={onFocus}
                onClick={() => onPick(item)}
            >
                <span className="sw-fold-mark" aria-hidden="true">{item.open ? "▾" : "▸"}</span>
                {item.label}
            </button>
        );
    }
    if (item.kind === "add") {
        return (
            <button
                type="button"
                role="menuitem"
                className="ui-row sw-add"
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
    const showModel = row.role === "goldfish" && row.model !== "—";
    return (
        <button
            type="button"
            role="menuitem"
            className="ui-row sw-line"
            ref={buttonRef}
            tabIndex={tabIndex}
            data-key={row.key}
            data-state={row.state}
            data-selected={selected ? "" : undefined}
            aria-current={selected ? "true" : undefined}
            aria-selected={selected}
            onFocus={onFocus}
            onClick={() => onPick(item)}
        >
            <Avatar row={row} size={row.role === "goldfish" ? "small" : "medium"} named />
            <span className="sw-text">
                <span className="sw-name">
                    <span className="sw-who">{name}</span>
                    {row.role === "lead" && <span className="sw-role">{row.roleLabel}</span>}
                    {showModel && (
                        <span className="sw-role" title={row.modelTitle}>{row.model}</span>
                    )}
                </span>
                {activity !== null && <span className="sw-doing">{activity}</span>}
                {row.said !== null && <span className="sw-said">{row.said}</span>}
            </span>
            <span className="sw-meta">
                <PressMark compacting={row.compacting} />
                {row.context !== null && row.context.tone !== "plain" && (
                    <span
                        className={`sw-context ${contextBadge(row.context.tone)}`}
                        title={row.context.title}
                    >
                        {row.context.label}
                    </span>
                )}
                {row.usd !== null && <span className="sw-cost">{formatUsd(row.usd)}</span>}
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
        if (foldedRowsOf(group).some((row) => row.key === key)) {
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
    groupRef: (id: RowGroupId, node: HTMLDivElement | null) => void;
}) {
    const { groups, items, focusKey, cursor, onPick, onCursor, onKey, buttonRef, groupRef } = props;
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
                const fold = groupItems.find((item) => item.kind === "fold");
                const showCap = group.runsCapped === true && (fold === undefined || fold.open);
                return (
                    <div
                        key={group.id}
                        className="sw-group"
                        data-group={group.id}
                        ref={(node) => groupRef(group.id, node)}
                    >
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
                        {showCap && <p className="sw-cap">Newest 200 runs shown.</p>}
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
    const groupRefs = useRef<Partial<Record<RowGroupId, HTMLDivElement | null>>>({});
    const openGroupRef = useRef<RowGroupId | null>(null);
    const [folds, setFolds] = useState<ReadonlySet<string>>(() => new Set());
    const [cursor, setCursor] = useState(0);
    const [openAsk, setOpenAsk] = useState(0);
    const items = switchItems(groups, heldOpen(groups, row.key, folds));
    const restore = useRef(false);
    // Layout, not effect: the line has to hold focus before the next key, and a later
    // render must not have cleared the refs this reads.
    useLayoutEffect(() => {
        if (!menu.open) {
            openGroupRef.current = null;
            if (restore.current) {
                restore.current = false;
                buttonRef.current?.focus();
            }
            return;
        }
        // A fold toggle must not pull focus back to the line that was current when it opened.
        const targetGroup = openGroupRef.current;
        openGroupRef.current = null;
        let at = items.findIndex((item) => item.kind === "row" && item.id === row.key);
        if (targetGroup !== null) {
            const target = groups.find((group) => group.id === targetGroup);
            const first = target === undefined
                ? -1
                : items.findIndex((item) => item.kind === "row" && inGroup(item, target));
            if (first >= 0) {
                at = first;
            }
            groupRefs.current[targetGroup]?.scrollIntoView({ block: "nearest" });
        }
        if (at < 0) {
            at = 0;
        }
        setCursor(at);
        itemRefs.current[at]?.focus();
        const onKey = (event: globalThis.KeyboardEvent) => {
            if (event.key === "Escape") {
                restore.current = true;
            }
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, [menu.open, row.key, openAsk]);
    const openAt = (groupId: RowGroupId) => {
        openGroupRef.current = groupId;
        if (!menu.open) {
            menu.toggle();
        } else {
            setOpenAsk((count) => count + 1);
        }
    };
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
    return {
        menu, buttonRef, items, cursor, setCursor, pick, onMenuKey, itemRefs, groupRefs, openAt,
    };
}

export interface HeadStateView {
    state: HeadState;
    label: string;
    title?: string;
}

export interface ProfileHeadProps {
    /** The agent in focus; null while the add form shows or the session has no agent. */
    row: AgentRow | null;
    groups: RowGroup[];
    /** The head's own state text (e.g. `waiting` while the lead waits on running subagents). */
    head?: HeadStateView | null;
    /** Running subagents/workers indicator on the lead's head; null when none run. */
    running?: RunningIndicator | null;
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
function PopulatedProfileHead(
    props: Omit<ProfileHeadProps, "row" | "empty"> & { row: AgentRow },
) {
    const { row, groups, onPick, onAdd, onAction, children } = props;
    const switcher = useSwitchMenu(row, groups, onPick, onAdd);
    const { menu } = switcher;
    const context = row.context;
    const isFish = row.role === "goldfish";
    const activity = isFish || row.doing === "—" ? null : row.doing;
    const state = props.head ?? { state: row.state, label: stateWord(row.state) };
    const running = row.role === "lead" ? (props.running ?? null) : null;
    return (
        <header
            className="pf-head"
            data-state={state.state}
            data-role={row.role}
            data-key={row.key}
        >
            <div
                className="pf-who"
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
                <div className="sw">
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
                </div>
                <span className="pf-role">{row.roleLabel}</span>
                <span className="pf-state" data-state={state.state} title={state.title}>
                    {state.label}
                </span>
                {running !== null && (
                    <button
                        type="button"
                        className="pf-running"
                        aria-haspopup="menu"
                        aria-expanded={menu.open}
                        aria-controls={menu.open ? "sw-menu" : undefined}
                        title="Show running subagents in the agents menu"
                        onClick={() =>
                            switcher.openAt(running.hasSubagents ? "goldfish" : "session")}
                    >
                        <StateMark state="working" />
                        <span className="pf-running-text">{running.text}</span>
                    </button>
                )}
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
                        groupRef={(id, node) => {
                            switcher.groupRefs.current[id] = node;
                        }}
                    />
                )}
            </div>
            <div className="pf-facts">
                {row.model !== "—" && (
                    <span className="pf-model" title={row.modelTitle}>{row.model}</span>
                )}
                <PressMark compacting={row.compacting} />
                {context !== null && (
                    <span
                        className={`pf-context ${contextBadge(context.tone)}`}
                        data-tone={context.tone}
                        title={context.title}
                    >
                        {context.label}
                    </span>
                )}
                {row.tokens !== null && row.tokens > 0 && (
                    <span className="pf-tokens">{`${formatTokens(row.tokens)} tokens`}</span>
                )}
                {row.usd !== null && <span className="pf-cost">{formatUsd(row.usd)}</span>}
                <ProfileActions row={row} onAction={onAction} />
            </div>
            {(activity !== null || children !== undefined || row.headDetail !== null) && (
                <div className="pf-foot">
                    {children !== undefined && <div className="pf-tabs">{children}</div>}
                    {row.headDetail !== null && (
                        <div className="pf-subagent-meta">{row.headDetail}</div>
                    )}
                    {activity !== null && (
                        <div className="pf-doing" title={row.doingTitle}>{activity}</div>
                    )}
                </div>
            )}
        </header>
    );
}

export function ProfileHead(props: ProfileHeadProps) {
    const { row, empty, ...rest } = props;
    if (row === null) {
        return (
            <header className="pf-head pf-head-empty">
                <span className="pf-name">{empty}</span>
            </header>
        );
    }
    return <PopulatedProfileHead row={row} {...rest} />;
}

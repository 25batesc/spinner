// The Agents view as profiles (the operator's ask of 2026-11-30: "more like swapping
// profiles", "the chat wrapped by the current bot"). Two parts, both drawn from the rows
// `agent-rows.ts` builds:
//
// - `AgentRoster`, at the left: every agent as a profile line with its avatar, its name and
//   what it does now. The ones at work are on top. A click swaps the profile; the chat and
//   the context beside it are that agent's. Finished agents sit behind an `n finished` line.
// - `ProfileHead`, at the top of the card that wraps the chat: who the operator talks to,
//   in that agent's colour, with its model, context, cost and buttons.
import { useState, type CSSProperties, type ReactNode } from "react";

import {
    avatarOf,
    type AgentRow,
    type RowAction,
    type RowGroup,
    type RowTarget,
} from "./agent-rows.ts";
import { agentLabel } from "./agent-view.ts";
import { formatUsd } from "./costs.ts";

import "./agent-rows.css";

/** The agent's colour, for the avatar and for the card that wraps its chat. */
export function hueStyle(row: AgentRow | null): CSSProperties {
    const hue = row === null ? 0 : avatarOf(row.name, row.role).hue;
    return { "--agent-hue": String(hue) } as CSSProperties;
}

/** A row's state in words, for the head and for a tooltip. */
const STATE_WORDS: Record<AgentRow["state"], string> = {
    working: "working", idle: "idle", queued: "queued", stopped: "stopped", done: "done",
    failed: "failed",
};

/** The round mark of an agent: its initials on its colour, a dot for its state. */
export function Avatar({ row, size }: { row: AgentRow; size: "small" | "medium" | "large" }) {
    const avatar = avatarOf(row.name, row.role);
    return (
        <span className={`av av-${size}`} style={hueStyle(row)} data-state={row.state}>
            <span className="av-initials" aria-hidden="true">{avatar.initials}</span>
            <span className="av-dot" title={STATE_WORDS[row.state]} />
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

export interface ProfileHeadProps {
    /** The agent in focus; null while the add form shows or the session has no agent. */
    row: AgentRow | null;
    /** What the head says without a row: `New agent`, or that there is none. */
    empty: string;
    onAction: (name: string, action: RowAction) => Promise<void>;
    /** The `chat` and `context` tabs of an agent; none for a subagent. */
    children?: ReactNode;
}

/**
 * The head of the card that wraps the chat: the avatar, the name, what the agent does, its
 * model, context and cost, and its buttons. It answers "who am I talking to" at a glance.
 */
export function ProfileHead({ row, empty, onAction, children }: ProfileHeadProps) {
    if (row === null) {
        return (
            <header className="pf-head pf-head-empty">
                <span className="pf-name">{empty}</span>
            </header>
        );
    }
    const context = row.context;
    // The state already sits beside the name and on the avatar's dot. Repeating it as the
    // activity line made every idle profile say "idle" twice.
    const activity = row.doing === "—" ? null : row.doing;
    return (
        <header className="pf-head" data-state={row.state} data-key={row.key}>
            <Avatar row={row} size="large" />
            <div className="pf-who">
                <div className="pf-title">
                    <span className="pf-name">{agentLabel(row.name)}</span>
                    <span className="pf-role">{row.roleLabel}</span>
                    <span className="pf-state" data-state={row.state}>
                        {STATE_WORDS[row.state]}
                    </span>
                </div>
                {activity !== null && (
                    <div className="pf-doing muted" title={row.doingTitle}>{activity}</div>
                )}
            </div>
            <div className="pf-facts">
                <span className="pf-model muted" title={row.modelTitle}>{row.model}</span>
                {context !== null && (
                    <span
                        className={context.tone === "plain"
                            ? "pf-context"
                            : `pf-context pill pill-${context.tone}`}
                        title={context.title}
                    >
                        {context.label}
                    </span>
                )}
                {row.usd !== null && <span className="pf-cost muted">{formatUsd(row.usd)}</span>}
                <ProfileActions row={row} onAction={onAction} />
            </div>
            {children !== undefined && <div className="pf-tabs">{children}</div>}
        </header>
    );
}

function RosterLine(props: {
    row: AgentRow;
    selected: boolean;
    small: boolean;
    onPick: (target: RowTarget) => void;
}) {
    const { row, selected, small, onPick } = props;
    const activity = row.doing === "—" ? null : row.doing;
    const name = agentLabel(row.name);
    const detail = activity ?? STATE_WORDS[row.state];
    return (
        <li>
            <button
                type="button"
                className={selected ? "rs-line rs-selected" : "rs-line"}
                style={hueStyle(row)}
                data-key={row.key}
                data-state={row.state}
                aria-pressed={selected}
                title={`${name} · ${row.roleLabel} · ${detail}`}
                onClick={() => onPick(row.target)}
            >
                <Avatar row={row} size={small ? "small" : "medium"} />
                <span className="rs-text">
                    <span className="rs-name">{name}</span>
                    {activity !== null && <span className="rs-doing muted">{activity}</span>}
                </span>
                <span className="rs-meta">
                    {row.context !== null && row.context.tone !== "plain" && (
                        <span
                            className={`rs-context pill pill-${row.context.tone}`}
                            title={row.context.title}
                        >
                            {row.context.label}
                        </span>
                    )}
                    {row.usd !== null && (
                        <span className="rs-cost muted">{formatUsd(row.usd)}</span>
                    )}
                </span>
            </button>
        </li>
    );
}

export interface AgentRosterProps {
    groups: RowGroup[];
    /** The key of the profile in focus, or null while none is (the add form shows). */
    selected: string | null;
    adding: boolean;
    onPick: (target: RowTarget) => void;
    onAdd: () => void;
}

const GROUP_TITLES: Record<RowGroup["id"], string> = { session: "Agents", goldfish: "Subagents" };

/**
 * Every agent of the session as a list of profiles. A group's finished agents are behind its
 * `n finished` line, which opens by itself while the profile in focus is one of them.
 */
export function AgentRoster(props: AgentRosterProps) {
    const { groups, selected, adding, onPick, onAdd } = props;
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
    const toggle = (id: string) =>
        setOpen((old) => {
            const next = new Set(old);
            if (!next.delete(id)) {
                next.add(id);
            }
            return next;
        });
    return (
        <nav className="rs" aria-label="Agents">
            {groups.map((group) => {
                const small = group.id === "goldfish";
                const holdsFocus = group.finished.some((row) => row.key === selected);
                const shown = open.has(group.id) || holdsFocus;
                const line = (row: AgentRow) => (
                    <RosterLine
                        key={row.key}
                        row={row}
                        small={small}
                        selected={!adding && row.key === selected}
                        onPick={onPick}
                    />
                );
                return (
                    <section key={group.id} className="rs-group" data-group={group.id}>
                        <h3 className="rs-heading" title={GROUP_TITLES[group.id]}>
                            <span className="rs-heading-text">{GROUP_TITLES[group.id]}</span>
                            <span className="rs-count">
                                {group.rows.length + group.finished.length}
                            </span>
                        </h3>
                        <ul className="rs-lines">
                            {group.rows.map(line)}
                            {group.finished.length > 0 && (
                                <li>
                                    <button
                                        type="button"
                                        className="rs-fold"
                                        aria-expanded={shown}
                                        title={`${group.finished.length} finished`}
                                        onClick={() => toggle(group.id)}
                                    >
                                        <span className="rs-fold-mark">{shown ? "▾" : "▸"}</span>
                                        <span className="rs-fold-text">
                                            {` ${group.finished.length} finished`}
                                        </span>
                                    </button>
                                </li>
                            )}
                            {shown && group.finished.map(line)}
                        </ul>
                        {group.id === "session" && (
                            <button
                                type="button"
                                className={adding ? "rs-add rs-add-on" : "rs-add"}
                                aria-label="Add agent"
                                aria-pressed={adding}
                                title="Add an agent to this session"
                                onClick={onAdd}
                            >
                                <span className="rs-add-mark">+</span>
                                <span className="rs-add-text">add agent</span>
                            </button>
                        )}
                    </section>
                );
            })}
        </nav>
    );
}

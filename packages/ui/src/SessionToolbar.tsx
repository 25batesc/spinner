// The session's actions, at the right end of the title bar: one stack control, and behind a
// `⋯` menu `archive`. On a narrow window the stack control moves into the menu.
import { useEffect, useState, type ReactNode } from "react";

import type { ServiceView, SessionView, StackStateName } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import { IconButton } from "./PaneHead.tsx";
import { setSpendLimit } from "./remote.ts";
import { cardFace } from "./session-cards.ts";
import type { RunAction } from "./SessionForms.tsx";
import { needsHuman } from "./state.ts";
import { SpendChoices } from "./SpendPause.tsx";
import { useMenu } from "./useMenu.ts";

/** The title-bar session switcher. The list matches the sessions panel. */
export function SessionSwitch(props: {
    title: string | undefined;
    sessions: readonly [string, SessionView][];
    current: string | undefined;
    onPick: (dir: string) => void;
    onNew: () => void;
}) {
    const menu = useMenu<HTMLSpanElement>();
    const [query, setQuery] = useState("");
    const many = props.sessions.length > 8;
    const needle = query.trim().toLowerCase();
    const rows = props.sessions.filter(([, view]) => (
        !many || needle === ""
        || view.summary.session.title.toLowerCase().includes(needle)
    )).slice(0, 40);
    return (
        <span className="toolbar-menu session-switch" ref={menu.ref}>
            <button
                type="button"
                className="context-title"
                aria-haspopup="menu"
                aria-expanded={menu.open}
                onClick={menu.toggle}
            >
                {props.title ?? "Spinner"}
                <span className="session-switch-chevron" aria-hidden="true">▾</span>
            </button>
            {menu.open && (
                <div className="menu" role="menu" aria-label="Sessions">
                    {many && (
                        <input
                            className="ui-input"
                            aria-label="Filter sessions"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                    )}
                    {rows.map(([dir, view]) => {
                        const face = cardFace(view, new Date());
                        const needs = needsHuman(view) !== null;
                        return (
                            <button
                                key={dir}
                                type="button"
                                role="menuitemradio"
                                aria-checked={dir === props.current}
                                onClick={() => {
                                    menu.close();
                                    props.onPick(dir);
                                }}
                            >
                                {dir === props.current ? "✓ " : ""}
                                {face.working && (
                                    <span
                                        className="dot session-working"
                                        title="An agent is working"
                                    />
                                )}
                                {face.stack === "up" && (
                                    <span className="dot dot-up" title="stack up" />
                                )}
                                {view.summary.session.title}
                                {needs && <span className="sc-tone-warn"> needs you</span>}
                            </button>
                        );
                    })}
                    <button type="button" onClick={() => {
                        menu.close();
                        props.onNew();
                    }}>
                        + New session
                    </button>
                </div>
            )}
        </span>
    );
}

export interface SessionToolbarProps {
    dir: string | undefined;
    /** The session's stack, or undefined when no session is selected. */
    stack: StackStateName | undefined;
    /** True while a job runs on this session; the buttons wait. */
    busy: boolean;
    run: RunAction;
    /** The confirmed `archive`: the caller runs `close` and moves the selection. */
    onArchive: (dir: string) => void;
    /** The open session, so the limit dialog can name Raise. */
    view?: SessionView | undefined;
    /** The window's layout button, beside the session menu. */
    layout?: ReactNode | undefined;
}

/** Under this window width the whole toolbar is the menu. */
export const TOOLBAR_COMPACT_PX = 1200;

const ARCHIVE_TIP =
    "Archive the session: the stack and worktrees go, and the directory moves to the archive.";

function startingLabel(view: SessionView | undefined): string {
    const services = view?.stack.services ?? [];
    if (services.length === 0) {
        return "starting…";
    }
    const up = services.filter((service) => serviceUp(service)).length;
    const current = services.find((service) => service.status === "starting")
        ?? services.find((service) => !serviceUp(service));
    const count = `${up} of ${services.length}`;
    return current === undefined ? `starting… (${count})` : `starting… ${current.name} (${count})`;
}

function serviceUp(service: ServiceView): boolean {
    return service.status === "healthy" || service.status === "unknown";
}

function runLocalTitle(view: SessionView | undefined, setupRunning: boolean): string {
    if (!setupRunning) {
        return "Start this session's stack on this machine.";
    }
    const setup = view?.setup ?? view?.summary.session.setup;
    const step = setup?.steps.find((item) => item.state === "running")
        ?? setup?.steps.find((item) => item.state === "waiting");
    const repo = step?.repo ?? "a repo";
    return `Setup still runs for ${repo}: the stack may fail until it ends.`;
}

/** True under `TOOLBAR_COMPACT_PX`; the toolbar folds on it. */
export function useCompact(): boolean {
    const [compact, setCompact] = useState(window.innerWidth < TOOLBAR_COMPACT_PX);
    useEffect(() => {
        const onResize = () => setCompact(window.innerWidth < TOOLBAR_COMPACT_PX);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    return compact;
}

function StackControl(props: {
    state: StackStateName | undefined;
    off: boolean;
    view: SessionView | undefined;
    onUp: () => void;
    onDown: () => void;
}) {
    const { state, off, view, onUp, onDown } = props;
    const setupRunning = (view?.setup ?? view?.summary.session.setup)?.state === "running";
    const upOff = off && !setupRunning;
    if (state === "up") {
        return (
            <span className="toolbar-group">
                <span className="sc-stack-mark" data-state="up" title="stack up">
                    <span className="dot dot-up" />
                    stack up
                </span>
                <button type="button" disabled={off} title="Stop the local stack." onClick={onDown}>
                    stop
                </button>
            </span>
        );
    }
    if (state === "starting") {
        return (
            <span className="toolbar-group">
                <button type="button" disabled>{startingLabel(view)}</button>
            </span>
        );
    }
    if (state === "failed") {
        return (
            <span className="toolbar-group">
                <span className="sc-stack-mark" data-state="failed">stack failed</span>
                <button type="button" disabled={off} onClick={onUp}>retry</button>
            </span>
        );
    }
    return (
        <span className="toolbar-group">
            <button
                type="button"
                disabled={upOff}
                title={runLocalTitle(view, setupRunning)}
                onClick={onUp}
            >
                run local
            </button>
        </span>
    );
}

export function SessionToolbar(props: SessionToolbarProps) {
    const { dir, busy, run, stack } = props;
    const compact = useCompact();
    const [asking, setAsking] = useState(false);
    const [limitOpen, setLimitOpen] = useState(false);
    const menu = useMenu<HTMLSpanElement>(() => setAsking(false));
    const off = dir === undefined || busy;
    const up = () => {
        menu.close();
        void run(`/sessions/${dir}/up`);
    };
    const down = () => {
        menu.close();
        void run(`/sessions/${dir}/down`);
    };
    const archive = () => {
        menu.close();
        if (dir !== undefined) {
            props.onArchive(dir);
        }
    };
    const own = props.view?.summary.session.spend_limit_usd;
    const limitUsd = props.view?.spend_limit_usd
        ?? (typeof own === "number" ? own : null);
    const end = (
        <span className="toolbar-group">
            <button
                type="button"
                disabled={dir === undefined}
                onClick={() => {
                    menu.close();
                    setLimitOpen(true);
                }}
            >
                Spending limit…
            </button>
            {asking ? (
                <span className="menu-confirm" role="group" aria-label="Confirm archive">
                    <span className="menu-confirm-text">{ARCHIVE_QUESTION}</span>
                    <span className="card-confirm-actions">
                        <button type="button" className="danger" disabled={off} onClick={archive}>
                            archive
                        </button>
                        <button type="button" onClick={() => setAsking(false)}>
                            cancel
                        </button>
                    </span>
                </span>
            ) : (
                <button
                    disabled={off}
                    title={ARCHIVE_TIP}
                    className="danger"
                    onClick={() => setAsking(true)}
                >
                    archive
                </button>
            )}
        </span>
    );
    return (
        <>
        <div
            className={compact ? "actions toolbar toolbar-compact" : "actions toolbar"}
            role="toolbar"
            aria-label="Session actions"
        >
            {!compact && (
                <StackControl state={stack} off={off} view={props.view} onUp={up} onDown={down} />
            )}
            {props.layout}
            <span className="toolbar-group toolbar-menu" ref={menu.ref}>
                <IconButton
                    icon="more"
                    label="More session actions"
                    active={menu.open}
                    onClick={menu.toggle}
                />
                {menu.open && (
                    <div className="menu" role="menu" aria-label="Session actions">
                        {compact && (
                            <StackControl
                                state={stack}
                                off={off}
                                view={props.view}
                                onUp={up}
                                onDown={down}
                            />
                        )}
                        {end}
                    </div>
                )}
            </span>
        </div>
        {limitOpen && props.view !== undefined && (
            <div className="confirm" role="dialog" aria-label="Spending limit">
                <h3>Spending limit</h3>
                <SpendChoices
                    limitUsd={limitUsd}
                    onSet={(limit) => {
                        const session = props.view;
                        if (session === undefined) {
                            return;
                        }
                        void setSpendLimit(session.summary.dir, limit).then(
                            () => setLimitOpen(false),
                        );
                    }}
                />
                <button type="button" onClick={() => setLimitOpen(false)}>cancel</button>
            </div>
        )}
        </>
    );
}

// The session's actions, at the right end of the title bar: one stack control, and behind a
// `⋯` menu `archive`. On a narrow window the stack control moves into the menu.
import { useEffect, useState, type ReactNode } from "react";

import type { ServiceView, SessionView, StackStateName } from "@spinner/protocol";

import { ARCHIVE_QUESTION } from "./CardArchive.tsx";
import { MachineMark } from "./MachineMark.tsx";
import { IconButton } from "./PaneHead.tsx";
import { setSpendLimit } from "./remote.ts";
import type { RunAction } from "./SessionForms.tsx";
import { SpendChoices } from "./SpendPause.tsx";
import { lacksStackSpec, spinUpTitle, stackUpTitle } from "./stack-owner.ts";
import { StateMark } from "./StateMark.tsx";
import { useMenu } from "./useMenu.ts";

export interface SessionToolbarProps {
    dir: string | undefined;
    /** The session's stack, or undefined when no session is selected. */
    stack: StackStateName | undefined;
    /** True while a job runs on this session; the buttons wait. */
    busy: boolean;
    run: RunAction;
    /** The confirmed `archive`: the caller runs `close` and leaves the session. */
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
        return "spinning up…";
    }
    const up = services.filter((service) => serviceUp(service)).length;
    const current = services.find((service) => service.status === "starting")
        ?? services.find((service) => !serviceUp(service));
    const count = `${up} of ${services.length}`;
    return current === undefined
        ? `spinning up… (${count})`
        : `spinning up… ${current.name} (${count})`;
}

function serviceUp(service: ServiceView): boolean {
    return service.status === "healthy" || service.status === "unknown";
}

function runLocalTitle(view: SessionView | undefined, setupRunning: boolean): string {
    if (!setupRunning) {
        return spinUpTitle(view);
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
    onRestart: () => void;
}) {
    const { state, off, view, onUp, onDown, onRestart } = props;
    const setupRunning = (view?.setup ?? view?.summary.session.setup)?.state === "running";
    // A session with no stack spec has nothing to spin up: the button says why.
    const upOff = (off && !setupRunning) || lacksStackSpec(view);
    if (state === "up") {
        return (
            <span className="toolbar-group">
                <span className="sc-stack-mark" data-state="up" title={stackUpTitle(view)}>
                    <MachineMark kind="stack-up" size={10} />
                    stack up
                </span>
                <button
                    type="button"
                    disabled={off || setupRunning}
                    title="Restart this session's services. Keep its database and volumes."
                    onClick={onRestart}
                >
                    restart stack
                </button>
                <button
                    type="button"
                    disabled={off}
                    title="Spin down the local stack."
                    onClick={onDown}
                >
                    spin down
                </button>
            </span>
        );
    }
    if (state === "starting") {
        return (
            <span className="toolbar-group">
                <button type="button" disabled>
                    <MachineMark kind="stack-starting" size={10} motion="run" />
                    {startingLabel(view)}
                </button>
            </span>
        );
    }
    if (state === "failed") {
        return (
            <span className="toolbar-group">
                <span className="sc-stack-mark" data-state="failed">
                    <StateMark state="failed" />
                    stack failed
                </span>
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
                spin up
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
    const restart = () => {
        menu.close();
        void run(`/sessions/${dir}/up`, { restart: true });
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
                <StackControl
                    state={stack} off={off} view={props.view}
                    onUp={up} onDown={down} onRestart={restart}
                />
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
                                onRestart={restart}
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

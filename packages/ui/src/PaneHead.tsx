// The chrome around the panes: the icon set (inline SVG, no dependency), the icon button, a
// pane header, the strip of a collapsed or popped-out pane, the activity bar at the far left
// and the context bar that names the active session. Chrome shows icons with tooltips, never
// link text.
import type { ReactNode } from "react";

import type { CostTotals, PrFacts, SessionView } from "@spinner/protocol";

import {
    agentLabel, contextLabel, contextTitle, contextTone, fullestContext,
} from "./agent-view.ts";
import { ciMark, diffText, prChip, prTone, type Tone } from "./changes.ts";
import { openChange } from "./ChangesRail.tsx";
import { formatTokens, formatUsd } from "./costs.ts";
import type { PaneName } from "./layout.ts";
import { needsHuman, stageOf } from "./state.ts";
import {
    machineLine,
    memoryLow,
    stackLine,
    stackUsageOf,
    type UsageSample,
} from "./usage.ts";
import { useMenu } from "./useMenu.ts";

export type IconName =
    | "sessions"
    | "panel-left"
    | "panel-right"
    | "expand"
    | "shrink"
    | "pop-out"
    | "globe"
    | "reload"
    | "devtools"
    | "back"
    | "forward"
    | "more"
    | "close"
    | "minimize"
    | "gear"
    | "pull-request"
    | "projects"
    | "comment"
    | "ping"
    | "ticket"
    | "folder"
    | "file"
    | "download"
    | "edit"
    | "copy"
    | "image"
    | "code"
    | "play"
    | "box"
    | "list"
    | "check"
    | "wrap"
    | "grid"
    | "trash"
    | "folder-plus"
    | "page"
    | "audio"
    | "video"
    | "data"
    | "log"
    | "clock"
    | "chevron";

/** 16 px glyphs on a 16-unit grid, stroked in `currentColor`. */
const GLYPHS: Record<IconName, string> = {
    sessions: "M2 4h2M6 4h8M2 8h2M6 8h8M2 12h2M6 12h8",
    "panel-left": "M2.5 3.5h11v9h-11zM6 3.5v9",
    "panel-right": "M2.5 3.5h11v9h-11zM10 3.5v9",
    expand: "M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9",
    shrink: "M13.5 6.5h-4v-4M9.5 6.5L14 2M2.5 9.5h4v4M6.5 9.5L2 14",
    "pop-out": "M7 3H3v10h10V9M9.5 2.5h4v4M13.5 2.5L8 8",
    globe:
        "M8 2a6 6 0 1 0 0 12a6 6 0 1 0 0-12M2 8h12" +
        "M8 2c-2.5 2.5-2.5 9.5 0 12M8 2c2.5 2.5 2.5 9.5 0 12",
    reload: "M13 8a5 5 0 1 1-1.6-3.7M13.5 2.5v3h-3",
    devtools: "M6 4L2 8l4 4M10 4l4 4-4 4",
    back: "M10 3L5 8l5 5",
    forward: "M6 3l5 5-5 5",
    more: "M3 8h.01M8 8h.01M13 8h.01",
    close: "M4 4l8 8M12 4l-8 8",
    minimize: "M3 11h10",
    gear:
        "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" +
        "M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4",
    "pull-request":
        "M4 5v8M4 5a1.5 1.5 0 1 0 0-3a1.5 1.5 0 0 0 0 3M4 13a1.5 1.5 0 1 0 0 3" +
        "M12 13V8a3 3 0 0 0-3-3H7M9 3L7 5l2 2M12 13a1.5 1.5 0 1 0 0 3",
    // Stacked layers: the projects and their stacks.
    projects: "M8 2.5l5.5 3-5.5 3-5.5-3zM2.5 8.5l5.5 3 5.5-3M2.5 11l5.5 3 5.5-3",
    // A speech bubble: comment on the preview (s054), and an agent's message in the chat.
    comment: "M2.5 3.5h11v7.5h-6l-3 2.5V11h-2z",
    // A bolt: a message Spinner itself sent an agent (a mission change, the autopilot).
    ping: "M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z",
    // A circle cut by slanted lines, after Linear's mark: the tickets of the pull requests.
    ticket: "M8 2a6 6 0 1 0 0 12a6 6 0 1 0 0-12M3.2 9.6l3.2 3.2M2.4 6.6l7 7M4.6 3.4l8 8",
    // The Files view: a folder (show in the file manager), a page, an arrow into a tray
    // (copy to Downloads), a pencil, and two sheets (copy the text).
    folder: "M2 4.5h4l1.5 1.5h6.5v6.5h-12z",
    file: "M4 2.5h5l3 3v8h-8zM9 2.5v3h3",
    download: "M8 2.5v7.5M5 7l3 3 3-3M3 13.5h10",
    edit: "M3 13l.6-2.8 7-7 2.2 2.2-7 7zM9.5 4.3l2.2 2.2",
    copy: "M5.5 5.5h7v8h-7zM3.5 10.5v-8h7",
    image: "M2.5 3.5h11v9h-11zM5.2 6.4h.01M2.5 11l3-2.6 2.2 2 1.8-1.5 3.5 2.1",
    code: "M6 4L2.5 8 6 12M10 4l3.5 4L10 12",
    play: "M6 3.5v9l7-4.5z",
    box: "M8 2.5l5.5 3v5L8 13.5 2.5 10.5v-5z",
    list: "M5 4h8.5M5 8h8.5M5 12h8.5M2.5 4h.01M2.5 8h.01M2.5 12h.01",
    check: "M3.5 8.5l3 3 6-6.5",
    wrap: "M3 4h10M3 8h6.5M3 12h4M10.2 10.2l2.3 1.8-2.3 1.8",
    grid: "M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z",
    trash: "M3.5 4.5h9M6.2 4.5V3h3.6v1.5M5 4.5l.6 8.5h4.8L11 4.5",
    "folder-plus": "M2 4.5h4l1.5 1.5H14v6.5H2zM8 8v3.5M6.2 9.7h3.6",
    page: "M4 2.5h5l3 3V13.5H4zM9 2.5V5.5h3M6 9l-1.2 1.2L6 11.4M10 9l1.2 1.2L10 11.4",
    audio: "M3.5 6.5h2.2l2.8-2v7l-2.8-2H3.5zM11 6.2a2.6 2.6 0 0 1 0 3.6",
    video: "M2.5 4.5h8v7h-8zM10.5 7l3-1.5v5L10.5 9",
    data: "M3 3.5h10v9H3zM3 6.5h10M3 9.5h10M7 3.5v9",
    log: "M4 3.5h8v9H4zM6 6.5h4M6 9h4M6 11.5h2",
    clock: "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 0 0 0-11M8 5v3.2l2 1.3",
    chevron: "M4 6l4 4 4-4",
};

export function Icon({ name }: { name: IconName }) {
    return (
        <svg
            className="icon"
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d={GLYPHS[name]} />
        </svg>
    );
}

export interface IconButtonProps {
    icon: IconName;
    /** The tooltip and the accessible name. */
    label: string;
    onClick: () => void;
    /** True when the button shows an "on" state, for example a shown panel. */
    active?: boolean | undefined;
    className?: string | undefined;
    disabled?: boolean | undefined;
    /** Tooltip when it should differ from the accessible name, such as a refusal. */
    title?: string | undefined;
}

export function IconButton({
    icon, label, onClick, active, className, disabled, title,
}: IconButtonProps) {
    const classes = ["icon-button", active === true ? "icon-on" : "", className ?? ""];
    return (
        <button
            type="button"
            className={classes.join(" ").trim()}
            onClick={onClick}
            title={title ?? label}
            aria-label={label}
            aria-pressed={active}
            disabled={disabled}
        >
            <Icon name={icon} />
        </button>
    );
}

export interface PaneHeadProps {
    /** The pane, or a view that takes a pane's place (`settings` in the side panel). */
    name: PaneName | "settings";
    /** The icon buttons at the right; none when the `?pane=` route renders the pane alone. */
    controls: IconButtonProps[] | undefined;
    /** An icon button at the left of the title, for example the side-panel toggle. */
    leading?: IconButtonProps | undefined;
}

export function PaneHead({ name, controls, leading }: PaneHeadProps) {
    return (
        <header className="pane-head">
            <span className="pane-title">
                {leading !== undefined && <IconButton {...leading} />}
                <h2>{name}</h2>
            </span>
            {controls !== undefined && controls.length > 0 && (
                <span className="pane-controls">
                    {controls.map((control) => (
                        <IconButton key={control.label} {...control} />
                    ))}
                </span>
            )}
        </header>
    );
}

export interface PaneStripProps {
    name: PaneName;
    popped: boolean;
    /** Restores a collapsed pane, or docks a popped-out one back. */
    onRestore: () => void;
}

/** The 24 px strip that stands in for a collapsed or popped-out pane. */
export function PaneStrip({ name, popped, onRestore }: PaneStripProps) {
    const verb = popped ? "Dock" : "Restore";
    return (
        <button
            className={popped ? "strip strip-popped" : "strip"}
            onClick={onRestore}
            aria-label={`${verb} ${name}`}
            title={popped ? `${name} is in its own window; click to dock it back` : `Show ${name}`}
            data-pane={name}
        >
            {popped ? `${name} · popped out` : name}
        </button>
    );
}

/**
 * A view of the left panel, one icon each in the activity bar: the sessions, the tickets,
 * the projects, and settings at the bottom.
 */
export interface PanelView {
    id: "sessions" | "tickets" | "projects" | "settings";
    icon: IconName;
    label: string;
    /** Drawn at the bottom of the bar, apart from the views above. */
    bottom?: boolean;
}

export const PANEL_VIEWS: readonly PanelView[] = [
    { id: "sessions", icon: "sessions", label: "Sessions" },
    { id: "tickets", icon: "ticket", label: "Linear tickets" },
    { id: "projects", icon: "projects", label: "Projects" },
    { id: "settings", icon: "gear", label: "Settings", bottom: true },
];

export interface ActivityBarProps {
    /** The view the side panel shows on screen, or undefined while it is collapsed. */
    shown: PanelView["id"] | undefined;
    /** True when the left panel lives in its own window; its icon then docks it back. */
    popped: boolean;
    onPick: (view: PanelView["id"]) => void;
    /** The needs-you count of the sessions view: a badge on its icon when not zero. */
    needs: Record<"sessions", number>;
}

/**
 * The rail, always at the far left (s020, round 2: VS Code's activity bar). A click on an icon
 * opens its view in the side panel; a click on the lit icon collapses the panel.
 */
export function ActivityBar(props: ActivityBarProps) {
    const { shown, popped, onPick, needs } = props;
    return (
        <nav className="activity-bar" aria-label="Views">
            {PANEL_VIEWS.map((view) => {
                const on = shown === view.id;
                const label = popped
                    ? `Dock ${view.label.toLowerCase()} back`
                    : `${on ? "Hide" : "Show"} ${view.label.toLowerCase()}`;
                const classes = [
                    popped ? "bar-popped" : "", view.bottom === true ? "bar-bottom" : "",
                ];
                const button = (
                    <IconButton
                        key={view.id}
                        icon={view.icon}
                        label={label}
                        active={on}
                        className={classes.join(" ").trim() || undefined}
                        onClick={() => onPick(view.id)}
                    />
                );
                if (view.bottom === true) {
                    return button;
                }
                const count = view.id === "sessions" ? needs.sessions : 0;
                return (
                    <span key={view.id} className="bar-item">
                        {button}
                        {count > 0 && (
                            <span
                                className="bar-badge"
                                data-section={view.id}
                                title={count === 1 ? "1 needs you" : `${count} need you`}
                            >
                                {count}
                            </span>
                        )}
                    </span>
                );
            })}
        </nav>
    );
}

/**
 * `$1.23`: what a session (or the operator agent) has spent, beside the usage line of a card
 * and the context bar; the tokens in the tooltip. Nothing from a daemon before s013.
 */
export function CostFigure({ cost }: { cost: CostTotals | undefined }) {
    if (cost === undefined) {
        return null;
    }
    const tokens = `${formatTokens(cost.tokens_in)} in · ${formatTokens(cost.tokens_out)} out`;
    return (
        <span className="muted usage-cost" title={tokens}>
            {formatUsd(cost.usd)}
        </span>
    );
}

/**
 * The session's fullest agent's context use (dogfood row 45, r4.2): `engine 52 %` from 40 %,
 * amber from 50 %, red from 75 %, the same bands and tooltip as the agent chip
 * (`agent-view.ts`). Nothing under 40 % or without a known window.
 */
export function ContextFigure({ view }: { view: SessionView }) {
    const fullest = fullestContext(view);
    const tone = contextTone(fullest?.context);
    if (fullest === null || tone === null) {
        return null;
    }
    const toneClass = tone === "plain" ? "" : ` pill-${tone}`;
    return (
        <span
            className={`pill context-figure${toneClass}`}
            data-tone={tone}
            data-agent={fullest.name}
            title={`${agentLabel(fullest.name)}: ${contextTitle(fullest.context)}`}
        >
            {agentLabel(fullest.name)} {contextLabel(fullest.context)}
        </span>
    );
}

/**
 * What the worktrees hold that the remote branch lacks (the daemon's sync facts, dogfooding
 * 2026-11-09): `push failed` in red when a push was refused, `↑n unpushed` in amber for
 * commits the remote lacks (a branch without a remote yet counts too), `n uncommitted` in
 * amber for changed tracked files. Nothing when every worktree is on the remote.
 */
export function SyncBadge({ view }: { view: SessionView }) {
    const repos = Object.entries(view.summary.session.repos ?? {});
    const synced = repos.filter(([, repo]) => repo.sync !== undefined);
    if (synced.length === 0) {
        return null;
    }
    const failed = synced.filter(([, repo]) => repo.sync?.error != null);
    const ahead = synced.reduce((sum, [, repo]) => sum + (repo.sync?.ahead ?? 0), 0);
    const dirty = synced.reduce((sum, [, repo]) => sum + (repo.sync?.dirty ?? 0), 0);
    const names = (list: [string, unknown][]) => list.map(([name]) => name).join(", ");
    if (failed.length > 0) {
        const reasons = failed.map(([name, repo]) => `${name}: ${repo.sync?.error}`).join("\n");
        return (
            <span className="pill pill-fail sync-badge" title={reasons}>
                push failed
            </span>
        );
    }
    if (ahead > 0) {
        const title = `${ahead} commit(s) not on the remote (${names(synced)})`;
        return (
            <span className="pill pill-warn sync-badge" title={title}>
                ↑{ahead} unpushed
            </span>
        );
    }
    if (dirty > 0) {
        const title = `${dirty} changed file(s) not committed (${names(synced)})`;
        return (
            <span className="pill pill-warn sync-badge" title={title}>
                {dirty} uncommitted
            </span>
        );
    }
    return null;
}

/** `⑂ 4`: the session's PR count; green once every PR's checks are green. */
export function PrBadge({ prs }: { prs: PrFacts[] }) {
    if (prs.length === 0) {
        return null;
    }
    const green = prs.every((pr) => pr.checks === "green");
    const title = green ? "All checks green" : "Checks pending or red";
    return (
        <span className={green ? "pr-badge pr-badge-green" : "pr-badge"} title={title}>
            ⑂ {prs.length}
        </span>
    );
}

const TONE_CLASS: Record<Tone, string> = {
    ok: "pill-ok", warn: "pill-warn", fail: "pill-fail", done: "pill-accent", plain: "",
};

/**
 * The PR chip after the session's title: `#412` for one pull request, the count for several,
 * coloured by their state. A click opens a popover of every pull request of the session; a
 * row opens the PR view on its change, its `↗` opens GitHub. Nothing without a pull request.
 */
function PrChip({ view }: { view: SessionView }) {
    const menu = useMenu<HTMLSpanElement>();
    const chip = prChip(view);
    if (chip === null) {
        return null;
    }
    const open = (change: string) => {
        menu.close();
        openChange({ dir: view.summary.dir, change });
    };
    return (
        <span className="pr-chip-menu" ref={menu.ref}>
            <button
                type="button"
                className={`pill pr-chip ${TONE_CLASS[chip.tone]}`.trim()}
                title={chip.title}
                aria-expanded={menu.open}
                onClick={menu.toggle}
            >
                <Icon name="pull-request" />
                {chip.label}
            </button>
            {menu.open && (
                <div className="menu pr-chip-popover" role="menu" aria-label="Pull requests">
                    {chip.rows.map(({ change, pr }) => (
                        <div key={`${pr.repo}#${pr.number}`} className="pr-chip-row">
                            <button
                                type="button"
                                className="pr-chip-open"
                                title="Open the PR view on this change"
                                onClick={() => open(change.id)}
                            >
                                <span className="pr-chip-title">{pr.title ?? change.title}</span>
                                <span className="muted pr-chip-meta">
                                    {pr.repo}#{pr.number}
                                    {diffText(pr) !== "" && ` · ${diffText(pr)}`}
                                    {ciMark(pr) !== "" && (
                                        <span className="pr-chip-ci" data-checks={pr.checks}>
                                            {" "}{ciMark(pr)}
                                        </span>
                                    )}
                                </span>
                                <span className={`pill ${TONE_CLASS[prTone(pr)]}`.trim()}>
                                    {pr.state}
                                </span>
                            </button>
                            {pr.url !== null && (
                                <a
                                    className="pr-chip-link"
                                    href={pr.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    title="Open on GitHub"
                                    aria-label={`Open ${pr.repo}#${pr.number} on GitHub`}
                                >
                                    ↗
                                </a>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </span>
    );
}

/**
 * The bar above the panes, always visible: the active session's title, its PR chip, stage,
 * stack and `needs you` line, from `SessionView` alone, then the session's toolbar at the
 * right end. One line, the title truncated.
 */
export interface ContextBarProps {
    view: SessionView | undefined;
    /** The last usage sample: the session's line and the machine line. */
    usage: UsageSample | null;
    /** The session's actions (`SessionToolbar`), after the needs-you pill. */
    toolbar?: ReactNode;
}

/** The machine line: `machine 9.8 / 32 GB · 3 stacks up`, red when free memory is low. */
function MachineLine({ usage }: { usage: UsageSample | null }) {
    if (usage === null) {
        return null;
    }
    const low = memoryLow(usage.machine);
    return (
        <span
            className={low ? "needs-human machine-line" : "muted machine-line"}
            title={low ? "Free memory is under 10 %" : "Memory used of the total"}
        >
            {machineLine(usage.machine)}
        </span>
    );
}

export function ContextBar(props: ContextBarProps) {
    const { view, usage, toolbar } = props;
    if (view === undefined) {
        return (
            <div className="context-bar muted">
                No session selected. <MachineLine usage={usage} />
                {toolbar}
            </div>
        );
    }
    const needs = needsHuman(view);
    const stack = stackUsageOf(view, usage);
    return (
        <div className="context-bar" aria-label="Session">
            <span className="context-title" title={view.summary.session.title}>
                {view.summary.session.title}
            </span>
            <PrChip view={view} />
            <span className="badge">{stageOf(view)}</span>
            <span className="pill context-stack">
                <span className={`dot dot-${view.stack.state}`} />
                stack {view.stack.state}
            </span>
            {stack !== null && <span className="muted usage-line">{stackLine(stack)}</span>}
            <CostFigure cost={view.cost} />
            <ContextFigure view={view} />
            <MachineLine usage={usage} />
            <SyncBadge view={view} />
            {needs !== null && (
                <span className="needs-human pill pill-warn context-needs" title={needs}>
                    {needs}
                </span>
            )}
            {toolbar}
        </div>
    );
}

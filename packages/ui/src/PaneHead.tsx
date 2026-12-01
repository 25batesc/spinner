// The chrome around the panes: the icon set (inline SVG, no dependency), the icon button, a
// pane header, the strip of a collapsed or popped-out pane, the activity bar at the far left
// and the context bar that names the active session. Chrome shows icons with tooltips, never
// link text.
import type { ReactNode } from "react";

import type { SessionView } from "@spinner/protocol";

import type { PaneName } from "./layout.ts";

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
    | "chevron"
    | "search"
    | "filter";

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
    // A magnifier (search the sessions) and a funnel (their sort and filter).
    search: "M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9M10.3 10.3l3.2 3.2",
    filter: "M2.5 3.5h11L9.5 8.5v4l-3 1.5v-5.5z",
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
        <header className="pane-head ui-pane-head">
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

/** One view of a collapsed pane: its icon in the rail opens the pane on that view. */
export interface RailView {
    id: string;
    label: string;
    icon: IconName;
}

export interface PaneRailProps {
    name: PaneName;
    /** The views the pane has; one icon each. */
    views: RailView[];
    popped: boolean;
    /** Restores a collapsed pane on a view, or docks a popped-out one back. */
    onRestore: (view: string) => void;
}

/**
 * The rail that stands in for a collapsed or popped-out pane: one icon per view, like the
 * rail at the far left. It replaces a 24 px strip with the pane's name turned sideways (the
 * operator's word of 2026-12-01: "I don't like how the previews bar on the right goes
 * sideways text"; he named Unity's Inspector, whose tabs read straight).
 */
export function PaneRail({ name, views, popped, onRestore }: PaneRailProps) {
    return (
        <nav className="activity-bar activity-bar-right" aria-label={`${name}, collapsed`}>
            {views.map((view) => (
                <IconButton
                    key={view.id}
                    icon={view.icon}
                    label={popped
                        ? `${view.label} is in its own window; dock it back`
                        : `Show ${view.label}`}
                    className={popped ? "bar-popped" : undefined}
                    onClick={() => onRestore(view.id)}
                />
            ))}
        </nav>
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
                                className="bar-badge ui-dot ui-dot-warn"
                                data-section={view.id}
                                title={count === 1 ? "1 needs you" : `${count} need you`}
                            />
                        )}
                    </span>
                );
            })}
        </nav>
    );
}

/**
 * The bar above the panes: the session title, then the stack control and the menu. The
 * same facts stay on the card, in the agent head and in the PR view, so the bar does not
 * repeat them.
 */
export interface ContextBarProps {
    view: SessionView | undefined;
    /** The session's actions (`SessionToolbar`), at the right. */
    toolbar?: ReactNode;
}

export function ContextBar(props: ContextBarProps) {
    const { view, toolbar } = props;
    if (view === undefined) {
        return (
            <div className="context-bar muted">
                No session selected.
                {toolbar}
            </div>
        );
    }
    return (
        <div className="context-bar" aria-label="Session">
            <span className="context-title" title={view.summary.session.title}>
                {view.summary.session.title}
            </span>
            {toolbar}
        </div>
    );
}

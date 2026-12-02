// The main view (the operator's ruling of 2026-12-01): everything that is not about one
// session, as one fixed page. A title row of tabs, then the page of the tab. Nothing here
// docks. The view stays mounted while a session shows, and so does every page of it, so the
// way back finds the tab, the scroll position, the search text and the filter as he left
// them. The component only places what `App` hands it.
import type { ReactNode } from "react";

import { IconButton } from "./PaneHead.tsx";
import type { MainPage } from "./route.ts";
import "./main-view.css";

/** A tab a plugin adds, with its page. */
export interface PluginTab {
    id: string;
    label: string;
    count: number | undefined;
    page: ReactNode;
}

export interface MainViewProps {
    /** True while a session shows: the view keeps its state and draws nothing. */
    hidden: boolean;
    page: MainPage;
    onPage: (page: MainPage) => void;
    onNew: () => void;
    sessionsCount: number;
    /** Sessions that need the operator: marked on the Sessions tab while another tab shows. */
    needs: number;
    projectsCount: number;
    pluginTabs: readonly PluginTab[];
    sessions: ReactNode;
    /** The composer, where the rows would be: `+ New session`, and a home without a session. */
    composer: ReactNode | undefined;
    /** The read-only page of an archived session, where the rows would be. */
    archive: ReactNode | undefined;
    projects: ReactNode;
    settings: ReactNode;
}

type Shown = "sessions" | "composer" | "archive" | "projects" | "settings" | `plugin:${string}`;

function shownOf(props: MainViewProps): Shown {
    const { page } = props;
    if (props.composer !== undefined) {
        return "composer";
    }
    if (page.tab === "plugin") {
        return `plugin:${page.id}`;
    }
    if (page.tab === "archive" && props.archive !== undefined) {
        return "archive";
    }
    return page.tab === "projects" || page.tab === "settings" ? page.tab : "sessions";
}

function Tab(props: {
    label: string;
    count: number | undefined;
    selected: boolean;
    onClick: () => void;
    children?: ReactNode;
}) {
    return (
        <button
            type="button"
            className="ui-tab"
            role="tab"
            aria-selected={props.selected}
            onClick={props.onClick}
        >
            {props.label}
            {props.count !== undefined && <span className="mv-count">{props.count}</span>}
            {props.children}
        </button>
    );
}

export function MainView(props: MainViewProps) {
    const { onPage } = props;
    const shown = shownOf(props);
    const onSessions = shown === "sessions" || shown === "composer" || shown === "archive";
    return (
        <div className="main-view" hidden={props.hidden}>
            <header className="mv-bar" aria-label="Main view">
                <span className="mv-name">Spinner</span>
                <nav className="ui-tabs" role="tablist">
                    <Tab
                        label="Sessions"
                        count={props.sessionsCount}
                        selected={onSessions}
                        onClick={() => onPage({ tab: "sessions" })}
                    >
                        {!onSessions && props.needs > 0 && (
                            <span
                                className="mv-needs"
                                title={`${props.needs} need${props.needs === 1 ? "s" : ""} you`}
                            >
                                <span className="ui-dot ui-dot-warn" />
                                {props.needs}
                            </span>
                        )}
                    </Tab>
                    <Tab
                        label="Projects"
                        count={props.projectsCount}
                        selected={shown === "projects"}
                        onClick={() => onPage({ tab: "projects", project: undefined })}
                    />
                    {props.pluginTabs.map((tab) => (
                        <Tab
                            key={tab.id}
                            label={tab.label}
                            count={tab.count}
                            selected={shown === `plugin:${tab.id}`}
                            onClick={() => onPage({ tab: "plugin", id: tab.id })}
                        />
                    ))}
                </nav>
                <span className="mv-end">
                    <button
                        type="button"
                        className="ui-btn ui-btn-primary"
                        aria-pressed={shown === "composer"}
                        onClick={props.onNew}
                    >
                        + New session
                    </button>
                    <IconButton
                        icon="gear"
                        label="Settings"
                        active={shown === "settings"}
                        onClick={() => onPage({ tab: "settings", section: undefined })}
                    />
                </span>
            </header>
            <main className="mv-body">
                <div className="mv-page" hidden={shown !== "sessions"}>{props.sessions}</div>
                {shown === "composer" && <div className="mv-page">{props.composer}</div>}
                {shown === "archive" && <div className="mv-page">{props.archive}</div>}
                <div className="mv-page" hidden={shown !== "projects"}>{props.projects}</div>
                {props.pluginTabs.map((tab) => (
                    <div key={tab.id} className="mv-page" hidden={shown !== `plugin:${tab.id}`}>
                        {tab.page}
                    </div>
                ))}
                <div className="mv-page" hidden={shown !== "settings"}>{props.settings}</div>
            </main>
        </div>
    );
}

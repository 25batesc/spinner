// The pages of the work area: what it shows when it is not a session. Home is the start
// box of a new session; the others are Projects, Settings, the page of each plugin that is
// on, and the read-only page of an archived session. A page shows beside the sessions
// drawer, under a title bar that says its name. The pages stay mounted while a session
// shows, so the way back finds a page's scroll position, search and filter as he left
// them; Home is drawn anew each time, so its box takes the focus. The component only
// places what `App` hands it (`window.css` has the grid).
import type { ReactNode } from "react";

import { HomeBlade, Wordmark } from "./HomeFactory.tsx";
import { IconButton } from "./PaneHead.tsx";

import type { Page } from "./route.ts";
import "./window.css";

/** A page a plugin adds, with what the drawer's foot says of it. */
export interface PluginPage {
    id: string;
    label: string;
    count: number | undefined;
    page: ReactNode;
}

export interface PagesProps {
    /** The page that shows. Undefined while a session shows: the pages draw nothing. */
    page: Page | undefined;
    home: ReactNode;
    /** The read-only page of the archived session the address names. */
    archive: ReactNode | undefined;
    projects: ReactNode;
    /** The import of a project file. It stays mounted, so the file stays while he looks away. */
    importing: ReactNode;
    settings: ReactNode;
    /** The Skills page. It stays mounted, so a search and an open skill stay. */
    skills: ReactNode;
    plugins: readonly PluginPage[];
    /**
     * Leaves the page for the session he came from, as Escape does. Undefined when there is
     * nowhere to go back to, and on Home, which is where a page without a session ends.
     */
    onClose: (() => void) | undefined;
}

function pageName(page: Page, plugins: readonly PluginPage[]): string {
    switch (page.tab) {
        case "home":
            return "Spinner";
        case "projects":
        case "import":
            return "Projects";
        case "settings":
            return "Settings";
        case "skills":
            return "Skills";
        case "archive":
            return "Archived session";
        case "plugin":
            return plugins.find((plugin) => plugin.id === page.id)?.label ?? "";
    }
}

export function Pages(props: PagesProps) {
    const { page } = props;
    const tab = page?.tab;
    return (
        <div className="window-pages" hidden={page === undefined}>
            <header className="context-bar page-bar" aria-label="Page">
                <span className="context-title">
                    {tab === "home" && <Wordmark />}
                    {page !== undefined && tab !== "home" && pageName(page, props.plugins)}
                </span>
                {props.onClose !== undefined && tab !== "home" && (
                    <IconButton
                        icon="close"
                        label="Close (Esc)"
                        className="page-close"
                        onClick={props.onClose}
                    />
                )}
            </header>
            <main className="page-body" data-home={tab === "home" ? "" : undefined}>
                {tab === "home" && <HomeBlade />}
                {tab === "home" && <div className="page">{props.home}</div>}
                {tab === "archive" && <div className="page">{props.archive}</div>}
                <div className="page" hidden={tab !== "projects"}>{props.projects}</div>
                <div className="page" hidden={tab !== "import"}>{props.importing}</div>
                <div className="page" hidden={tab !== "skills"}>{props.skills}</div>
                {props.plugins.map((plugin) => (
                    <div
                        key={plugin.id}
                        className="page"
                        hidden={!(page?.tab === "plugin" && page.id === plugin.id)}
                    >
                        {plugin.page}
                    </div>
                ))}
                <div className="page" hidden={tab !== "settings"}>{props.settings}</div>
            </main>
        </div>
    );
}

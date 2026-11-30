import { Fragment, useEffect, useRef, useState } from "react";

import { AgentsPane } from "./AgentsPane.tsx";
import { fetchProjects, fetchThemes, postAction, putSettings } from "./events-client.ts";
import { failureAppeared, type JobWatch } from "./JobNotice.tsx";
import { ComposerPane } from "./Composer.tsx";
import { isOpen, isStrip, PANES, type PaneName } from "./layout.ts";
import {
    ActivityBar,
    ContextBar,
    PaneStrip,
    type PanelView,
} from "./PaneHead.tsx";
import {
    popOutPane,
    resumePoppedOut,
    type PoppedOut,
    type PopOutRequest,
} from "./Preview.tsx";
import {
    focusedDir, loadFocus, nextAfter, saveFocus, type Focus,
} from "./focus.ts";
import { PreviewPane } from "./PreviewPane.tsx";
import { useLoaded } from "./remote.ts";
import { prRows, ticketUnits } from "./changes.ts";
import { useOpenChange } from "./ChangesRail.tsx";
import { ProjectPage } from "./ProjectPage.tsx";
import { NEW_PROJECT, projectRows, stackRows } from "./projects.ts";
import { ProjectsPane } from "./ProjectsPane.tsx";
import { PrsPane } from "./PrsPane.tsx";
import { TicketsPane } from "./TicketsPane.tsx";
import { SessionsPane } from "./SessionsPane.tsx";
import {
    ComposeForm, EMPTY_DRAFT, type ComposeDraft,
} from "./SessionForms.tsx";
import { SessionToolbar } from "./SessionToolbar.tsx";
import { DEFAULT_VIEW } from "./session-views.ts";
import { SettingsPane } from "./SettingsPane.tsx";
import { Sidebar } from "./Sidebar.tsx";
import {
    DEFAULT_SIDEBAR, loadSeen, loadSidebar, markSeen, needsCount, pickView, saveSeen,
    saveSidebar, widthLevel, type Seen,
    type SidebarState,
} from "./sidebar.ts";
import { applyPalette, clearPalette, paletteFor } from "./theme.ts";
import {
    needsHuman, revisionsOf, runningJob, sortedSessions, type UiState,
} from "./state.ts";
import type { ChatState } from "./transcript-sync.ts";
import { useLayout } from "./useResizable.ts";
import { useSpinner } from "./useSpinner.ts";

/** The chats of one session, by agent name. */
function chatsFor(dir: string | undefined, all: Record<string, ChatState>) {
    const result: Record<string, ChatState> = {};
    if (dir === undefined) {
        return result;
    }
    for (const [key, chat] of Object.entries(all)) {
        if (key.startsWith(`${dir}/`)) {
            result[key.slice(dir.length + 1)] = chat;
        }
    }
    return result;
}

export interface PaneRoute {
    pane: PaneName;
    session: string | undefined;
}

/** `?pane=<name>&session=<dir>` renders one pane alone, for a pop-out window. */
export function paneRouteOf(search: string): PaneRoute | undefined {
    const params = new URLSearchParams(search);
    const pane = params.get("pane");
    if (pane === null || !PANES.includes(pane as PaneName)) {
        return undefined;
    }
    return { pane: pane as PaneName, session: params.get("session") ?? undefined };
}

function windowStorage(): Storage | undefined {
    try {
        return window.sessionStorage;
    } catch {
        return undefined;
    }
}

/**
 * What the middle pane shows: the selected session, the composer that `+ New session` opens
 * (s038), or a project's page.
 */
type Middle = "agents" | "new-session" | "project";

function isComposer(middle: Middle): boolean {
    return middle === "new-session";
}

/** View state and the action runner, shared by the main layout and a pane route. */
function useAppState(state: UiState, route: PaneRoute | undefined) {
    // The daemon never sends which session or job the operator looks at. The main window
    // remembers it across a reload (`focus.ts`); a pane route takes it from its URL.
    const inRoute = route !== undefined;
    const [focus, setFocus] = useState<Focus>(() =>
        route === undefined
            ? loadFocus(windowStorage())
            : { session: route.session },
    );
    useEffect(() => {
        if (!inRoute) {
            saveFocus(windowStorage(), focus);
        }
    }, [focus, inRoute]);
    const [middle, setMiddle] = useState<Middle>("agents");
    // A pick in a list and a rail switch leave the composer; the draft stays for the way back.
    const leaveComposer = () =>
        setMiddle((old) => (isComposer(old) || old === "project" ? "agents" : old));
    // The agents pane's view and picked agent live here, so a created session can open on
    // its lead: the `agents` view with `lead` picked. The view is held per session: a
    // session nobody picked a view for opens on the default view.
    const [viewPicks, setViewPicks] = useState<Record<string, string>>({});
    const [agentPicked, setAgentPicked] = useState<string | undefined>(undefined);
    const pick = (dir: string) => {
        setFocus({ session: dir });
        leaveComposer();
    };
    // The needs-you lines the operator has looked at: the badges count the rest (`sidebar.ts`).
    const [seen, setSeen] = useState<Seen>(() => (inRoute ? {} : loadSeen(windowStorage())));
    useEffect(() => {
        if (!inRoute) {
            saveSeen(windowStorage(), seen);
        }
    }, [seen, inRoute]);
    const [watched, setWatched] = useState<string | undefined>(undefined);
    const [actionError, setActionError] = useState<string | null>(null);
    // The composer's text: it lives here, so a look at a session and back keeps it; the
    // created session clears it.
    const [draft, setDraft] = useState<ComposeDraft>(EMPTY_DRAFT);

    const sessions = sortedSessions(state);
    // The composer stands in for a selection: the context bar, the cards and the previews
    // show none while it is open.
    const selected = isComposer(middle) ? undefined : focusedDir(focus, sessions);
    const view = selected === undefined ? undefined : state.sessions[selected];
    // The selected session's needs-you line counts as seen while the operator looks at it.
    useEffect(() => {
        if (selected !== undefined) {
            setSeen((old) => markSeen(old, selected, view));
        }
    }, [selected, view === undefined ? null : needsHuman(view)]);
    const busy = selected !== undefined && runningJob(state, selected) !== undefined;
    const job = watched === undefined ? undefined : state.jobs[watched];

    // True while the composer's `Start` job runs: its button waits.
    const creates = job?.action === "new" || job?.action === "adopt";
    const starting = creates && job.state === "running";
    // A finished `new` or `adopt` names its session; show it. A session opens on its lead,
    // the agent in charge. The composer's draft clears.
    useEffect(() => {
        const dir = job?.session ?? null;
        if (!creates || job?.state !== "ok" || dir === null) {
            return;
        }
        setFocus({ session: dir });
        setMiddle("agents");
        setDraft(EMPTY_DRAFT);
        setViewPicks((old) => ({ ...old, [dir]: "agents" }));
        setAgentPicked("lead");
    }, [job?.state, job?.action, job?.session]);
    const agentsShown = selected === undefined
        ? DEFAULT_VIEW
        : viewPicks[selected] ?? DEFAULT_VIEW;
    const setAgentsShown = (next: string) => {
        if (selected !== undefined) {
            setViewPicks((old) => ({ ...old, [selected]: next }));
        }
    };

    const run = (path: string, body?: unknown): Promise<void> => {
        setActionError(null);
        return postAction(path, body).then(
            (accepted) => setWatched(accepted.id),
            (failure: unknown) => setActionError(String(failure)),
        );
    };
    const dismiss = () => {
        setWatched(undefined);
        setActionError(null);
    };
    // The confirmed `archive` (s038) runs the `close` job. When the archived row is the one
    // shown, the selection moves to the next row of the list at once, so the operator never
    // looks at a session that is going away.
    const archive = (dir: string) => {
        if (dir === selected) {
            const next = nextAfter(sessions.map(([row]) => row), dir);
            if (next !== undefined) {
                pick(next);
            }
        }
        void run(`/sessions/${dir}/close`);
    };
    return {
        sessions, selected, view, busy, run, job, actionError, dismiss,
        focus, pick, leaveComposer, setActionError, draft, setDraft, seen, middle, setMiddle,
        agentsShown, setAgentsShown, agentPicked, setAgentPicked, starting, archive,
    };
}

export function App() {
    const route = paneRouteOf(window.location.search);
    const [state, dispatch] = useSpinner();
    const app = useAppState(state, route);
    const { sessions, selected, view, busy, run, seen } = app;
    const layout = useLayout();
    // The side panel's view, or none, remembered per window (`sidebar.ts`).
    const inRoute = route !== undefined;
    const [sidebar, setSidebar] = useState<SidebarState>(() =>
        inRoute ? DEFAULT_SIDEBAR : loadSidebar(windowStorage()),
    );
    useEffect(() => {
        if (!inRoute) {
            saveSidebar(windowStorage(), sidebar);
        }
    }, [sidebar, inRoute]);
    const { middle, setMiddle, agentsShown, setAgentsShown, agentPicked, setAgentPicked } = app;
    // The project whose page shows (`middle === "project"`), `NEW_PROJECT` for a new one.
    const [projectName, setProjectName] = useState<string | undefined>(undefined);
    // Moves on a save of a new project and on a delete: the list reads again.
    const [projectEdits, setProjectEdits] = useState(0);
    // The themes list follows the settings: a change may name a file written since the load.
    const settingsKey = JSON.stringify(state.settings);
    const themes = useLoaded(`themes#${settingsKey}`, fetchThemes).value ?? null;
    // The page's palette follows `settings.theme` in every window; `system` is the stylesheet.
    const themeName = state.settings?.theme;
    useEffect(() => {
        const palette =
            themeName === undefined ? null : paletteFor(themeName, themes?.themes ?? []);
        if (palette === null) {
            clearPalette();
        } else {
            applyPalette(palette, document.documentElement, themeName);
        }
    }, [themeName, themes]);
    // A failed job or a failed action shows as a notice in the right pane, so the pane comes
    // back from its strip; the previous read lives in a ref, so a render compares against it.
    const watchNow: JobWatch = {
        jobId: app.job?.id ?? null,
        jobState: app.job?.state ?? null,
        error: app.actionError,
    };
    const watchBefore = useRef<JobWatch>(watchNow);
    useEffect(() => {
        const failed = failureAppeared(watchBefore.current, watchNow);
        if (failed && layout.fitted.panes.previews.collapsed) {
            layout.restore("previews");
        }
        watchBefore.current = watchNow;
    }, [watchNow.jobId, watchNow.jobState, watchNow.error]);
    const notice = { job: app.job, error: app.actionError, onDismiss: app.dismiss };
    const popped = useRef<Partial<Record<PaneName, PoppedOut>>>({});

    const docked = (pane: PaneName) => () => {
        delete popped.current[pane];
        layout.setPopped(pane, false);
    };
    // The previews header pops its pane out: the desktop app moves the current tab's view
    // into a window, a browser opens the `?pane=previews` route. The strip docks it back.
    const popOut = (pane: PaneName, preview?: PopOutRequest["preview"]) => {
        const handle = popOutPane({ pane, session: selected, preview }, docked(pane));
        if (typeof handle === "string") {
            app.setActionError(handle);
            return;
        }
        popped.current[pane] = handle;
        layout.setPopped(pane, true);
    };
    // A popped-out window outlives a reload of this page (the desktop app also opens one from
    // its tray), so the strips come back and dock the pane on a click.
    useEffect(() => {
        if (route !== undefined) {
            return;
        }
        resumePoppedOut((pane, attach) => {
            popped.current[pane] = attach(docked(pane));
            layout.setPopped(pane, true);
        });
        // Once, on mount: the handles live in a ref and `setPopped` is stable.
    }, []);
    // A click on a Spinner notification (#12): the desktop main process shows the window and
    // sends the session's dir; the main window opens that session's agents pane. A pane route
    // and a desktop build without the channel do not subscribe.
    useEffect(() => {
        if (route !== undefined) {
            return;
        }
        return window.spinnerDesktop?.sessions?.subscribeFocus((dir) => {
            app.pick(dir);
            setMiddle("agents");
        });
        // Once, on mount: `pick` and `setMiddle` only call state setters.
    }, []);
    // Escape leaves the expanded previews.
    const expanded = layout.layout.expanded;
    useEffect(() => {
        if (!expanded) {
            return;
        }
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                layout.setExpanded(false);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [expanded, layout.setExpanded]);

    // A strip the window's width made (the stored pane is open) has nothing to restore: the
    // click folds the side panel instead, which is the room the previews need.
    const restore = (pane: PaneName) => {
        const handle = popped.current[pane];
        if (handle !== undefined) {
            handle.dock();
        } else if (isStrip(layout.fitted.panes[pane]) && isOpen(layout.layout.panes[pane])) {
            layout.fold("sessions");
        } else {
            layout.restore(pane);
        }
    };
    const sessionsState = layout.layout.panes.sessions;
    // The panel is on screen when the fitted layout gives it an open column: not collapsed,
    // not folded by a drag or by the window's width, not popped out, not under expanded.
    const columnShown =
        !expanded && layout.visible.includes("sessions") && isOpen(layout.fitted.panes.sessions);
    // The view and the column's fold agree: a drag past the snap folds the column, so the
    // view goes to none; a view of none folds the column (a record from another window).
    const folded = sessionsState.hidden;
    useEffect(() => {
        if (inRoute) {
            return;
        }
        if (folded && sidebar.view !== null) {
            setSidebar({ view: null });
        } else if (!folded && sidebar.view === null) {
            layout.fold("sessions");
        }
    }, [folded, sidebar.view, inRoute]);
    const openColumn = () => {
        if (sessionsState.popped) {
            restore("sessions");
        } else if (sessionsState.hidden) {
            layout.restore("sessions");
        } else if (layout.fitted.panes.sessions.hidden) {
            // The width folded the column: collapse the previews so it has room.
            layout.fold("previews");
        }
    };
    // A rail icon opens its view in the panel; the lit icon collapses the panel.
    const pickRail = (id: PanelView["id"]) => {
        if (expanded) {
            return;
        }
        const next = pickView(sidebar, id, columnShown);
        setSidebar(next);
        // A list of sessions, pull requests, tickets or projects leaves the composer.
        if (next.view !== null && next.view !== "settings") {
            app.leaveComposer();
        }
        if (next.view === null) {
            layout.fold("sessions");
        } else {
            openColumn();
        }
    };
    // The PR chip opens the PR view: a collapsed previews pane comes back for it.
    useOpenChange(() => {
        if (layout.fitted.panes.previews.collapsed) {
            layout.restore("previews");
        }
    });
    // The composer is the empty state too: a home with no sessions opens on it.
    const composing = middle === "new-session" || (middle === "agents" && selected === undefined);
    const sessionsPane = (
        <SessionsPane
            sessions={sessions}
            usage={state.usage}
            selected={selected}
            onSelect={app.pick}
            onArchive={app.archive}
            run={run}
            onNew={() => setMiddle("new-session")}
            composing={composing}
        />
    );
    const composerForm = (
        <ComposeForm run={run} draft={app.draft} onDraft={app.setDraft} starting={app.starting} />
    );
    const composerPane = (
        <ComposerPane label="Composer" form={composerForm} />
    );
    const agentsPane = (
        <AgentsPane
            view={view}
            run={run}
            chats={chatsFor(selected, state.chats)}
            onPage={(agent, page) => {
                if (selected !== undefined) {
                    dispatch({ kind: "transcript", session: selected, agent, page });
                }
            }}
            usage={state.usage}
            revisions={revisionsOf(state, selected)}
            mission={selected === undefined ? undefined : state.missions[selected]}
            controls={inRoute ? undefined : []}
            shown={agentsShown}
            onShown={setAgentsShown}
            picked={agentPicked}
            onPicked={setAgentPicked}
            onError={app.setActionError}
        />
    );
    const previewsPane = (
        <PreviewPane
            view={view}
            busy={busy}
            run={run}
            commentsRevision={revisionsOf(state, selected).comments}
            pipelineRevision={revisionsOf(state, selected).pipeline}
            notice={notice}
            controls={
                inRoute
                    ? undefined
                    : {
                          // Hidden while expanded: the expand icon is the one exit.
                          onToggle: expanded ? undefined : () => layout.fold("previews"),
                          expanded,
                          onExpand: layout.setExpanded,
                          onPopOut: (preview) => popOut("previews", preview),
                      }
            }
        />
    );
    const settingsPane = (
        <SettingsPane
            settings={state.settings}
            themes={themes}
            costs={state.costs}
            onChange={async (next) => {
                await putSettings(next);
            }}
            controls={inRoute ? undefined : []}
        />
    );
    const needs = { sessions: needsCount(sessions, seen) };
    // A collapsed panel keeps its column out of the grid; the last view stands in for none,
    // so the cell is never empty while the fold catches up.
    const sideView = sidebar.view ?? "sessions";
    const prsPane = (
        <PrsPane
            sessions={sessions}
            selected={selected}
            onSelect={app.pick}
        />
    );
    const openPrs = prRows(sessions).open.length;
    const ticketsPane = (
        <TicketsPane
            sessions={sessions}
            selected={selected}
            onSelect={app.pick}
        />
    );
    const openTickets = ticketUnits(sessions).open.length;
    const jobsDone = Object.values(state.jobs).filter((entry) => entry.state !== "running").length;
    // The projects the daemon finds, read again when a job ends, a session comes or goes, or
    // the operator makes or removes one; the stacks come from the state the events keep.
    const projectsKey = `${sessions.length}#${jobsDone}#${projectEdits}`;
    const projectsLoaded = useLoaded(projectsKey, fetchProjects);
    const projects = projectsLoaded.value ?? [];
    const stacks = stackRows(state);
    const openProject = (name: string) => {
        setProjectName(name);
        setMiddle("project");
    };
    const openSession = (dir: string) => {
        app.pick(dir);
        setMiddle("agents");
    };
    const projectsPane = (
        <ProjectsPane
            rows={projectRows(projects, Object.values(state.sessions))}
            stacks={stacks}
            error={projectsLoaded.error}
            selected={middle === "project" ? projectName : undefined}
            onSelect={openProject}
            onSession={openSession}
            onNew={() => openProject(NEW_PROJECT)}
            composing={middle === "project" && projectName === NEW_PROJECT}
            run={run}
        />
    );
    const sideViews = {
        sessions: { facts: { count: sessions.length }, pane: sessionsPane },
        prs: { facts: { count: openPrs }, pane: prsPane },
        tickets: { facts: { count: openTickets }, pane: ticketsPane },
        projects: { facts: { count: projects.length }, pane: projectsPane },
        settings: { facts: undefined, pane: settingsPane },
    };
    const sidePanel = (
        <Sidebar
            view={sideView}
            level={inRoute ? "full" : widthLevel(layout.fitted.panes.sessions.width)}
            facts={sideViews[sideView].facts}
        >
            {sideViews[sideView].pane}
        </Sidebar>
    );
    let middlePane = agentsPane;
    if (composing) {
        middlePane = composerPane;
    } else if (middle === "project" && projectName !== undefined) {
        middlePane = (
            <ProjectPage
                name={projectName}
                revision={projectsKey}
                stacks={stacks}
                run={run}
                onSession={openSession}
                onChanged={(name) => {
                    setProjectEdits((old) => old + 1);
                    if (name === undefined) {
                        setMiddle("agents");
                    }
                    setProjectName(name);
                }}
            />
        );
    }
    const panes = { sessions: sidePanel, agents: middlePane, previews: previewsPane };
    const status = (
        <footer className="status" data-connection={state.connection}>
            daemon: {state.connection}
        </footer>
    );

    if (route !== undefined) {
        return (
            <div className="layout layout-single" data-pane={route.pane}>
                {panes[route.pane]}
                {status}
            </div>
        );
    }

    // The fitted layout draws: a narrow window shows strips the stored layout does not have.
    const slot = (pane: PaneName) =>
        isStrip(layout.fitted.panes[pane]) ? (
            <PaneStrip
                name={pane}
                popped={layout.fitted.panes[pane].popped}
                onRestore={() => restore(pane)}
            />
        ) : (
            panes[pane]
        );
    // One cell per visible pane, a divider between two neighbours.
    const cells = layout.visible.flatMap((pane, index) => {
        const before = layout.visible[index - 1];
        const cell = <Fragment key={pane}>{slot(pane)}</Fragment>;
        if (before === undefined) {
            return [cell];
        }
        const props = layout.handle(before, pane);
        return [<div key={`${before}|${pane}`} className="handle" {...props} />, cell];
    });
    return (
        <div className={expanded ? "shell shell-expanded" : "shell"}>
            <ContextBar
                view={view}
                usage={state.usage}
                toolbar={
                    <SessionToolbar
                        dir={selected}
                        busy={busy}
                        run={run}
                        onArchive={app.archive}
                    />
                }
            />
            <div className="shell-body">
                <ActivityBar
                    shown={columnShown && sidebar.view !== null ? sidebar.view : undefined}
                    popped={sessionsState.popped}
                    onPick={pickRail}
                    needs={needs}
                />
                <div
                    ref={layout.container}
                    className={layout.dragging ? "layout layout-dragging" : "layout"}
                    style={{ gridTemplateColumns: layout.columns }}
                    data-armed={layout.armed ?? undefined}
                >
                    {cells}
                    {status}
                </div>
            </div>
        </div>
    );
}

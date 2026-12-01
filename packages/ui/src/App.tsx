import { Fragment, useEffect, useRef, useState } from "react";

import { AgentsPane } from "./AgentsPane.tsx";
import { fetchProjects, fetchThemes, postAction, putSettings } from "./events-client.ts";
import {
    deleteArchive, fetchArchive, restoreArchive, revealArchive,
} from "./remote.ts";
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
import { ticketUnits } from "./changes.ts";
import { useOpenChange } from "./ChangesRail.tsx";
import { ProjectPage } from "./ProjectPage.tsx";
import { NEW_PROJECT, projectRows, stackRows } from "./projects.ts";
import { ProjectsPane } from "./ProjectsPane.tsx";
import { TicketsPane } from "./TicketsPane.tsx";
import { DeleteArchiveDialog, SessionArchivePage } from "./SessionArchive.tsx";
import { SessionsPane } from "./SessionsPane.tsx";
import { daemonSentence, memoryPastWarn, type ListedSession } from "./session-cards.ts";
import { machineLine } from "./usage.ts";
import {
    ComposeForm, EMPTY_DRAFT, loadLastProject, saveLastProject, SessionStarting,
    type ComposeDraft,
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
import type { ArchiveEntry } from "@spinner/protocol";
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
type Middle = "agents" | "new-session" | "project" | "archive" | "starting";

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
    const leaveComposer = () => setMiddle("agents");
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
    const [draft, setDraft] = useState<ComposeDraft>(() => ({
        ...EMPTY_DRAFT,
        project: inRoute ? "" : loadLastProject(windowStorage()),
    }));
    const [pending, setPending] = useState<{
        title: string; text: string; dir: string | null;
    } | null>(null);
    const [startError, setStartError] = useState<string | null>(null);

    const sessions = sortedSessions(state);
    // The composer stands in for a selection: the context bar, the cards and the previews
    // show none while it is open.
    const browsing = isComposer(middle) || middle === "archive" || middle === "starting";
    const selected = browsing ? undefined : focusedDir(focus, sessions);
    const view = selected === undefined ? undefined : state.sessions[selected];
    // The selected session's needs-you line counts as seen while the operator looks at it.
    useEffect(() => {
        if (selected !== undefined) {
            setSeen((old) => markSeen(old, selected, view));
        }
    }, [selected, view === undefined ? null : needsHuman(view)]);
    const busy = selected !== undefined && runningJob(state, selected) !== undefined;
    const job = watched === undefined ? undefined : state.jobs[watched];

    // The session directory appears before the lead's job finishes. Focus it then. The
    // starting view stays until the job is ok, so his message does not vanish while the
    // lead is still being prompted. A failed create with no session returns to the form.
    useEffect(() => {
        const dir = pending?.dir;
        if (dir === null || dir === undefined || state.sessions[dir] === undefined) {
            return;
        }
        setFocus({ session: dir });
        if (job?.state !== "ok" || job.session !== dir) {
            return;
        }
        setMiddle("agents");
        setDraft((old) => ({ ...EMPTY_DRAFT, project: old.project }));
        setPending(null);
        setViewPicks((old) => ({ ...old, [dir]: "agents" }));
        setAgentPicked("lead");
    }, [pending?.dir, state.sessions, job?.state, job?.session]);
    useEffect(() => {
        if (pending === null || job?.state !== "failed") {
            return;
        }
        const dir = pending.dir;
        if (dir !== null && state.sessions[dir] !== undefined) {
            return;
        }
        setStartError(job.error ?? "The session was not created.");
        setPending(null);
        setMiddle("new-session");
    }, [job?.state, job?.error, pending, state.sessions]);
    useEffect(() => {
        if (pending === null || pending.dir !== null || job?.session == null) {
            return;
        }
        setPending({ ...pending, dir: job.session });
    }, [job?.session, pending]);
    const beginStart = (body: unknown, title: string) => {
        saveLastProject(windowStorage(), draft.project);
        setStartError(null);
        setPending({ title, text: draft.text, dir: null });
        setMiddle("starting");
        postAction("/sessions", body).then(
            (accepted) => {
                setWatched(accepted.id);
                setPending((old) => old === null ? null : { ...old, dir: accepted.session });
            },
            (failure: unknown) => {
                setPending(null);
                setMiddle("new-session");
                setStartError(daemonSentence(failure));
            },
        );
    };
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
        agentsShown, setAgentsShown, agentPicked, setAgentPicked, archive,
        pending, startError, beginStart,
    };
}

export function App() {
    const route = paneRouteOf(window.location.search);
    const [state, dispatch] = useSpinner();
    const app = useAppState(state, route);
    const [archived, setArchived] = useState<ArchiveEntry[]>([]);
    const [archiveDir, setArchiveDir] = useState<string | undefined>(undefined);
    const [deleting, setDeleting] = useState<string | undefined>(undefined);
    const [archiveError, setArchiveError] = useState<string | null>(null);
    const reloadArchive = () => {
        fetchArchive().then(
            (body) => setArchived(body.sessions),
            () => undefined,
        );
    };
    useEffect(() => {
        reloadArchive();
    }, [Object.keys(state.sessions).length]);
    const archivedRows: ListedSession[] = archived.map((entry) => ({
        dir: entry.view.summary.dir,
        view: entry.view,
        archived: true,
    }));
    const openArchive = (dir: string) => {
        setArchiveError(null);
        setArchiveDir(dir);
        app.setMiddle("archive");
    };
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
            selected={selected}
            archived={archivedRows}
            onSelect={app.pick}
            onOpenArchive={openArchive}
            onRestore={(dir) => {
                setArchiveError(null);
                restoreArchive(dir).then(reloadArchive, (failure: unknown) => {
                    setArchiveError(daemonSentence(failure));
                });
            }}
            onDelete={(dir) => setDeleting(dir)}
            onArchive={app.archive}
            pendingTitle={
                app.pending !== null && (
                    app.pending.dir === null
                    || state.sessions[app.pending.dir] === undefined
                )
                    ? app.pending.title
                    : null
            }
            onNew={() => setMiddle("new-session")}
            composing={composing}
        />
    );
    const composerForm = (
        <ComposeForm
            draft={app.draft}
            onDraft={app.setDraft}
            onStart={app.beginStart}
            error={app.startError}
        />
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
    const archiveEntry = archived.find((entry) => entry.view.summary.dir === archiveDir);
    let middlePane = agentsPane;
    if (middle === "starting" && app.pending !== null) {
        middlePane = (
            <ComposerPane
                label="Starting session"
                form={<SessionStarting title={app.pending.title} text={app.pending.text} />}
            />
        );
    } else if (composing) {
        middlePane = composerPane;
    } else if (middle === "archive" && archiveEntry !== undefined) {
        middlePane = (
            <SessionArchivePage
                entry={archiveEntry}
                error={archiveError}
                onReveal={() => {
                    revealArchive(archiveEntry.view.summary.dir).catch((failure: unknown) => {
                        setArchiveError(daemonSentence(failure));
                    });
                }}
                onRestore={() => {
                    const dir = archiveEntry.view.summary.dir;
                    restoreArchive(dir).then(() => {
                        setArchiveDir(undefined);
                        app.setMiddle("agents");
                        reloadArchive();
                    }, (failure: unknown) => setArchiveError(daemonSentence(failure)));
                }}
                onDelete={() => setDeleting(archiveEntry.view.summary.dir)}
            />
        );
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
    const machine = state.usage?.machine;
    const hot = machine !== undefined && memoryPastWarn(
        machine.mem_total_bytes - machine.mem_free_bytes,
        machine.mem_total_bytes,
    );
    const status = (
        <footer className="status" data-connection={state.connection}>
            <span>daemon: {state.connection}</span>
            {machine !== undefined && (
                <span
                    className={hot ? "sc-machine sc-hot" : "muted sc-machine"}
                    title={hot ? "Memory use is past 85 %" : "Memory used of the total"}
                >
                    {machineLine(machine)}
                </span>
            )}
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
    const deletingEntry = deleting === undefined
        ? undefined
        : archiveEntryOf(archived, deleting);
    return (
        <div className={expanded ? "shell shell-expanded" : "shell"}>
            <ContextBar
                view={view}
                toolbar={
                    <SessionToolbar
                        dir={selected}
                        stack={view?.stack.state}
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
            {deletingEntry !== undefined && (
                <DeleteArchiveDialog
                    entry={deletingEntry}
                    onCancel={() => setDeleting(undefined)}
                    onDelete={() => {
                        const dir = deletingEntry.view.summary.dir;
                        deleteArchive(dir).then(() => {
                            setDeleting(undefined);
                            if (archiveDir === dir) {
                                setArchiveDir(undefined);
                                app.setMiddle("agents");
                            }
                            reloadArchive();
                        }, (failure: unknown) => {
                            setArchiveError(daemonSentence(failure));
                            setDeleting(undefined);
                        });
                    }}
                />
            )}
        </div>
    );
}

function archiveEntryOf(entries: ArchiveEntry[], dir: string): ArchiveEntry | undefined {
    return entries.find((entry) => entry.view.summary.dir === dir);
}

import { useEffect, useRef, useState } from "react";

import { AgentsPane } from "./AgentsPane.tsx";
import { fetchProjects, fetchThemes, postAction, putSettings } from "./events-client.ts";
import {
    deleteArchive, fetchArchive, restoreArchive, revealArchive,
} from "./remote.ts";

import { ComposerPane } from "./Composer.tsx";
import { terminal_slot_number, type PaneName } from "@spinner/protocol";
import {
    ActivityBar,
    ContextBar,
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
import { PrsPanel, PreviewsPanel } from "./PreviewPane.tsx";
import { useTerminalDock } from "./terminalDock.tsx";
import { DockArea } from "./DockArea.tsx";
import { useDock } from "./useDock.ts";
import {
    allPanels, globalPanels, groupNode, groupOf, isOpen, panelLabel, railClick,
    type BasePanelId, type DockTree, type PanelId,
} from "./dock.ts";
import { SessionFiles } from "./SessionFiles.tsx";
import { ServiceTable } from "./ServiceTable.tsx";
import { opensOnChanges } from "./changes.ts";
import { JobNotice } from "./JobNotice.tsx";
import { LayoutButton } from "./LayoutMenu.tsx";
import { useLoaded } from "./remote.ts";
import { useOpenChange } from "./ChangesRail.tsx";
import { ProjectsHub } from "./ProjectsHub.tsx";
import { StyleGuide, useStyleGuide } from "./StyleGuide.tsx";
import { ProjectsProject } from "./ProjectsProject.tsx";
import { DeleteArchiveDialog, SessionArchivePage } from "./SessionArchive.tsx";
import { SessionsPane } from "./SessionsPane.tsx";
import { daemonSentence, memoryPastWarn, type ListedSession } from "./session-cards.ts";
import { machineLine } from "./usage.ts";
import {
    ComposeForm, EMPTY_DRAFT, loadLastProject, saveLastProject, SessionStarting, setupStep,
    type ComposeDraft,
} from "./SessionForms.tsx";
import { SessionSwitch, SessionToolbar } from "./SessionToolbar.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { preselectedProject } from "./settings-page.ts";
import { panelsOff, pluginsOn } from "./plugins.ts";
import { PluginSettings, usePanelSwitch } from "./PluginSlots.tsx";
import { loadSeen, markSeen, needsCount, saveSeen, type Seen } from "./sidebar.ts";
import { applyPalette, clearPalette, paletteFor } from "./theme.ts";
import {
    needsHuman, revisionsOf, runningJob, sortedSessions, type UiState,
} from "./state.ts";
import type { ArchiveEntry } from "@spinner/protocol";
import type { ChatState } from "./transcript-sync.ts";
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
    if (pane !== "sessions" && pane !== "agents" && pane !== "previews") {
        return undefined;
    }
    return { pane, session: params.get("session") ?? undefined };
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
    const [projectName, setProjectName] = useState<string | undefined>(undefined);
    // A pick in a list and a rail switch leave the composer; the draft stays for the way back.
    const leaveComposer = () => setMiddle("agents");
    // The agents pane's view and picked agent live here, so a created session can open on
    // its lead: the `agents` view with `lead` picked. The view is held per session: a
    // session nobody picked a view for opens on the default view.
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

    // The session directory appears before the lead exists. Focus it then. The starting
    // view stays until the lead is in the session, not merely until the row exists.
    useEffect(() => {
        const dir = pending?.dir;
        const created = dir === null || dir === undefined ? undefined : state.sessions[dir];
        if (dir === null || dir === undefined || created === undefined) {
            return;
        }
        setFocus({ session: dir });
        if (!created.agents_running.includes("lead")) {
            return;
        }
        setMiddle("agents");
        setDraft((old) => ({ ...EMPTY_DRAFT, project: old.project }));
        setPending(null);
        setAgentPicked("lead");
    }, [pending?.dir, state.sessions]);
    useEffect(() => {
        if (pending === null || job?.state !== "failed") {
            return;
        }
        // A job that failed after it made the session leaves the session: the Agents panel
        // shows the error there. His text stays in the draft either way.
        const dir = pending.dir;
        setPending(null);
        if (dir !== null && state.sessions[dir] !== undefined) {
            setMiddle("agents");
            return;
        }
        setStartError(job.error ?? "The session was not created.");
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
        agentPicked, setAgentPicked, archive,
        pending, startError, beginStart,
        projectName, setProjectName,
    };
}

export function App() {
    const styleGuide = useStyleGuide();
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
    const dock = useDock();
    const [focusedGroup, setFocusedGroup] = useState<string | null>(null);
    const [shownPanels, setShownPanels] = useState<ReadonlySet<PanelId>>(() => new Set());
    const [fileAsk, setFileAsk] = useState<{ path: string; seq: number } | undefined>();
    const [prFocus, setPrFocus] = useState<{ change: string; seq: number } | undefined>();
    const shownPreview = useRef<PopOutRequest["preview"]>(undefined);
    const inRoute = route !== undefined;
    const {
        middle, setMiddle, agentPicked, setAgentPicked,
        projectName, setProjectName,
    } = app;
    // Once, when settings arrive: an empty composer draft takes the default project.
    const filledDefault = useRef(false);
    useEffect(() => {
        if (filledDefault.current || state.settings === null) {
            return;
        }
        filledDefault.current = true;
        const project = preselectedProject(app.draft.project, state.settings);
        if (project !== app.draft.project) {
            app.setDraft({ ...app.draft, project });
        }
    }, [state.settings, app.draft.project]);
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
    const noticeJob = app.job?.action === "new" && app.job.state === "running"
        && (middle === "starting" || (view !== undefined && !view.agents_running.includes("lead")))
        ? undefined
        : app.job;
    const notice = noticeJob !== undefined || app.actionError !== null
        ? <JobNotice job={noticeJob} error={app.actionError} onDismiss={app.dismiss} />
        : undefined;
    const popped = useRef<Partial<Record<PaneName, PoppedOut>>>({});

    const docked = (pane: PaneName) => () => {
        delete popped.current[pane];
    };
    const popOut = () => {
        const handle = popOutPane({
            pane: "previews", session: selected, preview: shownPreview.current,
        }, docked("previews"));
        if (typeof handle === "string") {
            app.setActionError(handle);
            return;
        }
        popped.current["previews"] = handle;
    };
    // A popped-out window outlives a reload of this page (the desktop app also opens one from
    // its tray), so the strips come back and dock the pane on a click.
    useEffect(() => {
        if (route !== undefined) {
            return;
        }
        resumePoppedOut((pane, attach) => {
            popped.current[pane] = attach(docked(pane));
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
            dock.show("agents");
        });
        // Once, on mount: `pick` and `setMiddle` only call state setters.
    }, []);
    const transient = middle === "archive" || middle === "starting" || middle === "new-session"
        || (middle === "agents" && selected === undefined);
    useEffect(() => {
        if (!transient || inRoute) {
            return;
        }
        if (!isOpen(dock.tree, "agents")) {
            dock.open("agents");
        } else if (groupNode(dock.tree, groupOf(dock.tree, "agents") ?? "")?.active !== "agents") {
            dock.activate("agents");
        }
    }, [transient, inRoute, dock]);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "b" || (!event.metaKey && !event.ctrlKey) || route !== undefined) {
                return;
            }
            const target = event.target;
            if (target instanceof HTMLElement && target.isContentEditable) {
                return;
            }
            event.preventDefault();
            dock.toggleSide();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [dock, route]);
    const closeTransient = () => {
        setMiddle("agents");
        setProjectName(undefined);
        setArchiveDir(undefined);
    };
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || route !== undefined) {
                return;
            }
            if (dock.maximized !== null) {
                dock.toggleMax(dock.maximized);
                return;
            }
            if (!transient) {
                return;
            }
            if (middle === "new-session" && app.draft.text !== "") {
                return;
            }
            closeTransient();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [transient, middle, dock, route, app.draft.text]);
    const pickRail = (id: PanelView["id"]) => {
        const action = railClick({
            tree: dock.tree,
            panel: id,
            showing: shownPanels.has(id),
        });
        if (action === "open") {
            dock.open(id);
        } else if (action === "show") {
            dock.show(id);
        } else if (action === "hide-side") {
            dock.toggleSide();
        } else {
            dock.close(id);
        }
    };
    const openSession = (dir: string) => {
        setMiddle("agents");
        app.pick(dir);
        dock.show("agents");
    };
    useOpenChange((detail) => {
        if (detail.dir !== selected) {
            return;
        }
        dock.activate("prs");
        setPrFocus((old) => ({ change: detail.change, seq: (old?.seq ?? 0) + 1 }));
    });
    // The composer is the empty state too: a home with no sessions opens on it.
    const composing = middle === "new-session" || (middle === "agents" && selected === undefined);
    const sessionsPane = (
        <SessionsPane
            sessions={sessions}
            selected={selected}
            archived={archivedRows}
            onSelect={openSession}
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
            onNew={() => {
                setMiddle("new-session");
                dock.show("agents");
                const project = preselectedProject(app.draft.project, state.settings);
                if (project !== app.draft.project) {
                    app.setDraft({ ...app.draft, project });
                }
            }}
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
    const revisions = revisionsOf(state, selected);
    const openFile = (path: string) => {
        setFileAsk((old) => ({ path, seq: (old?.seq ?? 0) + 1 }));
        dock.activate("library");
    };
    const agentsPane = (
        <AgentsPane
            view={view}
            run={run}
            chats={chatsFor(selected, state.chats)}
            onPage={(agent, transcriptPage) => {
                if (selected !== undefined) {
                    dispatch({
                        kind: "transcript", session: selected, agent, page: transcriptPage,
                    });
                }
            }}
            revisions={revisions}
            mission={selected === undefined ? undefined : state.missions[selected]}
            onOpenFile={openFile}
            picked={agentPicked}
            onPicked={setAgentPicked}
            onError={app.setActionError}
        />
    );
    const libraryPane = view === undefined ? (
        <section className="pane" aria-label="Library">
            <p className="ui-empty">No session selected.</p>
        </section>
    ) : (
        <section className="pane library-pane" aria-label="Library">
            <SessionFiles
                key={view.summary.dir}
                view={view}
                active={groupOf(dock.tree, "library") !== undefined}
                commentsRevision={revisions.comments}
                request={fileAsk}
            />
        </section>
    );
    const servicesPane = view === undefined ? (
        <section className="pane" aria-label="Services">
            <p className="ui-empty">No session selected.</p>
        </section>
    ) : (
        <section className="pane" aria-label="Services">
            <ServiceTable view={view} usage={state.usage} />
        </section>
    );
    // The panels of a plugin that is switched off: the dock, the rail and the `+` leave
    // them out.
    const panelsHidden = panelsOff(state.settings);
    usePanelSwitch(dock, panelsHidden, state.settings !== null);
    const prsPane = (
        <PluginSettings.Provider value={state.settings}>
            <PrsPanel
                view={view}
                busy={busy}
                run={run}
                pipelineRevision={revisions.pipeline}
                focus={prFocus}
            />
        </PluginSettings.Provider>
    );
    const previewsPane = (
        <PreviewsPanel
            view={view}
            busy={busy}
            run={run}
            commentsRevision={revisions.comments}
            onPreview={(preview) => {
                shownPreview.current = preview;
            }}
        />
    );
    const prsHidden = view !== undefined && opensOnChanges(view) && !panelActive(dock.tree, "prs");
    const needs = { sessions: needsCount(sessions, seen) };
    const pluginPanes: Record<string, React.ReactNode> = {};
    for (const plugin of pluginsOn(state.settings)) {
        for (const panel of plugin.panels ?? []) {
            pluginPanes[panel.id] = (
                <panel.Panel sessions={sessions} selected={selected} onSelect={openSession} />
            );
        }
    }
    const jobsDone = Object.values(state.jobs).filter((entry) => entry.state !== "running").length;
    const projectsKey = `${sessions.length}#${jobsDone}`;
    const projectsLoaded = useLoaded(projectsKey, fetchProjects);
    const projects = projectsLoaded.value ?? [];
    const askForProject = () => {
        setMiddle("new-session");
        dock.show("agents");
        const project = preselectedProject(app.draft.project, state.settings);
        app.setDraft({
            ...app.draft,
            project,
            text: app.draft.text === "" ? "Set up a project." : app.draft.text,
        });
    };
    const hub = projectName === undefined ? (
        <ProjectsHub
            projects={projects}
            sessions={sessions}
            error={projectsLoaded.error}
            now={new Date()}
            onOpen={setProjectName}
            onAsk={askForProject}
        />
    ) : (
        <PluginSettings.Provider value={state.settings}>
            <ProjectsProject
                name={projectName}
                revision={projectsKey}
                onBack={() => setProjectName(undefined)}
                onSession={openSession}
            />
        </PluginSettings.Provider>
    );
    const settingsPage = (
        <SettingsPage
            settings={state.settings}
            themes={themes}
            costs={state.costs}
            onChange={async (next) => {
                await putSettings(next);
            }}
        />
    );
    const archiveEntry = archived.find((entry) => entry.view.summary.dir === archiveDir);
    const archivePage = archiveEntry === undefined ? null : (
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
    const newJob = Object.values(state.jobs).find((job) => (
        job.action === "new"
        && job.session === (app.pending?.dir ?? selected)
        && (job.state === "running" || job.state === "failed")
    ));
    const leadMissing = view !== undefined && !view.agents_running.includes("lead");
    const showCreating = (middle === "starting" && app.pending !== null)
        || (leadMissing && newJob?.state === "running");
    const creatingStep = setupStep(newJob?.log);
    const creatingPane = (
        <ComposerPane
            label="Creating the session"
            form={
                <SessionStarting
                    text={app.pending?.text ?? ""}
                    step={creatingStep}
                />
            }
        />
    );
    const agentsHost = middle === "archive"
        ? (archivePage ?? composerPane)
        : middle === "starting" || showCreating
            ? creatingPane
            : leadMissing && newJob?.state === "failed"
                ? (
                    <section className="pane sc-pending" aria-label="Agents">
                        <p className="sc-start-error">
                            The session has no lead: {newJob.error ?? "its setup failed."}
                        </p>
                        <details>
                            <summary className="muted">log</summary>
                            <pre className="sc-pending-log">{newJob.log.join("\n")}</pre>
                        </details>
                    </section>
                )
                : middle === "new-session" || selected === undefined
                    ? composerPane
                    : agentsPane;
    const terminalDock = useTerminalDock(selected, dock.tree, dock);
    const panels: Record<BasePanelId, React.ReactNode> = {
        sessions: sessionsPane,
        projects: hub,
        settings: settingsPage,
        agents: agentsHost,
        library: libraryPane,
        services: servicesPane,
        prs: prsPane,
        previews: previewsPane,
        terminal: terminalDock.panels["terminal"],
    };
    const routePane = route?.pane === "previews"
        ? previewsPane
        : route?.pane === "agents"
            ? agentsHost
            : sessionsPane;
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

    if (styleGuide) {
        return <StyleGuide />;
    }
    if (route !== undefined) {
        return (
            <div className="layout layout-single" data-pane={route.pane}>
                {routePane}
                {status}
            </div>
        );
    }

    const deletingEntry = deleting === undefined
        ? undefined
        : archiveEntryOf(archived, deleting);
    const railShown = new Set<PanelView["id"]>();
    for (const id of globalPanels()) {
        if (shownPanels.has(id)) {
            railShown.add(id);
        }
    }
    return (
        <div className="shell">
            <ContextBar
                title={
                    <SessionSwitch
                        title={view?.summary.session.title}
                        sessions={sessions}
                        current={selected}
                        onPick={openSession}
                        onNew={() => {
                            setMiddle("new-session");
                            dock.show("agents");
                        }}
                    />
                }
                toolbar={
                    <SessionToolbar
                        dir={selected}
                        stack={view?.stack.state}
                        busy={busy}
                        run={run}
                        onArchive={app.archive}
                        view={view}
                        layout={
                            <LayoutButton
                                settings={state.settings}
                                tree={dock.tree}
                                sideHidden={dock.sideHidden}
                                minimized={dock.minimized}
                                onApply={dock.apply}
                                onReset={dock.reset}
                                onToggle={(panel) => {
                                    if (isOpen(dock.tree, panel)) {
                                        dock.close(panel);
                                    } else {
                                        dock.open(panel);
                                    }
                                }}
                                onNewTerminal={terminalDock.openNew}
                            />
                        }
                    />
                }
            />
            <div className="shell-body">
                <ActivityBar
                    shown={railShown}
                    hidden={panelsHidden}
                    onPick={pickRail}
                    needs={needs}
                />
                <div className="layout">
                    <div className="dock-cell">
                        <DockArea
                            tree={dock.tree}
                            maximized={dock.maximized}
                            focused={focusedGroup}
                            sideHidden={dock.sideHidden}
                            minimized={dock.minimized}
                            onToggleMin={dock.toggleMin}
                            addable={[
                                ...allPanels().filter((panel) => (
                                    !isOpen(dock.tree, panel) && !panelsHidden.includes(panel)
                                    && terminal_slot_number(panel) === null
                                )).map((panel) => (
                                    { panel, label: panelLabel(panel), fresh: false }
                                )),
                                ...terminalDock.addEntries,
                            ]}
                            onOpenIn={terminalDock.openIn}
                            labels={terminalDock.labels}
                            marks={prsHidden ? { prs: true } : undefined}
                            notice={notice === undefined ? undefined : (
                                <div className="dock-notice">{notice}</div>
                            )}
                            panels={{ ...pluginPanes, ...terminalDock.panels, ...panels }}
                            onActivate={dock.activate}
                            onMove={dock.move}
                            onResize={dock.resizeSplit}
                            onToggleMax={dock.toggleMax}
                            onClose={dock.close}
                            onFocus={setFocusedGroup}
                            onPopOut={popOut}
                            onReset={dock.reset}
                            onPanels={() => {
                                document.querySelector<HTMLButtonElement>(
                                    "[aria-label=\"Layout\"]",
                                )?.click();
                            }}
                            onShown={setShownPanels}
                        />
                    </div>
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

function panelActive(tree: DockTree, panel: PanelId): boolean {
    const id = groupOf(tree, panel);
    if (id === undefined) {
        return false;
    }
    return groupNode(tree, id)?.active === panel;
}

function archiveEntryOf(entries: ArchiveEntry[], dir: string): ArchiveEntry | undefined {
    return entries.find((entry) => entry.view.summary.dir === dir);
}

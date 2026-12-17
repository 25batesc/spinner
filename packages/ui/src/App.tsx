import { useEffect, useRef, useState } from "react";

import { AgentsPane } from "./AgentsPane.tsx";
import { fetchProjects, fetchThemes, putSettings } from "./events-client.ts";
import {
    deleteArchive, fetchArchive, restoreArchive, revealArchive,
} from "./remote.ts";

import { ComposerPane } from "./Composer.tsx";
import { HomeFloor } from "./HomeFactory.tsx";
import { terminal_slot_number } from "@spinner/protocol";
import { MachineMark } from "./MachineMark.tsx";
import { ContextBar } from "./PaneHead.tsx";
import {
    popOutPane,
    resumePoppedOut,
    type PopOutRequest,
} from "./Preview.tsx";
import { PrsPanel, PreviewsPanel } from "./PreviewPane.tsx";
import { autoSignIn } from "./preview-login.ts";
import { useTerminalDock } from "./terminalDock.tsx";
import { DockArea, groupIdOf } from "./DockArea.tsx";
import { DOCK_LAYOUT_EVENT } from "./dock-drag.ts";
import { useDock } from "./useDock.ts";
import {
    groupNode, groupOf, isOpen, NEW_TAB,
    type BasePanelId, type DockTree, type PanelId,
} from "./dock.ts";
import { entryPanel, newTabGroup, panelEntries, type NewTabEntry } from "./new-tab.ts";
import { modelUses } from "./model-picker.ts";
import { setModelUses } from "./model-store.ts";
import { NewTab } from "./NewTab.tsx";
import { drawerColumns, drawerShows, stripCount } from "./drawer.ts";
import { SessionsDrawer, type DrawerPage } from "./SessionsDrawer.tsx";
import { useDrawer } from "./useDrawer.ts";
import { SessionFiles } from "./SessionFiles.tsx";
import { DatabasePanel } from "./DatabasePanel.tsx";
import { ServiceTable } from "./ServiceTable.tsx";
import { opensOnChanges } from "./changes.ts";
import { startBody } from "./compose.ts";
import { JobNotice } from "./JobNotice.tsx";
import { LayoutButton } from "./LayoutMenu.tsx";
import { useLoaded } from "./remote.ts";
import { useOpenChange } from "./ChangesRail.tsx";
import { ProjectImport } from "./ProjectImport.tsx";
import { ProjectsHub } from "./ProjectsHub.tsx";
import { SkillsPage } from "./SkillsPage.tsx";
import { StateMark, type MarkState } from "./StateMark.tsx";
import { StyleGuide, useStyleGuide } from "./StyleGuide.tsx";
import { renameWatch } from "./project-rename.ts";
import { ProjectCode } from "./ProjectCode.tsx";
import { ProjectLibrary } from "./ProjectLibrary.tsx";
import { ProjectsProject } from "./ProjectsProject.tsx";
import { projectLibraryBase } from "./project-library.ts";
import { fetchProjectDetail } from "./remote.ts";
import { DeleteArchiveDialog, SessionArchivePage } from "./SessionArchive.tsx";
import { SessionsPane } from "./SessionsPane.tsx";
import { boxProject, type NewFrom } from "./session-groups.ts";
import { hasPrsPanel } from "./session-panels.ts";
import { SessionProject } from "./SessionProject.tsx";
import {
    daemonSentence, memoryPastWarn, pendingTitle as titleOf, type ListedSession,
} from "./session-cards.ts";
import { machineLine } from "./usage.ts";
import { ComposeForm, SessionStarting, setupStep } from "./SessionForms.tsx";
import { SessionSwitch } from "./SessionSwitch.tsx";
import { SessionToolbar } from "./SessionToolbar.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { preselectedProject } from "./settings-page.ts";
import { Pages, type PluginPage } from "./Pages.tsx";
import { mainTabsOn, panelsOff, pluginsOn } from "./plugins.ts";
import type { CodeTarget } from "./code-view.ts";
import { formatRoute, HOME, shownPage } from "./route.ts";
import { nextNeeding } from "./switching.ts";
import { paneRouteOf, useAppState } from "./useAppState.ts";
import { useWindowKeys } from "./useWindowKeys.ts";
import { useZoomLine } from "./zoom.ts";
import { BUILD_CONTROL_HINT, BUILD_CONTROL_LABEL } from "./new-build.ts";
import { useNewBuild } from "./useNewBuild.ts";
import { PluginSettings, ServicesSections } from "./PluginSlots.tsx";
import { applyPalette, clearPalette, paletteFor } from "./theme.ts";
import { revisionsOf, runningPluginJob, type ConnectionStatus } from "./state.ts";
import type { ArchiveEntry } from "@spinner/protocol";
import type { ChatState } from "./transcript-sync.ts";
import { useSpinner } from "./useSpinner.ts";

/** The chats of one session, by agent name. */
/** An open socket is the normal state and has no colour. */
const CONNECTION_MARKS: Record<ConnectionStatus, MarkState> = {
    open: "plain", connecting: "seen", closed: "failed",
};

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

export function App() {
    const styleGuide = useStyleGuide();
    const route = paneRouteOf(window.location.search);
    const [state, dispatch] = useSpinner();
    const app = useAppState(state, route);
    const [archived, setArchived] = useState<ArchiveEntry[]>([]);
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
    const { sessions, selected, view, busy, run, seen, inSession, enter, toPage, starting } = app;
    const openArchive = (dir: string) => {
        setArchiveError(null);
        toPage({ tab: "archive", dir });
    };
    // The models the sessions' agents run, for `Recent` in every model picker.
    useEffect(() => setModelUses(modelUses(sessions)), [sessions]);
    // The panels the open session does not have: those of a plugin that is switched off,
    // and the PRs panel without a project. The dock, the Layout menu and the New tab leave
    // them out; the stored layout keeps them.
    const prsSections = pluginsOn(state.settings)
        .filter((plugin) => plugin.PrsSection !== undefined).map((plugin) => plugin.id);
    const hasPrs = view === undefined || hasPrsPanel(view, prsSections);
    const panelsHidden = hasPrs ? panelsOff(state.settings) : [...panelsOff(state.settings), "prs"];
    // Each popped-out window belongs to one session, not to the shared layout.
    const [detached, setDetached] = useState<readonly string[]>([]);
    const previewOut = selected !== undefined && detached.includes(selected);
    if (previewOut) {
        panelsHidden.push("previews");
    }
    const dock = useDock(panelsHidden);
    const drawer = useDrawer();
    // The drawer moving to the other edge shifts the dock without resizing it, which the
    // dock's own announcement does not see: the native preview measures again.
    useEffect(() => {
        window.dispatchEvent(new Event(DOCK_LAYOUT_EVENT));
    }, [drawer.side]);
    const [focusedGroup, setFocusedGroup] = useState<string | null>(null);
    const [fileAsk, setFileAsk] = useState<{ path: string; seq: number } | undefined>();
    const [codeAsk, setCodeAsk] = useState<
        { dir: string; target: CodeTarget | null; seq: number } | undefined
    >();
    const [libraryAsk, setLibraryAsk] = useState<
        { dir: string; path: string | null; seq: number } | undefined
    >();
    const [prFocus, setPrFocus] = useState<{ change: string; seq: number } | undefined>();
    // `⌘K`: a count that moves when the switcher of a session is asked for, and one for
    // the search box of the sessions list, which is its place on Home and on a page.
    const [switcherAsk, setSwitcherAsk] = useState(0);
    const [searchAsk, setSearchAsk] = useState(0);
    // A count that moves when `+ New session` or `⌘N` asks for the start box.
    const [homeAsk, setHomeAsk] = useState(0);
    const shownPreview = useRef<PopOutRequest["preview"]>(undefined);
    const inRoute = route !== undefined;
    const { agentPicked, setAgentPicked } = app;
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
    // Motion off stills every machine mark, as the system's reduced motion does
    // (`machines.css`). Before the settings load the marks move, which is the default, and
    // the root says nothing: Home's arrival waits for `on`, so it never plays against a
    // setting that is not read yet (`home.css`).
    const motion = state.settings === null ? undefined : state.settings.motion !== false;
    useEffect(() => {
        if (motion === undefined) {
            delete document.documentElement.dataset["motion"];
        } else {
            document.documentElement.dataset["motion"] = motion ? "on" : "off";
        }
    }, [motion]);
    const noticeJob = app.job?.action === "new" && app.job.state === "running"
        && (starting || (view !== undefined && !view.agents_running.includes("lead")))
        ? undefined
        : app.job;
    // A plugin's job that runs for the open session shows where the session's own jobs do.
    const pluginJob = selected === undefined ? undefined : runningPluginJob(state, selected);
    const shownJob = noticeJob ?? pluginJob;
    const notice = shownJob !== undefined || app.actionError !== null
        ? <JobNotice job={shownJob} error={app.actionError} onDismiss={app.dismiss} />
        : undefined;
    const detach = (dir: string) => {
        setDetached((old) => old.includes(dir) ? old : [...old, dir]);
    };
    const docked = (dir: string) => () => {
        setDetached((old) => old.filter((item) => item !== dir));
    };
    const popOut = () => {
        if (selected === undefined || previewOut) {
            return;
        }
        const handle = popOutPane({
            pane: "previews", session: selected, preview: shownPreview.current,
        }, docked(selected));
        if (typeof handle === "string") {
            app.setActionError(handle);
            return;
        }
        detach(selected);
    };
    // A desktop pane window can outlive a reload of the main window.
    useEffect(() => {
        if (route === undefined) {
            resumePoppedOut((entry, attach) => {
                if (entry.pane === "previews" && entry.key === undefined) {
                    detach(entry.session);
                    attach(docked(entry.session));
                }
            });
        }
    }, []);
    const openSession = (dir: string) => {
        enter(dir);
        dock.show("agents");
    };
    // A click on a Spinner notification (#12): the desktop main process shows the window and
    // sends the session's dir; the main window enters that session on its agents panel. A
    // pane route and a desktop build without the channel do not subscribe.
    useEffect(() => {
        if (route !== undefined) {
            return;
        }
        return window.spinnerDesktop?.sessions?.subscribeFocus(openSession);
        // Once, on mount: `openSession` only calls state setters and the dock's stable calls.
    }, []);
    // The creating view is drawn in the Agents panel, so that panel shows while it lasts.
    useEffect(() => {
        if (!starting || inRoute) {
            return;
        }
        if (!isOpen(dock.tree, "agents")) {
            dock.open("agents");
        } else if (groupNode(dock.tree, groupOf(dock.tree, "agents") ?? "")?.active !== "agents") {
            dock.activate("agents");
        }
    }, [starting, inRoute, dock]);
    const jobsDone = Object.values(state.jobs).filter((entry) => entry.state !== "running").length;
    const projectsRevision = `${sessions.length}#${jobsDone}`;
    // A rename changes neither count, and the list holds the project under its old name.
    const projectsKey = `${projectsRevision}#${state.renamed?.ts ?? ""}`;
    const projectsLoaded = useLoaded(projectsKey, fetchProjects);
    const projects = projectsLoaded.value ?? [];
    const projectNames = projectsLoaded.value?.map((project) => project.name);
    // Home with the start box focused. Asked from a project's header the box takes that
    // project; asked any other way it starts with none. The text he typed stays.
    const composeNew = (from: NewFrom) => {
        const project = boxProject(
            from, projects, app.draft, preselectedProject("", state.settings),
        );
        if (project !== app.draft.project) {
            app.setDraft({ ...app.draft, project });
        }
        toPage(HOME);
        setHomeAsk((old) => old + 1);
    };
    // The session he came from: Escape on Home or on a page returns to it.
    const cameFrom = app.focus.session !== undefined
        && sessions.some(([dir]) => dir === app.focus.session)
        ? app.focus.session
        : undefined;
    // Leaving a page by its close control or by the gear pressed again: where Escape goes.
    const closePage = () => (cameFrom === undefined ? toPage(HOME) : enter(cameFrom));
    const pluginTabs = mainTabsOn(state.settings);
    // The page the work area shows; undefined while it shows a session.
    const page = inSession || app.route.show !== "page" ? undefined : shownPage(app.route.page, {
        pluginTabs: pluginTabs.map((tab) => tab.id),
        archived: archived.map((entry) => entry.view.summary.dir),
    });
    const drawerShown = drawerShows(sessions.length, archived.length, starting);
    useWindowKeys({
        enabled: route === undefined,
        inSession,
        home: page?.tab === "home",
        drafting: app.draft.text !== "",
        cameFrom,
        maximized: dock.maximized,
        onRestore: dock.toggleMax,
        drawer: drawerShown,
        onToggleDrawer: drawer.toggle,
        // The way back in finds the dock as he left it: no panel is brought forward.
        onEnter: enter,
        onHome: () => toPage(HOME),
        onNew: () => composeNew({ kind: "list" }),
        onNewTab: () => keyNewTab(),
        onNextNeeds: () => {
            const next = nextNeeding(sessions, inSession ? selected : undefined);
            if (next !== undefined) {
                openSession(next);
            }
        },
        onSwitcher: () => {
            if (inSession) {
                setSwitcherAsk((old) => old + 1);
            } else if (drawerShown) {
                // The list is the switcher of Home and of a page: its search, pulled out.
                if (!drawer.open) {
                    drawer.toggle();
                }
                setSearchAsk((old) => old + 1);
            }
        },
    });
    useOpenChange((detail) => {
        if (detail.dir !== selected || !hasPrs) {
            return;
        }
        dock.activate("prs");
        setPrFocus((old) => ({ change: detail.change, seq: (old?.seq ?? 0) + 1 }));
    });
    const revisions = revisionsOf(state, selected);
    const openFile = (path: string) => {
        setFileAsk((old) => ({ path, seq: (old?.seq ?? 0) + 1 }));
        // `show`, not `activate`: the Files panel may be closed or behind a maximize.
        dock.show("library");
    };
    const openLibrary = (path: string) => {
        if (selected !== undefined) {
            setLibraryAsk((old) => ({ dir: selected, path, seq: (old?.seq ?? 0) + 1 }));
            enter(selected, { kind: "library", path });
        }
        dock.show("library");
    };
    // A deep link into a session opens its panel once, when the address names it.
    const deepLink = app.route.show === "session" ? app.route.open : undefined;
    const linkKey = formatRoute(app.route);
    useEffect(() => {
        if (deepLink?.kind === "file" && !inRoute) {
            openFile(deepLink.path);
        }
        if (inRoute || app.route.show !== "session") {
            return;
        }
        const dir = app.route.dir;
        if (deepLink?.kind === "code") {
            const target = deepLink.target;
            setCodeAsk((old) => ({ dir, target, seq: (old?.seq ?? 0) + 1 }));
            dock.show("library");
        } else if (deepLink?.kind === "library") {
            const path = deepLink.path;
            setLibraryAsk((old) => ({ dir, path, seq: (old?.seq ?? 0) + 1 }));
            dock.show("library");
        } else if (deepLink?.kind !== "pr") {
            // Back returned from a code or library address, or the address names a session file:
            // the Library shows what it showed before, or that file.
            setCodeAsk((old) => (old === undefined || old.target === null
                ? old
                : { dir, target: null, seq: old.seq + 1 }));
            setLibraryAsk((old) => (old === undefined || old.path === null
                ? old
                : { dir, path: null, seq: old.seq + 1 }));
        }
        // The address stands for `deepLink`, which is a new object at each move.
    }, [linkKey]);
    // A link to a change waits for the session's view: whether the session has the PRs
    // panel is known from it. Without the panel the link is a link to the session, and the
    // address is replaced, so Back does not return to it.
    const prLinked = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (deepLink?.kind !== "pr") {
            prLinked.current = undefined;
            return;
        }
        const waits = inRoute || view === undefined || selected === undefined;
        if (waits || prLinked.current === linkKey) {
            return;
        }
        prLinked.current = linkKey;
        if (!hasPrs) {
            enter(selected, undefined, true);
            return;
        }
        dock.show("prs");
        setPrFocus((old) => ({ change: deepLink.change, seq: (old?.seq ?? 0) + 1 }));
    }, [linkKey, view === undefined]);
    const pendingTitle = app.pending !== null && (
        app.pending.dir === null || state.sessions[app.pending.dir] === undefined
    )
        ? app.pending.title
        : null;
    const restore = (dir: string) => {
        setArchiveError(null);
        restoreArchive(dir).then(reloadArchive, (failure: unknown) => {
            setArchiveError(daemonSentence(failure));
        });
    };
    const sessionsPane = (
        <SessionsPane
            sessions={sessions}
            selected={selected}
            onSelect={openSession}
            onArchive={app.archive}
            pendingTitle={pendingTitle}
            projects={projectNames}
            renamed={state.renamed}
        />
    );
    const terminalDock = useTerminalDock(selected, dock.tree, dock);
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
            onOpenLibrary={openLibrary}
            // A panel in a window of its own has no dock for a Terminal panel to open in.
            onRunCommand={inRoute ? undefined : terminalDock.run}
            runOff={terminalDock.runOff}
            picked={agentPicked}
            onPicked={setAgentPicked}
            onError={app.setActionError}
        />
    );
    const sessionProject = view?.summary.session.project;
    const sessionProjectRepos = sessionProject === undefined
        ? []
        : (projects.find((item) => item.name === sessionProject)?.repos
            ?? Object.keys(view?.summary.session.repos ?? {}));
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
                codeRequest={codeAsk}
                onCode={(target) => enter(
                    view.summary.dir,
                    target === null ? undefined : { kind: "code", target },
                )}
                libraryRequest={libraryAsk}
                onLibrary={(path) => enter(
                    view.summary.dir,
                    path === null ? undefined : { kind: "library", path },
                )}
                projectRepos={sessionProjectRepos}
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
            <PluginSettings.Provider value={state.settings}>
                <ServicesSections view={view} jobs={state.jobs} />
            </PluginSettings.Provider>
        </section>
    );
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
            autoSignIn={autoSignIn(state.settings, view?.summary.session.project)}
            view={view}
            busy={busy}
            run={run}
            commentsRevision={revisions.comments}
            onPreview={(preview) => {
                shownPreview.current = preview;
            }}
            logins={state.previewLogins}
        />
    );
    const prsHidden = view !== undefined && opensOnChanges(view) && !panelActive(dock.tree, "prs");
    const pluginPanes: Record<string, React.ReactNode> = {};
    for (const plugin of pluginsOn(state.settings)) {
        for (const panel of plugin.panels ?? []) {
            pluginPanes[panel.id] = (
                <panel.Panel sessions={sessions} selected={selected} onSelect={openSession} />
            );
        }
    }
    const askForProject = () => {
        const project = preselectedProject(app.draft.project, state.settings);
        app.setDraft({
            ...app.draft,
            project,
            text: app.draft.text === "" ? "Set up a project." : app.draft.text,
        });
        toPage(HOME);
        setHomeAsk((old) => old + 1);
    };
    const toImport = () => toPage({ tab: "import" });
    // `Ask Spinner to finish the setup`: a session without a project, started with the text.
    const askSpinner = (text: string) => {
        app.beginStart(startBody(text, "", new Set(), []), titleOf(text), text);
    };
    const projectName = page?.tab === "projects" ? page.project : undefined;
    const projectCode = page?.tab === "projects" ? page.code : undefined;
    const projectLibrary = page?.tab === "projects" ? page.library : undefined;
    const liveSummaries = sessions.map(([, live]) => live.summary);
    const hub = projectName === undefined ? (
        <ProjectsHub
            projects={projects}
            sessions={sessions}
            error={projectsLoaded.error}
            now={new Date()}
            onOpen={(name) => toPage({ tab: "projects", project: name })}
            onAsk={askForProject}
            onImport={toImport}
        />
    ) : projectCode !== undefined ? (
        <ProjectCode
            // A checkout per project: the tree of one is not the next's.
            key={projectName}
            name={projectName}
            target={projectCode}
            sessions={liveSummaries}
            onTarget={(code) => toPage({ tab: "projects", project: projectName, code })}
            onClose={() => toPage({ tab: "projects", project: projectName })}
        />
    ) : projectLibrary !== undefined ? (
        <ProjectLibraryPage
            key={projectName}
            name={projectName}
            path={projectLibrary}
            onNavigate={(path) => toPage({ tab: "projects", project: projectName, library: path })}
            onClose={() => toPage({ tab: "projects", project: projectName })}
        />
    ) : (
        <PluginSettings.Provider value={state.settings}>
            <ProjectsProject
                // A page per project: the export panel and the check of one are not the next's.
                key={projectName}
                name={projectName}
                // Not the list's key: a rename moves the page to the new name, and a page
                // that read its old name again on the way would be answered 404.
                revision={projectsRevision}
                jobs={state.jobs}
                approvals={state.approvals}
                onBack={() => toPage({ tab: "projects", project: undefined })}
                onSession={openSession}
                onAsk={askSpinner}
                renameWatch={renameWatch(state, projectName)}
                onRenamed={(to) => app.followRename(projectName, to)}
            />
        </PluginSettings.Provider>
    );
    const importPage = (
        <ProjectImport
            jobs={state.jobs}
            projects={projects}
            onBack={() => toPage({ tab: "projects", project: undefined })}
            onStart={(name) => {
                const path = projects.find((project) => project.name === name)?.path;
                app.setDraft({ ...app.draft, project: path ?? app.draft.project });
                toPage(HOME);
                setHomeAsk((old) => old + 1);
            }}
            onOpen={(name) => toPage({ tab: "projects", project: name })}
            onAsk={askSpinner}
        />
    );
    const settingsPage = (
        <SettingsPage
            settings={state.settings}
            themes={themes}
            costs={state.costs}
            onChange={async (next) => {
                await putSettings(next);
            }}
            section={page?.tab === "settings" ? page.section : undefined}
            onSection={(section) => toPage({ tab: "settings", section })}
        />
    );
    const archiveDir = page?.tab === "archive" ? page.dir : undefined;
    const archiveEntry = archived.find((entry) => entry.view.summary.dir === archiveDir);
    const archivePage = archiveEntry === undefined ? undefined : (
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
                    // The page is gone with the archive entry; the session is in the list.
                    toPage(HOME);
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
    const showCreating = starting || (leadMissing && newJob?.state === "running");
    const agentsHost = showCreating
        ? (
            <ComposerPane
                label="Creating the session"
                form={
                    <SessionStarting
                        text={app.pending?.text ?? ""}
                        step={setupStep(newJob?.log)}
                    />
                }
            />
        )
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
            : selected === undefined
                ? (
                    <section className="pane" aria-label="Agents">
                        <p className="ui-empty">No session selected.</p>
                    </section>
                )
                : agentsPane;
    // A count that moves when a group's `+` or `⌘T` opens the New tab, the group it opened
    // in, and what held the keyboard focus when `⌘T` opened it.
    const [newTabAsk, setNewTabAsk] = useState(0);
    const newTabFrom = useRef<string | null>(null);
    const newTabHeld = useRef<HTMLElement | null>(null);
    const openNewTab = (groupId: string) => {
        newTabFrom.current = groupId;
        newTabHeld.current = null;
        dock.newTab(groupId);
        setNewTabAsk((old) => old + 1);
    };
    const keyNewTab = () => {
        const held = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const groupId = newTabGroup({
            inSession, tree: dock.tree, focus: groupIdOf(held), last: focusedGroup,
        });
        if (groupId === undefined) {
            return false;
        }
        // Pressed again on the New tab's own page, the key keeps where Escape returns to.
        const onPage = held !== null && held.closest(`[data-panel="${NEW_TAB}"]`) !== null;
        if (!onPage) {
            newTabFrom.current = groupId;
            newTabHeld.current = held;
        }
        setFocusedGroup(groupId);
        dock.newTab(groupId);
        setNewTabAsk((old) => old + 1);
        return true;
    };
    const closeNewTab = () => {
        dock.close(NEW_TAB);
        const from = newTabFrom.current;
        const held = newTabHeld.current;
        queueMicrotask(() => {
            held?.focus();
            // The `+` of the group, when `+` opened the tab or what held the focus is gone.
            if (document.activeElement !== held) {
                const add = document.querySelector<HTMLElement>(
                    `[data-dock-group="${from}"] .dock-add`,
                ) ?? document.querySelector<HTMLElement>(".dock-add");
                add?.focus();
            }
        });
    };
    // Closing a Terminal panel ends the shells this session has in it. A layout that leaves
    // the panel out (a preset, a saved layout, the reset) ends nothing.
    const closePanel = (panel: PanelId) => {
        if (terminal_slot_number(panel) === null) {
            dock.close(panel);
        } else {
            terminalDock.close(panel);
        }
    };
    const chooseNewTab = (entry: NewTabEntry) => {
        const panel = entryPanel(entry);
        // A panel that is open in another group shows there, and that group is the one he
        // is in now.
        setFocusedGroup(groupOf(dock.tree, panel) ?? groupOf(dock.tree, NEW_TAB) ?? null);
        dock.choose(panel);
        queueMicrotask(() => {
            document.querySelector<HTMLElement>(`[data-dock-tab="${panel}"]`)?.focus();
        });
        if (entry.kind === "panel") {
            if (entry.fresh) {
                terminalDock.start(panel);
            }
            return;
        }
        if (selected === undefined) {
            return;
        }
        // The address names what he chose, and its deep link shows it. The ask beside it is
        // for an address that already named it.
        if (entry.kind === "pr") {
            setPrFocus((old) => ({ change: entry.change, seq: (old?.seq ?? 0) + 1 }));
            enter(selected, { kind: "pr", change: entry.change });
        } else if (entry.kind === "library") {
            setLibraryAsk((old) => ({
                dir: selected, path: entry.entry.path, seq: (old?.seq ?? 0) + 1,
            }));
            enter(selected, { kind: "library", path: entry.entry.path });
        } else {
            setFileAsk((old) => ({ path: entry.entry.path, seq: (old?.seq ?? 0) + 1 }));
            enter(selected, { kind: "file", path: entry.entry.path });
        }
    };
    const newTabPane = (
        <NewTab
            view={view}
            panels={panelEntries(dock.tree, panelsHidden, terminalDock.addEntries)}
            ask={newTabAsk}
            prs={hasPrs}
            onChoose={chooseNewTab}
            onEnd={terminalDock.end}
            onClose={closeNewTab}
        />
    );
    const panels: Record<BasePanelId, React.ReactNode> = {
        agents: agentsHost,
        library: libraryPane,
        services: servicesPane,
        prs: prsPane,
        // Only the pop-out may place or hide the session's native views while it owns them.
        previews: previewOut ? null : previewsPane,
        terminal: terminalDock.panels["terminal"],
        database: <DatabasePanel view={view} />,
    };
    const routePane = route?.pane === "previews"
        ? previewsPane
        : route?.pane === "agents"
            ? agentsHost
            : sessionsPane;
    // The desktop app zooms the page and says nothing; a browser has its own bubble.
    const zoom = useZoomLine(route === undefined);
    const newBuild = useNewBuild(state.connection, app.draft.text.trim() !== "");
    const machine = state.usage?.machine;
    const hot = machine !== undefined && memoryPastWarn(
        machine.mem_total_bytes - machine.mem_free_bytes,
        machine.mem_total_bytes,
    );
    // The one way to Settings, in the window's bottom-left corner on every screen (the
    // operator, 2026-12-02): the status strip is outside the work area, so no drawer
    // state, layout or maximize removes it. A pop-out window has no work area for the page.
    const status = (
        <footer className="status" data-connection={state.connection}>
            {route === undefined && (
                <button
                    type="button"
                    className="status-settings"
                    aria-label="Settings"
                    title={page?.tab === "settings" ? "Close Settings" : "Settings"}
                    aria-current={page?.tab === "settings" ? "page" : undefined}
                    // Pressed again on its own page, the gear closes it.
                    onClick={() => (page?.tab === "settings"
                        ? closePage()
                        : toPage({ tab: "settings", section: undefined }))}
                >
                    <MachineMark kind="gear" size={14} />
                </button>
            )}
            <StateMark state={CONNECTION_MARKS[state.connection]} />
            <span>daemon: {state.connection}</span>
            {/* The holder is always in the strip: a screen reader hears what comes into it. */}
            <span role="status">
                {newBuild.offered && (
                    <button
                        type="button"
                        className="status-build"
                        title={BUILD_CONTROL_HINT}
                        onClick={newBuild.reload}
                    >
                        <StateMark state="plain" />
                        {BUILD_CONTROL_LABEL}
                    </button>
                )}
            </span>
            {zoom !== null && (
                <span className="status-zoom" title="⌘0 goes back to 100 %">{zoom}</span>
            )}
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
    const home = (
        <ComposerPane
            label="New session"
            form={
                <ComposeForm
                    draft={app.draft}
                    onDraft={app.setDraft}
                    onStart={app.beginStart}
                    error={app.startError}
                    focusAsk={homeAsk}
                    sessions={sessions}
                    onImport={toImport}
                    onAsk={askForProject}
                    settings={state.settings}
                    onSettings={(next) => {
                        void putSettings(next);
                    }}
                />
            }
        >
            <HomeFloor />
        </ComposerPane>
    );
    const pluginPages: PluginPage[] = pluginTabs.map((tab) => ({
        id: tab.id,
        label: tab.label,
        count: tab.count?.(sessions),
        page: <tab.Tab sessions={sessions} selected={cameFrom} onSelect={openSession} />,
    }));
    const drawerPages: DrawerPage[] = [
        {
            id: "projects", label: "Projects", count: projects.length,
            current: page?.tab === "projects" || page?.tab === "import",
            onOpen: () => toPage({ tab: "projects", project: undefined }),
        },
        {
            id: "skills", label: "Skills", count: undefined,
            current: page?.tab === "skills",
            onOpen: () => toPage({ tab: "skills" }),
        },
        ...pluginPages.map((plugin) => ({
            id: plugin.id, label: plugin.label, count: plugin.count,
            current: page?.tab === "plugin" && page.id === plugin.id,
            onOpen: () => toPage({ tab: "plugin", id: plugin.id }),
        })),
    ];
    return (
        <div className="shell">
            <div
                className="window"
                data-drawer={drawer.side}
                data-drawer-hidden={drawerShown ? undefined : ""}
                style={{ gridTemplateColumns: drawerColumns(drawer.side, drawer.space) }}
            >
                <div className="window-session" inert={!inSession}>
                    <ContextBar
                        title={
                            <>
                                <SessionProject view={view} projects={projectNames} />
                                <SessionSwitch
                                    title={view?.summary.session.title ?? app.pending?.title}
                                    sessions={sessions}
                                    current={selected}
                                    onPick={openSession}
                                    openAsk={switcherAsk}
                                />
                            </>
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
                                        tree={dock.layout}
                                        minimized={dock.minimized}
                                        off={panelsHidden}
                                        onApply={dock.apply}
                                        onReset={dock.reset}
                                        onToggle={(panel) => {
                                            if (isOpen(dock.tree, panel)) {
                                                closePanel(panel);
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
                    <div className="layout">
                        <div className="dock-cell">
                            <DockArea
                                tree={dock.tree}
                                maximized={dock.maximized}
                                focused={focusedGroup}
                                minimized={dock.minimized}
                                covered={!inSession}
                                onToggleMin={dock.toggleMin}
                                onNewTab={openNewTab}
                                labels={terminalDock.labels}
                                marks={prsHidden ? { prs: true } : undefined}
                                notice={notice === undefined ? undefined : (
                                    <div className="dock-notice">{notice}</div>
                                )}
                                panels={{
                                    ...pluginPanes,
                                    ...terminalDock.panels,
                                    ...panels,
                                    [NEW_TAB]: newTabPane,
                                }}
                                onActivate={dock.activate}
                                onMove={dock.move}
                                onResize={dock.resizeSplit}
                                onToggleMax={dock.toggleMax}
                                onClose={closePanel}
                                onFocus={setFocusedGroup}
                                onPopOut={popOut}
                                onReset={dock.reset}
                                onPanels={() => {
                                    document.querySelector<HTMLButtonElement>(
                                        "[aria-label=\"Layout\"]",
                                    )?.click();
                                }}
                            />
                        </div>
                    </div>
                </div>
                <Pages
                    page={page}
                    home={home}
                    archive={archivePage}
                    projects={hub}
                    importing={importPage}
                    settings={settingsPage}
                    skills={(
                        <SkillsPage
                            shown={page?.tab === "skills"}
                            jobs={state.jobs}
                            uses={state.skillUses}
                        />
                    )}
                    plugins={pluginPages}
                    onClose={closePage}
                />
                <SessionsDrawer
                    drawer={drawer}
                    hidden={!drawerShown}
                    sessions={sessions}
                    current={inSession ? selected : undefined}
                    changed={app.changed}
                    seen={seen}
                    needs={stripCount(sessions, seen, inSession ? selected : undefined)}
                    // The dock is one layout for every session: a switch from the drawer
                    // brings no panel forward.
                    onSelect={(dir) => enter(dir)}
                    onShowPrs={(dir) => {
                        enter(dir);
                        dock.show("prs");
                    }}
                    onArchive={app.archive}
                    archive={{
                        items: archivedRows,
                        onOpen: openArchive,
                        onRestore: restore,
                        onDelete: (dir) => setDeleting(dir),
                    }}
                    pendingTitle={pendingTitle}
                    onNew={() => composeNew({ kind: "list" })}
                    onNewIn={(project) => composeNew({ kind: "group", project })}
                    projects={projectNames}
                    renamed={state.renamed}
                    atHome={page?.tab === "home"}
                    pages={drawerPages}
                    onLeave={() => focusWork(inSession)}
                    searchAsk={searchAsk}
                />
            </div>
            {status}
            {deletingEntry !== undefined && (
                <DeleteArchiveDialog
                    entry={deletingEntry}
                    onCancel={() => setDeleting(undefined)}
                    onDelete={() => {
                        const dir = deletingEntry.view.summary.dir;
                        deleteArchive(dir).then(() => {
                            setDeleting(undefined);
                            if (archiveDir === dir) {
                                toPage(HOME);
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

/**
 * Moves the focus from the drawer back to the work: the dock's tab in a session, else the
 * first control of the page that shows (on Home, the start box).
 */
function focusWork(inSession: boolean): void {
    const tab = "[role=\"tab\"]";
    const goal = inSession
        ? document.querySelector<HTMLElement>(
            `.dock-group[data-focused] ${tab}[aria-selected="true"]`,
        ) ?? document.querySelector<HTMLElement>(`.dock-group ${tab}`)
        : document.querySelector<HTMLElement>(
            ".page:not([hidden]) :is(textarea, input, button, a[href])",
        );
    goal?.focus();
}

function archiveEntryOf(entries: ArchiveEntry[], dir: string): ArchiveEntry | undefined {
    return entries.find((entry) => entry.view.summary.dir === dir);
}

/** Full-pane rendered project library reader opened from a project's page. */
function ProjectLibraryPage(props: {
    name: string;
    path: string;
    onNavigate: (path: string) => void;
    onClose: () => void;
}) {
    const loaded = useLoaded(`${props.name}#detail-lib`, (signal) =>
        fetchProjectDetail(props.name, signal));
    const place = loaded.value?.summary.library;
    const asks = useRef(0);
    const seq = useRef({ path: "", n: 0 });
    if (seq.current.path !== props.path) {
        asks.current += 1;
        seq.current = { path: props.path, n: asks.current };
    }
    return (
        <section className="pane cv-page" aria-label={`Library of ${props.name}`}>
            <div className="sf">
                {loaded.error !== null && <p className="needs-human sf-empty">{loaded.error}</p>}
                {loaded.error === null && loaded.value !== undefined && place === undefined && (
                    <p className="muted sf-empty">{props.name} has no project library.</p>
                )}
                {place !== undefined && (
                    <ProjectLibrary
                        base={projectLibraryBase(props.name)}
                        place={place}
                        source={place.repo === null ? "private" : "main"}
                        session={null}
                        request={{ path: props.path, seq: seq.current.n }}
                        publish={place.repo === null
                            && (loaded.value?.project.repos.length ?? 0) > 0
                            ? { project: props.name, repos: loaded.value?.project.repos ?? [] }
                            : undefined}
                        backLabel={`Back to ${props.name}`}
                        onClose={props.onClose}
                        onNavigate={props.onNavigate}
                    />
                )}
            </div>
        </section>
    );
}

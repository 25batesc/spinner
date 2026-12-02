// What the window looks at, and the runner of its actions: the level and the place (the
// hash of the URL, `route.ts`), the session the dock holds, the composer's draft, a session
// that is being made, and the sessions that are leaving. `App` draws from what this
// answers. A pop-out window (`?pane=`) shares it and has no levels.
import { useEffect, useState } from "react";

import type { PaneName } from "@spinner/protocol";

import { postAction } from "./events-client.ts";
import { focusedDir, loadFocus, saveFocus, type Focus } from "./focus.ts";
import {
    formatRoute, MAIN_ROUTE, SESSIONS_PAGE,
    type Level, type MainPage, type SessionOpen,
} from "./route.ts";
import { daemonSentence } from "./session-cards.ts";
import {
    EMPTY_DRAFT, loadLastProject, saveLastProject, type ComposeDraft,
} from "./SessionForms.tsx";
import { loadSeen, markSeen, saveSeen, type Seen } from "./sidebar.ts";
import { needsHuman, runningJob, sortedSessions, type UiState } from "./state.ts";
import { useRoute } from "./useRoute.ts";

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

/** View state and the action runner, shared by the main window and a pane route. */
export function useAppState(state: UiState, paneRoute: PaneRoute | undefined) {
    // The daemon never sends which session or job the operator looks at. The main window
    // keeps its place in the hash of its URL (`route.ts`) and remembers the session it was
    // in last across a reload (`focus.ts`); a pane route takes its session from its URL.
    const inRoute = paneRoute !== undefined;
    const [route, go] = useRoute();
    const [focus, setFocus] = useState<Focus>(() =>
        paneRoute === undefined
            ? loadFocus(windowStorage())
            : { session: paneRoute.session },
    );
    useEffect(() => {
        if (!inRoute) {
            saveFocus(windowStorage(), focus);
        }
    }, [focus, inRoute]);
    // The agents pane's picked agent lives here, so a created session can open on its lead.
    const [agentPicked, setAgentPicked] = useState<string | undefined>(undefined);
    // The needs-you lines the operator has looked at: the drawer's strip counts the rest.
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
    // Sessions whose archive was confirmed: they leave every list at once, so the operator
    // never looks at a row that is going away. A close that fails brings its row back.
    const [leaving, setLeaving] = useState<readonly string[]>([]);
    const stay = (dir: string) => setLeaving((old) => old.filter((entry) => entry !== dir));
    const failedClose = leaving.find((dir) => Object.values(state.jobs).some((job) => (
        job.action === "close" && job.session === dir && job.state === "failed"
    )));
    useEffect(() => {
        if (failedClose !== undefined) {
            stay(failedClose);
        }
    }, [failedClose]);

    const sessions = sortedSessions(state).filter(([dir]) => !leaving.includes(dir));
    // Start was pressed: the window is inside the session that is being made, on its
    // creating view, before the session has a directory to name in the address.
    const starting = pending !== null;
    const level: Level = inRoute || starting ? "session" : route.level;
    // The session the dock holds. Under the main view it is the one he was in last, so the
    // way back in finds the chat as he left it.
    const wanted = inRoute
        ? focusedDir(focus, sessions)
        : pending !== null
            ? pending.dir ?? undefined
            : route.level === "session" ? route.dir : focus.session;
    const selected = wanted !== undefined && sessions.some(([dir]) => dir === wanted)
        ? wanted
        : undefined;
    const view = selected === undefined ? undefined : state.sessions[selected];
    const enter = (dir: string, open?: SessionOpen) => {
        setFocus({ session: dir });
        if (!inRoute) {
            go({ level: "session", dir, open });
        }
    };
    // The page the main view shows, also while a session covers it: the last one he was on.
    const [mainPage, setMainPage] = useState<MainPage>(
        route.level === "main" ? route.page : SESSIONS_PAGE,
    );
    const routeKey = formatRoute(route);
    useEffect(() => {
        if (route.level === "main") {
            setMainPage(route.page);
        } else {
            setFocus({ session: route.dir });
        }
        // `routeKey` stands for `route`, which is a new object at each move.
    }, [routeKey]);
    const toMain = (page: MainPage = mainPage) => go({ level: "main", page });
    // A session the address names that is not there (archived, deleted, a stale link)
    // leaves for the main view once the sessions are known.
    const gone = !inRoute && !starting && state.loaded && route.level === "session"
        && state.sessions[route.dir] === undefined;
    useEffect(() => {
        if (gone) {
            go(MAIN_ROUTE);
        }
    }, [gone]);
    // The session's needs-you line counts as seen while the operator is in the session.
    const looking = level === "session" ? selected : undefined;
    useEffect(() => {
        if (looking !== undefined) {
            setSeen((old) => markSeen(old, looking, view));
        }
    }, [looking, view === undefined ? null : needsHuman(view)]);
    const busy = selected !== undefined && runningJob(state, selected) !== undefined;
    const job = watched === undefined ? undefined : state.jobs[watched];

    // The session directory appears before the lead exists. The address names it then. The
    // creating view stays until the lead is in the session, not merely until the row exists.
    useEffect(() => {
        const dir = pending?.dir;
        const created = dir === null || dir === undefined ? undefined : state.sessions[dir];
        if (dir === null || dir === undefined || created === undefined) {
            return;
        }
        enter(dir);
        // The composer did its work: the way back out leads to the rows, not to it.
        setMainPage(SESSIONS_PAGE);
        if (!created.agents_running.includes("lead")) {
            return;
        }
        setDraft((old) => ({ ...EMPTY_DRAFT, project: old.project }));
        setPending(null);
        setAgentPicked("lead");
    }, [pending?.dir, state.sessions]);
    useEffect(() => {
        if (pending === null || job?.state !== "failed") {
            return;
        }
        // A job that failed after it made the session leaves the window in the session: the
        // Agents panel shows the error there. Without a session the window is back at the
        // composer. His text stays in the draft either way.
        const dir = pending.dir;
        setPending(null);
        if (dir !== null && state.sessions[dir] !== undefined) {
            return;
        }
        setStartError(job.error ?? "The session was not created.");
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
        postAction("/sessions", body).then(
            (accepted) => {
                setWatched(accepted.id);
                setPending((old) => old === null ? null : { ...old, dir: accepted.session });
            },
            (failure: unknown) => {
                setPending(null);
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
    // The confirmed `archive` (s038) runs the `close` job. Archiving the session he is in
    // lands on the main view (his answer of 2026-12-01), with that row gone.
    const archive = (dir: string) => {
        setLeaving((old) => [...old, dir]);
        if (dir === selected && level === "session" && !inRoute) {
            go(MAIN_ROUTE);
        }
        setActionError(null);
        postAction(`/sessions/${dir}/close`).then(
            (accepted) => setWatched(accepted.id),
            (failure: unknown) => {
                stay(dir);
                setActionError(String(failure));
            },
        );
    };
    return {
        sessions, selected, view, busy, run, job, actionError, dismiss,
        focus, level, route, mainPage, enter, toMain, starting,
        setActionError, draft, setDraft, seen,
        agentPicked, setAgentPicked, archive,
        pending, startError, beginStart,
    };
}

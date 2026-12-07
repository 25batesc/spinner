// What the window looks at, and the runner of its actions: the place (the hash of the URL,
// `route.ts`), the session the dock holds, the start box's draft, a session that is being
// made, and the sessions that are leaving. `App` draws from what this answers. A pop-out
// window (`?pane=`) shares it and has no place of its own.
import { useEffect, useRef, useState } from "react";

import type { PaneName } from "@spinner/protocol";

import {
    loadChanged, mergeChanged, recordChange, saveChanged, type Changed,
} from "./changed.ts";
import { postAction } from "./events-client.ts";
import { focusedDir, loadFocus, saveFocus, type Focus } from "./focus.ts";
import { saveLastSession } from "./last-session.ts";
import {
    formatRoute, HOME_ROUTE, liveRoute, renamedRoute, type Page, type SessionOpen,
} from "./route.ts";
import { daemonSentence } from "./session-cards.ts";
import { onSessionChange } from "./session-writes.ts";
import { EMPTY_DRAFT, type ComposeDraft } from "./SessionForms.tsx";
import { loadSeen, markSeen, saveSeen, type Seen } from "./sidebar.ts";
import { needsHuman, runningJob, sortedSessions, type UiState } from "./state.ts";
import { storageOrUndefined } from "./useDock.ts";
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
    // When he last changed something in each session: the order of the list's rows.
    const [changed, setChanged] = useState<Changed>(
        () => (inRoute ? {} : loadChanged(storageOrUndefined())),
    );
    useEffect(() => {
        if (!inRoute) {
            saveChanged(storageOrUndefined(), changed);
        }
    }, [changed, inRoute]);
    const [route, go] = useRoute(!inRoute);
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
    const [draft, setDraft] = useState<ComposeDraft>(EMPTY_DRAFT);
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

    // Once the daemon closed it, a session is out of the lists by itself: it is forgotten
    // here, so that a restore from the archive shows it again.
    const closed = leaving.find((dir) => state.loaded && state.sessions[dir] === undefined);
    useEffect(() => {
        if (closed !== undefined) {
            stay(closed);
        }
    }, [closed]);

    const sessions = sortedSessions(state).filter(([dir]) => !leaving.includes(dir));
    // A write he makes to a session is a change in it (`session-writes.ts`), and so is the
    // start of a new one. Opening a session is not: the list's order is his work, not his
    // looks. The listener outlives a render, so it reads the live sessions through a ref.
    const live = useRef<readonly string[]>([]);
    live.current = sessions.map(([dir]) => dir);
    const markChanged = (dir: string) => setChanged((old) => recordChange(
        mergeChanged(old, loadChanged(storageOrUndefined())), dir, new Date(), live.current,
    ));
    useEffect(() => (inRoute ? undefined : onSessionChange(markChanged)), [inRoute]);
    // Start was pressed: the window is inside the session that is being made, on its
    // creating view, before the session has a directory to name in the address.
    const starting = pending !== null;
    // The work area shows a session's dock; false on Home and on a page.
    const inSession = inRoute || starting || route.show === "session";
    // The session the dock holds. Under Home or a page it is the one he was in last, so
    // the way back in finds the chat as he left it.
    const wanted = inRoute
        ? focusedDir(focus, sessions)
        : pending !== null
            ? pending.dir ?? undefined
            : route.show === "session" ? route.dir : focus.session;
    const selected = wanted !== undefined && sessions.some(([dir]) => dir === wanted)
        ? wanted
        : undefined;
    const view = selected === undefined ? undefined : state.sessions[selected];
    // `replace` is for an address that named something the session does not have.
    const enter = (dir: string, open?: SessionOpen, replace = false) => {
        setFocus({ session: dir });
        if (!inRoute) {
            go({ show: "session", dir, open }, replace);
        }
    };
    const routeKey = formatRoute(route);
    useEffect(() => {
        if (route.show === "session") {
            setFocus({ session: route.dir });
        }
        // `routeKey` stands for `route`, which is a new object at each move.
    }, [routeKey]);
    const toPage = (page: Page) => go({ show: "page", page });
    // A session the address names that is not there (archived, deleted, a stale link)
    // leaves for Home once the sessions are known. So does a launch into a session that
    // is gone. The stale address is replaced: Back must not return to it.
    const gone = !inRoute && !starting && state.loaded
        && liveRoute(route, Object.keys(state.sessions)) !== route;
    useEffect(() => {
        if (gone) {
            go(HOME_ROUTE, true);
        }
    }, [gone]);
    // A project was renamed: the window's page of the old name is the page of the new one.
    // The stale address is replaced, so Back does not return to a page that is an error.
    const followRename = (from: string, to: string) => {
        const next = renamedRoute(route, from, to);
        if (next !== route) {
            go(next, true);
        }
    };
    // A rename made in any window. The start box's choice of the project names its file
    // where it is now.
    const { renamed } = state;
    useEffect(() => {
        if (renamed === null) {
            return;
        }
        followRename(renamed.from, renamed.to);
        const { from_path, to_path } = renamed;
        setDraft((old) => (old.project === from_path ? { ...old, project: to_path } : old));
    }, [renamed]);
    // The session's needs-you line counts as seen while the operator is in the session.
    const looking = inSession ? selected : undefined;
    useEffect(() => {
        if (looking !== undefined) {
            setSeen((old) => markSeen(old, looking, view));
        }
    }, [looking, view === undefined ? null : needsHuman(view)]);
    // An entry into a session, by any way (its row, the strip, the switcher, `⌘J`, a
    // notification, a link, a reload inside it), makes it the one the next launch starts
    // in. It does not move its row: only a change does.
    useEffect(() => {
        if (looking !== undefined && !inRoute) {
            saveLastSession(storageOrUndefined(), looking, new Date());
        }
    }, [looking]);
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
        if (!created.agents_running.includes("lead")) {
            return;
        }
        setDraft(EMPTY_DRAFT);
        setPending(null);
        setAgentPicked("lead");
    }, [pending?.dir, state.sessions]);
    // A session he starts is changed at that moment. The record keeps live sessions only,
    // so the moment is when its row is there: it stands first from its first render.
    const started = pending?.dir ?? undefined;
    const startedLive = started !== undefined && state.sessions[started] !== undefined;
    useEffect(() => {
        if (started !== undefined && startedLive) {
            markChanged(started);
        }
    }, [started, startedLive]);
    useEffect(() => {
        if (pending === null || job?.state !== "failed") {
            return;
        }
        // A job that failed after it made the session leaves the window in the session: the
        // Agents panel shows the error there. Without a session the window is back at Home.
        // His text stays in the draft either way.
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
    // `text` is what the creating view shows: the draft, or a message a page wrote.
    const beginStart = (body: unknown, title: string, text: string = draft.text) => {
        setStartError(null);
        // The job he watched before is not this start's: its session must not be taken for
        // the new one while the daemon has not answered.
        setWatched(undefined);
        setPending({ title, text, dir: null });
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
    // lands on Home, with that row gone.
    const archive = (dir: string) => {
        setLeaving((old) => [...old, dir]);
        if (dir === selected && inSession && !inRoute) {
            go(HOME_ROUTE);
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
        focus, inSession, route, enter, toPage, followRename, starting,
        setActionError, draft, setDraft, seen, changed,
        agentPicked, setAgentPicked, archive,
        pending, startError, beginStart,
    };
}

// The Agents panel: the chat, full width, with the agent list in a menu on the profile
// head. Library and Services are their own dock panels.
import { useMemo, useRef, useState } from "react";

import { agentRows, headState, rowOf, type RowAction } from "./agent-rows.ts";
import { agentLabel } from "./agent-view.ts";
import { codeReposOf, worktreeState } from "./code-view.ts";
import {
    AddAgent, AgentChat, CommandRunnerContext, SessionFileLinksContext, type CommandRunner,
    type SessionFileLinks,
} from "./AgentChat.tsx";
import { ProfileHead } from "./AgentRows.tsx";
import { postAgent } from "./events-client.ts";
import { ContextTab } from "./ContextTab.tsx";
import { runningIndicator } from "./goldfish.ts";
import { GoldfishTranscript } from "./GoldfishTranscript.tsx";
import { fetchMissionView, useLoaded } from "./remote.ts";
import { useMinuteClock } from "./SessionsPane.tsx";
import type { Revisions } from "./state.ts";
import { Tabs } from "./Tabs.tsx";
import type { ChatState } from "./transcript-sync.ts";
import type { Transcript } from "./transcript.ts";
import { setSpendLimit } from "./remote.ts";
import { SpendPause } from "./SpendPause.tsx";
import {
    LEAD_NAME,
    type AgentTranscriptResponse,
    type MissionView,
    type SessionView,
} from "@spinner/protocol";

import type { RunAction } from "./SessionForms.tsx";

export interface AgentsPaneProps {
    view: SessionView | undefined;
    run: RunAction;
    /** Each agent's chat, by agent name, for the selected session. */
    chats: Record<string, ChatState>;
    /** Puts a page of an agent's transcript, fetched by its chat, into the store. */
    onPage: (agent: string, page: AgentTranscriptResponse) => void;
    revisions: Revisions;
    /** The structured mission from the last `mission.changed`, for the agent rows. */
    mission: MissionView | undefined;
    /** A file named in the chat: the dock activates Library and opens it. */
    onOpenFile?: ((path: string) => void) | undefined;
    /** A private library file named in the chat: activates Library's `Project` root. */
    onOpenLibrary?: ((path: string) => void) | undefined;
    /**
     * `Run` beside a command an agent wrote: a new Terminal panel whose shell starts in the
     * agent's place (`repo`) and gets the command. Absent where no Terminal panel can open.
     */
    onRunCommand?: ((command: string, repo: string | undefined) => void) | undefined;
    /** Why no command can run now; null when one can. */
    runOff: string | null;
    picked: string | undefined;
    onPicked: (name: string | undefined) => void;
    /** Where a failed row action goes: the job notice, as a failed job's error does. */
    onError: (message: string) => void;
}

function agentBase(dir: string, agent: string): string {
    return `/sessions/${dir}/agents/${agent}`;
}

/** A row action on its existing route: a resume adds the agent again. */
function postAction(dir: string, name: string, action: RowAction): Promise<void> {
    if (action === "resume") {
        return postAgent(`/sessions/${dir}/agents`, { name });
    }
    return postAgent(`${agentBase(dir, name)}/${action}`, {});
}

const AGENT_TABS = ["chat", "context"] as const;

/** The transcript of each chat, for the agent rows. */
function transcriptsOf(chats: Record<string, ChatState>): Record<string, Transcript> {
    return Object.fromEntries(Object.entries(chats).map(([name, chat]) => [name, chat.transcript]));
}

export function AgentsPane(props: AgentsPaneProps) {
    const { view, run, chats, onPage, revisions, mission } = props;
    const transcripts = useMemo(() => transcriptsOf(chats), [chats]);
    const { picked } = props;
    const chat = useRef<HTMLDivElement | null>(null);
    const setPicked = props.onPicked;
    // An agent shows as its chat; `context` is a look at what it was started with.
    const [agentTab, setAgentTab] = useState<string>(AGENT_TABS[0]);
    // The `+` chip at the end of the agent row: the add-agent form as the pane's view.
    const [adding, setAdding] = useState(false);
    // The picked subagent row, per session: its transcript replaces the agent's tabs until an
    // agent row or `+ add agent` is picked.
    const [fish, setFish] = useState<{ run: string; step: number; dir: string } | null>(null);
    // A session file an agent names in the chat opens in the Files view. The ask names its
    // session, so it is not carried into the next session the pane shows. The context's
    // value changes only with the session: a new one would render every message again.
    const sessionPath = view?.summary.path;
    const sessionDir = view?.summary.dir;
    const openFile = props.onOpenFile;
    const openLibrary = props.onOpenLibrary;
    const library = view?.library;
    const privateLibraryPath = library?.source === "private"
        ? (library.agent_path ?? undefined)
        : undefined;
    const codeState = view === undefined || codeReposOf(view).length === 0
        ? null
        : worktreeState(view);
    const fileLinks = useMemo<SessionFileLinks | null>(() => {
        if (sessionPath === undefined || sessionDir === undefined || openFile === undefined) {
            return null;
        }
        const code = codeState === null
            ? null
            : { dir: sessionDir, sessionPath, state: codeState, library };
        return { path: sessionPath, open: openFile, openLibrary, privateLibraryPath, code };
    }, [
        sessionPath, sessionDir, openFile, openLibrary, privateLibraryPath, codeState,
        library?.repo, library?.path,
    ]);
    const fishView = fish === null || fish.dir !== view?.summary.dir
        ? undefined
        : (view.subagents ?? []).find((item) => item.run === fish.run && item.step === fish.step);
    const showsFish = !adding && fishView !== undefined;
    const session = view?.summary.session;
    const names = session === undefined ? [] : Object.keys(session.agents);
    const selected = picked !== undefined && names.includes(picked) ? picked : names[0];
    const agent = selected === undefined ? undefined : session?.agents[selected];
    // The rows' Roster fallback: the last `mission.changed`, else the mission read once per
    // session and revision, so a reload shows what each agent said it does.
    const missionDir = mission === undefined ? view?.summary.dir : undefined;
    const loadedMission = useLoaded(`${missionDir ?? ""}#${revisions.mission}#roster`, (signal) =>
        missionDir === undefined
            ? Promise.resolve(undefined)
            : fetchMissionView(missionDir, signal));
    const now = useMinuteClock();
    const roster = (mission ?? loadedMission.value)?.roster ?? [];
    // The profiles: every agent as a row, and the one in focus, whose chat the card wraps.
    const groups = useMemo(
        () => (view === undefined ? [] : agentRows(view, transcripts, roster, now)),
        [view, transcripts, roster, now],
    );
    let focusKey: string | null = null;
    if (!adding) {
        if (fishView !== undefined) {
            focusKey = `fish:${fishView.run}/${fishView.step}`;
        } else if (selected !== undefined) {
            focusKey = `agent:${selected}`;
        }
    }
    const focus = rowOf(groups, focusKey);
    const head = focus === null || view === undefined ? null : headState(focus, view);
    const running = view === undefined || focus?.role !== "lead"
        ? null
        : runningIndicator(view, now.getTime());
    const showsAgent = !adding && !showsFish && agent !== undefined && selected !== undefined;
    // The chat's `Run` starts its shell in the place of the agent whose chat it is.
    const { onRunCommand, runOff } = props;
    const repo = agent?.repo;
    const runner = useMemo<CommandRunner | null>(() => (
        onRunCommand === undefined
            ? null
            : { off: runOff, run: (command) => onRunCommand(command, repo) }
    ), [onRunCommand, runOff, repo]);

    return (
        <section className="pane agents-pane" aria-label="Agents">
            {view !== undefined && (
                <SpendPause
                    view={view}
                    onSet={(limit) => {
                        void setSpendLimit(view.summary.dir, limit).catch((error: Error) => {
                            props.onError(error.message);
                        });
                    }}
                />
            )}
            <div className="chat" ref={chat}>
                <SessionFileLinksContext.Provider value={fileLinks}>
                <div className="agents-view">
                    {view === undefined ? (
                        <p className="ui-empty">No session selected.</p>
                    ) : (
                        <section
                            className="profile"
                            data-empty={focus === null}
                            aria-label={focus === null ? "Agent" : agentLabel(focus.name)}
                        >
                                <ProfileHead
                                    row={focus}
                                    groups={groups}
                                    head={head}
                                    running={running}
                                    empty={adding ? "New agent" : "This session has no agents."}
                                    onPick={(target) => {
                                        const dir = view.summary.dir;
                                        setAdding(false);
                                        if (target.kind === "agent") {
                                            setPicked(target.name);
                                            setFish(null);
                                        } else {
                                            setFish({ run: target.run, step: target.step, dir });
                                        }
                                    }}
                                    onAdd={() => {
                                        setAdding(true);
                                        setFish(null);
                                    }}
                                    onAction={(name, action) => {
                                        if (action === "resume") {
                                            setPicked(name);
                                            setAdding(false);
                                            setFish(null);
                                        }
                                        return postAction(view.summary.dir, name, action)
                                            .catch((failure: unknown) =>
                                                props.onError(String(failure)));
                                    }}
                                >
                                    {showsAgent && (
                                        <Tabs
                                            variant="sub"
                                            labels={[...AGENT_TABS]}
                                            selected={agentTab}
                                            onSelect={setAgentTab}
                                        />
                                    )}
                                </ProfileHead>
                                <div className="profile-body">
                                    {!adding && fishView !== undefined && (
                                        <GoldfishTranscript
                                            dir={view.summary.dir}
                                            view={fishView}
                                        />
                                    )}
                                    {adding && (
                                        <AddAgent
                                            view={view}
                                            run={run}
                                            onDone={(name) => {
                                                setPicked(name);
                                                setAdding(false);
                                            }}
                                            onCancel={() => setAdding(false)}
                                        />
                                    )}
                                    {showsAgent && agentTab === "context" && (
                                        <ContextTab
                                            base={agentBase(view.summary.dir, selected)}
                                            revision={agent.process}
                                        />
                                    )}
                                    {showsAgent && agentTab !== "context" && (
                                        <CommandRunnerContext.Provider value={runner}>
                                        <AgentChat
                                            view={view}
                                            agent={selected}
                                            chat={chats[selected]}
                                            onPage={onPage}
                                            nowMs={now.getTime()}
                                            subagents={selected === LEAD_NAME
                                                ? (view.subagents ?? [])
                                                : undefined}
                                            onOpenFish={selected === LEAD_NAME
                                                ? (runId, step) => {
                                                    setAdding(false);
                                                    setFish({
                                                        run: runId, step, dir: view.summary.dir,
                                                    });
                                                }
                                                : undefined}
                                        />
                                        </CommandRunnerContext.Provider>
                                    )}
                                </div>
                        </section>
                    )}
                </div>
                </SessionFileLinksContext.Provider>
            </div>
        </section>
    );
}

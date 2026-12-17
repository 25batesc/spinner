import {
    createContext,
    memo,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ClipboardEvent,
    type DragEvent,
    type FormEvent,
    type KeyboardEvent,
    type MouseEvent,
    type ReactNode,
    type RefObject,
} from "react";

import {
    ASSISTANT_NAME,
    type AgentActivity,
    type AgentTranscriptResponse,
    type GoldfishView,
    type ProjectView,
    type SessionView,
    type WaitingOnOperator,
} from "@spinner/protocol";

import {
    CHAT_SHOWN_START,
    CHAT_SHOWN_STEP,
    THINKING,
    THINKING_LEVELS,
    QUIET_HINT_MS,
    SENT_SHOWN_MS_MAX,
    TOOL_RESULT_SHOWN,
    bodyFold,
    boxRows,
    chatBlocks,
    dragsFiles,
    echoEntry,
    endsRefused,
    foldClickCloses,
    idleStepLine,
    idleStepMs,
    imagesLabel,
    lineCount,
    linesNote,
    mergeSubagentBlocks,
    noticeOf,
    noticeOpens,
    operatorAsk,
    SPINNER_SENDER,
    splitPendingNotices,
    messageWithFiles,
    modelLabel,
    quietLine,
    quietMs,
    refusedLine,
    refusedStatus,
    restingLine,
    retryWaitSentence,
    runningCall,
    runningTool,
    sendsOnKey,
    sentLine,
    sleepingSentence,
    stepBegan,
    stepNote,
    slashMatches,
    slashQuery,
    toolSummary,
    toolText,
    turnWithActivity,
    unconfirmedSent,
    windowed,
    type SentMessage,
    withDictation,
    workLabel,
    workingLine,
    type ChatBlock,
    type HandledBlock,
    type LiveTurn,
    type OperatorAsk,
    type RefusedBlock,
    type SlashCommand,
    type WorkItem,
} from "./chat.ts";
import { agentLabel } from "./agent-view.ts";
import {
    QUOTE_CUT_NOTE, quotedMessage, quotedParts, takesQuote, withQuote, type Quote,
} from "./chat-quote.ts";
import { snapTableWidth } from "./chat-table.ts";
import { readDraft, windowDraftStorage, writeDraft } from "./chat-drafts.ts";
import { ChatPrompt } from "./ChatPrompt.tsx";
import { subagentChatLine, subagentGroupLine } from "./goldfish.ts";
import { MachineMark, usePress } from "./MachineMark.tsx";
import { Icon, IconButton } from "./PaneHead.tsx";
import {
    fetchProjects,
    fetchTranscript,
    postAgent,
    postAgentMessage,
} from "./events-client.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { ReplyOffer, textMenu } from "./ReplyOffer.tsx";
import { useLinkMenu } from "./LinkMenu.tsx";
import { StateMark, type MarkState } from "./StateMark.tsx";
import "./chat.css";
import {
    LIBRARY_FILE_ATTR, renderChatMarkdown, RUN_BLOCK_CLASS, RUN_CONTROL_CLASS, SESSION_FILE_ATTR,
} from "./markdown.ts";
import { commandOf } from "./run-command.ts";
import { useCodeLinks, type CodeLinkSource } from "./useCodeLinks.ts";
import {
    fetchContext,
    fetchDefaultBrief,
    postAttachment,
    postUpload,
    useLoaded,
} from "./remote.ts";
import type { RunAction } from "./SessionsPane.tsx";
import { SessionApprovals } from "./Approval.tsx";
import { emptyChat, needsPage, type ChatState } from "./transcript-sync.ts";
import type { Entry, SentState, Transcript } from "./transcript.ts";

/**
 * The session whose agents write the chat: where its files are, and how the pane opens one
 * in the Files view. Null outside a session's pane; a path in a message is then plain text.
 */
export interface SessionFileLinks {
    /** The absolute path of the session directory. */
    path: string;
    open: (file: string) => void;
    /** Opens a file in the session's `Project` root of the Library. */
    openLibrary?: ((path: string) => void) | undefined;
    /** Absolute path of the private project library, when the project uses one. */
    privateLibraryPath?: string | undefined;
    /** What links the repo paths a message names; null in a session with no worktree. */
    code: CodeLinkSource | null;
}

export const SessionFileLinksContext = createContext<SessionFileLinks | null>(null);

/**
 * How a command an agent wrote runs in a terminal of the session. Null where no terminal
 * can open (a panel in a window of its own, a subagent's transcript): a command there is a
 * code block like any other.
 */
export interface CommandRunner {
    /** Why no command can run now; null when one can. */
    off: string | null;
    run: (command: string) => void;
}

export const CommandRunnerContext = createContext<CommandRunner | null>(null);

/** The command of the block whose `Run` holds `target`; null for a click anywhere else. */
function commandAt(target: Element | null): string | null {
    const block = target?.closest(`.${RUN_CONTROL_CLASS}`)?.closest(`.${RUN_BLOCK_CLASS}`);
    const pre = block?.querySelector("pre.code");
    if (pre == null) {
        return null;
    }
    return commandOf(pre.getAttribute("data-lang") ?? "", pre.textContent);
}

/**
 * Snaps every chat table's wrap under `root` to an even integer width so centring inside
 * `.table-slot` never places a medium table's left or right edge on a fractional pixel.
 */
function snapTables(root: Element): void {
    for (const wrap of root.querySelectorAll<HTMLElement>(".table-slot > .table-wrap")) {
        wrap.style.removeProperty("--table-snap");
        const width = wrap.getBoundingClientRect().width;
        if (width > 0) {
            wrap.style.setProperty("--table-snap", `${snapTableWidth(width)}px`);
        }
    }
}

/**
 * The agent's answer as markdown. A session file it names is a link that opens the file in
 * the Files view, and a command it gives has `Run`, which runs it in a new terminal.
 * Memoized: only the message that streams renders again.
 */
const Answer = memo(function Answer({ text, cut = false }: {
    text: string;
    /** Shows the first lines only (`--chat-remark-lines`): a remark under the working line. */
    cut?: boolean;
}) {
    const links = useContext(SessionFileLinksContext);
    const runner = useContext(CommandRunnerContext);
    const root = useRef<HTMLDivElement>(null);
    const off = runner?.off;
    const rendered = useMemo(
        () => renderChatMarkdown(
            text,
            links?.path,
            off === undefined ? undefined : { off },
            links?.privateLibraryPath,
        ),
        [text, links?.path, off, links?.privateLibraryPath],
    );
    // A path of a session repo opens in the Library's `Code` root (or `Project` root for library).
    const html = useCodeLinks(rendered, links?.code ?? null);
    useLayoutEffect(() => {
        if (root.current !== null) {
            snapTables(root.current);
        }
    }, [html]);
    const onClick = (event: MouseEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        const file = target?.closest(`a[${SESSION_FILE_ATTR}]`)?.getAttribute(SESSION_FILE_ATTR);
        if (file != null && links !== null) {
            event.preventDefault();
            links.open(file);
        }
        const libFile = target?.closest(`a[${LIBRARY_FILE_ATTR}]`)?.getAttribute(LIBRARY_FILE_ATTR);
        if (libFile != null && links?.openLibrary !== undefined) {
            event.preventDefault();
            links.openLibrary(libFile);
        }
        const command = commandAt(target);
        if (command !== null && runner !== null) {
            runner.run(command);
        }
    };
    // A right-click on a link offers to open it or copy it (`link-menu.ts`).
    const linkMenu = useLinkMenu({
        sessionPath: links?.path,
        libraryPath: links?.privateLibraryPath,
        openFile: links?.open,
        openLibrary: links?.openLibrary,
    });
    // The HTML passed through DOMPurify in `renderChatMarkdown`.
    return (
        <>
            <div
                ref={root}
                className="md chat-answer"
                data-cut={cut}
                onClick={onClick}
                onContextMenu={linkMenu.onContextMenu}
                dangerouslySetInnerHTML={{ __html: html }}
            />
            {linkMenu.menu}
        </>
    );
});

type ToolEntry = Extract<Entry, { kind: "tool" }>;

/**
 * The status line's mark. A turn that runs is work, so its cutter turns like the session
 * row's; a turn that has been quiet for long is a warning; an agent at rest is plain.
 */
function statusMark(quiet: boolean, working: boolean): MarkState {
    if (quiet) {
        return "seen";
    }
    return working ? "working" : "plain";
}

function ToolMark({ state }: { state: ToolEntry["state"] }) {
    if (state === "ok") {
        return <span className="chat-tool-mark chat-tool-mark-ok" aria-label={state}>✓</span>;
    }
    if (state === "error") {
        return <span className="chat-tool-mark chat-tool-mark-fail" aria-label={state}>×</span>;
    }
    if (state === "interrupted") {
        return (
            <span className="chat-tool-mark">
                <StateMark state="plain" label={state} title={state} />
            </span>
        );
    }
    return (
        <span className="chat-tool-mark">
            <MachineMark kind="blade" motion="run" label={state} />
        </span>
    );
}

/**
 * One level of the chat that opens: a turn's work, a notice, a thought, a tool call. Every
 * depth has the same parts: a head that is the level's one button, and under it, one step
 * in, what the level holds, with the rail down its left side.
 */
interface Level {
    open: boolean;
    /** The head, where Escape puts the focus back. */
    head: RefObject<HTMLButtonElement | null>;
    toggle: () => void;
    /** For the level's own element: Escape on a row of an open level folds that level. */
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
    onRailClick: (event: MouseEvent<HTMLElement>) => void;
    /** For the open level's body: a click on it folds the level after a wait (`bodyFold`). */
    onBodyClick: (event: MouseEvent<HTMLElement>) => void;
    onBodyPress: () => void;
}

function selectedText(): string {
    return window.getSelection()?.toString() ?? "";
}

/** A level's state. It starts folded, and stays as he left it while the transcript grows. */
function useLevel(): Level {
    const [open, setOpen] = useState(false);
    const head = useRef<HTMLButtonElement>(null);
    const [waiting] = useState(() => bodyFold(() => setOpen(false), selectedText));
    useEffect(() => waiting.drop, [waiting]);
    // The head, the rail and Escape act at once, and a fold that waited is theirs to drop.
    const set = (next: boolean) => {
        waiting.drop();
        setOpen(next);
    };
    return {
        open,
        head,
        toggle: () => set(!open),
        onKeyDown: (event) => {
            // A folded level leaves the key to the level it stands in.
            if (event.key === "Escape" && open) {
                event.stopPropagation();
                set(false);
                head.current?.focus();
            }
        },
        onRailClick: (event) => {
            // The rail stands in the body: its click is not the body's as well.
            event.stopPropagation();
            set(false);
        },
        onBodyClick: (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (foldClickCloses(target, selectedText(), event.detail)) {
                // The level that is hit takes the click: a tool call in a turn's work folds alone.
                event.stopPropagation();
                waiting.click();
            }
        },
        onBodyPress: waiting.drop,
    };
}

/**
 * A level's head: the sign, then the row's words. The sign stands first at every depth and
 * turns when the level is open; the style sheet reads that from `aria-expanded`.
 */
function LevelHead({ level, className, title, children }: {
    level: Level;
    className: string;
    title?: string;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            ref={level.head}
            className={`chat-level-head ${className}`}
            aria-expanded={level.open}
            onClick={level.toggle}
            title={title}
        >
            <span className="chat-fold" aria-hidden="true">›</span>
            {children}
        </button>
    );
}

/**
 * What an open level holds, with its rail: the line that says where the level ends. A click
 * on the rail folds the level at once. A click on the body folds it too, after the wait that
 * tells a click from a double click, so he can select the text there. The keyboard and a
 * screen reader have the head.
 */
function LevelBody({ level, children }: { level: Level; children: ReactNode }) {
    return (
        <div
            className="chat-level-body"
            onClick={level.onBodyClick}
            onMouseDown={level.onBodyPress}
        >
            <span className="chat-rail" aria-hidden="true" onClick={level.onRailClick} />
            {children}
        </div>
    );
}

/**
 * One tool call: the sign, a state mark, the name, what it acts on, and how long its output
 * is. It opens to its arguments and its output (5.2).
 */
function ToolRow({ entry }: { entry: ToolEntry }) {
    const level = useLevel();
    const [whole, setWhole] = useState(false);
    const result = toolText(entry.result);
    const cut = !whole && result.length > TOOL_RESULT_SHOWN;
    const lines = linesNote(result);
    return (
        <li className="chat-tool" data-state={entry.state} onKeyDown={level.onKeyDown}>
            <LevelHead level={level} className="chat-tool-head">
                <ToolMark state={entry.state} />
                <code className="chat-tool-name">{entry.name}</code>
                <span className="chat-tool-summary">{toolSummary(entry)}</span>
                {entry.state === "interrupted" && <span className="muted">interrupted</span>}
                {lines !== "" && <span className="chat-level-count">{lines}</span>}
            </LevelHead>
            {level.open && (
                <LevelBody level={level}>
                    <div className="chat-tool-body">
                        <pre className="chat-tool-args">{toolText(entry.args)}</pre>
                        {result !== "" && (
                            <pre className="chat-tool-result">
                                {cut ? `${result.slice(0, TOOL_RESULT_SHOWN)}…` : result}
                            </pre>
                        )}
                        {cut && (
                            <button type="button" className="link" onClick={() => setWhole(true)}>
                                show all ({result.length} characters)
                            </button>
                        )}
                        {entry.state === "running" && <span className="muted">running…</span>}
                        {entry.state === "interrupted" && (
                            <span className="muted">interrupted</span>
                        )}
                    </div>
                </LevelBody>
            )}
        </li>
    );
}

/**
 * A thought of the agent inside a turn's work. One line is a plain row. A longer one folds
 * to its first line and opens to the whole; its head then names it, so no line is said twice.
 */
function Thought({ text }: { text: string }) {
    const level = useLevel();
    if (lineCount(text) < 2) {
        return <li className="chat-level-plain chat-work-thought">{text}</li>;
    }
    return (
        <li className="chat-thought" onKeyDown={level.onKeyDown}>
            <LevelHead level={level} className="chat-thought-head">
                <span className="chat-work-label">
                    {level.open ? THINKING : text.split("\n")[0]}
                </span>
                <span className="chat-level-count">{linesNote(text)}</span>
            </LevelHead>
            {level.open && (
                <LevelBody level={level}>
                    <div className="chat-work-thought">{text}</div>
                </LevelBody>
            )}
        </li>
    );
}

type WorkBlock = Extract<ChatBlock, { kind: "work" }>;

/** One thing the agent did inside a turn: its thought, a remark, or a tool call. */
function WorkItemView({ item }: { item: WorkItem }) {
    if (item.kind === "tool") {
        return <ToolRow entry={item.entry} />;
    }
    if (item.kind === "thinking") {
        return <Thought text={item.text} />;
    }
    return (
        <li className="chat-level-plain chat-work-remark">
            <Answer text={item.text} />
        </li>
    );
}

/** How often a line with a clock in it reads the time. */
const CLOCK_TICK_MS = 1000;

/**
 * The line of a turn that runs (`workingLine`). It reads the clock itself, each second, so
 * the time passes without the chat around it being drawn again.
 */
function WorkingLine({ turn }: { turn: LiveTurn }) {
    const now = useClock(true, CLOCK_TICK_MS);
    const { activity } = useContext(RunningStepContext);
    const known = turnWithActivity(turn, activity);
    // pi waits before it tries a failed model call again: the line says that, not `thinking`.
    const shown = { ...known, doing: retryWaitSentence(activity, now) ?? known.doing };
    const step = stepNote(shown, now);
    return (
        <>
            <span className="chat-work-label">{workingLine(shown, now)}</span>
            {step !== "" && <span className="chat-work-step">· {step}</span>}
        </>
    );
}

/**
 * A turn's work, folded to one line (`Worked for 2m 29s · 14 steps`); it opens to the
 * thoughts and the tool calls. The group of a turn that runs is its working line, which is
 * a plain row until the turn has done something to show.
 */
function WorkGroup({ block }: { block: WorkBlock }) {
    const level = useLevel();
    const live = block.live;
    const row = (
        <>
            {live !== null && <StateMark state="working" />}
            {live === null
                ? <span className="chat-work-label">{workLabel(block)}</span>
                : <WorkingLine turn={live} />}
        </>
    );
    return (
        <li
            className="chat-work"
            data-live={live !== null}
            data-failed={block.failed > 0}
            onKeyDown={level.onKeyDown}
        >
            {block.items.length === 0
                ? <div className="chat-level-plain chat-work-head">{row}</div>
                : <LevelHead level={level} className="chat-work-head">{row}</LevelHead>}
            {level.open && (
                <LevelBody level={level}>
                    <ul className="chat-work-items">
                        {block.items.map((item) => <WorkItemView key={item.key} item={item} />)}
                    </ul>
                </LevelBody>
            )}
        </li>
    );
}

/**
 * Who a message that is not the operator's came from, as the chat marks it: a bolt in amber
 * for Spinner's own pings, a speech bubble in violet for another agent's message. The mark
 * and the colour say which at a glance; the name follows.
 */
function NoticeMark({ from }: { from: string }) {
    const spinner = from === SPINNER_SENDER;
    return (
        <>
            <span className="chat-from-icon" aria-hidden="true">
                <Icon name={spinner ? "ping" : "comment"} />
            </span>
            <span className="chat-from-name">{spinner ? SPINNER_SENDER : agentLabel(from)}</span>
        </>
    );
}

function noticeKind(from: string): "spinner" | "agent" {
    return from === SPINNER_SENDER ? "spinner" : "agent";
}

/**
 * A message the agent got from Spinner or from another agent while a turn ran: one line
 * that names the sender. It opens to the whole text when that is more than the line. It is
 * not the operator's, so it is not a bubble.
 */
function SpinnerNotice({ text }: { text: string }) {
    const level = useLevel();
    const whole = text.trim();
    const notice = noticeOf(text);
    const from = notice?.from ?? SPINNER_SENDER;
    const line = notice?.line ?? (whole.split("\n")[0] ?? "");
    const lines = linesNote(whole);
    const title = "Sent to the agent, not by you";
    const row = (
        <>
            <NoticeMark from={from} />
            <span className="chat-work-label">{line}</span>
        </>
    );
    if (!noticeOpens(whole, line)) {
        return (
            <li className="chat-notice" data-from={noticeKind(from)}>
                <div className="chat-level-plain chat-work-head" title={title}>{row}</div>
            </li>
        );
    }
    return (
        <li className="chat-notice" data-from={noticeKind(from)} onKeyDown={level.onKeyDown}>
            <LevelHead level={level} className="chat-work-head" title={title}>
                {row}
                {lines !== "" && <span className="chat-level-count">{lines}</span>}
            </LevelHead>
            {level.open && (
                <LevelBody level={level}>
                    <div className="chat-notice-text">{whole}</div>
                </LevelBody>
            )}
        </li>
    );
}

/**
 * A turn that Spinner or another agent started: the message's one line, then the agent's
 * brief of what it did. It opens to the message, the work and the whole answer. A brief
 * that starts with `Needs you:` shows whole and formatted, so its commands can be read
 * and run without opening the turn.
 */
function HandledTurn({ block, who }: { block: HandledBlock; who: string }) {
    const level = useLevel();
    const steps = block.steps === 0 ? "" : `${block.steps} step${block.steps === 1 ? "" : "s"}`;
    return (
        <li
            className="chat-notice chat-handled"
            data-from={noticeKind(block.from)}
            onKeyDown={level.onKeyDown}
        >
            <LevelHead
                level={level}
                className="chat-work-head"
                title={`Not from you: ${who} handled it.`}
            >
                {block.live && <StateMark state="working" />}
                <NoticeMark from={block.from} />
                <span className="chat-work-label">{block.line}</span>
                {steps !== "" && <span className="chat-level-count">{steps}</span>}
            </LevelHead>
            {!level.open && block.needs !== "" && (
                <div className="chat-handled-needs">
                    <Answer text={block.needs} />
                </div>
            )}
            {!level.open && block.needs === "" && block.brief !== "" && (
                <div className="chat-handled-brief">
                    <span className="chat-handled-who">{who}:</span> {block.brief}
                    {block.clipped ? "…" : ""}
                </div>
            )}
            {level.open && (
                <LevelBody level={level}>
                    <div className="chat-notice-text">{block.text}</div>
                    <ol className="chat-list">
                        {block.blocks.map((inner) => (
                            <BlockView key={`${inner.kind}-${inner.key}`} block={inner} who={who} />
                        ))}
                    </ol>
                </LevelBody>
            )}
        </li>
    );
}

/**
 * The question that waits on the operator: the one box of the chat with a warn edge. The
 * region's name is its visible label, which is hidden from a screen reader so that it is
 * heard once.
 */
function NeedsYou({ question }: { question: string }) {
    return (
        <section className="ui-notice ui-notice-warn chat-needs" aria-label="Needs you">
            <StateMark state="needs" title="Needs you" />
            <div className="chat-needs-text">
                <div className="chat-needs-label" aria-hidden="true">Needs you</div>
                <Answer text={question} />
            </div>
        </section>
    );
}

/**
 * The running tool call, for the working line and the line under a message that waits for
 * its end: `doing` in `toolWords`, `began` in ms (`stepBegan`; null without that time), and
 * the agent's activity as the daemon says it.
 */
export interface RunningStep {
    doing: string;
    began: number | null;
    activity: AgentActivity | undefined;
}

export const RunningStepContext = createContext<RunningStep>({
    doing: "", began: null, activity: undefined,
});

/** The line under his message while the transcript lacks it (`sentLine`), in the hint tone. */
function SentLine({ state }: { state: SentState }) {
    const step = useContext(RunningStepContext);
    const now = useClock(state === "delivered", CLOCK_TICK_MS);
    const ran = step.began === null ? null : Math.max(0, now - step.began);
    return (
        <li className="chat-sent muted" role="status">{sentLine(state, step.doing, ran)}</li>
    );
}

type AnswerBlock = Extract<ChatBlock, { kind: "answer" }>;

/**
 * The agent's text outside the fold: its answer, its reply to a message that entered the
 * turn, or its newest remark while the turn runs. A remark shows its first lines and
 * `show all`; the text that turns out to be the answer is the same node and is never cut.
 */
function AgentText({ block, ask }: { block: AnswerBlock; ask: OperatorAsk | null }) {
    const [whole, setWhole] = useState(false);
    const [long, setLong] = useState(false);
    const item = useRef<HTMLLIElement>(null);
    const cut = block.role === "remark" && !whole;
    const body = ask === null ? block.entry.text : ask.body;
    useLayoutEffect(() => {
        const text = item.current?.firstElementChild ?? null;
        setLong(cut && text !== null && text.scrollHeight > text.clientHeight);
    }, [cut, body]);
    return (
        <li className="chat-assistant" data-role={block.role} ref={item}>
            {body !== "" && <Answer text={body} cut={cut} />}
            {long && (
                <button
                    type="button"
                    className="link chat-remark-all"
                    onClick={() => setWhole(true)}
                >
                    show all
                </button>
            )}
            {ask !== null && <NeedsYou question={ask.question} />}
            {block.entry.error !== undefined && (
                <div className="needs-human chat-error">ended: {block.entry.error}</div>
            )}
        </li>
    );
}

/**
 * What he can do at the line of a turn that ended on a model error. Each answers whether
 * the daemon took it. Null where it does not apply: `tryAgain` while a turn runs or no
 * turn can start, `stopTrying` while Spinner has no try of its own ahead.
 */
export interface RefusalControls {
    tryAgain: (() => Promise<boolean>) | null;
    stopTrying: (() => Promise<boolean>) | null;
}

export const RefusalControlsContext = createContext<RefusalControls | null>(null);

/**
 * The end of a turn that ended on a failed model call: the failed mark, the sentence, the
 * whole error in its title, and `try again` beside it on the chat's last line. `try again`
 * rests once pressed until the turn has gone on, so a second press starts no second try.
 */
function RefusedLine({ block, ends }: { block: RefusedBlock; ends: boolean }) {
    const controls = useContext(RefusalControlsContext);
    const [pressed, setPressed] = useState(-1);
    const again = (start: () => Promise<boolean>) => {
        setPressed(block.tries);
        void start().then((taken) => {
            if (!taken) {
                setPressed(-1);
            }
        });
    };
    const tryAgain = ends ? (controls?.tryAgain ?? null) : null;
    const stopTrying = ends ? (controls?.stopTrying ?? null) : null;
    return (
        <li className="chat-refused">
            <StateMark state="failed" />
            <span className="chat-refused-text" title={block.error}>{refusedLine(block)}</span>
            {tryAgain !== null && (
                <button
                    type="button"
                    className="link"
                    disabled={pressed === block.tries}
                    onClick={() => again(tryAgain)}
                >
                    try again
                </button>
            )}
            {stopTrying !== null && (
                <button type="button" className="link" onClick={() => void stopTrying()}>
                    stop trying
                </button>
            )}
        </li>
    );
}

/**
 * A passage of the agent he replies to, in the box and in his bubble: the Library's quiet
 * block with a rail (`.comment-quote`), cut to three lines, with the whole in its title.
 */
function QuoteBlock({ text }: { text: string }) {
    return <blockquote className="comment-quote chat-quote" title={text}>{text}</blockquote>;
}

/** His message: the quotes it starts with as blocks (`quotedParts`), then his words. */
function OperatorText({ text }: { text: string }) {
    const parts = quotedParts(text);
    return (
        <>
            {parts.quotes.map((quote, index) => <QuoteBlock key={index} text={quote} />)}
            {parts.text !== "" && <div className="chat-user-text">{parts.text}</div>}
        </>
    );
}

function BlockView({
    block,
    who,
    ask = null,
    ends = false,
}: {
    block: ChatBlock;
    who: string;
    /** Set on the answer that waits on the operator: its asking part is drawn as the box. */
    ask?: OperatorAsk | null;
    /** True for the chat's last block: the line of a failed turn has its controls there. */
    ends?: boolean;
}) {
    switch (block.kind) {
        case "handled":
            return <HandledTurn block={block} who={who} />;
        case "user": {
            const { notice, operator } = splitPendingNotices(block.entry.text);
            return (
                <>
                    {notice !== null && <SpinnerNotice text={notice} />}
                    {operator !== null && (
                        <li className="chat-user">
                            <OperatorText text={operator} />
                            {block.entry.images !== undefined && (
                                <span className="muted chat-user-images">
                                    {imagesLabel(block.entry.images)}
                                </span>
                            )}
                        </li>
                    )}
                    {block.entry.sent !== undefined && <SentLine state={block.entry.sent} />}
                </>
            );
        }
        case "answer":
            return <AgentText block={block} ask={ask} />;
        case "work":
            return <WorkGroup block={block} />;
        case "refused":
            return <RefusedLine block={block} ends={ends} />;
        case "note":
            return <li className="chat-note muted">{block.text}</li>;
    }
}

/**
 * One subagent step in the lead's chat, outside the folded `Working` line. Clicking opens
 * that subagent's own view. The mark slot stays fixed so finishing never shifts the name.
 */
function SubagentRow({
    fish,
    nowMs,
    onOpen,
}: {
    fish: GoldfishView;
    nowMs: number;
    onOpen: ((run: string, step: number) => void) | undefined;
}) {
    const line = subagentChatLine(fish, nowMs);
    const tip = fish.model === null
        ? `Open ${line.name}`
        : `Open ${line.name} · ${fish.model}`;
    return (
        <li
            className="chat-subagent"
            data-state={fish.state}
            data-fish={`${fish.run}/${fish.step}`}
        >
            <button
                type="button"
                className="chat-subagent-row"
                title={tip}
                onClick={() => onOpen?.(fish.run, fish.step)}
            >
                <span className="chat-subagent-mark" aria-hidden="true">
                    {line.mark !== null && <StateMark state={line.mark} />}
                </span>
                <span className="chat-subagent-name">{line.name}</span>
                {line.facts.length > 0 && (
                    <span className="chat-subagent-facts">
                        {`· ${line.facts.join(" · ")}`}
                    </span>
                )}
            </button>
        </li>
    );
}

/**
 * More than three subagents launched in one slot: one expandable line using the chat's level
 * pattern that opens into the individual subagent rows.
 */
function SubagentGroupRow({
    items,
    nowMs,
    onOpen,
}: {
    items: readonly GoldfishView[];
    nowMs: number;
    onOpen: ((run: string, step: number) => void) | undefined;
}) {
    const level = useLevel();
    const summary = subagentGroupLine(items);
    return (
        <li className="chat-subagent chat-subagent-group" onKeyDown={level.onKeyDown}>
            <LevelHead level={level} className="chat-work-head">
                {summary.mark !== null && <StateMark state={summary.mark} />}
                <span className="chat-subagent-name">{summary.title}</span>
                {summary.facts.length > 0 && (
                    <span className="chat-subagent-facts">
                        {`· ${summary.facts.join(" · ")}`}
                    </span>
                )}
            </LevelHead>
            {level.open && (
                <LevelBody level={level}>
                    <ul className="chat-subagent-items">
                        {items.map((fish) => (
                            <SubagentRow
                                key={`${fish.run}/${fish.step}`}
                                fish={fish}
                                nowMs={nowMs}
                                onOpen={onOpen}
                            />
                        ))}
                    </ul>
                </LevelBody>
            )}
        </li>
    );
}

/**
 * The message list: each turn as the operator's message, the agent's work folded, and its
 * answer. It draws the newest blocks; `show earlier` adds the rest (5.2). A subagent's
 * transcript shows it read-only.
 */
export function TranscriptView({
    transcript,
    who = ASSISTANT_NAME,
    ask = null,
    subagents = [],
    nowMs = Date.now(),
    onOpenFish,
}: {
    transcript: Transcript;
    /** The agent's name in the chat, for the brief of a turn it handled alone. */
    who?: string;
    /** Whose wait the session view reports; null where no operator answers (a subagent). */
    ask?: { agent: string; waiting: WaitingOnOperator | null } | null;
    /** The lead's subagents interleaved into the chat by their `started` timestamps. */
    subagents?: readonly GoldfishView[];
    /** Current epoch ms on the minute clock, for running subagent durations. */
    nowMs?: number | undefined;
    /** Opens a subagent's own view when its chat line is clicked. */
    onOpenFish?: ((run: string, step: number) => void) | undefined;
}) {
    const [shown, setShown] = useState(CHAT_SHOWN_START);
    const blocks = useMemo(
        () => chatBlocks(transcript.entries, transcript.running),
        [transcript.entries, transcript.running],
    );
    const timeline = useMemo(
        () => mergeSubagentBlocks(blocks, subagents),
        [blocks, subagents],
    );
    const asked = ask === null
        ? null
        : operatorAsk(blocks, ask.waiting, ask.agent, transcript.running);
    if (timeline.length === 0) {
        return <p className="muted chat-empty">Nothing here yet. Say hi, or say what you need.</p>;
    }
    const { entries, earlier } = windowed(timeline, shown);
    const lastBlock = blocks.at(-1);
    return (
        <ol className="chat-list">
            {earlier > 0 && (
                <li className="chat-earlier">
                    <button
                        type="button"
                        className="link"
                        onClick={() => setShown(shown + CHAT_SHOWN_STEP)}
                    >
                        show earlier ({earlier})
                    </button>
                </li>
            )}
            {entries.map((item) => {
                if (item.kind === "subagent") {
                    return (
                        <SubagentRow
                            key={`subagent-${item.key}`}
                            fish={item.fish}
                            nowMs={nowMs}
                            onOpen={onOpenFish}
                        />
                    );
                }
                if (item.kind === "subagent-group") {
                    return (
                        <SubagentGroupRow
                            key={`subagent-group-${item.key}`}
                            items={item.items}
                            nowMs={nowMs}
                            onOpen={onOpenFish}
                        />
                    );
                }
                // The key is the index of the block's first entry, so a block keeps its
                // state (an opened group) when a new entry arrives.
                return (
                    <BlockView
                        key={`${item.kind}-${item.key}`}
                        block={item}
                        who={who}
                        ask={item.kind === "answer" && asked?.key === item.key ? asked : null}
                        ends={item === lastBlock}
                    />
                );
            })}
        </ol>
    );
}

/** The wait before the chat asks again for a page the daemon did not answer. */
const PAGE_RETRY_MS = 2000;
/** How often the status line looks at the clock while a turn runs, for the quiet hint. */
const QUIET_TICK_MS = 30_000;

/**
 * Keeps the chat in step with the daemon's transcript. It fetches a page when the chat has
 * none (a tab that opens, a pi that started again, a socket that reconnected) and when a
 * live event came ahead of the next number. A chat in step fetches nothing: the numbered
 * events carry it. One request runs at a time; a failed one is asked again.
 */
function useTranscriptPages(
    base: string,
    chat: ChatState,
    onPage: (page: AgentTranscriptResponse) => void,
): void {
    const needed = needsPage(chat);
    const since = chat.cursor ?? 0;
    const [retry, setRetry] = useState(0);
    // The callback changes with every render of the parent; the request must not restart.
    const deliver = useRef(onPage);
    useEffect(() => {
        deliver.current = onPage;
    });
    useEffect(() => {
        if (!needed) {
            return;
        }
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const again = (): void => {
            if (!abort.signal.aborted) {
                timer = setTimeout(() => setRetry((count) => count + 1), PAGE_RETRY_MS);
            }
        };
        fetchTranscript(base, since, abort.signal).then((page) => {
            if (page === null) {
                again();
            } else if (!abort.signal.aborted) {
                deliver.current(page);
            }
        }, again);
        return () => {
            abort.abort();
            clearTimeout(timer);
        };
    }, [base, needed, since, retry]);
}

/** The time now, read again every `everyMs` while `on`; the timer ends with the component. */
function useClock(on: boolean, everyMs: number): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!on) {
            return;
        }
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), everyMs);
        return () => clearInterval(timer);
    }, [on, everyMs]);
    return now;
}

/** A failure as the chat shows it: the message alone, without the `Error:` of its type. */
function failureText(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

/** How near the bottom, in pixels, still counts as "at the newest message". */
const STICK_PX = 48;

/** A file as base64, without the `data:` prefix. */
function fileBase64(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("the file could not be read"));
        reader.onload = () => {
            const url = String(reader.result);
            resolve(url.slice(url.indexOf(",") + 1));
        };
        reader.readAsDataURL(file);
    });
}

/** An image file as PNG bytes in base64, converted in the browser when it is another format. */
async function pngBase64(file: Blob): Promise<string> {
    if (file.type === "image/png") {
        return fileBase64(file);
    }
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    const url = canvas.toDataURL("image/png");
    return url.slice(url.indexOf(",") + 1);
}

/** The part of the browser's speech recognition the box uses; absent in some shells. */
interface Recognition {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    onresult: ((event: { resultIndex: number; results: RecognitionResults }) => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
}
type RecognitionResults = ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;

function recognitionOf(): (new () => Recognition) | undefined {
    const scope = window as unknown as Record<string, unknown>;
    const found = scope["SpeechRecognition"] ?? scope["webkitSpeechRecognition"];
    return found as (new () => Recognition) | undefined;
}

const DICTATION_UNAVAILABLE =
    "Dictation is not available in this window. On macOS, put the caret in the box and " +
    "press the dictation key (or Fn twice).";

/**
 * Dictation into the box through the browser's speech recognition. `toggle` starts and
 * stops it; each finished phrase goes to `onWords`. A shell without the service (the
 * desktop app has none) reports why through `onError`.
 */
function useDictation(onWords: (words: string) => void, onError: (text: string) => void) {
    const [listening, setListening] = useState(false);
    const active = useRef<Recognition | null>(null);
    useEffect(() => () => active.current?.stop(), []);
    const toggle = () => {
        if (active.current !== null) {
            active.current.stop();
            return;
        }
        const Service = recognitionOf();
        if (Service === undefined) {
            onError(DICTATION_UNAVAILABLE);
            return;
        }
        const recognition = new Service();
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.lang = navigator.language;
        recognition.onresult = (event) => {
            for (let index = event.resultIndex; index < event.results.length; index += 1) {
                const result = event.results[index];
                if (result?.isFinal === true) {
                    onWords(result[0]?.transcript ?? "");
                }
            }
        };
        recognition.onerror = (event) => {
            if (event.error !== "no-speech" && event.error !== "aborted") {
                onError(`${DICTATION_UNAVAILABLE} (${event.error})`);
            }
        };
        recognition.onend = () => {
            active.current = null;
            setListening(false);
        };
        active.current = recognition;
        setListening(true);
        try {
            recognition.start();
        } catch {
            active.current = null;
            setListening(false);
            onError(DICTATION_UNAVAILABLE);
        }
    };
    return { listening, toggle };
}

/** Something attached to the message being written. */
interface Attached {
    name: string;
    /** Relative to the session directory. */
    path: string;
    image: boolean;
}

export interface AgentChatProps {
    view: SessionView;
    agent: string;
    /** The agent's chat from the store; absent before its first event or page. */
    chat: ChatState | undefined;
    /** Puts a page of the daemon's transcript into the store. */
    onPage: (agent: string, page: AgentTranscriptResponse) => void;
    /** The lead's subagents interleaved in the lead's chat; absent for workers. */
    subagents?: readonly GoldfishView[] | undefined;
    /** Epoch ms from the minute clock, for running subagent durations. */
    nowMs?: number | undefined;
    /** Opens a subagent's own view when its chat line is clicked. */
    onOpenFish?: ((run: string, step: number) => void) | undefined;
}

/** The chat of one agent (docs/designs/talk-change-ship.md, 5.1 to 5.7). */
export function AgentChat({
    view, agent, chat = emptyChat, onPage, subagents, nowMs, onOpenFish,
}: AgentChatProps) {
    // Each agent of each session keeps its own unsent words (`chat-drafts.ts`). This
    // component stays mounted when the session or the agent changes, so the box takes the
    // draft of the new chat in the same render, before an effect could save the old words
    // under the new chat.
    const draftKey = `/sessions/${view.summary.dir}/agents/${agent}`;
    const [text, setText] = useState(() => readDraft(windowDraftStorage(), draftKey));
    const [textKey, setTextKey] = useState(draftKey);
    if (textKey !== draftKey) {
        setTextKey(draftKey);
        setText(readDraft(windowDraftStorage(), draftKey));
    }
    useEffect(() => {
        if (textKey === draftKey) {
            writeDraft(windowDraftStorage(), draftKey, text);
        }
    }, [draftKey, textKey, text]);
    const [attached, setAttached] = useState<Attached[]>([]);
    const [quotes, setQuotes] = useState<readonly Quote[]>([]);
    const [uploading, setUploading] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [away, setAway] = useState(false);
    const [slashAt, setSlashAt] = useState(0);
    const [slashOff, setSlashOff] = useState(false);
    // What the box sent and the transcript has not shown yet (5.2): drawn at once, so the
    // operator sees the message the moment it goes, not when pi records it.
    const [sent, setSent] = useState<{ base: string; messages: SentMessage[] }>({
        base: "",
        messages: [],
    });
    const scroller = useRef<HTMLDivElement>(null);
    const column = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const dir = view.summary.dir;
    const base = `/sessions/${dir}/agents/${agent}`;
    const spec = view.summary.session.agents[agent];
    const hosted = view.agents_running.includes(agent);
    const working = hosted && spec?.process === "running";
    // The transcript has one source: the daemon's, a page and then its numbered events.
    useTranscriptPages(base, chat, (page) => onPage(agent, page));
    const held = chat.transcript;
    const transcript = useMemo(() => {
        const pending = sent.base === base ? unconfirmedSent(sent.messages, held.entries) : [];
        const echoed = pending.map(echoEntry);
        return { ...held, entries: [...held.entries, ...echoed], running: working };
    }, [held, working, sent, base]);
    // A confirmed or stale sent message leaves the list, so it cannot show twice later.
    useEffect(() => {
        if (sent.base !== base || sent.messages.length === 0) {
            return;
        }
        const now = Date.now();
        const kept = unconfirmedSent(sent.messages, held.entries)
            .filter((message) => now - message.ts < SENT_SHOWN_MS_MAX);
        if (kept.length !== sent.messages.length) {
            setSent({ base, messages: kept });
        }
    }, [held, sent, base]);
    // The quiet hint needs the time twice a minute; a line with a clock in it ticks itself.
    const now = useClock(working, QUIET_TICK_MS);
    // The agent's skills and prompt templates, for the completion after `/`.
    const context = useLoaded(`${base}#${hosted ? "hosted" : "stopped"}`, (signal) =>
        fetchContext(base, signal),
    );
    const commands: SlashCommand[] = (context.value?.commands ?? [])
        .filter((command) => command.kind !== "extension")
        .map(({ name, kind, description }) => ({ name, kind, description }));
    const query = slashOff ? null : slashQuery(text);
    const matches = query === null ? [] : slashMatches(commands, query);
    const picked = matches[Math.min(slashAt, matches.length - 1)];

    // The box grows with what is typed: `rows` counts newlines only, so a long line that
    // wraps stayed one row high and scrolled inside itself. The height follows the content
    // up to the stylesheet's `max-height`; past that the box scrolls.
    useLayoutEffect(() => {
        const node = input.current;
        if (node === null) {
            return;
        }
        node.style.height = "auto";
        node.style.height = `${node.scrollHeight}px`;
    }, [text]);

    // Stay at the newest message while the operator is there; leave him where he scrolled.
    const count = transcript.entries.length;
    const last = transcript.entries[count - 1];
    const tail = last?.kind === "assistant" ? last.text.length + last.thinking.length : 0;
    useLayoutEffect(() => {
        const node = scroller.current;
        if (node !== null && !away) {
            node.scrollTop = node.scrollHeight;
        }
    }, [count, tail, away, base]);
    const onScroll = () => {
        const node = scroller.current;
        if (node !== null) {
            setAway(node.scrollHeight - node.scrollTop - node.clientHeight > STICK_PX);
        }
    };
    // The chat mounts while its view may be hidden, and a rendered table or code block
    // changes the height after the entries did: a change of size keeps the newest message
    // in view too, unless the operator scrolled away.
    const awayNow = useRef(away);
    awayNow.current = away;
    useEffect(() => {
        const node = scroller.current;
        if (node === null || typeof ResizeObserver === "undefined") {
            return;
        }
        let lastWidth = -1;
        const observer = new ResizeObserver(() => {
            // The room a scrollbar takes at each side of the list, for the dock (`chat.css`).
            const gutter = (node.offsetWidth - node.clientWidth) / 2;
            node.parentElement?.style.setProperty("--chat-gutter", `${gutter}px`);
            if (node.clientWidth !== lastWidth) {
                lastWidth = node.clientWidth;
                snapTables(node);
            }
            if (!awayNow.current) {
                node.scrollTop = node.scrollHeight;
            }
        });
        observer.observe(node);
        if (node.firstElementChild !== null) {
            observer.observe(node.firstElementChild);
        }
        return () => observer.disconnect();
    }, [base]);
    const change = (next: string) => {
        setText(next);
        setSlashOff(false);
        setSlashAt(0);
    };

    const post = (action: string, body: unknown) =>
        postAgent(`${base}/${action}`, body).then(
            () => setError(null),
            (failure: unknown) => setError(failureText(failure)),
        );
    const retry = (command: "now" | "stop") =>
        postAgent(`${base}/model-retry`, { command }).then(
            () => {
                setError(null);
                return true;
            },
            (failure: unknown) => {
                setError(failureText(failure));
                return false;
            },
        );
    const send = () => {
        const images = attached.filter((file) => file.image).map((file) => file.path);
        const paths = attached.map((file) => `${view.summary.path}/${file.path}`);
        const message = quotedMessage(quotes, messageWithFiles(text, paths));
        if (message === "" || uploading > 0) {
            return;
        }
        change("");
        setAttached([]);
        setQuotes([]);
        setAway(false);
        // The box marks its messages: the daemon resumes a stopped agent for them and
        // counts a steer to the lead (entry 6.20). The images go as images too.
        const withImages = images.length > 0 ? { images } : {};
        const echo: SentMessage = {
            text: message,
            ts: Date.now(),
            steer: working,
            ...(images.length === 0 ? {} : { images: images.length }),
        };
        setSent((old) => ({ base, messages: [...(old.base === base ? old.messages : []), echo] }));
        const body = { text: message, source: "operator", ...withImages };
        postAgentMessage(`${base}/${working ? "steer" : "prompt"}`, body).then(
            (disposition) => {
                setError(null);
                // What the daemon answered is what the line under the message says (5.2).
                setSent((old) => ({
                    ...old,
                    messages: old.messages.map((m) => (m === echo ? { ...m, disposition } : m)),
                }));
            },
            (failure: unknown) => {
                // Not sent: the echo goes, so the chat does not show a message the agent
                // lacks. The words go back into the box when nothing was typed since: what
                // the operator wrote is never lost to a refusal (a compaction ate one).
                setSent((old) => ({ base, messages: old.messages.filter((m) => m !== echo) }));
                setText((typed) => (typed === "" ? text : typed));
                setAttached((files) => (files.length === 0 ? attached : files));
                setQuotes((held) => (held.length === 0 ? quotes : held));
                setError(failureText(failure));
            },
        );
    };
    const attach = (files: readonly File[]) => {
        const pathOf = window.spinnerDesktop?.files?.pathOf;
        for (const file of files) {
            const image = file.type.startsWith("image/");
            const local = image || pathOf === undefined ? "" : pathOf(file);
            if (local !== "") {
                // The desktop app knows where the file is: the agent reads it in place.
                const gap = (old: string) => (old === "" || /\s$/.test(old) ? "" : " ");
                setText((old) => `${old}${gap(old)}${local} `);
                continue;
            }
            setUploading((old) => old + 1);
            const saved = image
                ? pngBase64(file).then((png) => postAttachment(dir, png))
                : fileBase64(file).then((data) => postUpload(dir, file.name, data));
            saved
                .then(
                    ({ name, path }) => {
                        setAttached((old) => [...old, { name, path, image }]);
                        setError(null);
                    },
                    (failure: unknown) =>
                        setError(`${file.name} was not attached: ${String(failure)}`),
                )
                .finally(() => setUploading((old) => old - 1));
        }
    };
    const detach = (file: Attached) =>
        setAttached((old) => old.filter((entry) => entry !== file));
    // The passage goes into the box and he writes under it: the selection has done its work.
    const addQuote = (quote: Quote) => {
        setQuotes((old) => withQuote(old, quote));
        window.getSelection()?.removeAllRanges();
        input.current?.focus();
    };
    const dropQuote = (quote: Quote) =>
        setQuotes((old) => old.filter((entry) => entry !== quote));
    const accept = (command: SlashCommand) => {
        change(`/${command.name} `);
        input.current?.focus();
    };
    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (picked !== undefined) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : matches.length - 1;
                setSlashAt((slashAt + step) % matches.length);
                return;
            }
            if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
                event.preventDefault();
                accept(picked);
                return;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                setSlashOff(true);
                return;
            }
        }
        const { key, shiftKey } = event;
        if (sendsOnKey({ key, shiftKey, isComposing: event.nativeEvent.isComposing })) {
            event.preventDefault();
            send();
        }
    };
    const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
        const files = [...event.clipboardData.files];
        if (files.length > 0) {
            // A file or an image on the clipboard is attached; its name is not typed.
            event.preventDefault();
            attach(files);
        }
    };
    // A file dragged over any part of the chat is taken: the message box is a small target
    // under a tall transcript. A drag of text or of a link keeps the browser's own handling.
    const [dropping, setDropping] = useState(false);
    const onDragOver = (event: DragEvent<HTMLDivElement>) => {
        if (dragsFiles(event.dataTransfer.types)) {
            event.preventDefault();
            setDropping(true);
        }
    };
    const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
        // The drag also "leaves" each child it crosses; only the way out of the chat counts.
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
            setDropping(false);
        }
    };
    const onDrop = (event: DragEvent<HTMLDivElement>) => {
        setDropping(false);
        if (event.dataTransfer.files.length > 0) {
            event.preventDefault();
            attach([...event.dataTransfer.files]);
        }
    };
    const dictated = (words: string) => setText((old) => withDictation(old, words));
    const dictation = useDictation(dictated, setError);
    const setControl = (control: "model" | "thinking", value: string) => {
        if (value !== "") {
            void post(control, control === "model" ? { model: value } : { level: value });
        }
    };

    // The lead is Spinner to the operator; another agent keeps its own name.
    const who = agentLabel(agent);
    let status = restingLine(who, spec?.ended);
    if (hosted) {
        status = working ? `${who} is on it` : "Idle. Ready for work.";
    }
    // "Idle" was what the line said of a turn that ended on a failed model call, with no
    // answer and no word of it. The daemon's fact says when Spinner tries next; a
    // transcript that ends on the failure says the rest without one.
    const live = view.activity?.[agent];
    const refused = live?.kind === "refused" || endsRefused(held.entries);
    if (hosted && !working && refused) {
        status = refusedStatus(live?.kind === "refused" ? live.model_error : undefined);
    }
    // pi waits on a prompt in its terminal (a damage-control confirm): the turn is not stuck,
    // it waits for the operator, and the card on the box answers it.
    const prompt = transcript.prompt ?? null;
    if (prompt !== null) {
        status = `${who} waits for your answer: ${prompt.title}`;
    }
    // pi takes no message while it compacts; the daemon holds one and sends it afterwards.
    const compacting = hosted && transcript.compacting === true;
    const press = usePress(compacting);
    if (compacting) {
        status = `${who} is compacting its context. A message you send now waits for it.`;
    }
    // "On it" is what pi reports, and pi can be wrong or stuck in one tool call. After a
    // few minutes without an event from the agent's pi the line says so, with the facts.
    const quiet = working ? quietMs(now, live?.since ?? chat.active) : 0;
    // Every event of the agent's pi moves `since`; the call's own start stays.
    const callBegan = working ? stepBegan(live, runningCall(held.entries)?.ts ?? null) : null;
    const idle = working && prompt === null ? idleStepMs(live, now) : null;
    // A step that sleeps on purpose is quiet and no warning.
    const hinted = quiet >= QUIET_HINT_MS && sleepingSentence(live) === null;
    if (live?.kind === "stalled") {
        status = `${who} stalled: the model stopped answering`;
    } else if (live !== undefined && idle !== null) {
        status = idleStepLine(live, idle);
    } else if (hinted && prompt === null) {
        const tool = live?.kind === "tool"
            ? (live.summary ?? live.tool ?? "")
            : runningTool(transcript.entries);
        const what = live?.kind === "model"
            ? "waiting on the model"
            : tool === "" ? "no tool call runs" : `still running: ${tool}`;
        status = quietLine(who, quiet, callBegan === null ? null : now - callBegan, what);
    }
    const step = useMemo(
        () => ({ doing: runningTool(held.entries), began: callBegan, activity: live }),
        [held.entries, callBegan, live],
    );
    const spendPaused = view.summary.session.paused?.reason === "spend";
    let placeholder = `Ask ${who} to build features, fix bugs, or work on your code`;
    if (spendPaused) {
        placeholder = "Paused at the spending limit";
    } else if (working) {
        placeholder = `Tell ${who} something now (read after the running step)`;
    } else if (!hosted) {
        placeholder = `Send a message to wake ${who} up`;
    }
    const model = spec?.model ?? "";
    const thinking = spec?.thinking ?? "";
    const stops = working && text.trim() === "" && attached.length === 0;
    const ask = { agent, waiting: view.waiting_on_operator ?? null };
    const scheduled = live?.model_error?.state === "scheduled";
    const controls: RefusalControls = {
        tryAgain: hosted && !working && !spendPaused ? () => retry("now") : null,
        stopTrying: hosted && !working && scheduled ? () => retry("stop") : null,
    };
    return (
        <div
            className="agent-chat"
            data-working={working}
            data-dropping={dropping}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
        >
            <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
                <div
                    className="chat-column"
                    ref={column}
                    onContextMenu={(event) => textMenu(
                        event.nativeEvent, takesQuote(quotes.length) ? addQuote : undefined,
                    )}
                >
                    <RunningStepContext.Provider value={step}>
                        <RefusalControlsContext.Provider value={controls}>
                            <TranscriptView
                                transcript={transcript}
                                who={who}
                                ask={ask}
                                subagents={subagents ?? []}
                                nowMs={nowMs}
                                onOpenFish={onOpenFish}
                            />
                        </RefusalControlsContext.Provider>
                    </RunningStepContext.Provider>
                    <SessionApprovals approvals={view.approvals ?? []} />
                    <div
                        className="chat-status"
                        role="status"
                        data-state={`${hosted ? "hosted" : "stopped"}/${working ? "turn" : "idle"}`}
                        data-quiet={hinted || idle !== null}
                    >
                        {press !== null ? (
                            <MachineMark kind="press" size={14} motion={press} />
                        ) : (
                            <StateMark
                                state={statusMark(hinted || idle !== null, working)}
                                title={status}
                            />
                        )}
                        <span>{status}</span>
                    </div>
                    {takesQuote(quotes.length) && <ReplyOffer column={column} onQuote={addQuote} />}
                </div>
            </div>
            <div className="chat-dock">
                {away && (
                    <button
                        type="button"
                        className="ui-btn ui-btn-icon chat-jump"
                        aria-label="Jump to the latest message"
                        onClick={() => setAway(false)}
                    >
                        ↓
                    </button>
                )}
                {error !== null && <p className="needs-human chat-error">{error}</p>}
                {prompt !== null && <ChatPrompt base={base} who={who} prompt={prompt} />}
                {matches.length > 0 && (
                    <ul
                        className="ui-menu chat-slash"
                        role="listbox"
                        aria-label="Skills and commands"
                    >
                        {matches.map((command, index) => (
                            <li
                                key={command.name}
                                role="option"
                                aria-selected={command === picked}
                            >
                                <button
                                    type="button"
                                    className="ui-menu-item chat-slash-item"
                                    data-picked={command === picked}
                                    onMouseEnter={() => setSlashAt(index)}
                                    onClick={() => accept(command)}
                                >
                                    <code>/{command.name}</code>
                                    <span className="quiet">{command.description}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                <form
                    className="chat-box"
                    onSubmit={(event: FormEvent) => {
                        event.preventDefault();
                        send();
                    }}
                >
                    {quotes.length > 0 && (
                        // A reload would lose the quotes: the page waits for them as for text.
                        <div className="chat-quotes" data-holds-reload="">
                            {quotes.map((quote, index) => (
                                <div key={index} className="chat-quote-held">
                                    <QuoteBlock text={quote.text} />
                                    {quote.cut && (
                                        <span className="chat-quote-note">{QUOTE_CUT_NOTE}</span>
                                    )}
                                    <IconButton
                                        icon="close"
                                        label="Remove the quote"
                                        onClick={() => dropQuote(quote)}
                                    />
                                </div>
                            ))}
                        </div>
                    )}
                    {(attached.length > 0 || uploading > 0) && (
                        // A reload would lose the chips: the page waits for them as for text.
                        <div className="chat-attached" data-holds-reload="">
                            {attached.map((file) => (
                                <span key={file.path} className="badge chat-chip" title={file.path}>
                                    {file.name}
                                    <button
                                        type="button"
                                        aria-label={`Remove ${file.name}`}
                                        onClick={() => detach(file)}
                                    >
                                        ×
                                    </button>
                                </span>
                            ))}
                            {uploading > 0 && <span className="muted">attaching…</span>}
                        </div>
                    )}
                    <textarea
                        ref={input}
                        className="chat-input"
                        value={text}
                        rows={boxRows(text)}
                        onChange={(event) => change(event.target.value)}
                        onKeyDown={onKeyDown}
                        onPaste={onPaste}
                        placeholder={placeholder}
                        aria-label="Message"
                        disabled={spendPaused}
                    />
                    <div className="chat-tools">
                        <input
                            ref={picker}
                            type="file"
                            multiple
                            hidden
                            onChange={(event) => {
                                attach([...(event.target.files ?? [])]);
                                event.target.value = "";
                            }}
                        />
                        <button
                            type="button"
                            className="ui-btn ui-btn-icon chat-icon"
                            title="Attach files or images (or paste or drop them)"
                            aria-label="Attach files"
                            onClick={() => picker.current?.click()}
                        >
                            <Icon name="plus" />
                        </button>
                        <button
                            type="button"
                            className="ui-btn ui-btn-icon chat-icon"
                            title="Skills and commands"
                            aria-label="Skills and commands"
                            onClick={() => {
                                change("/");
                                input.current?.focus();
                            }}
                        >
                            /
                        </button>
                        <span className="chat-tools-gap" />
                        <>
                            <ModelPicker
                                look="quiet"
                                value={model}
                                label={modelLabel(model)}
                                title="The agent's model"
                                ariaLabel="Model"
                                disabled={!hosted}
                                onChange={(value) => setControl("model", value)}
                                onDone={() => input.current?.focus()}
                            />
                            <select
                                className="ui-select chat-select"
                                title="How much the agent thinks before it answers"
                                aria-label="Thinking level"
                                value={thinking}
                                disabled={!hosted}
                                onChange={(event) => setControl("thinking", event.target.value)}
                            >
                                {thinking === "" && <option value="">thinking</option>}
                                {THINKING_LEVELS.map((level) => (
                                    <option key={level} value={level}>{level}</option>
                                ))}
                            </select>
                        </>
                        <button
                            type="button"
                            className="ui-btn ui-btn-icon chat-icon"
                            title={dictation.listening ? "Stop dictation" : "Dictate"}
                            aria-label="Dictate"
                            aria-pressed={dictation.listening}
                            onClick={dictation.toggle}
                        >
                            <Icon name="mic" />
                        </button>
                        {stops ? (
                            <button
                                type="button"
                                className="ui-btn ui-btn-square chat-send"
                                title={`Stop ${who}'s turn`}
                                aria-label="Stop"
                                onClick={() => void post("abort", {})}
                            >
                                <Icon name="stop" />
                            </button>
                        ) : (
                            <button
                                type="submit"
                                className="ui-btn ui-btn-primary ui-btn-square chat-send"
                                title={working ? "Steer (Enter)" : "Send (Enter)"}
                                aria-label={working ? "Steer" : "Send"}
                                disabled={uploading > 0 || spendPaused}
                            >
                                <Icon name="send" />
                            </button>
                        )}
                    </div>
                </form>
            </div>
        </div>
    );
}

/** A session has somewhere to work once one repo has a worktree; an adopted one may not. */
function hasWorktree(view: SessionView): boolean {
    return Object.values(view.summary.session.repos).some((repo) => repo.worktree !== undefined);
}

/**
 * `attach project` for a session without a worktree. For one adopted without a project
 * (`prs`) the daemon checks the PR branches out as worktrees, and the add-agent form's
 * repo select fills in; a session that tracks no pull request is not told of any.
 */
function AttachProject({ dir, run, prs }: { dir: string; run: RunAction; prs: boolean }) {
    const [projects, setProjects] = useState<ProjectView[]>([]);
    const [project, setProject] = useState("");

    useEffect(() => {
        const abort = new AbortController();
        fetchProjects(abort.signal).then(setProjects, () => undefined);
        return () => abort.abort();
    }, []);

    return (
        <div
            className="add-agent attach-banner ui-notice ui-notice-warn"
            aria-label="Attach project"
        >
            <span className="muted">
                {prs
                    ? "No worktree yet: attach the project the PRs belong to."
                    : "No worktree yet: attach a project."}
            </span>
            <select
                value={project}
                onChange={(e) => setProject(e.target.value)}
                aria-label="Project"
            >
                <option value="">project</option>
                {projects.map((p) => (
                    <option key={p.path} value={p.path}>
                        {p.name}
                    </option>
                ))}
            </select>
            <button
                type="button"
                disabled={project === ""}
                onClick={() => void run(`/sessions/${dir}/attach`, { project })}
            >
                attach project
            </button>
        </div>
    );
}

/** What the add-agent form's picker reads while no model is chosen. */
const DEFAULT_MODEL = "default model";

export interface AddAgentProps {
    view: SessionView;
    run: RunAction;
    /** The agent was added; the pane selects its tab. */
    onDone: (name: string) => void;
    onCancel: () => void;
}

/**
 * The `+` view of the agents pane: starts an agent with a model from `GET /models`. The brief
 * textarea starts with the daemon's default for the name and repo
 * (`GET .../agents/default-brief`) and is sent as `brief` once edited; the daemon writes it
 * when the session has none for that agent.
 */
export function AddAgent({ view, run, onDone, onCancel }: AddAgentProps) {
    const dir = view.summary.dir;
    const repos = Object.keys(view.summary.session.repos);
    const [repo, setRepo] = useState("");
    const [name, setName] = useState("");
    const [model, setModel] = useState("");
    const [brief, setBrief] = useState("");
    const [briefEdited, setBriefEdited] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (briefEdited) {
            return;
        }
        const abort = new AbortController();
        fetchDefaultBrief(dir, name, repo, abort.signal).then(setBrief, () => undefined);
        return () => abort.abort();
    }, [dir, name, repo, briefEdited]);

    const submit = (event: FormEvent) => {
        event.preventDefault();
        const body = {
            name,
            ...(model === "" ? {} : { model }),
            ...(repo === "" ? {} : { repo }),
            ...(briefEdited && brief.trim() !== "" ? { brief } : {}),
        };
        postAgent(`/sessions/${dir}/agents`, body).then(
            () => {
                setError(null);
                onDone(name);
            },
            (failure: unknown) => setError(failureText(failure)),
        );
    };

    return (
        <>
            {!hasWorktree(view) && (
                <AttachProject
                    dir={dir}
                    run={run}
                    prs={(view.changes ?? []).some((change) => change.prs.length > 0)}
                />
            )}
            <form className="add-agent compose-form" onSubmit={submit} aria-label="Add agent">
                <h3>New agent</h3>
                <label className="field">
                    <span className="field-label ui-label">Name</span>
                    <input
                        className="ui-input"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        placeholder="Agent name"
                        aria-label="Agent name"
                    />
                </label>
                <span className="field-row">
                    <div className="field">
                        <span className="field-label ui-label">Model</span>
                        <ModelPicker
                            look="field"
                            value={model}
                            label={model === "" ? DEFAULT_MODEL : model}
                            title="The new agent's model"
                            ariaLabel="Model"
                            none={DEFAULT_MODEL}
                            onChange={setModel}
                        />
                    </div>
                    <label className="field">
                        <span className="field-label ui-label">Working directory</span>
                        <select
                            className="ui-select"
                            value={repo}
                            onChange={(e) => setRepo(e.target.value)}
                            aria-label="Repo"
                        >
                            <option value="">session dir</option>
                            {repos.map((key) => (
                                <option key={key} value={key}>
                                    worktree: {key}
                                </option>
                            ))}
                        </select>
                    </label>
                </span>
                <label className="field">
                    <span className="field-label ui-label">Brief</span>
                    <textarea
                        className="ui-textarea brief"
                        value={brief}
                        onChange={(event) => {
                            setBrief(event.target.value);
                            setBriefEdited(true);
                        }}
                        rows={6}
                        aria-label="Brief"
                        placeholder="Brief (the daemon's default when left as is)"
                    />
                </label>
                <div className="compose-actions">
                    <button type="button" className="ui-btn" onClick={onCancel}>cancel</button>
                    <button
                        type="submit"
                        className="ui-btn ui-btn-primary"
                        disabled={name.trim() === ""}
                    >
                        add agent
                    </button>
                </div>
                {error !== null && <span className="needs-human">{error}</span>}
            </form>
        </>
    );
}

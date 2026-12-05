// The form that starts a session: one box with the paste on top and, in its footer row, the
// project picker and `Start`; under it the PRs the daemon pulled out of the paste as
// checkboxes. It is Home, centred in the work area: `+ New session` and `⌘N` show it from
// anywhere, and a first launch shows it. The App clears the draft once the job that creates
// the session finishes and selects the session.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
    is_thinking_level, THINKING_LEVELS, type ProjectView, type SessionView, type Settings,
} from "@spinner/protocol";

import {
    EXTRACT_PAUSE_MS, nextTicks, prKey, startBody, toggleTick, type ExtractedPr,
} from "./compose.ts";
import { cleanCommand } from "./command-text.ts";
import { modelLabel } from "./chat.ts";
import { fetchProjects } from "./events-client.ts";
import { MakersPlate } from "./HomeFactory.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { pickerRows } from "./project-picker.ts";
import { ProjectPicker } from "./ProjectPicker.tsx";
import { usesOf } from "./projects-hub.ts";
import { pendingTitle } from "./session-cards.ts";
import { withDefaultModel, withDefaultThinking } from "./settings-page.ts";
import { extractPrs } from "./remote.ts";
import type { SidebarStorage } from "./sidebar.ts";
import { StateMark } from "./StateMark.tsx";

export type RunAction = (path: string, body?: unknown) => Promise<void>;

/** The projects of this machine; null until the daemon answered. */
function useProjects(): ProjectView[] | null {
    const [projects, setProjects] = useState<ProjectView[] | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        fetchProjects(abort.signal).then(setProjects, () => undefined);
        return () => abort.abort();
    }, []);
    return projects;
}

const LAST_PROJECT_KEY = "spinner.last-project.v1";

/** The project the operator started last, or "" for no project. Kept across restarts. */
export function loadLastProject(storage: SidebarStorage | undefined): string {
    return storage?.getItem(LAST_PROJECT_KEY) ?? "";
}

export function saveLastProject(storage: SidebarStorage | undefined, project: string): void {
    try {
        storage?.setItem(LAST_PROJECT_KEY, project);
    } catch {
        // A full quota keeps the choice for this page only.
    }
}

export interface Extraction {
    prs: ExtractedPr[];
    ticked: Set<string>;
    /** True between the pause and the daemon's answer. */
    pending: boolean;
    error: string | null;
}

const NO_EXTRACTION: Extraction = { prs: [], ticked: new Set(), pending: false, error: null };

/**
 * Asks the daemon for the PRs of `text` once the typing pauses for `EXTRACT_PAUSE_MS`. A new
 * keystroke cancels the timer and the request in flight. The ticks follow `nextTicks`, so an
 * untick survives a re-extraction while the PR is still in the text.
 */
export function useExtraction(
    text: string, project: string,
): [Extraction, (url: string) => void] {
    const [state, setState] = useState<Extraction>(NO_EXTRACTION);
    // The PRs of the last answer, for `nextTicks`; a ref so the effect does not depend on them.
    const previous = useRef<ExtractedPr[]>([]);
    useEffect(() => {
        if (text.trim() === "") {
            previous.current = [];
            setState(NO_EXTRACTION);
            return;
        }
        const abort = new AbortController();
        const timer = setTimeout(() => {
            setState((old) => ({ ...old, pending: true }));
            const body = project === "" ? { text } : { text, project };
            extractPrs(body, abort.signal).then(
                (found) => {
                    // React runs the updater later, so the earlier list is read now.
                    const earlier = previous.current;
                    previous.current = found.prs;
                    setState((old) => ({
                        prs: found.prs,
                        ticked: nextTicks(old.ticked, earlier, found.prs),
                        pending: false,
                        error: null,
                    }));
                },
                (failure: unknown) => {
                    if (!abort.signal.aborted) {
                        setState((old) => ({ ...old, pending: false, error: String(failure) }));
                    }
                },
            );
        }, EXTRACT_PAUSE_MS);
        return () => {
            clearTimeout(timer);
            abort.abort();
        };
    }, [text, project]);
    const toggle = (url: string) =>
        setState((old) => ({ ...old, ticked: toggleTick(old.ticked, old.prs, url) }));
    return [state, toggle];
}

/** `repo#N` as the row names it: the project's key, else the GitHub repo, else the reference. */
function prLabel(pr: ExtractedPr): string {
    const repo = pr.key ?? pr.repo;
    return repo === null ? pr.ref : `${repo}#${pr.number}`;
}

/** One checkbox per PR: the title, `repo#N`, the branch; unticked with the reason when refused. */
function PrChecklist(props: { extraction: Extraction; onToggle: (url: string) => void }) {
    const { extraction, onToggle } = props;
    if (extraction.prs.length === 0) {
        return null;
    }
    return (
        <ul className="compose-prs" aria-label="Pull requests found">
            {extraction.prs.map((pr) => (
                <li
                    key={prKey(pr)}
                    className={pr.adoptable ? "compose-pr" : "compose-pr compose-pr-off"}
                >
                    <label>
                        <input
                            type="checkbox"
                            checked={extraction.ticked.has(prKey(pr))}
                            disabled={!pr.adoptable}
                            onChange={() => onToggle(prKey(pr))}
                            aria-label={`Adopt ${prLabel(pr)}`}
                        />
                        <span className="compose-pr-title">{pr.title ?? pr.ref}</span>
                        <code className="compose-pr-ref">{prLabel(pr)}</code>
                        {pr.branch !== null && (
                            <span className="muted compose-pr-branch">{pr.branch}</span>
                        )}
                    </label>
                    {pr.reason !== undefined && (
                        <span className="compose-pr-reason">{pr.reason}</span>
                    )}
                </li>
            ))}
        </ul>
    );
}

export interface ComposeFormProps {
    /** The draft lives with the caller, so a switch to a session and back keeps the text. */
    draft: ComposeDraft;
    onDraft: (draft: ComposeDraft) => void;
    /** Posts the create. The caller shows the session at once. */
    onStart: (body: unknown, title: string) => void;
    /** The daemon's sentence when the last start failed. */
    error: string | null;
    /** Moves when `+ New session` or `⌘N` asks for the box while it already shows. */
    focusAsk: number;
    /** The live sessions: the picker lists the project used last first. */
    sessions: readonly [string, SessionView][];
    /** Opens the import page: a first run's way to a project. */
    onImport: () => void;
    /** Asks Spinner to set up a project, as the Projects page does. */
    onAsk: () => void;
    /**
     * The model and the thinking level a new session's agents start with are the defaults of
     * Settings: the box shows them and changes them there, so there is one place they live.
     * Null until the settings have loaded: the two controls are not drawn then.
     */
    settings: Settings | null;
    onSettings: (next: Settings) => void;
}

export interface ComposeDraft {
    text: string;
    project: string;
}

export const EMPTY_DRAFT: ComposeDraft = { text: "", project: "" };

function grow(area: HTMLTextAreaElement): void {
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 280)}px`;
}

/**
 * The model and the thinking level of the session about to start, in the box's footer as in
 * the chat box's (the operator, 2026-12-04, at a box with the project alone: "i still need
 * to be able to set my model settings for a new session"). They are Settings' defaults, shown
 * and changed here: what he picks for this session is what the next one starts with too.
 */
function StartModel(props: {
    settings: Settings;
    onSettings: (next: Settings) => void;
    onDone: () => void;
}) {
    const { settings, onSettings } = props;
    const model = settings.default_model ?? "";
    return (
        <span className="sc-start-model">
            <ModelPicker
                look="quiet"
                value={model}
                label={model === "" ? "default model" : modelLabel(model)}
                title="The model the new session's agents start with (the default in Settings)"
                ariaLabel="Model of the new session"
                none="default model"
                onChange={(value) => onSettings(withDefaultModel(settings, value))}
                onDone={props.onDone}
            />
            <select
                className="ui-select sc-start-thinking"
                title="How much the new session's agents think before they answer"
                aria-label="Thinking level of the new session"
                value={settings.default_thinking ?? ""}
                onChange={(event) => {
                    const value = event.target.value;
                    if (value === "" || is_thinking_level(value)) {
                        onSettings(withDefaultThinking(settings, value));
                    }
                }}
            >
                <option value="">thinking</option>
                {THINKING_LEVELS.map((level) => (
                    <option key={level} value={level}>{level}</option>
                ))}
            </select>
        </span>
    );
}

/** The new-session box: a heading, the paste, and a footer row with the project and Start. */
export function ComposeForm(
    {
        draft, onDraft, onStart, error, focusAsk, sessions, onImport, onAsk, settings,
        onSettings,
    }: ComposeFormProps,
) {
    const projects = useProjects();
    const { text, project } = draft;
    const setText = (next: string) => onDraft({ ...draft, text: next });
    const setProject = (next: string) => onDraft({ ...draft, project: next });
    const [extraction, toggle] = useExtraction(text, project);
    const area = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        if (focusAsk > 0) {
            area.current?.focus();
        }
    }, [focusAsk]);

    const submit = () => {
        if (text.trim() === "") {
            return;
        }
        onStart(startBody(text, project, extraction.ticked, extraction.prs), pendingTitle(text));
    };
    const onSubmit = (event: FormEvent) => {
        event.preventDefault();
        submit();
    };
    const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
        }
    };

    return (
        <form className="sc-start" onSubmit={onSubmit} aria-label="New session">
            <MakersPlate />
            <h2>What should Spinner build?</h2>
            <div className="sc-box">
                <textarea
                    ref={area}
                    className="sc-compose ui-textarea"
                    value={text}
                    onChange={(event) => {
                        setText(event.target.value);
                        grow(event.target);
                    }}
                    onKeyDown={onKey}
                    aria-label="What this is about"
                    placeholder="Paste a ticket, a PR link, or a sentence"
                    rows={5}
                    autoFocus
                />
                <div className="sc-foot">
                    <ProjectPicker
                        rows={pickerRows(projects ?? [], usesOf(sessions))}
                        value={project}
                        onChange={setProject}
                        onDone={() => area.current?.focus()}
                        onImport={onImport}
                        onAsk={onAsk}
                    />
                    {settings !== null && (
                        <StartModel
                            settings={settings}
                            onSettings={onSettings}
                            onDone={() => area.current?.focus()}
                        />
                    )}
                    <button
                        type="submit"
                        className="ui-btn ui-btn-primary"
                        title="Run (⌘Enter)"
                        disabled={text.trim() === ""}
                    >
                        Run
                    </button>
                </div>
            </div>
            <PrChecklist extraction={extraction} onToggle={toggle} />
            {extraction.pending && <p className="muted sc-hint">Looking for PRs…</p>}
            {extraction.error !== null && <p className="sc-start-error">{extraction.error}</p>}
            {error !== null && <p className="sc-start-error">{error}</p>}
        </form>
    );
}

/**
 * Shown until the session's lead exists. The step is the job's last log line as
 * `cleanCommand` reads it; the operator's message shows once, as the chat will show it.
 */
export function SessionStarting(props: { text: string; step: string | null }) {
    return (
        <section className="sc-pending" aria-label="Creating the session">
            <div className="sc-pending-agent">
                <StateMark state="working" title="Creating" />
                Creating the session…
            </div>
            {props.step !== null && <p className="muted">{props.step}</p>}
            {props.text !== "" && <div className="sc-pending-text">{props.text}</div>}
        </section>
    );
}

export function setupStep(log: readonly string[] | undefined): string | null {
    const last = cleanCommand(log?.at(-1) ?? "");
    return last === "" ? null : last;
}

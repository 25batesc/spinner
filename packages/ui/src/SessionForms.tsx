// The form that starts a session: one large box for the paste, the PRs the daemon pulled out
// of the paste as checkboxes, the project, and `Start`. It is Home, centred in the work
// area: `+ New session` and `⌘N` show it from anywhere, and a first launch shows it. The App
// clears the draft once the job that creates the session finishes and selects the session.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import type { ProjectView } from "@spinner/protocol";

import {
    EXTRACT_PAUSE_MS, nextTicks, prKey, startBody, toggleTick, type ExtractedPr,
} from "./compose.ts";
import { cleanCommand } from "./command-text.ts";
import { fetchProjects } from "./events-client.ts";
import { ownProject } from "./projects-hub.ts";
import { pendingTitle } from "./session-cards.ts";
import { extractPrs } from "./remote.ts";
import type { SidebarStorage } from "./sidebar.ts";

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

/** The project the operator started last, or "" for no project. */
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

function ProjectRow(props: {
    projects: ProjectView[];
    value: string;
    onChange: (value: string) => void;
}) {
    const options = [
        { path: "", name: "no project", repos: 0 },
        ...props.projects.map((project) => ({
            path: project.path, name: project.name, repos: project.repos.length,
        })),
    ];
    return (
        <div className="sc-projects" role="radiogroup" aria-label="Project">
            {options.map((option) => (
                <button
                    key={option.path === "" ? "none" : option.path}
                    type="button"
                    className="sc-project ui-btn"
                    role="radio"
                    aria-checked={props.value === option.path}
                    aria-pressed={props.value === option.path}
                    onClick={() => props.onChange(option.path)}
                >
                    {option.name}
                    {option.path !== "" && (
                        <span className="muted"> {option.repos}</span>
                    )}
                </button>
            ))}
        </div>
    );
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
    /** Opens the import page: a first run's way to a project. */
    onImport: () => void;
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

/** The new-session box: a heading, the paste, the project, and Start. */
export function ComposeForm(
    { draft, onDraft, onStart, error, focusAsk, onImport }: ComposeFormProps,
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
            <h2>What should Spinner build?</h2>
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
                rows={5}
                autoFocus
            />
            <ProjectRow projects={projects ?? []} value={project} onChange={setProject} />
            {projects !== null && !ownProject(projects) && (
                // A first run has no project of his own and no list of sessions to reach
                // Projects from, so the way to a teammate's project file is here.
                <button type="button" className="ui-link sc-import" onClick={onImport}>
                    Import a project file…
                </button>
            )}
            <PrChecklist extraction={extraction} onToggle={toggle} />
            {extraction.pending && <p className="muted sc-hint">Looking for PRs…</p>}
            {extraction.error !== null && <p className="sc-start-error">{extraction.error}</p>}
            {error !== null && <p className="sc-start-error">{error}</p>}
            <button type="submit" className="ui-btn ui-btn-primary" disabled={text.trim() === ""}>
                Start
            </button>
            <p className="muted sc-hint">
                Paste a ticket, a PR link, or a sentence. Cmd+Enter starts.
            </p>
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
                <span className="dot session-working" title="Creating" />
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

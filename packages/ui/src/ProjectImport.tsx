// The import page (`#/projects/import`): one project file becomes a project on this Mac.
// One column, the steps in order, each step's result staying above the next: the file, what
// it is, what it can run, where the repos are, the import, and what the machine still
// lacks. A project file is code, so the page shows every command before it offers `Import`,
// and nothing is sent to `POST /projects/import` before he says he read them. The state is
// `project-import.ts`; this file draws it.
import {
    useEffect, useReducer, useRef, useState, type ClipboardEvent, type DragEvent,
} from "react";

import type { Job, ProjectInspectRepo, ProjectView } from "@spinner/protocol";

import { postAction } from "./events-client.ts";
import { Icon } from "./PaneHead.tsx";
import {
    choiceProblem, commandCount, existingNote, fileLine, fileSize, IMPORT_START, importLines,
    importReady, importRequest, importStep, loadImportFile, mayImport, saveImportFile,
    type ImportFile, type ImportState, type ImportStep, type Inspected, type RepoChoice,
    type RepoPick,
} from "./project-import.ts";
import { ProjectCheck } from "./ProjectCheck.tsx";
import { inspectProjectFile } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";
import "./hub-pages.css";
import "./project-share.css";
import { StateMark } from "./StateMark.tsx";

export interface ProjectImportProps {
    jobs: Readonly<Record<string, Job>>;
    /** The projects of this machine: the imported one's file is read from here. */
    projects: readonly ProjectView[];
    onBack: () => void;
    /** Home, with the project chosen. */
    onStart: (name: string) => void;
    onOpen: (name: string) => void;
    /** Starts a session without a project whose first message is `text`. */
    onAsk: (text: string) => void;
}

function windowStorage(): Storage | undefined {
    try {
        return window.sessionStorage;
    } catch {
        return undefined;
    }
}

function startState(): ImportState {
    const file = loadImportFile(windowStorage());
    return file === null ? IMPORT_START : importStep(IMPORT_START, { type: "file", file });
}

export function ProjectImport(props: ProjectImportProps) {
    const [state, dispatch] = useReducer(importStep, undefined, startState);
    const { step, file } = state;
    const root = useRef<HTMLDivElement>(null);

    // A reload of the window finds the file; an import that ended has no file to keep.
    useEffect(() => {
        saveImportFile(windowStorage(), step.at === "checked" ? null : file);
    }, [file, step.at]);

    const reading = step.at === "reading" ? file?.text : undefined;
    useEffect(() => {
        if (reading === undefined) {
            return;
        }
        const abort = new AbortController();
        inspectProjectFile(reading, abort.signal).then(
            (answer) => dispatch({ type: "inspected", answer }),
            (failure: unknown) => {
                if (!abort.signal.aborted) {
                    dispatch({ type: "inspect-failed", error: daemonSentence(failure) });
                }
            },
        );
        return () => abort.abort();
    }, [reading]);

    const job = step.at === "importing" && step.job !== null ? props.jobs[step.job] : undefined;
    useEffect(() => {
        if (job !== undefined) {
            dispatch({ type: "job", job });
        }
    }, [job]);

    // A step that completed hands the focus to the first control of the next one.
    useEffect(() => {
        root.current?.querySelector<HTMLElement>(`[data-step-focus="${step.at}"]`)?.focus();
    }, [step.at]);

    const send = () => {
        if (file === null || (step.at !== "repos" && step.at !== "failed")) {
            return;
        }
        dispatch({ type: "import" });
        postAction("/projects/import", importRequest(file.text, step)).then(
            (accepted) => dispatch({ type: "accepted", job: accepted.id }),
            (failure: unknown) => dispatch({ type: "refused", error: daemonSentence(failure) }),
        );
    };
    const take = (taken: ImportFile) => dispatch({ type: "file", file: taken });
    const onDrop = (event: DragEvent) => {
        event.preventDefault();
        const dropped = event.dataTransfer.files[0];
        if (dropped !== undefined && step.at !== "importing") {
            void dropped.text().then((text) => take({ name: dropped.name, text }));
        }
    };
    const inspected = "inspected" in step ? step.inspected : undefined;
    const chosen = "choices" in step ? step : undefined;
    const log = step.at === "importing" ? job?.log ?? [] : "log" in step ? step.log : undefined;
    return (
        <section
            className="hub-page ps-page"
            aria-label="Import a project"
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
        >
            <header className="hub-project-head ui-pane-head">
                <button type="button" className="ui-btn" onClick={props.onBack}>Projects</button>
                <h2>Import a project</h2>
            </header>
            <div className="hub-project-body">
                <div className="ps" ref={root}>
                    <FileStep
                        state={state}
                        locked={step.at === "importing"}
                        onFile={take}
                        onReset={() => dispatch({ type: "reset" })}
                    />
                    {inspected !== undefined && <WhatStep inspected={inspected} />}
                    {inspected !== undefined && mayImport(inspected) && (
                        <CommandsStep
                            inspected={inspected}
                            trusted={step.at !== "inspected"}
                            onTrust={() => dispatch({ type: "trust" })}
                        />
                    )}
                    {chosen !== undefined && (
                        <ReposStep
                            chosen={chosen}
                            onChoose={(key, choice) => dispatch({ type: "choose", key, choice })}
                            onReplace={(replace) => dispatch({ type: "replace", replace })}
                            onImport={send}
                        />
                    )}
                    {log !== undefined && (
                        <section className="ps-step" aria-labelledby="ps-e">
                            <h3 id="ps-e" className="ui-label">Importing</h3>
                            <ImportLog
                                lines={importLines(log)}
                                last={step.at === "importing"
                                    ? "running"
                                    : step.at === "failed" ? "failed" : "done"}
                            />
                            {step.at === "failed" && (
                                <div className="ps-failed ui-notice ui-notice-fail" role="alert">
                                    <span>{step.error}</span>
                                    <button
                                        type="button"
                                        className="ui-btn ui-btn-primary"
                                        data-step-focus="failed"
                                        disabled={!importReady(step)}
                                        onClick={send}
                                    >
                                        Try again
                                    </button>
                                </div>
                            )}
                        </section>
                    )}
                    {step.at === "checked" && (
                        <section
                            className="ps-step"
                            aria-labelledby="ps-f"
                            tabIndex={-1}
                            data-step-focus="checked"
                        >
                            <h3 id="ps-f" className="ui-label">This machine</h3>
                            <ProjectCheck
                                name={step.inspected.name}
                                path={props.projects.find(
                                    (project) => project.name === step.inspected.name,
                                )?.path}
                                jobs={props.jobs}
                                auto
                                onAsk={props.onAsk}
                            />
                            <div className="ps-actions">
                                <button
                                    type="button"
                                    className="ui-btn ui-btn-primary"
                                    onClick={() => props.onStart(step.inspected.name)}
                                >
                                    Start a session
                                </button>
                                <button
                                    type="button"
                                    className="ui-btn"
                                    onClick={() => props.onOpen(step.inspected.name)}
                                >
                                    Open the project
                                </button>
                            </div>
                        </section>
                    )}
                </div>
            </div>
        </section>
    );
}

/** Step a: the chooser while no file loaded; one line with the file's name after. */
function FileStep({ state, locked, onFile, onReset }: {
    state: ImportState;
    locked: boolean;
    onFile: (file: ImportFile) => void;
    onReset: () => void;
}) {
    const { step, file } = state;
    const input = useRef<HTMLInputElement>(null);
    const [pasted, setPasted] = useState("");
    const choosing = step.at === "file" || step.at === "reading" || step.at === "problems";
    const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
        // A paste into the empty box is the whole file: it is read at once.
        const text = event.clipboardData.getData("text");
        if (pasted === "" && text.trim() !== "") {
            event.preventDefault();
            onFile({ name: null, text });
        }
    };
    return (
        <section className="ps-step" aria-labelledby="ps-a">
            <h3 id="ps-a" className="ui-label">The file</h3>
            {file !== null && (
                <p className="ps-file">
                    <span>{fileLine(file)}</span>
                    {!choosing && (
                        <button
                            type="button"
                            className="ui-btn"
                            onClick={onReset}
                            disabled={locked}
                        >
                            Choose another file
                        </button>
                    )}
                </p>
            )}
            {step.at === "reading" && <p className="muted" role="status">Reading the file…</p>}
            {step.at === "file" && step.error !== null && (
                <p className="ps-fail" role="alert">{step.error}</p>
            )}
            {step.at === "problems" && (
                <div className="ps-problems" role="alert">
                    <p>This file does not load:</p>
                    <ul>
                        {step.problems.map((problem) => <li key={problem}>{problem}</li>)}
                    </ul>
                </div>
            )}
            {choosing && (
                <div className="ps-choose">
                    <p className="muted">
                        A project file ends in .spinner.yaml. Choose it, drop it on this page, or
                        paste its text.
                    </p>
                    <input
                        ref={input}
                        type="file"
                        accept=".yaml,.yml"
                        hidden
                        aria-label="Project file"
                        onChange={(event) => {
                            const picked = event.target.files?.[0];
                            if (picked !== undefined) {
                                void picked.text().then((text) => {
                                    onFile({ name: picked.name, text });
                                });
                            }
                            event.target.value = "";
                        }}
                    />
                    <button
                        type="button"
                        className={step.at === "problems" ? "ui-btn" : "ui-btn ui-btn-primary"}
                        onClick={() => input.current?.click()}
                    >
                        {file === null ? "Choose a file…" : "Choose another file…"}
                    </button>
                    <textarea
                        className="ps-paste ui-textarea"
                        aria-label="The file's text"
                        placeholder="Or paste the file's text here"
                        rows={3}
                        value={pasted}
                        onChange={(event) => setPasted(event.target.value)}
                        onPaste={onPaste}
                    />
                    {pasted.trim() !== "" && (
                        <button
                            type="button"
                            className="ui-btn"
                            onClick={() => {
                                onFile({ name: null, text: pasted });
                                setPasted("");
                            }}
                        >
                            Read this text
                        </button>
                    )}
                </div>
            )}
        </section>
    );
}

/** Step b: the project's name, repos, services and files, and a project of that name here. */
function WhatStep({ inspected }: { inspected: Inspected }) {
    const { name, answer } = inspected;
    const note = existingNote(name, answer.existing);
    return (
        <section className="ps-step" aria-labelledby="ps-b">
            <h3 id="ps-b" className="ui-label">What it is</h3>
            <p className="ps-name">{name}</p>
            {note !== null && (
                <p
                    className={note.blocked
                        ? "ui-notice ui-notice-fail"
                        : "ui-notice ui-notice-warn"}
                    role={note.blocked ? "alert" : "note"}
                >
                    {note.sentence}
                </p>
            )}
            <dl className="ps-facts">
                <Facts
                    label="Repos"
                    rows={answer.repos.map((repo) => ({
                        key: repo.key, value: repo.url ?? "no URL in the file",
                    }))}
                />
                <Facts
                    label="Services"
                    rows={answer.services.map((service) => ({
                        key: service.name, value: service.line,
                    }))}
                />
                <Facts
                    label="Files"
                    rows={answer.files.map((entry) => ({
                        key: entry.path, value: fileSize(entry.bytes),
                    }))}
                />
                <Facts
                    label="Accounts"
                    rows={answer.accounts.map((account) => ({
                        key: account.name,
                        value: `${account.label}: you enter ${account.fields.join(", ")}`,
                    }))}
                />
            </dl>
        </section>
    );
}

function Facts({ label, rows }: { label: string; rows: { key: string; value: string }[] }) {
    if (rows.length === 0) {
        return null;
    }
    return (
        <div className="ps-fact-group">
            <dt>{label}</dt>
            <dd>
                <ul>
                    {rows.map((row) => (
                        <li key={row.key}>
                            <span className="ps-key">{row.key}</span>
                            <span>{row.value}</span>
                        </li>
                    ))}
                </ul>
            </dd>
        </div>
    );
}

/** Step c: every command the file can run, and the one action that says he read them. */
function CommandsStep({ inspected, trusted, onTrust }: {
    inspected: Inspected;
    trusted: boolean;
    onTrust: () => void;
}) {
    const { commands } = inspected.answer;
    return (
        <section className="ps-step" aria-labelledby="ps-c">
            <h3 id="ps-c" className="ui-label">What it can run</h3>
            <p>
                {commands.length === 0
                    ? "This file runs no command on this Mac."
                    : "This file runs commands on this Mac. Read them before you import."}
                {commands.length > 0 && (
                    <span className="muted"> {commandCount(commands.length)}.</span>
                )}
            </p>
            {commands.length > 0 && (
                <ol
                    className="ps-commands ps-mono"
                    tabIndex={0}
                    aria-label="The commands this file can run"
                    data-step-focus="inspected"
                >
                    {commands.map((entry) => (
                        <li key={entry.source}>
                            <span className="ps-source">{entry.source}</span>
                            <code>{entry.command}</code>
                        </li>
                    ))}
                </ol>
            )}
            {!trusted && (
                <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    onClick={onTrust}
                    data-step-focus={commands.length === 0 ? "inspected" : undefined}
                >
                    {commands.length === 0 ? "Continue" : "I read them. Continue"}
                </button>
            )}
        </section>
    );
}

type ChosenStep = Extract<ImportStep, { choices: Record<string, RepoChoice> }>;

/** Step d: a place for each repo, and `Import`. */
function ReposStep({ chosen, onChoose, onReplace, onImport }: {
    chosen: ChosenStep;
    onChoose: (key: string, choice: RepoChoice) => void;
    onReplace: (replace: boolean) => void;
    onImport: () => void;
}) {
    const { at } = chosen;
    const { name, answer } = chosen.inspected;
    const open = at === "repos" || at === "failed";
    return (
        <section className="ps-step" aria-labelledby="ps-d">
            <h3 id="ps-d" className="ui-label">Where the repos are</h3>
            {answer.repos.length === 0 && <p className="muted">This file has no repos.</p>}
            {answer.repos.length > 0 && (
                <div className="ps-repos ui-group">
                    {answer.repos.map((repo, index) => {
                        const choice = chosen.choices[repo.key];
                        return choice === undefined ? null : (
                            <RepoRow
                                key={repo.key}
                                repo={repo}
                                choice={choice}
                                disabled={!open}
                                first={index === 0}
                                onChoose={(next) => onChoose(repo.key, next)}
                            />
                        );
                    })}
                </div>
            )}
            {answer.existing?.replaceable === true && (
                <label className="ps-replace">
                    <input
                        type="checkbox"
                        checked={chosen.replace}
                        disabled={!open}
                        onChange={(event) => onReplace(event.target.checked)}
                    />
                    Replace the project {name} that is on this Mac
                </label>
            )}
            {(at === "repos" || at === "importing") && (
                <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    disabled={at === "importing" || !importReady(chosen)}
                    onClick={onImport}
                    data-step-focus={answer.repos.length === 0 ? "repos" : undefined}
                >
                    {at === "importing" ? "Importing…" : "Import"}
                </button>
            )}
        </section>
    );
}

function samePick(a: RepoPick, b: RepoPick): boolean {
    return a.kind === b.kind && (a.kind !== "clone" || (b.kind === "clone" && a.path === b.path));
}

function RepoRow({ repo, choice, disabled, first, onChoose }: {
    repo: ProjectInspectRepo;
    choice: RepoChoice;
    disabled: boolean;
    first: boolean;
    onChoose: (choice: RepoChoice) => void;
}) {
    const group = `ps-repo-${repo.key}`;
    const radio = (pick: RepoPick, focus: boolean) => ({
        type: "radio" as const,
        name: group,
        checked: samePick(choice.pick, pick),
        onChange: () => onChoose({ ...choice, pick }),
        ...(focus && first ? { "data-step-focus": "repos" } : {}),
    });
    const problem = choiceProblem(repo, choice);
    const noClone = repo.clones.length === 0;
    // Tab passes the field of a kind that is not chosen, so walking the page by keys never
    // changes a choice; a click into such a field chooses its kind.
    const reach = (kind: RepoPick["kind"]) => (choice.pick.kind === kind ? 0 : -1);
    return (
        <fieldset className="ps-repo" disabled={disabled} data-repo={repo.key}>
            <legend className="ps-key">{repo.key}</legend>
            {repo.clones.map((path, index) => (
                <label key={path} className="ps-option">
                    <input {...radio({ kind: "clone", path }, index === 0)} />
                    <span>Use the clone at</span>
                    <span className="ps-path">{path}</span>
                </label>
            ))}
            {noClone && (
                <p className="muted ps-none">
                    {repo.url === null
                        ? "The file has no URL for this repo, so Spinner can neither find nor "
                            + "clone it. Say where it is."
                        : "No clone of it was found on this Mac."}
                </p>
            )}
            <label className="ps-option">
                <input {...radio({ kind: "folder" }, noClone && repo.url === null)} />
                <span>Another folder…</span>
                <input
                    className="ps-field ui-input"
                    type="text"
                    aria-label={`Folder of ${repo.key}`}
                    placeholder={repo.hint}
                    value={choice.folder}
                    tabIndex={reach("folder")}
                    spellCheck={false}
                    onFocus={() => onChoose({ ...choice, pick: { kind: "folder" } })}
                    onChange={(event) => onChoose({
                        ...choice, pick: { kind: "folder" }, folder: event.target.value,
                    })}
                />
            </label>
            {repo.url !== null && (
                <label className="ps-option">
                    <input {...radio({ kind: "new" }, noClone)} />
                    <span>Clone it for me into</span>
                    <input
                        className="ps-field ui-input"
                        type="text"
                        aria-label={`Folder to clone ${repo.key} into`}
                        value={choice.into}
                        tabIndex={reach("new")}
                        spellCheck={false}
                        onFocus={() => onChoose({ ...choice, pick: { kind: "new" } })}
                        onChange={(event) => onChoose({
                            ...choice, pick: { kind: "new" }, into: event.target.value,
                        })}
                    />
                </label>
            )}
            {problem !== null && <p className="ps-hint">{problem}</p>}
        </fieldset>
    );
}

/** Step e: the job's lines as they come; the last one is the step that runs or failed. */
function ImportLog({ lines, last }: {
    lines: readonly string[];
    last: "running" | "failed" | "done";
}) {
    return (
        <ol
            className="ps-log"
            aria-live="polite"
            tabIndex={-1}
            data-step-focus="importing"
            aria-label="The steps of the import"
        >
            {lines.length === 0 && <li className="muted">Starting…</li>}
            {lines.map((line, index) => {
                const state = index === lines.length - 1 ? last : "done";
                return (
                    <li
                        key={`${index}:${line}`}
                        data-state={state}
                        aria-current={state === "running" ? "step" : undefined}
                    >
                        <span className="ps-log-mark" aria-hidden="true">
                            {state === "done" && <Icon name="check" />}
                            {state === "running" && <StateMark state="working" />}
                            {state === "failed" && <span className="ui-dot ui-dot-fail" />}
                        </span>
                        <span>{line}</span>
                    </li>
                );
            })}
        </ol>
    );
}

// The check list: what this machine has and lacks for a project, one row per line of
// `GET /projects/:name/check`, in the daemon's order. A line with a fix has its button;
// the fix is a job, its last line shows on the row, and the check is read again when it
// ends. The check runs the project's own commands, so nothing here reads it by itself
// except where the caller says so (`auto`: the import page, right after its job).
import { useEffect, useRef, useState } from "react";

import type { Job, ProjectCheckLine } from "@spinner/protocol";

import { postAction } from "./events-client.ts";
import { Icon } from "./PaneHead.tsx";
import {
    checkSummary, detailParts, finishSetupText, isAccountLine, lastLogLine, openLines,
    stateWord,
} from "./project-check.ts";
import { projectAddress } from "./preview-login.ts";
import { ACCOUNTS_ID } from "./ProjectAccounts.tsx";
import { fetchProjectCheck } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";
import "./project-share.css";
import { StateMark } from "./StateMark.tsx";

export interface ProjectCheckProps {
    name: string;
    /** The project's spec file, for the message to Spinner. Undefined until it is known. */
    path: string | undefined;
    jobs: Readonly<Record<string, Job>>;
    /** True where the check may run as the list appears. */
    auto: boolean;
    /** Starts a session without a project whose first message is `text`. */
    onAsk: (text: string) => void;
}

interface Read {
    /** Null before the first answer. */
    lines: readonly ProjectCheckLine[] | null;
    reading: boolean;
    error: string | null;
}

export function ProjectCheck({ name, path, jobs, auto, onAsk }: ProjectCheckProps) {
    const [read, setRead] = useState<Read>({ lines: null, reading: false, error: null });
    // The fix job of a line, by line id, and a fix the daemon refused to start.
    const [fixes, setFixes] = useState<Record<string, string>>({});
    const [refused, setRefused] = useState<Record<string, string>>({});
    const reading = useRef<AbortController | null>(null);
    const check = () => {
        reading.current?.abort();
        const abort = new AbortController();
        reading.current = abort;
        setRead((old) => ({ ...old, reading: true, error: null }));
        fetchProjectCheck(name, abort.signal).then(
            (lines) => setRead({ lines, reading: false, error: null }),
            (failure: unknown) => {
                if (!abort.signal.aborted) {
                    setRead((old) => ({ ...old, reading: false, error: daemonSentence(failure) }));
                }
            },
        );
    };
    useEffect(() => {
        if (auto) {
            check();
        }
        return () => reading.current?.abort();
        // Once per project: `check` is a fresh closure on every render.
    }, [name, auto]);
    // A fix that ended, well or not, changed the machine: the list is read again, once.
    const reread = useRef(new Set<string>());
    const ended = Object.values(fixes)
        .filter((id) => jobs[id] !== undefined && jobs[id].state !== "running")
        .join(" ");
    useEffect(() => {
        const fresh = ended.split(" ").filter((id) => id !== "" && !reread.current.has(id));
        if (fresh.length === 0) {
            return;
        }
        for (const id of fresh) {
            reread.current.add(id);
        }
        check();
    }, [ended]);
    const fix = (line: ProjectCheckLine) => {
        setRefused((old) => (
            Object.fromEntries(Object.entries(old).filter(([id]) => id !== line.id))
        ));
        const route = `/projects/${encodeURIComponent(name)}/check/${line.id}/fix`;
        postAction(route).then(
            (job) => setFixes((old) => ({ ...old, [line.id]: job.id })),
            (failure: unknown) => {
                setRefused((old) => ({ ...old, [line.id]: daemonSentence(failure) }));
            },
        );
    };
    const { lines } = read;
    const open = lines === null ? [] : openLines(lines);
    return (
        <div className="pc" aria-busy={read.reading}>
            <div className="pc-head">
                <p className={lines === null ? "pc-summary pc-idle" : "pc-summary"} role="status">
                    {lines !== null && checkSummary(lines)}
                    {lines === null && read.reading && "Checking this machine…"}
                    {lines === null && !read.reading && read.error === null
                        && "The check runs the project's own commands on this Mac."}
                </p>
                <button type="button" className="ui-btn" onClick={check} disabled={read.reading}>
                    {lines === null ? "Check this machine" : "Check again"}
                </button>
            </div>
            {read.error !== null && <p className="ps-fail" role="alert">{read.error}</p>}
            {lines !== null && (
                <ul
                    className="pc-list ui-group"
                    aria-label={`What ${name} needs of this machine`}
                >
                    {lines.map((line) => (
                        <CheckRow
                            key={line.id}
                            project={name}
                            line={line}
                            job={jobs[fixes[line.id] ?? ""]}
                            refused={refused[line.id]}
                            onFix={() => fix(line)}
                        />
                    ))}
                </ul>
            )}
            {open.length > 0 && lines !== null && (
                <div className="pc-foot">
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={path === undefined}
                        onClick={() => {
                            if (path !== undefined) {
                                onAsk(finishSetupText(name, path, lines));
                            }
                        }}
                    >
                        Ask Spinner to finish the setup
                    </button>
                    <span className="muted">
                        It starts a session without a project and gives it these lines.
                    </span>
                </div>
            )}
        </div>
    );
}

function CheckRow({ project, line, job, refused, onFix }: {
    project: string;
    line: ProjectCheckLine;
    job: Job | undefined;
    refused: string | undefined;
    onFix: () => void;
}) {
    const detail = detailParts(line.detail);
    const running = job?.state === "running";
    // A line that is `ok` and has a fix is a note with an offer: its failed job shows too.
    const failed = job?.state === "failed" && (line.state !== "ok" || line.fix !== undefined);
    return (
        <li className="pc-row" data-line={line.id} data-state={line.state}>
            <span className="pc-mark" role="img" aria-label={stateWord(line.state)}>
                {line.state === "ok"
                    ? <Icon name="check" />
                    : (
                        <StateMark
                            state={line.state === "missing" ? "seen" : "plain"}
                            title={stateWord(line.state)}
                        />
                    )}
            </span>
            <div className="pc-main">
                <p className="pc-line">
                    <span className="pc-name">{line.name}</span>
                    {detail.first !== "" && <span className="pc-detail">{detail.first}</span>}
                </p>
                {detail.rest !== "" && (
                    <details className="pc-more">
                        <summary>The rest of the output</summary>
                        <pre className="ps-mono" tabIndex={0}>{detail.rest}</pre>
                    </details>
                )}
                {line.help !== undefined && !isAccountLine(line) && (
                    <p className="pc-help">{line.help}</p>
                )}
                {line.help !== undefined && isAccountLine(line) && (
                    <p className="pc-help">
                        <a
                            href={projectAddress(project)}
                            onClick={() => {
                                document.getElementById(ACCOUNTS_ID)?.scrollIntoView();
                            }}
                        >
                            {line.help}
                        </a>
                    </p>
                )}
                {running && (
                    <p className="pc-progress" role="status">
                        <StateMark state="working" />
                        {lastLogLine(job) === "" ? "Starting the fix…" : lastLogLine(job)}
                    </p>
                )}
                {failed && (
                    <p className="ps-fail" role="alert">
                        {job.error ?? "The fix failed."} <code>{lastLogLine(job)}</code>
                    </p>
                )}
                {refused !== undefined && <p className="ps-fail" role="alert">{refused}</p>}
            </div>
            {line.fix !== undefined && (
                <button
                    type="button"
                    className="pc-fix ui-btn"
                    onClick={onFix}
                    disabled={running}
                    title={line.fix.label}
                >
                    {line.fix.label}
                </button>
            )}
        </li>
    );
}

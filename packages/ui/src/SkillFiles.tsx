// A skill's files as a table: path, kind and size. A click on a file shows its text under
// its row, read from the daemon when it is first opened. A link is listed and never opened.
// The review of a source's skill and an installed skill's page both draw this.
import { Fragment, useState } from "react";

import type { SkillFile, SkillFileTextResponse } from "@spinner/protocol";

import { daemonSentence } from "./session-cards.ts";
import { fileKindWords, fileSize } from "./skills.ts";
import { StateMark } from "./StateMark.tsx";

export interface SkillFilesProps {
    files: readonly SkillFile[];
    truncated: boolean;
    /** Reads one file's text. */
    read: (path: string) => Promise<SkillFileTextResponse>;
    /** Called once per file when its text arrived, so a review can count what he opened. */
    onOpened?: (path: string) => void;
}

/** What is known of an opened file: its text, why there is none, or that it is on its way. */
type Opened = SkillFileTextResponse | { error: string } | "reading";

function isLink(file: SkillFile): boolean {
    return file.kind === "link" || file.kind === "link_outside";
}

export function SkillFiles(props: SkillFilesProps) {
    const [opened, setOpened] = useState<Readonly<Record<string, Opened | undefined>>>({});
    const toggle = (path: string) => {
        if (opened[path] !== undefined) {
            setOpened((old) => ({ ...old, [path]: undefined }));
            return;
        }
        setOpened((old) => ({ ...old, [path]: "reading" }));
        props.read(path).then(
            (answer) => {
                setOpened((old) => ({ ...old, [path]: answer }));
                props.onOpened?.(path);
            },
            (failure: unknown) => {
                setOpened((old) => ({ ...old, [path]: { error: daemonSentence(failure) } }));
            },
        );
    };
    return (
        <>
            <table className="ui-table sk-files">
                <thead><tr><th>File</th><th>Kind</th><th>Size</th></tr></thead>
                <tbody>
                    {props.files.map((file) => {
                        const state = opened[file.path];
                        return (
                            <Fragment key={file.path}>
                                <tr data-kind={file.kind} data-file={file.path}>
                                    <td className="sk-path">
                                        {isLink(file) ? file.path : (
                                            <button
                                                type="button"
                                                className="ui-link sk-file-open"
                                                aria-expanded={state !== undefined}
                                                onClick={() => toggle(file.path)}
                                            >
                                                {file.path}
                                            </button>
                                        )}
                                    </td>
                                    <td>
                                        {file.kind !== "file" && (
                                            <span className="sk-row-state">
                                                <StateMark
                                                    state={file.kind === "link_outside"
                                                        ? "failed"
                                                        : "seen"}
                                                    title={fileKindWords(file)}
                                                />
                                                {fileKindWords(file)}
                                            </span>
                                        )}
                                    </td>
                                    <td>{isLink(file) ? "" : fileSize(file.bytes)}</td>
                                </tr>
                                {state !== undefined && (
                                    <tr className="sk-file-text" data-file-text={file.path}>
                                        <td colSpan={3}><FileText state={state} /></td>
                                    </tr>
                                )}
                            </Fragment>
                        );
                    })}
                </tbody>
            </table>
            {props.truncated && (
                <p className="sk-note">The skill has more files than the page lists.</p>
            )}
        </>
    );
}

function FileText({ state }: { state: Opened }) {
    if (state === "reading") {
        return <p className="muted">Reading…</p>;
    }
    if ("error" in state) {
        return <p className="ps-fail" role="alert">{state.error}</p>;
    }
    return (
        <>
            {state.note !== null && <p className="sk-note" data-file-note="">{state.note}</p>}
            {state.text !== null && (
                <pre className="ps-mono sk-file-pre" tabIndex={0}>{state.text}</pre>
            )}
        </>
    );
}

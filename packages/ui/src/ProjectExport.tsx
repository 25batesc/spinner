// The export panel of a project's page: the project as one file to send, read from
// `GET /projects/:name/export` when the panel opens. The daemon writes nothing; the file
// leaves through a download or the clipboard.
import { useState } from "react";

import type { ProjectExportResponse } from "@spinner/protocol";

import { exportDownload } from "./project-export.ts";
import { fetchProjectExport, useLoaded } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";
import "./project-share.css";

export interface ProjectExportProps {
    name: string;
    onClose: () => void;
}

export function ProjectExport({ name, onClose }: ProjectExportProps) {
    const loaded = useLoaded(`export:${name}`, (signal) => fetchProjectExport(name, signal));
    const [copied, setCopied] = useState<string | null>(null);
    const answer = loaded.value;
    const download = (file: ProjectExportResponse) => {
        const { name: fileName, blob } = exportDownload(file);
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
    };
    const copy = (text: string) => {
        navigator.clipboard.writeText(text).then(
            () => setCopied("Copied."),
            (failure: unknown) => setCopied(`Not copied: ${daemonSentence(failure)}`),
        );
    };
    return (
        <section className="px ui-card" aria-label={`Export ${name}`}>
            <p className="px-what">
                This is the project as one file: its spinner.yaml with each repo's git URL,
                without this machine's paths, and the small files it names. It never holds a
                secret.
            </p>
            {loaded.error !== null && (
                <p className="ps-fail" role="alert">{daemonSentence(loaded.error)}</p>
            )}
            {answer === undefined && loaded.error === null && (
                <p className="muted" role="status">Writing the file…</p>
            )}
            {answer !== undefined && answer.warnings.length > 0 && (
                <div className="px-warnings" role="group" aria-label="Warnings">
                    <p>These lines still name this machine:</p>
                    <ul>
                        {answer.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                    </ul>
                </div>
            )}
            {answer !== undefined && (
                <pre
                    className="ps-mono px-text"
                    tabIndex={0}
                    role="region"
                    aria-label={answer.file_name}
                >
                    {answer.text}
                </pre>
            )}
            <div className="px-actions">
                {answer !== undefined && (
                    <>
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary"
                            onClick={() => download(answer)}
                        >
                            Download {answer.file_name}
                        </button>
                        <button
                            type="button"
                            className="ui-btn"
                            onClick={() => copy(answer.text)}
                        >
                            Copy
                        </button>
                    </>
                )}
                <button type="button" className="ui-btn" onClick={onClose}>Close</button>
                {copied !== null && <span className="muted" role="status">{copied}</span>}
            </div>
        </section>
    );
}

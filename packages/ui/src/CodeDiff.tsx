// The diff of a file the session changed, in the Library's code reader (asked whether he
// wants a diff of a changed file, the operator said: "optional"; it is a switch on a
// changed file, `file` by default). The daemon reads git's unified diff of the one file
// against the session's base; this draws its lines as the reader draws a file: the new
// file's line numbers, the file's own colours on the lines that are in the file, the tokens
// of a pull request's `+` and `−` on an added and a removed line, and a quiet hunk header.
// It is for reading: a comment is made in `file`, and a press on a line number goes there.
import { useMemo, type KeyboardEvent } from "react";

import type { CodeDiff as Diff, CodeDiffLine } from "@spinner/protocol";

import { sourceLines } from "./code-view.ts";
import { sourceLineHtml } from "./CodeReader.tsx";

export interface CodeDiffProps {
    path: string;
    /** The file as it is now: a line of the diff that is in it is drawn in its colours. */
    text: string;
    diff: Diff;
    /** The comment whose mark a line carries, by the line's number in the file. */
    marks: ReadonlyMap<number, string>;
    /** He pressed a line number: that line shows in `file`. */
    onLine: (line: number) => void;
}

const SIGN: Readonly<Record<CodeDiffLine["kind"], string>> = {
    added: "+", removed: "−", context: "", hunk: "", note: "",
};

export function CodeDiff({ path, text, diff, marks, onLine }: CodeDiffProps) {
    const plain = useMemo(() => sourceLines(text), [text]);
    const html = useMemo(() => sourceLineHtml(path, text, plain.length), [path, text, plain]);
    const keys = (event: KeyboardEvent<HTMLSpanElement>, line: number) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onLine(line);
        }
    };
    return (
        <div className="cv-code cv-diff">
            <div className="cv-lines">
                {diff.lines.map((line, index) => {
                    if (line.kind === "hunk" || line.kind === "note") {
                        return <div key={index} className="cv-hunk">{line.text}</div>;
                    }
                    const at = line.line;
                    // The file may have been read a moment before the diff: a line that is
                    // not the file's line any more is drawn without the file's colours.
                    const inFile = at !== null && plain[at - 1] === line.text;
                    const coloured = inFile ? html[at - 1] : undefined;
                    return (
                        <div
                            key={index}
                            className="cv-row"
                            data-kind={line.kind}
                            data-line={at ?? undefined}
                            data-comment={at === null ? undefined : marks.get(at)}
                        >
                            {at === null ? (
                                <span className="cv-no" aria-hidden="true" />
                            ) : (
                                <span
                                    className="cv-no"
                                    role="button"
                                    tabIndex={0}
                                    data-n={at}
                                    aria-label={`Line ${at}: show it in the file`}
                                    onClick={() => onLine(at)}
                                    onKeyDown={(event) => keys(event, at)}
                                />
                            )}
                            <span className="cv-sign" aria-hidden="true">{SIGN[line.kind]}</span>
                            {coloured === undefined ? (
                                <span className="cv-text">{line.text}</span>
                            ) : (
                                <span
                                    className="cv-text"
                                    // The markup is `sourceLineHtml`: highlight.js's own spans.
                                    dangerouslySetInnerHTML={{ __html: coloured }}
                                />
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

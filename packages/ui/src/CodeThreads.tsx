// What stands under a line of the Library's code reader (`CodeReader.tsx`): the threads on
// the lines that end there, and the box of a new comment. A thread is the thread of every
// other place (`CommentThreads.tsx`), and the box is the document reader's. A resolved
// thread is folded to one line where it stood, with the control the document reader folds
// its resolved threads with; a click opens it.
import { Fragment } from "react";

import { foldedLine, selectionLabel, threadPlace, type CodeBlock } from "./code-view.ts";
import { CommentThread } from "./CommentThreads.tsx";
import { Composer } from "./SessionFileDoc.tsx";

export interface CodeThreadsProps {
    dir: string;
    /** The open file: the comment box says its name and the selected lines. */
    path: string;
    block: CodeBlock;
    agents: string[];
    /** The resolved threads he opened, by id. */
    opened: Readonly<Record<string, boolean>>;
    onFold: (id: string, open: boolean) => void;
    onSend: (agent: string, text: string, draft: boolean) => Promise<void>;
    onCancel: () => void;
}

export function CodeThreads(props: CodeThreadsProps) {
    const { dir, path, block, opened } = props;
    return (
        <ul className="thread-list cv-threads">
            {block.items.map((item) => {
                if (item.kind === "composer") {
                    return (
                        <li key="composer" className="cv-composer">
                            <Composer
                                passage={{ quote: selectionLabel(path, item.range), heading: null }}
                                agents={props.agents}
                                onSend={props.onSend}
                                onCancel={props.onCancel}
                            />
                        </li>
                    );
                }
                const { comment } = item.thread;
                const resolved = comment.state === "resolved";
                const open = opened[comment.id] === true;
                return (
                    <Fragment key={comment.id}>
                        {resolved && (
                            <li
                                className="cv-folded"
                                data-open={open ? "" : undefined}
                                data-comment={open ? undefined : comment.id}
                            >
                                <button
                                    type="button"
                                    className="link sf-resolved"
                                    aria-expanded={open}
                                    aria-label={open ? `Fold ${comment.id}` : undefined}
                                    onClick={() => props.onFold(comment.id, !open)}
                                >
                                    {open ? "▾" : `▸ ${foldedLine(comment)}`}
                                </button>
                            </li>
                        )}
                        {(!resolved || open) && (
                            <CommentThread
                                dir={dir}
                                comment={comment}
                                place={threadPlace(item.thread)}
                            />
                        )}
                    </Fragment>
                );
            })}
        </ul>
    );
}

// The reader's comment column, the session-wide comment list, and the file drawer.
import { useState, type ReactNode, type RefObject } from "react";

import type { Comment, SessionFileEntry } from "@spinner/protocol";

import { draftComments, reviewSentNote, sendDraftsLabel } from "./comment-review.ts";
import { CommentThread } from "./CommentThreads.tsx";
import { IconButton } from "./PaneHead.tsx";
import { ReviewSendDialog } from "./ReviewSendDialog.tsx";
import { fileTree, filterEntries } from "./session-files.ts";
import { Tree } from "./SessionFileTree.tsx";
import { StateMark } from "./StateMark.tsx";

/** Where a comment sits inside its file: the heading above it, or its line. */
function placeInFile(comment: Comment): string {
    const anchor = comment.anchor;
    if (anchor.kind !== "doc" && anchor.kind !== "library") {
        return "";
    }
    if (anchor.heading !== null) {
        return anchor.heading;
    }
    return anchor.line === null ? "the file" : `line ${anchor.line}`;
}

export function FileAside(props: {
    dir: string;
    comments: Comment[];
    onShow: (comment: Comment) => void;
    children: ReactNode;
}) {
    const [resolvedShown, setResolvedShown] = useState(false);
    const open = props.comments.filter((comment) => comment.state !== "resolved");
    const resolved = props.comments.filter((comment) => comment.state === "resolved");
    const thread = (comment: Comment) => (
        <CommentThread
            key={comment.id}
            dir={props.dir}
            comment={comment}
            place={placeInFile(comment)}
            onShow={comment.state === "resolved" ? undefined : () => props.onShow(comment)}
        />
    );
    return (
        <aside className="sf-aside" aria-label="Comments">
            {props.children}
            {open.length > 0 && <ul className="thread-list sf-threads">{open.map(thread)}</ul>}
            {resolved.length > 0 && (
                <button
                    type="button"
                    className="link sf-resolved"
                    aria-expanded={resolvedShown}
                    onClick={() => setResolvedShown(!resolvedShown)}
                >
                    {resolvedShown ? "▾" : "▸"} {resolved.length} resolved
                </button>
            )}
            {resolvedShown && resolved.length > 0 && (
                <ul className="thread-list sf-threads">{resolved.map(thread)}</ul>
            )}
        </aside>
    );
}

/** Every comment of the session, the unresolved first: on files and on previews. */
export function AllComments(props: {
    dir: string;
    comments: Comment[];
    onShow: (comment: Comment) => void;
}) {
    const [sendingReview, setSendingReview] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const drafts = draftComments(props.comments);
    const ordered = [...props.comments].sort((a, b) =>
        Number(a.state === "resolved") - Number(b.state === "resolved"));
    return (
        <div className="sf-all-comments">
            {drafts.length > 0 && (
                <div className="sf-all-drafts">
                    <span className="thread-draft-mark">
                        <StateMark state="plain" size={10} />
                        {`${drafts.length} not sent`}
                    </span>
                    <button
                        type="button"
                        className="ui-btn ui-btn-primary sf-send-review"
                        onClick={() => setSendingReview(true)}
                    >
                        {sendDraftsLabel(drafts.length, "all")}
                    </button>
                </div>
            )}
            {note !== null && <p className="sf-facts sf-all-note">{note}</p>}
            <ul className="thread-list sf-threads">
                {props.comments.length === 0 && (
                    <li className="muted">
                        No comments. Select text in a file or lines of code and comment on them, or
                        use the comment button in a preview&apos;s bar.
                    </li>
                )}
                {ordered.map((comment) => (
                    <CommentThread
                        key={comment.id}
                        dir={props.dir}
                        comment={comment}
                        onShow={comment.anchor.kind === "preview"
                            ? undefined
                            : () => props.onShow(comment)}
                    />
                ))}
            </ul>
            {sendingReview && drafts.length > 0 && (
                <ReviewSendDialog
                    dir={props.dir}
                    drafts={drafts}
                    all
                    onClose={() => setSendingReview(false)}
                    onSent={(response) => {
                        setSendingReview(false);
                        setNote(reviewSentNote(response.deliveries));
                    }}
                />
            )}
        </div>
    );
}

export function FileDrawer(props: {
    entries: SessionFileEntry[] | undefined;
    query: string;
    onQuery: (query: string) => void;
    filterRef: RefObject<HTMLInputElement | null>;
    shown: string | null;
    toggled: Record<string, boolean>;
    counts: Record<string, number>;
    now: Date;
    onPick: (path: string) => void;
    onToggle: (path: string, open: boolean) => void;
    onClose: () => void;
}) {
    const nodes = fileTree(filterEntries(props.entries ?? [], props.query));
    return (
        <div className="sf-drawer">
            <div className="sf-library">
                <div className="sf-filter">
                    <input
                        ref={props.filterRef}
                        className="ui-input"
                        type="search"
                        aria-label="Filter the files"
                        placeholder="Find a file"
                        value={props.query}
                        onChange={(event) => props.onQuery(event.target.value)}
                    />
                    <IconButton icon="close" label="Close the file list" onClick={props.onClose} />
                </div>
                <Tree
                    nodes={nodes}
                    depth={0}
                    shown={props.shown}
                    allOpen={props.query.trim() !== ""}
                    toggled={props.toggled}
                    counts={props.counts}
                    now={props.now}
                    onPick={props.onPick}
                    onToggle={props.onToggle}
                />
            </div>
        </div>
    );
}

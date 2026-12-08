// Comment threads (s054): one thread with its place, its screenshot, its quoted passage or
// its quoted lines of code,
// its messages and the operator's reply and resolve; and the strip of open comments above a
// preview. The Files view lists the threads on a file and every thread of the session. The
// daemon moves the state; every view reloads on `comment.updated` through the `comments`
// revision.
import { useState, type KeyboardEvent } from "react";

import { comment_where, type Comment } from "@spinner/protocol";

import { CODE_CHANGED } from "./code-view.ts";
import { attachmentUrl, openCommentsOn, waitingLabel } from "./preview-comment.ts";
import { commentAction, deleteCommentDraft, editCommentDraft } from "./remote.ts";
import { StateMark } from "./StateMark.tsx";

export interface CommentThreadProps {
    dir: string;
    comment: Comment;
    /** Shows the place the comment is on: its passage in the open file, or its file. */
    onShow?: (() => void) | undefined;
    /** The place in fewer words, where the file is already on screen; else `comment_where`. */
    place?: string | undefined;
}

export function CommentThread({ dir, comment, onShow, place }: CommentThreadProps) {
    const [reply, setReply] = useState("");
    const [editing, setEditing] = useState(false);
    const [draftText, setDraftText] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const draft = comment.state === "draft";
    const original = comment.messages[0]?.text ?? "";
    const act = (verb: "reply" | "resolve", text?: string) =>
        commentAction(dir, comment.id, verb, text).then(
            () => {
                setError(null);
                setReply("");
            },
            (failure: unknown) => setError(String(failure)),
        );
    const saveDraft = () => {
        const trimmed = draftText.trim();
        if (trimmed === "" || busy) {
            return;
        }
        setBusy(true);
        editCommentDraft(dir, comment.id, trimmed).then(
            () => {
                setError(null);
                setEditing(false);
                setBusy(false);
            },
            (failure: unknown) => {
                setError(failure instanceof Error ? failure.message : String(failure));
                setBusy(false);
            },
        );
    };
    const discardDraft = () => {
        if (busy) {
            return;
        }
        setBusy(true);
        deleteCommentDraft(dir, comment.id).then(
            () => setError(null),
            (failure: unknown) => {
                setError(failure instanceof Error ? failure.message : String(failure));
                setBusy(false);
            },
        );
    };
    const draftKeys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            saveDraft();
        } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
        }
    };
    const anchor = comment.anchor;
    const shot = anchor.kind === "preview" ? attachmentUrl(dir, anchor.screenshot) : null;
    // The lines of a code comment are on screen beside its thread, so the thread does not
    // say them again; it quotes them where the file is not shown, and once they changed.
    const codeQuoted = anchor.kind === "code" && (place === undefined || place === CODE_CHANGED);
    const waits = !draft && comment.state !== "resolved" && comment.waiting_on === "operator";
    return (
        <li className={`thread ui-card thread-${comment.state}`} data-comment={comment.id}>
            <div className="thread-head">
                <strong>{comment.id}</strong>
                {draft ? (
                    <span className="thread-draft-mark">
                        <StateMark state="plain" size={10} />
                        not sent
                    </span>
                ) : (
                    <span className={waits ? "ui-badge ui-badge-warn" : "ui-badge"}>
                        {waitingLabel(comment)}
                    </span>
                )}
                <span className="muted">to {comment.agent}</span>
                {onShow === undefined ? (
                    <code className="thread-location">{place ?? comment_where(anchor)}</code>
                ) : (
                    <button
                        type="button"
                        className="link thread-location"
                        title="Show where this comment is"
                        onClick={onShow}
                    >
                        {place ?? comment_where(anchor)}
                    </button>
                )}
            </div>
            {(anchor.kind === "doc" || anchor.kind === "library") && anchor.quote !== "" && (
                <blockquote className="comment-quote">{anchor.quote}</blockquote>
            )}
            {codeQuoted && (
                <blockquote className="comment-quote comment-code">{anchor.quote}</blockquote>
            )}
            {anchor.kind === "preview" && anchor.source !== null && (
                <p className="muted comment-source">{anchor.source}</p>
            )}
            {shot !== null && (
                <a href={shot} target="_blank" rel="noreferrer">
                    <img className="comment-thumb" src={shot} alt={`Screenshot of ${comment.id}`} />
                </a>
            )}
            {draft && editing ? (
                <div className="thread-edit-box">
                    <textarea
                        className="thread-edit"
                        autoFocus
                        aria-label={`Edit ${comment.id}`}
                        value={draftText}
                        data-as-saved={draftText === original ? "" : undefined}
                        onChange={(event) => setDraftText(event.target.value)}
                        onKeyDown={draftKeys}
                    />
                    <div className="thread-actions">
                        <button
                            type="button"
                            className="ui-btn"
                            disabled={busy}
                            onClick={() => setEditing(false)}
                        >
                            cancel
                        </button>
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary"
                            disabled={busy || draftText.trim() === ""}
                            onClick={saveDraft}
                        >
                            save
                        </button>
                    </div>
                </div>
            ) : (
                comment.messages.map((message, index) => (
                    <p key={index} className={index === 0 ? "thread-body" : "thread-reply"}>
                        {index > 0 && <span className="muted">{message.author}: </span>}
                        {message.text}
                    </p>
                ))
            )}
            {draft && !editing && (
                <div className="thread-actions">
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={busy}
                        onClick={() => {
                            setDraftText(original);
                            setEditing(true);
                        }}
                    >
                        edit
                    </button>
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={busy}
                        onClick={discardDraft}
                    >
                        discard
                    </button>
                </div>
            )}
            {!draft && comment.state !== "resolved" && (
                <div className="thread-actions">
                    <input
                        aria-label={`Reply to ${comment.id}`}
                        value={reply}
                        placeholder="reply as you"
                        onChange={(event) => setReply(event.target.value)}
                    />
                    <button
                        className="primary"
                        disabled={reply.trim() === ""}
                        onClick={() => void act("reply", reply.trim())}
                    >
                        reply
                    </button>
                    <button onClick={() => void act("resolve")}>resolve</button>
                </div>
            )}
            {error !== null && <p className="needs-human">{error}</p>}
        </li>
    );
}

/** The open comments on one preview, as chips over the bar; a chip opens its thread. */
export function CommentStrip(props: { dir: string; service: string; comments: Comment[] }) {
    const { dir, service, comments } = props;
    const [shown, setShown] = useState<string | null>(null);
    const open = openCommentsOn(comments, service);
    if (open.length === 0) {
        return null;
    }
    const thread = open.find((comment) => comment.id === shown);
    return (
        <div className="comment-strip" aria-label="Open comments">
            <div className="comment-chips">
                {open.map((comment) => (
                    <button
                        key={comment.id}
                        className={comment.id === shown ? "comment-chip chip-on" : "comment-chip"}
                        title={comment.messages[0]?.text}
                        onClick={() => setShown(comment.id === shown ? null : comment.id)}
                    >
                        {comment.id} · {waitingLabel(comment)}
                    </button>
                ))}
            </div>
            {thread !== undefined && (
                <ul className="thread-list">
                    <CommentThread dir={dir} comment={thread} />
                </ul>
            )}
        </div>
    );
}

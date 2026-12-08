// Shared review-send dialog (`ui-dialog` pattern, as in `LayoutMenu.tsx` and
// `ProjectRename.tsx`): shows the draft count, which agent(s) they go to, a warning when a
// batch splits across multiple messages (>30), and an optional note up to 500 characters.
import { useMemo, useState, type KeyboardEvent } from "react";

import {
    COMMENT_SEND_NOTE_MAX,
    type Comment,
    type SendCommentDraftsResponse,
} from "@spinner/protocol";

import { reviewSendPlan, reviewSendSummary } from "./comment-review.ts";
import { sendCommentDrafts } from "./remote.ts";

export interface ReviewSendDialogProps {
    dir: string;
    drafts: readonly Comment[];
    /** True sends every draft of the session (omitting `ids`); false sends only `drafts`. */
    all?: boolean | undefined;
    onClose: () => void;
    onSent: (response: SendCommentDraftsResponse) => void;
}

export function ReviewSendDialog(props: ReviewSendDialogProps) {
    const { dir, drafts, all, onClose, onSent } = props;
    const [note, setNote] = useState("");
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const plan = useMemo(() => reviewSendPlan(drafts), [drafts]);
    const ready = !sending && plan.total > 0 && note.length <= COMMENT_SEND_NOTE_MAX;
    const title = `Send ${plan.total} ${plan.total === 1 ? "comment" : "comments"}`;

    const submit = () => {
        if (!ready) {
            return;
        }
        setSending(true);
        setError(null);
        const trimmed = note.trim();
        const body = all === true
            ? (trimmed === "" ? {} : { note: trimmed })
            : (trimmed === ""
                ? { ids: drafts.map((comment) => comment.id) }
                : { ids: drafts.map((comment) => comment.id), note: trimmed });
        sendCommentDrafts(dir, body).then(
            (response) => onSent(response),
            (failure: unknown) => {
                setSending(false);
                setError(failure instanceof Error ? failure.message : String(failure));
            },
        );
    };

    const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
        } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
        }
    };

    return (
        <div
            className="confirm ui-dialog sf-send-dialog"
            role="dialog"
            aria-label={title}
        >
            <h3>{title}</h3>
            <p>{reviewSendSummary(plan)}</p>
            <label className="sf-send-note-label">
                <textarea
                    className="ui-textarea"
                    autoFocus
                    aria-label="Optional note"
                    placeholder="Optional note for the agent (at most 500 characters)"
                    maxLength={COMMENT_SEND_NOTE_MAX}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    onKeyDown={keys}
                />
                {note.length > 0 && (
                    <span className="muted sf-send-count">
                        {note.length} / {COMMENT_SEND_NOTE_MAX}
                    </span>
                )}
            </label>
            {error !== null && <p className="needs-human" role="alert">{error}</p>}
            <div className="ui-dialog-actions">
                <button type="button" className="ui-btn" disabled={sending} onClick={onClose}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    disabled={!ready}
                    onClick={submit}
                >
                    Send
                </button>
            </div>
        </div>
    );
}

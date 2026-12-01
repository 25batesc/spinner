// The read-only page of an archived session, and the delete dialog. A click on an archived
// card opens this instead of the live session UI. Delete asks for the word `delete` because
// the directory is removed for good. The list does not walk the directory; the size is read
// when this page or the delete dialog is open.
import { useEffect, useState } from "react";

import { ARCHIVE_WALK_MAX, type ArchiveEntry, type ArchiveSizeResponse } from "@spinner/protocol";

import { fetchArchiveSize } from "./remote.ts";
import { formatBytes } from "./usage.ts";

/** `4.0 kB · 12 files`, or a lower bound when the walk stopped. */
export function archiveSizeText(size: ArchiveSizeResponse): string {
    const bytes = size.truncated ? `at least ${formatBytes(size.bytes)}` : formatBytes(size.bytes);
    const files = size.truncated
        ? `more than ${ARCHIVE_WALK_MAX.toLocaleString("en-US")} files`
        : `${size.files} files`;
    return `${bytes} · ${files}`;
}

function shownSize(
    entry: ArchiveEntry,
    loaded: ArchiveSizeResponse | null,
): string | null {
    if (loaded !== null) {
        return archiveSizeText(loaded);
    }
    if (entry.bytes === undefined || entry.files === undefined) {
        return null;
    }
    return archiveSizeText({
        bytes: entry.bytes,
        files: entry.files,
        truncated: entry.truncated === true,
    });
}

function useArchiveSize(dir: string): ArchiveSizeResponse | null {
    const [size, setSize] = useState<ArchiveSizeResponse | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        fetchArchiveSize(dir, controller.signal).then(
            (body) => setSize(body),
            () => setSize(null),
        );
        return () => controller.abort();
    }, [dir]);
    return size;
}

export function SessionArchivePage(props: {
    entry: ArchiveEntry;
    onRestore: () => void;
    onReveal: () => void;
    onDelete: () => void;
    error: string | null;
}) {
    const { view } = props.entry;
    const session = view.summary.session;
    const prs = (view.changes ?? []).flatMap((change) => change.prs);
    const cost = view.cost === undefined ? null : `$${view.cost.usd.toFixed(2)}`;
    const sizeText = shownSize(props.entry, useArchiveSize(view.summary.dir));
    return (
        <section className="pane sc-archive" aria-label="Archived session">
            <h2>{session.title}</h2>
            <p className="sc-archive-facts">
                Created {session.created.slice(0, 10)}
                {session.last_interaction !== undefined
                    && ` · last worked ${session.last_interaction.slice(0, 10)}`}
                {cost !== null && ` · ${cost}`}
                {sizeText !== null && ` · ${sizeText}`}
            </p>
            {prs.length === 0 ? (
                <p className="muted">No pull requests.</p>
            ) : (
                <ul className="sc-archive-prs">
                    {prs.map((pr) => (
                        <li key={`${pr.repo}#${pr.number}`}>
                            {pr.url === null ? (
                                <span>{pr.repo}#{pr.number}</span>
                            ) : (
                                <a href={pr.url} target="_blank" rel="noreferrer">
                                    {pr.repo}#{pr.number}
                                </a>
                            )}
                            {pr.title !== undefined && <span className="muted"> {pr.title}</span>}
                        </li>
                    ))}
                </ul>
            )}
            {props.error !== null && <p className="sc-start-error">{props.error}</p>}
            <div className="sc-archive-actions">
                <button type="button" onClick={props.onReveal}>Show in Finder</button>
                <button type="button" onClick={props.onRestore}>Restore</button>
                <button type="button" className="ui-btn ui-btn-danger" onClick={props.onDelete}>
                    Delete
                </button>
            </div>
        </section>
    );
}

export function DeleteArchiveDialog(props: {
    entry: ArchiveEntry;
    onCancel: () => void;
    onDelete: () => void;
}) {
    const [typed, setTyped] = useState("");
    const { view } = props.entry;
    const ready = typed === "delete";
    const sizeText = shownSize(props.entry, useArchiveSize(view.summary.dir)) ?? "its files";
    return (
        <div className="sc-dialog" role="presentation">
            <form
                className="ui-dialog"
                role="dialog"
                aria-label="Delete archived session"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (ready) {
                        props.onDelete();
                    }
                }}
            >
                <h3>Delete {view.summary.session.title}?</h3>
                <p>
                    This removes the archived directory ({sizeText}). Pull requests on GitHub
                    are not touched.
                    The cost history is lost: the ledger reads the transcripts, and the next
                    fold drops this session, so day totals that included it go down.
                </p>
                <label className="sc-delete-label">
                    Type delete to confirm
                    <input
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        aria-label="Type delete"
                        autoFocus
                    />
                </label>
                <span className="ui-dialog-actions">
                    <button type="submit" className="ui-btn ui-btn-fill" disabled={!ready}>
                        delete
                    </button>
                    <button type="button" onClick={props.onCancel}>cancel</button>
                </span>
            </form>
        </div>
    );
}

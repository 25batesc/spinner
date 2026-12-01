// The tickets of the open session, above its pull requests. Linked by hand or found by id,
// then each pull request's own. Folded state is per window. A linked ticket is never written
// in Linear: unlink only drops it from the session.
import { useEffect, useState } from "react";

import type { SessionView } from "@spinner/protocol";

import { postFailure } from "@spinner/ui/src/events-client.ts";
import { fetchIntegrations } from "@spinner/ui/src/remote.ts";

import { LINEAR_ID } from "../protocol/linear.ts";
import "./session-tickets.css";
import { sessionTicketRows, stateTone, type SessionTicketRow } from "./session-tickets.ts";

const FOLD_KEY = "spinner.tickets.folded";
const OFF = "Linear is off. Turn it on in Settings › Integrations.";
const NO_KEY = "Linear has no API key. Put LINEAR_API_KEY in ~/.spinner/env.";

function readFolded(): boolean {
    try {
        return window.sessionStorage.getItem(FOLD_KEY) === "1";
    } catch {
        return false;
    }
}

function writeFolded(folded: boolean): void {
    try {
        window.sessionStorage.setItem(FOLD_KEY, folded ? "1" : "0");
    } catch {
        // A private window may refuse storage. The fold still works for this view.
    }
}

function sentence(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

async function send(method: "POST" | "DELETE", path: string, body?: unknown): Promise<void> {
    const response = await fetch(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
}

/** Linear is on, but the daemon has no API key. A failed read is not an error. */
function useNoKey(off: boolean): boolean {
    const [noKey, setNoKey] = useState(false);
    useEffect(() => {
        if (off) {
            return;
        }
        const controller = new AbortController();
        let live = true;
        fetchIntegrations(controller.signal).then(
            (listed) => {
                if (live) {
                    setNoKey(listed.find((row) => row.id === LINEAR_ID)?.state === "no-key");
                }
            },
            () => {
                if (live) {
                    setNoKey(false);
                }
            },
        );
        return () => {
            live = false;
            controller.abort();
        };
    }, [off]);
    return noKey;
}

function StateBadge({ name, type }: { name: string; type: string }) {
    const tone = stateTone(type);
    const badge = tone === "ok" ? "ui-badge ui-badge-ok" : "ui-badge";
    const dot = tone === "ok" ? "ui-dot ui-dot-ok" : "ui-dot";
    const mark = tone === "plain" ? undefined : tone;
    return (
        <span className={`${badge} session-ticket-state`} data-tone={mark}>
            <span className={dot} aria-hidden="true" />
            {name}
        </span>
    );
}

function TicketLine({ row, onUnlink }: { row: SessionTicketRow; onUnlink: () => void }) {
    const why = row.locked ?? `Unlink ${row.face.identifier}`;
    return (
        <div className="session-ticket">
            <a
                className="ui-link session-ticket-id"
                href={row.face.url}
                target="_blank"
                rel="noreferrer"
            >
                {row.face.identifier} ↗
            </a>
            <span className="session-ticket-title" title={row.face.title}>{row.face.title}</span>
            <StateBadge name={row.face.state} type={row.stateType} />
            <span className="session-ticket-tie" title={row.tie}>{row.tie}</span>
            <button
                type="button"
                className="session-ticket-unlink"
                title={why}
                aria-label={why}
                disabled={!row.unlink}
                onClick={onUnlink}
            >
                ×
            </button>
        </div>
    );
}

function LinkControl({ dir, empty, onError }: {
    dir: string;
    empty: boolean;
    onError: (text: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [text, setText] = useState("");
    if (!open) {
        const label = empty ? "No Linear tickets. Link one…" : "Link a ticket";
        const quiet = empty ? "session-tickets-link session-tickets-empty" : "session-tickets-link";
        return (
            <button type="button" className={quiet} onClick={() => setOpen(true)}>
                {label}
            </button>
        );
    }
    const submit = () => {
        const ticket = text.trim();
        if (ticket === "") {
            return;
        }
        onError("");
        send("POST", `/sessions/${dir}/linear/link`, { ticket }).then(
            () => {
                setText("");
                setOpen(false);
            },
            (failure: unknown) => onError(sentence(failure)),
        );
    };
    return (
        <form
            className="session-tickets-form"
            onSubmit={(event) => {
                event.preventDefault();
                submit();
            }}
        >
            <input
                className="ui-input"
                aria-label="Ticket id or Linear URL"
                placeholder="GKA-2688 or a Linear URL"
                value={text}
                autoFocus
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        setOpen(false);
                        onError("");
                    }
                }}
            />
        </form>
    );
}

export interface SessionTicketsProps {
    view: SessionView;
    /** Settings turned Linear off. The section is one line, not an error. */
    off: boolean;
}

export function SessionTickets({ view, off }: SessionTicketsProps) {
    const dir = view.summary.dir;
    const rows = sessionTicketRows(view);
    const noKey = useNoKey(off);
    const [folded, setFolded] = useState(readFolded);
    const [error, setError] = useState<string | null>(null);
    if (off) {
        return <p className="session-tickets-note">{OFF}</p>;
    }
    if (noKey) {
        return <p className="session-tickets-note">{NO_KEY}</p>;
    }
    const fold = () => {
        const next = !folded;
        setFolded(next);
        writeFolded(next);
    };
    const unlink = (row: SessionTicketRow) => {
        if (!row.unlink) {
            return;
        }
        const id = encodeURIComponent(row.face.identifier);
        send("DELETE", `/sessions/${dir}/linear/link/${id}`).catch(
            (failure: unknown) => setError(sentence(failure)),
        );
    };
    return (
        <section className="session-tickets" aria-label="Linear tickets">
            <div className="session-tickets-head">
                {rows.length > 0 && (
                    <button
                        type="button"
                        className="session-tickets-fold"
                        aria-expanded={!folded}
                        onClick={fold}
                    >
                        {folded ? "▸" : "▾"} {rows.length}{" "}
                        {rows.length === 1 ? "ticket" : "tickets"}
                    </button>
                )}
                <LinkControl
                    dir={dir}
                    empty={rows.length === 0}
                    onError={(text) => setError(text === "" ? null : text)}
                />
            </div>
            {error !== null && <p className="session-tickets-error">{error}</p>}
            {!folded && rows.map((row) => (
                <TicketLine key={row.key} row={row} onUnlink={() => unlink(row)} />
            ))}
        </section>
    );
}

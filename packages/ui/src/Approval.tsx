// The approval card: the one drawing of every approval a plugin asks (approval.ts). It is
// on the project's page, and in the chat of the session whose agent asked. The answer is
// one request; the daemon takes one answer, once, and the card then leaves with the event.
import { useEffect, useState } from "react";

import type { ApprovalView } from "@spinner/protocol";

import { approvalAnchor, approvalView, withdrawnLine, withdrawnShown } from "./approval.ts";
import { answerApproval } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";
import { StateMark } from "./StateMark.tsx";
import "./approval.css";
import "./project-share.css";

/** The card's clock moves this often, so `expires in` stays true while he reads. */
const CLOCK_MS = 15_000;

/** The time now, read again every `CLOCK_MS`. */
function useNow(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), CLOCK_MS);
        return () => clearInterval(timer);
    }, []);
    return now;
}

/** The lines where the cards of withdrawn approvals were (`withdrawnShown`). */
function WithdrawnLines({ withdrawn }: { withdrawn: readonly ApprovalView[] }) {
    return withdrawn.map((approval) => (
        <p key={approval.id} className="ap-withdrawn muted" role="status">
            <strong>{withdrawnLine(approval)}</strong> · {approval.title}
        </p>
    ));
}

export function ApprovalCard({ approval }: { approval: ApprovalView }) {
    const [typed, setTyped] = useState("");
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const now = useNow();
    const view = approvalView(approval, typed, now);
    const answer = (verb: "approve" | "refuse") => {
        setSending(true);
        setError(null);
        answerApproval(approval.id, verb, view.phrase === null ? undefined : typed)
            .catch((failure: unknown) => setError(daemonSentence(failure)))
            .finally(() => setSending(false));
    };
    return (
        <article
            id={approvalAnchor(approval.id)}
            className="ap ui-card"
            aria-label={approval.title}
            tabIndex={-1}
        >
            <h4 className="ap-title">{approval.title}</h4>
            {approval.summary !== "" && <p>{approval.summary}</p>}
            {view.lines.length > 0 && (
                <ol className="ap-items ps-mono" tabIndex={0} aria-label="What will change">
                    {view.lines.map((line, index) => (
                        <li key={`${index}-${line.text}`}>
                            <span className="ap-mark">
                                {line.warn && (
                                    <StateMark state="seen" title="Takes something away" />
                                )}
                            </span>
                            <span className="ap-kind">{line.kind}</span>
                            <span>{line.text}</span>
                        </li>
                    ))}
                </ol>
            )}
            {approval.commands.length > 0 && (
                <>
                    <p className="muted">What runs when you approve:</p>
                    <ol className="ps-commands ps-mono" tabIndex={0} aria-label="What will run">
                        {approval.commands.map((command, index) => (
                            <li key={`${index}-${command}`}><code>{command}</code></li>
                        ))}
                    </ol>
                </>
            )}
            {view.waiting && view.phrase !== null && (
                <label className="ap-phrase">
                    Type <code>{view.phrase}</code> to approve
                    <input
                        className="ui-input"
                        value={typed}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) => setTyped(event.target.value)}
                    />
                </label>
            )}
            {error !== null && <p className="needs-human">{error}</p>}
            <div className="ap-actions">
                {view.waiting && (
                    <>
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary"
                            disabled={sending || !view.ready}
                            onClick={() => answer("approve")}
                        >
                            {view.button}
                        </button>
                        <button
                            type="button"
                            className="ui-btn"
                            disabled={sending}
                            onClick={() => answer("refuse")}
                        >
                            Refuse
                        </button>
                    </>
                )}
                <span className="ap-life muted">{approval.plugin_label} · {view.life}</span>
            </div>
        </article>
    );
}

/**
 * The approvals that wait for a project, as a section of its page, with the line of one
 * that was withdrawn a moment ago; nothing when there is neither. `all`: every approval
 * of the project this window knows.
 */
export function ProjectApprovals({ approvals, all }: {
    approvals: readonly ApprovalView[];
    all: readonly ApprovalView[];
}) {
    const withdrawn = withdrawnShown(all, useNow());
    if (approvals.length === 0 && withdrawn.length === 0) {
        return null;
    }
    return (
        <section className="hub-section" aria-label="Needs you">
            <h3 className="ui-label">Needs you</h3>
            <WithdrawnLines withdrawn={withdrawn} />
            {approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} />)}
        </section>
    );
}

/**
 * The approvals an agent of the open session asked for, as the chat's needs-you box, after
 * the transcript: the title and `Review`, which opens the card in place. One that was
 * withdrawn a moment ago is one line that says why.
 */
export function SessionApprovals({ approvals }: { approvals: readonly ApprovalView[] }) {
    const [open, setOpen] = useState<string | null>(null);
    const withdrawn = withdrawnShown(approvals, useNow());
    const waiting = approvals.filter((approval) => approval.state === "waiting");
    if (waiting.length === 0 && withdrawn.length === 0) {
        return null;
    }
    return (
        <section className="ui-notice ui-notice-warn chat-needs ap-needs" aria-label="Needs you">
            <WithdrawnLines withdrawn={withdrawn} />
            {waiting.map((approval) => (
                <div key={approval.id} className="ap-need">
                    <div className="ap-needs-head">
                        <span className="ui-dot ui-dot-warn" aria-hidden="true" />
                        <span>Needs you: {approval.title}</span>
                        <button
                            type="button"
                            className="ui-btn"
                            aria-expanded={open === approval.id}
                            onClick={() => setOpen(open === approval.id ? null : approval.id)}
                        >
                            Review
                        </button>
                    </div>
                    {open === approval.id && <ApprovalCard approval={approval} />}
                </div>
            ))}
        </section>
    );
}

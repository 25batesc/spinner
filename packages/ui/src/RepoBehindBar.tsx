// One quiet line at the head of the Library's `Project` root or `Code` root when a repo is
// behind its base branch. Offers `update`, shows any refusal sentence beside the control,
// and on a conflict offers `ask <lead> to update` to send one operator message to the lead.
import { useEffect, useState } from "react";

import { LEAD_NAME, type RepoUpdateConflict, type SessionView } from "@spinner/protocol";

import { agentLabel } from "./agent-view.ts";
import { postAgent } from "./events-client.ts";
import { RepoUpdateError, updateSessionRepo } from "./remote.ts";
import {
    codeBehindLine,
    conflictPrompt,
    libraryBehindLine,
    repoBehindInfo,
} from "./repo-behind.ts";
import { StateMark } from "./StateMark.tsx";

import "./repo-behind.css";

export interface RepoBehindBarProps {
    view: SessionView;
    repo: string;
    mode: "library" | "code";
    onUpdated?: (() => void) | undefined;
}

export function RepoBehindBar(props: RepoBehindBarProps) {
    const { view, repo, mode, onUpdated } = props;
    const dir = view.summary.dir;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [conflict, setConflict] = useState<RepoUpdateConflict | null>(null);
    const [asking, setAsking] = useState(false);
    const [asked, setAsked] = useState(false);
    const [askError, setAskError] = useState<string | null>(null);

    useEffect(() => {
        setBusy(false);
        setError(null);
        setConflict(null);
        setAsking(false);
        setAsked(false);
        setAskError(null);
    }, [dir, repo, mode]);

    const info = repoBehindInfo(view, repo);
    const behind = info !== null
        && (mode === "library" ? info.libraryDocs > 0 : info.commits > 0);
    if (!behind && error === null && conflict === null) {
        return null;
    }

    const line = info === null
        ? ""
        : mode === "library"
            ? libraryBehindLine(info.base, info.libraryDocs)
            : codeBehindLine(info.base, info.commits);
    const hasLead = view.summary.session.agents[LEAD_NAME] !== undefined;
    const leadLabel = agentLabel(LEAD_NAME);

    const runUpdate = () => {
        setBusy(true);
        setError(null);
        setConflict(null);
        setAsked(false);
        setAskError(null);
        updateSessionRepo(dir, repo).then(
            () => {
                setBusy(false);
                onUpdated?.();
            },
            (failure: unknown) => {
                setBusy(false);
                if (failure instanceof RepoUpdateError && failure.conflict !== undefined) {
                    setConflict(failure.conflict);
                    setError(failure.conflict.error);
                } else {
                    setError(failure instanceof Error ? failure.message : String(failure));
                }
            },
        );
    };

    const askLead = () => {
        if (conflict === null || !hasLead || asking || asked) {
            return;
        }
        setAsking(true);
        setAskError(null);
        const text = conflictPrompt(
            repo, conflict.base, conflict.kind, conflict.conflicts, conflict.conflicts_total,
        );
        postAgent(`/sessions/${encodeURIComponent(dir)}/agents/${LEAD_NAME}/prompt`, {
            text, source: "operator",
        }).then(
            () => {
                setAsking(false);
                setAsked(true);
            },
            (failure: unknown) => {
                setAsking(false);
                setAskError(failure instanceof Error ? failure.message : String(failure));
            },
        );
    };

    const markState = busy
        ? "working"
        : error !== null || conflict !== null
            ? "seen"
            : "plain";

    return (
        <div className="rb-bar" data-repo-behind={repo} data-mode={mode}>
            <StateMark
                state={markState}
                size={12}
                title={busy ? "Updating" : "Behind base"}
            />
            {line !== "" && <span className="rb-text">{line}</span>}
            {behind && (
                <button
                    type="button"
                    className="ui-btn rb-btn"
                    disabled={busy}
                    onClick={runUpdate}
                >
                    {busy ? "updating…" : "update"}
                </button>
            )}
            {error !== null && (
                <span className="needs-human rb-note" role="alert">{error}</span>
            )}
            {conflict !== null && (
                <button
                    type="button"
                    className="ui-btn rb-btn"
                    disabled={!hasLead || asking || asked}
                    title={hasLead
                        ? `Ask ${leadLabel} to update ${repo} onto ${conflict.base}`
                        : `${leadLabel} is not in this session yet`}
                    onClick={askLead}
                >
                    {asked
                        ? `asked ${leadLabel}`
                        : asking
                            ? "asking…"
                            : `ask ${leadLabel} to update`}
                </button>
            )}
            {askError !== null && (
                <span className="needs-human rb-note" role="alert">{askError}</span>
            )}
        </div>
    );
}

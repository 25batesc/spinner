// A session without a stack spec has no stack and no preview. The previews panel then
// names the two ways to one: a stack spec of the session's own, which its lead writes when
// the work under `artifacts/` needs a server, or a project. For a project it offers the
// two ways of 2026-11-13: ask the lead to make one for the work it does, or attach one
// that exists.
import { useEffect, useState } from "react";

import {
    ASSISTANT_NAME,
    LEAD_NAME,
    type ProjectView,
    type SessionView,
} from "@spinner/protocol";

import { fetchProjects, postAgent } from "./events-client.ts";
import type { RunAction } from "./SessionsPane.tsx";

/** What the agent is asked: make a project for this session's work, attach it, run it. */
export const MAKE_PROJECT_PROMPT =
    "This session has no project, so it has no worktree and no pull request. Make a " +
    "Spinner project for the work of this session with the `project` tool: read `help`, " +
    "`create` the spinner.yaml (the repo you work in, and a service for each thing I " +
    "should see in the preview pane), `attach` it to this session, then `stack` `up`. " +
    "Tell me which preview shows what.";

/** True when the session has no project and no stack spec of its own. */
export function lacksProject(view: SessionView): boolean {
    return view.stack.project === null && view.summary.session.project === undefined;
}

export interface NoProjectProps {
    view: SessionView;
    busy: boolean;
    run: RunAction;
}

export function NoProject({ view, busy, run }: NoProjectProps) {
    const dir = view.summary.dir;
    const [projects, setProjects] = useState<ProjectView[]>([]);
    const [project, setProject] = useState("");
    const [asked, setAsked] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        fetchProjects(abort.signal).then(setProjects, () => undefined);
        return () => abort.abort();
    }, [dir]);
    const lead = view.summary.session.agents[LEAD_NAME] !== undefined;
    const ask = () => {
        const body = { text: MAKE_PROJECT_PROMPT, source: "operator" };
        postAgent(`/sessions/${dir}/agents/${LEAD_NAME}/prompt`, body).then(
            () => setAsked(true),
            (failure: unknown) => setError(String(failure)),
        );
    };
    return (
        <div className="no-project ui-card" aria-label="No project">
            <p>
                <strong>This session has no stack spec</strong>, so there is nothing to spin
                up or to preview. There are two ways to one. {ASSISTANT_NAME} writes a stack
                spec of the session's own when what it built under <code>artifacts/</code>{" "}
                needs a server: ask in the chat. Or give the session a project, which brings
                repos, worktrees and pull requests with its stack spec:
            </p>
            <div className="no-project-row">
                <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    disabled={!lead || asked}
                    title={lead
                        ? `Sends the request to ${ASSISTANT_NAME}`
                        : `${ASSISTANT_NAME} is not in this session yet`}
                    onClick={ask}
                >
                    {asked ? `${ASSISTANT_NAME} is on it` : `ask ${ASSISTANT_NAME} to make one`}
                </button>
                <span className="muted">or</span>
                <select
                    value={project}
                    onChange={(event) => setProject(event.target.value)}
                    aria-label="Project"
                >
                    <option value="">attach a project…</option>
                    {projects.map((entry) => (
                        <option key={entry.path} value={entry.path}>{entry.name}</option>
                    ))}
                </select>
                <button
                    type="button"
                    disabled={project === "" || busy}
                    onClick={() => void run(`/sessions/${dir}/attach`, { project })}
                >
                    attach
                </button>
            </div>
            {error !== null && <p className="needs-human">{error}</p>}
        </div>
    );
}

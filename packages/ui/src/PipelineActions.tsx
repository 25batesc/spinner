// The confirm dialogs of the PR view's `post` and `approve` (ChangesRail.tsx), which show
// what they will send, and one sentence per pipeline action as its tooltip.
import type { ApproveView, PostView } from "@spinner/protocol";

import { fetchApprove, fetchPost, useLoaded } from "./remote.ts";
import type { RunAction } from "./SessionsPane.tsx";

interface DialogProps {
    dir: string;
    /** Id of the change to act on (the PR view); the current change when absent. */
    change?: string;
    revision: number;
    run: RunAction;
    close: () => void;
}

export function PostDialog(props: DialogProps) {
    const query = props.change === undefined ? "" : `?change=${encodeURIComponent(props.change)}`;
    const key = `${props.dir}#${props.change ?? ""}#${props.revision}`;
    const loaded = useLoaded(key, (s) => fetchPost(props.dir, s, props.change));
    const post: PostView | undefined = loaded.value;
    const send = () =>
        props.run(`/sessions/${props.dir}/post${query}`, { confirm: true }).then(props.close);
    return (
        <div className="confirm ui-dialog" role="dialog" aria-label="Confirm Slack post">
            <h3>Post to Slack as you?</h3>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            {post !== undefined && (
                <>
                    <p className="muted">
                        channel {post.channel ?? "none"} · via {post.transport}
                        {post.reviewer !== null && ` · tags ${post.reviewer}`}
                    </p>
                    <pre className="confirm-text ui-well" aria-label="Message">{post.text}</pre>
                    {post.blocked !== null && <p className="needs-human">{post.blocked}</p>}
                    {post.posted !== null && <p className="muted">Already posted: {post.posted}</p>}
                </>
            )}
            <span className="confirm-actions ui-dialog-actions">
                <button className="ui-btn" onClick={props.close}>cancel</button>
                <button
                    className="ui-btn ui-btn-primary"
                    disabled={post === undefined || post.blocked !== null}
                    onClick={() => void send()}
                >
                    post this message
                </button>
            </span>
        </div>
    );
}

export function ApproveDialog(props: DialogProps) {
    const query = props.change === undefined ? "" : `?change=${encodeURIComponent(props.change)}`;
    const key = `${props.dir}#${props.change ?? ""}#${props.revision}`;
    const loaded = useLoaded(key, (s) => fetchApprove(props.dir, s, props.change));
    const approve: ApproveView | undefined = loaded.value;
    const ready = approve?.prs.some((pr) => pr.blocked === null) === true;
    const send = () =>
        props.run(`/sessions/${props.dir}/approve${query}`, { confirm: true }).then(props.close);
    const lines = approve?.prs.map((pr) => approveLine(pr)).join("\n\n") ?? "";
    return (
        <div className="confirm ui-dialog" role="dialog" aria-label="Confirm approval">
            <h3>Approve as you?</h3>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            {approve !== undefined && (
                <>
                    <p className="muted">as {approve.as} · on GitHub</p>
                    <pre className="confirm-text ui-well" aria-label="What will be approved">
                        {lines}
                    </pre>
                </>
            )}
            <span className="confirm-actions ui-dialog-actions">
                <button className="ui-btn" onClick={props.close}>cancel</button>
                <button
                    className="ui-btn ui-btn-primary"
                    disabled={!ready}
                    onClick={() => void send()}
                >
                    approve
                </button>
            </span>
        </div>
    );
}

function approveLine(pr: ApproveView["prs"][number]): string {
    const threads = pr.open_threads === 1 ? "1 open thread" : `${pr.open_threads} open threads`;
    const stat = `${pr.diff.files} files, +${pr.diff.additions} −${pr.diff.deletions}`;
    const blocked = pr.blocked === null ? "" : `\n${pr.blocked}`;
    const head = pr.head.slice(0, 7);
    const title = `${pr.repo}#${pr.number} ${pr.title}`;
    return `${title}\nhead ${head} · ${stat} · ${threads}${blocked}`;
}

/** One sentence per button, as its tooltip. */
export const PIPELINE_TIPS = {
    pr: "Open a pull request from this change, one per changed repo.",
    post: "Post the review request to Slack as you, after a preview.",
    approve: "Approve the pull request as you, after a preview.",
    land: "Enqueue the PR in the merge queue and watch it to the merge.",
} as const;

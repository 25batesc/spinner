// The confirm dialog of the PR view's `post` (ChangesRail.tsx), which shows what it will
// send, and one sentence per pipeline action as its tooltip.
import type { PostView } from "@spinner/protocol";

import { fetchPost, useLoaded } from "./remote.ts";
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
        <div className="confirm" role="dialog" aria-label="Confirm Slack post">
            <h3>Post to Slack as you?</h3>
            {loaded.error !== null && <p className="needs-human">{loaded.error}</p>}
            {post !== undefined && (
                <>
                    <p className="muted">
                        channel {post.channel ?? "none"} · via {post.transport}
                        {post.reviewer !== null && ` · tags ${post.reviewer}`}
                    </p>
                    <pre className="confirm-text" aria-label="Message">{post.text}</pre>
                    {post.blocked !== null && <p className="needs-human">{post.blocked}</p>}
                    {post.posted !== null && <p className="muted">Already posted: {post.posted}</p>}
                </>
            )}
            <span className="confirm-actions">
                <button
                    className="primary"
                    disabled={post === undefined || post.blocked !== null}
                    onClick={() => void send()}
                >
                    post this message
                </button>
                <button onClick={props.close}>cancel</button>
            </span>
        </div>
    );
}

/** One sentence per button, as its tooltip. */
export const PIPELINE_TIPS = {
    pr: "Open a pull request from this change, one per changed repo.",
    review: "Start the review swarm: one reviewer per model on the PR; they post as you.",
    fix: "Have the fixer answer the open review threads.",
    post: "Post the review request to Slack as you, after a preview.",
    land: "Enqueue the PR in the merge queue and watch it to the merge.",
} as const;

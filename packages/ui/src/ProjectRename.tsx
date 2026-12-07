// The rename of a project: a small dialog on the project's page with the name, one line
// on what follows the name, and what holds the rename back now. It asks the daemon what
// blocks when it opens, when the window gets the focus again and when `watch` changes, so
// a turn that ends unblocks it while it is open. A refusal is shown and the typed name stays.
import { useEffect, useState } from "react";

import { renameOff } from "./project-rename.ts";
import { fetchRenameBlockers, postProjectRename, useLoaded } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";

export interface ProjectRenameProps {
    name: string;
    /** Changes when something a blocker reads changed (`renameWatch`). */
    watch: string;
    onClose: () => void;
    /** The rename ran: the page is the page of `to`. */
    onRenamed: (to: string) => void;
}

export function ProjectRename(props: ProjectRenameProps) {
    const { name } = props;
    const [typed, setTyped] = useState(name);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    // Counts the looks that are not a change of `watch`: the focus, and a refused rename.
    const [looks, setLooks] = useState(0);
    useEffect(() => {
        const look = () => setLooks((old) => old + 1);
        window.addEventListener("focus", look);
        return () => window.removeEventListener("focus", look);
    }, []);
    const asked = useLoaded(
        `${name}#${props.watch}#${looks}`,
        (signal) => fetchRenameBlockers(name, signal),
    );
    const blockers = asked.value;
    const off = renameOff(name, typed, blockers);
    const rename = () => {
        if (off !== null || sending) {
            return;
        }
        const to = typed.trim();
        setSending(true);
        setRefusal(null);
        postProjectRename(name, to).then(
            () => props.onRenamed(to),
            (failure: unknown) => {
                setSending(false);
                setRefusal(daemonSentence(failure));
                setLooks((old) => old + 1);
            },
        );
    };
    return (
        <div className="confirm ui-dialog" role="dialog" aria-label={`Rename ${name}`}>
            <h3>Rename {name}</h3>
            <input
                className="ui-input hub-rename-field"
                value={typed}
                autoFocus
                spellCheck={false}
                aria-label="Project name"
                onChange={(event) => setTyped(event.target.value)}
                onKeyDown={(event) => {
                    // Enter renames and Escape leaves, as in the app's other dialogs.
                    if (event.key === "Enter") {
                        rename();
                    } else if (event.key === "Escape") {
                        props.onClose();
                    }
                }}
            />
            <p>
                Its sessions follow. The repo's folder, GitHub and running stacks are not
                touched.
            </p>
            {asked.error !== null && <p className="needs-human">{asked.error}</p>}
            {blockers !== undefined && blockers.length > 0 && (
                <ul
                    className="ui-notice ui-notice-warn hub-rename-blockers"
                    aria-label="What holds the rename back"
                >
                    {blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
                </ul>
            )}
            {refusal !== null && <p className="needs-human" role="alert">{refusal}</p>}
            <div className="ui-dialog-actions">
                <button type="button" onClick={props.onClose}>Cancel</button>
                <button
                    type="button"
                    className="primary"
                    disabled={off !== null || sending}
                    onClick={rename}
                >
                    Rename
                </button>
            </div>
        </div>
    );
}

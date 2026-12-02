// The plugin's dock panel: the note of the open session, and a box to change it. A plugin's
// panel is a panel of a session, as the base's are: the base hands it every session and
// which one is open. The base lists it in the Layout menu and in each group's `+`, and
// draws it only while the plugin is switched on, so nothing here asks whether it is.
import { useEffect, useState } from "react";

import type { SessionView } from "@spinner/protocol";
import { pluginPost, type UiPanelProps } from "@spinner/ui/plugin-kit";

import { HELLO_ID, NOTE_CHARS_MAX } from "../protocol/hello.ts";
import "./hello.css";
import { noteOf } from "./hello.ts";

function NoteForm({ dir, view }: { dir: string; view: SessionView }) {
    const stored = noteOf(view);
    const [text, setText] = useState(stored);
    const [error, setError] = useState<string | null>(null);
    // The stored note changes under the box when another window saves, or a poll round
    // writes the block. The box then shows what the file holds.
    useEffect(() => {
        setText(stored);
    }, [dir, stored]);
    const save = () => {
        setError(null);
        // The route answers through the base: the session's new view arrives on the event
        // stream, and `stored` above follows it. A refusal is the daemon's own sentence.
        pluginPost(HELLO_ID, dir, "note", { note: text }).catch((failure: unknown) => {
            setError(failure instanceof Error ? failure.message : String(failure));
        });
    };
    return (
        <>
            <form
                className="hello-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    save();
                }}
            >
                <input
                    className="ui-input"
                    aria-label="Note"
                    placeholder="A note on this session"
                    maxLength={NOTE_CHARS_MAX}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                />
                <button type="submit" className="ui-btn" disabled={text.trim() === stored}>
                    Save
                </button>
            </form>
            {error !== null && <p className="hello-error">{error}</p>}
        </>
    );
}

export function HelloPanel({ sessions, selected }: UiPanelProps) {
    const found = sessions.find(([dir]) => dir === selected);
    return (
        <section className="pane hello-pane" aria-label="Hello">
            {found === undefined ? (
                <p className="ui-empty">No session selected.</p>
            ) : (
                <>
                    <h3 className="hello-title">{found[1].summary.session.title}</h3>
                    <NoteForm dir={found[0]} view={found[1]} />
                </>
            )}
        </section>
    );
}

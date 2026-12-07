// The short name's control, in the head of the Services panel: the session's name in its
// addresses, which the operator may change while the stack is down. While the stack is up
// the field is off and the line says why.
import { useEffect, useId, useState, type FormEvent } from "react";

import { SHORT_NAME_CHARS_MAX, short_name_problem, type SessionView } from "@spinner/protocol";

import { shortNameLine, shortNameOff } from "./address.ts";
import { putShortName } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";

export function ShortName({ view }: { view: SessionView }) {
    const { dir, session } = view.summary;
    const current = session.short_name ?? "";
    const [draft, setDraft] = useState(current);
    const [refused, setRefused] = useState<string | null>(null);
    const id = useId();
    // The field follows the session: another session, or a name the daemon just gave.
    useEffect(() => {
        setDraft(current);
        setRefused(null);
    }, [dir, current]);
    const off = shortNameOff(view.stack.state);
    const problem = draft === current ? null : short_name_problem(draft, session.id);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        putShortName(dir, draft).then(
            () => setRefused(null),
            (failure: unknown) => setRefused(daemonSentence(failure)),
        );
    };
    const said = off ?? problem ?? refused;
    // Which address the stack shows is said beside a refusal too when it is the id's: the
    // field then holds a name the addresses below do not.
    const where = said === null || view.stack.shown_address === "id";
    return (
        <form className="short-name" aria-label="Short name" onSubmit={submit}>
            <label htmlFor={id}>Short name</label>
            <input
                id={id}
                className="ui-input"
                value={draft}
                // The name as the session has it is nothing of his to lose: without this
                // the field held back every automatic reload for a new build.
                data-as-saved={draft === current ? "" : undefined}
                disabled={off !== null}
                title={off ?? "The session's name in its addresses."}
                maxLength={SHORT_NAME_CHARS_MAX}
                spellCheck={false}
                onChange={(event) => {
                    setDraft(event.target.value);
                    setRefused(null);
                }}
            />
            <button
                type="submit"
                className="ui-btn"
                disabled={off !== null || draft === current || problem !== null}
                title={off ?? undefined}
            >
                change
            </button>
            <span className="short-name-note" role="status">
                {where && <span>{shortNameLine(session.short_name, view.stack)}</span>}
                {said !== null && <span>{said}</span>}
            </span>
        </form>
    );
}

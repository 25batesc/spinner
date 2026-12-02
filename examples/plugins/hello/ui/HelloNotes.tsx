// The plugin's tab of the main view: every session that has a note. A tab of the main view
// is for what is about the app, not about one session; a click on a row enters its session.
import type { UiMainTabProps } from "@spinner/ui/plugin-kit";

import { noted, noteOf } from "./hello.ts";

export function HelloNotes({ sessions, onSelect }: UiMainTabProps) {
    const rows = noted(sessions);
    return (
        <section className="pane" aria-label="Hello notes">
            {rows.length === 0 && <p className="ui-empty">No session has a note yet.</p>}
            {rows.map(([dir, view]) => (
                <button key={dir} type="button" className="ui-row" onClick={() => onSelect(dir)}>
                    <strong>{view.summary.session.title}</strong>
                    <span className="muted">{noteOf(view)}</span>
                </button>
            ))}
        </section>
    );
}

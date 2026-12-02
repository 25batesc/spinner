// The composer (s038): a new session starts in the work area, as in Devin. The pane holds
// one large box, centred, and nothing else. The App renders it as Home (`Pages.tsx`), and
// for the creating view of a session that is being made.
import type { ReactNode } from "react";

export function ComposerPane(props: { label: string; form: ReactNode; children?: ReactNode }) {
    return (
        <section className="pane composer-pane" aria-label={props.label}>
            <div className="composer">{props.form}</div>
            {props.children}
        </section>
    );
}

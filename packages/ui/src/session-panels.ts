// Which panels of the dock a session has (docs/DESIGN.md, "The panels a session has"). The
// dock is one layout for every session; a session that does not have a panel draws the
// layout without it (`shownDock` in `dock.ts`). No React, no DOM.
import type { SessionView } from "@spinner/protocol";

/**
 * True when the session has the PRs panel. A pull request needs a repo and a repo belongs
 * to a project, so a session with no project has nothing for the panel to show (the
 * operator, 2026-12-04: "a session with no project wont need pull requests is my
 * assumption. that means we also dont need the pr view in sessions with no project").
 * The panel stays for a session with no project that already holds what it shows, so
 * nothing he has is hidden: a group, a change that is not empty or has a pull request (a
 * session adopted without a project tracks its pull requests), or what a plugin draws at
 * the top of the panel. `sections` is the ids of the plugins that are on and draw there
 * (`UiPlugin.PrsSection`); the base reads nothing of a plugin's slice, only that the
 * session has one.
 */
export function hasPrsPanel(view: SessionView, sections: readonly string[]): boolean {
    if (view.summary.session.project !== undefined) {
        return true;
    }
    if ((view.groups ?? []).length > 0) {
        return true;
    }
    const held = (view.changes ?? []).some((change) => (
        change.state !== "empty" || change.prs.length > 0
    ));
    return held || sections.some((id) => view.plugins?.[id] !== undefined);
}

// The rename of a project, as its dialog needs it: when to ask the daemon again what
// blocks a rename, and whether `Rename` can be pressed. Pure; `ProjectRename.tsx` draws.
import type { UiState } from "./state.ts";

/**
 * What a rename's blockers read of the window's state, as one string: of each session of
 * the project its stack and which of its agents work or compact, the jobs that run, and
 * the plugins' switches. The dialog asks the daemon again when the string changes, so a
 * turn that ends unblocks the rename without a reopen. A change of anything else (a line
 * of output, a cost) asks nothing.
 */
export function renameWatch(
    state: Pick<UiState, "sessions" | "jobs" | "chats" | "settings">,
    project: string,
): string {
    const sessions = Object.values(state.sessions)
        .filter((view) => view.summary.session.project === project)
        .map((view) => {
            const { dir } = view.summary;
            const working = Object.entries(view.activity ?? {})
                .map(([agent, activity]) => `${agent} ${activity.kind}`);
            const chats = Object.entries(state.chats)
                .filter(([key]) => key.startsWith(`${dir}/`))
                .map(([key, chat]) =>
                    `${key} ${chat.transcript.running} ${chat.transcript.compacting === true}`);
            return [dir, view.stack.state, working, chats];
        });
    const running = Object.values(state.jobs)
        .filter((job) => job.state === "running")
        .map((job) => job.id);
    return JSON.stringify([sessions, running, state.settings?.integrations ?? null]);
}

/**
 * Why `Rename` cannot be pressed, or null: the daemon has not said what blocks, something
 * blocks, or the field does not hold another name. The daemon checks the name itself; its
 * refusal is shown in the dialog.
 */
export function renameOff(
    name: string,
    typed: string,
    blockers: readonly string[] | undefined,
): "asking" | "blocked" | "same" | null {
    if (blockers === undefined) {
        return "asking";
    }
    if (blockers.length > 0) {
        return "blocked";
    }
    return typed.trim() === "" || typed.trim() === name ? "same" : null;
}

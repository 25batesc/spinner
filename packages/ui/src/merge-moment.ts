// The moment a pull request becomes merged while the PRs panel is on screen: the conveyor at
// the head of its group plays once (docs/DESIGN.md, "The machine marks"). The panel keeps what it
// last drew and asks which groups had a merge since. A first load, another session and a pull
// request that was merged before the panel saw it are no moment. A group whose last pull
// request merged has no head left, so its pass plays at the line that counts the ended ones.
import type { PrState, SessionView } from "@spinner/protocol";

/** What the panel last drew: the session, and each pull request's state by change and key. */
export interface MergeSnapshot {
    dir: string;
    states: ReadonlyMap<string, PrState>;
}

/** The pull requests of a view with the group each belongs to; `""` is no group. */
function pullRequests(view: SessionView): { key: string; group: string; state: PrState }[] {
    return (view.changes ?? []).flatMap((change) => change.prs.map((pr) => ({
        key: `${change.id}/${pr.repo}#${pr.number}`,
        group: change.group ?? "",
        state: pr.state,
    })));
}

export function mergeSnapshot(view: SessionView): MergeSnapshot {
    return {
        dir: view.summary.dir,
        states: new Map(pullRequests(view).map((pr) => [pr.key, pr.state])),
    };
}

/**
 * The groups with a pull request that the panel drew as not merged and that is merged now.
 * None without a snapshot of the same session, and none for a pull request the snapshot did
 * not hold: the panel did not see it before the merge.
 */
export function mergedGroups(before: MergeSnapshot | null, view: SessionView): string[] {
    if (before === null || before.dir !== view.summary.dir) {
        return [];
    }
    const groups = pullRequests(view)
        .filter((pr) => {
            const was = before.states.get(pr.key);
            return pr.state === "merged" && was !== undefined && was !== "merged";
        })
        .map((pr) => pr.group);
    return [...new Set(groups)];
}

/**
 * The change groups that left the panel by a merge: a pull request of theirs became merged
 * since the panel last drew this session, and none of their changes is open now, so their
 * head went with their last row. `open` holds the groups that still have a head. A group
 * whose last pull request was closed without a merge is none, and neither are the changes
 * in no group.
 */
export function departedGroups(
    before: MergeSnapshot | null,
    view: SessionView,
    open: readonly string[],
): string[] {
    return mergedGroups(before, view).filter((group) => group !== "" && !open.includes(group));
}

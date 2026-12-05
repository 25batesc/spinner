// Who owns the stack spec a session's stack runs from: its project, or the session itself
// (docs/STACK_SPEC.md, "A session's own stack spec"). The Services panel and the title bar
// name the owner in these words when it is the session.
import type { SessionView } from "@spinner/protocol";

/** The one name of a stack spec that a session with no project holds. */
export const OWN_STACK_SPEC = "the session's own stack spec";

/** True when the session has no project and a stack spec of its own. */
export function ownsStackSpec(view: SessionView | undefined): boolean {
    return (
        view !== undefined &&
        view.summary.session.project === undefined &&
        view.stack.services.length > 0
    );
}

/** The Services panel's line under the usage, or null for a project's stack. */
export function stackOwnerLine(view: SessionView): string | null {
    return ownsStackSpec(view) ? `Runs from ${OWN_STACK_SPEC}, in artifacts/.` : null;
}

/**
 * True when the session has nothing to spin up: no project's stack spec and none of its
 * own. The title bar's `spin up` is then off, and its tooltip names both ways to one.
 */
export function lacksStackSpec(view: SessionView | undefined): boolean {
    return view !== undefined && view.stack.state === "none";
}

/** The tooltip of the title bar's `spin up`. */
export function spinUpTitle(view: SessionView | undefined): string {
    if (lacksStackSpec(view)) {
        return (
            "Nothing to spin up: this session has no stack spec. Ask in the chat for a " +
            "stack spec of the session's own, or attach a project."
        );
    }
    return ownsStackSpec(view)
        ? `Spin up the stack of ${OWN_STACK_SPEC} on this machine.`
        : "Spin up this session's stack on this machine.";
}

/** The tooltip of the title bar's `stack up` mark. */
export function stackUpTitle(view: SessionView | undefined): string {
    return ownsStackSpec(view) ? `stack up, from ${OWN_STACK_SPEC}` : "stack up";
}

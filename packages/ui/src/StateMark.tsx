/**
 * A state's mark: the one small coloured thing beside plain words (docs/DESIGN.md, "Colour").
 * The words say what the state is, so the mark is hidden from a screen reader unless
 * `label` names it; give `label` only where no word beside the mark says the state.
 */
import { MachineMark } from "./MachineMark.tsx";

export type MarkState =
    /** A line that needs him and that he has not seen: filled. */
    | "needs"
    /** A line that waits on him and that he has seen, or a warning: a ring. */
    | "seen"
    | "failed"
    /** Work that runs: the blade, which turns (docs/DESIGN.md, "The machines"). */
    | "working";

/** What the pointer reads on a mark, unless the caller has a better sentence. */
const TIPS: Record<MarkState, string> = {
    needs: "Needs you, not seen yet",
    seen: "Waits on you",
    failed: "Failed",
    working: "Running",
};

export function StateMark(props: { state: MarkState; label?: string; title?: string }) {
    const named = props.label !== undefined;
    if (props.state === "working") {
        return (
            <MachineMark
                kind="blade"
                motion="run"
                label={props.label}
                title={props.title ?? TIPS.working}
            />
        );
    }
    return (
        <span
            className="ui-mark"
            data-state={props.state}
            role={named ? "img" : undefined}
            aria-label={props.label}
            aria-hidden={named ? undefined : "true"}
            title={props.title ?? TIPS[props.state]}
        />
    );
}

/**
 * A state's mark: the cutter, 12 px, beside plain words (docs/DESIGN.md, "Colour"). Work that
 * runs is the cutter that turns, in the text's tone. Every other state is the same cutter,
 * still, in the state's tone: turning means work, still means a state, and the colour says
 * which. The words say what the state is, so the mark is hidden from a screen reader unless
 * `label` names it; give `label` only where no word beside the mark says the state.
 */
import { MachineMark } from "./MachineMark.tsx";

export type MarkState =
    /** A line that needs him and that he has not seen: the warn tone, full. */
    | "needs"
    /** A line that waits on him and that he has seen, or a warning: the warn tone, dimmed. */
    | "seen"
    | "failed"
    /** A healthy service, a state that passed. */
    | "ok"
    /** A state with no colour (idle, pending, on hold, at rest): the hint tone. */
    | "plain"
    /** Work that runs: the one mark that turns (docs/DESIGN.md, "The machine marks"). */
    | "working";

/**
 * What the pointer reads on a mark, unless the caller has a better sentence. Seen and not
 * seen differ by brightness alone, so these words carry the difference. `ok` and `plain`
 * stand for many states and have no words of their own.
 */
const TIPS: Partial<Record<MarkState, string>> = {
    needs: "Needs you, not seen yet",
    seen: "Waits on you",
    failed: "Failed",
    working: "Running",
};

/** The states of a service and of a stack that have a tone; every other one is plain. */
const WORD_MARKS: Partial<Record<string, MarkState>> = {
    healthy: "ok", up: "ok", starting: "seen", unhealthy: "seen", failed: "failed",
};

/** The mark of a service or a stack, by the word that says its state beside the mark. */
export function wordMark(word: string): MarkState {
    return WORD_MARKS[word] ?? "plain";
}

export function StateMark(props: {
    state: MarkState;
    /** 10 inside a badge or a label; 12, the default, beside a line. */
    size?: 10 | 12;
    label?: string | undefined;
    title?: string | undefined;
}) {
    return (
        <MachineMark
            kind="blade"
            size={props.size}
            motion={props.state === "working" ? "run" : undefined}
            state={props.state === "working" ? undefined : props.state}
            label={props.label}
            title={props.title ?? TIPS[props.state]}
        />
    );
}

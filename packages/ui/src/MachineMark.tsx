/**
 * The machine marks (docs/DESIGN.md, "The machine marks"): the small marks of the factory,
 * each with one job. A blade that turns is work that runs, and a still blade in a state's tone is that
 * state's mark (`StateMark.tsx`). A gear is setting up, a stack is a session's stack, a press
 * is an agent compacting its context, and a conveyor is a group of pull requests on its way
 * to the merge. This file is the one place that holds their paths. A mark is drawn in the
 * tone of the text it stands beside, or in its state's, and is hidden from a screen reader
 * unless `label` names it: the words beside it say the state.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import "./machines.css";

export type MachineKind = "blade" | "gear" | "stack-up" | "stack-starting" | "press" | "conveyor";

/**
 * `run` moves the mark while its state holds (the conveyor's run is one pass); `settle` is
 * the press after a compaction, open over the one slab it left. Absent, the mark is still.
 */
export type MachineMotion = "run" | "settle";

/**
 * A mark's width and height: 10 px inside a label or a badge, 12 px beside a line, 14 px
 * at most where a mark can move. 18 px is the line of machines on Home's floor, which is
 * still.
 */
export type MachineSize = 10 | 12 | 14 | 18;

/** The state a still blade stands for; `machines.css` gives each its tone. */
export type MachineState = "needs" | "seen" | "failed" | "ok" | "plain";

interface MachinePart {
    d: string;
    /** The part that moves, by the name `machines.css` knows it. */
    part?: "platen" | "lines" | "land" | "boxes";
}

interface Machine {
    /** The side of the grid the paths are drawn on. */
    grid: number;
    parts: readonly MachinePart[];
}

const MACHINES: Record<MachineKind, Machine> = {
    // The cutter: five teeth on a hex bolt. Every tooth's land lies on one circle and every
    // gullet on one arc about the bolt, so the blade is the same picture at each rest.
    blade: {
        grid: 16,
        parts: [{
            d: "M7.39 3.14L10.51 0.62L10.94 0.78L11.36 0.96L11.77 1.17L12.16 1.4"
                + "L12.54 1.66L12.9 1.93L10.37 3.71L10.63 3.87L10.89 4.04L11.13 4.23"
                + "L11.36 4.43L11.58 4.65L11.78 4.88L11.97 5.13L12.14 5.38L12.3 5.65"
                + "L12.44 5.92L15.8 8.11L15.78 8.57L15.73 9.02L15.66 9.47L15.56 9.92"
                + "L15.43 10.36L15.28 10.79L12.81 8.92L12.74 9.23L12.66 9.52L12.55 9.81"
                + "L12.43 10.09L12.29 10.37L12.13 10.63L11.96 10.89L11.77 11.13"
                + "L11.57 11.36L11.35 11.58L10.31 15.45L9.87 15.57L9.42 15.67L8.97 15.74"
                + "L8.51 15.78L8.05 15.8L7.6 15.79L8.61 12.86L8.3 12.89L7.99 12.9"
                + "L7.69 12.89L7.38 12.86L7.08 12.81L6.77 12.74L6.48 12.66L6.19 12.55"
                + "L5.91 12.43L5.63 12.29L1.63 12.5L1.37 12.11L1.14 11.72L0.94 11.31"
                + "L0.76 10.89L0.6 10.46L0.47 10.02L3.56 10.08L3.44 9.8L3.34 9.51"
                + "L3.25 9.21L3.19 8.91L3.14 8.61L3.11 8.3L3.1 7.99L3.11 7.69L3.14 7.38"
                + "L3.19 7.08L1.75 3.33L2.04 2.97L2.34 2.63L2.67 2.31L3.01 2L3.37 1.72"
                + "L3.75 1.46L4.65 4.42L4.88 4.22L5.13 4.03L5.38 3.86L5.65 3.7L5.92 3.56"
                + "L6.2 3.44L6.49 3.34L6.79 3.25L7.09 3.19Z"
                + "M9.1 6.09L10.2 8L9.1 9.91L6.9 9.91L5.8 8L6.9 6.09Z",
        }],
    },
    gear: {
        grid: 16,
        parts: [{
            d: "M7.16 2.67L7.6 0.41L9.97 0.66L9.94 2.96L11.17 3.63L12.2 4.6L14.37 3.86"
                + "L15.34 6.03L13.33 7.16L13.37 8.56L13.04 9.94L14.77 11.45L13.37 13.37"
                + "L11.4 12.2L10.2 12.93L8.84 13.33L8.4 15.59L6.03 15.34L6.06 13.04L4.83 12.37"
                + "L3.8 11.4L1.63 12.14L0.66 9.97L2.67 8.84L2.63 7.44L2.96 6.06L1.23 4.55"
                + "L2.63 2.63L4.6 3.8L5.8 3.07Z"
                + "M9.3 5.75L10.6 8L9.3 10.25L6.7 10.25L5.4 8L6.7 5.75Z",
        }],
    },
    "stack-up": {
        grid: 16,
        parts: [{
            d: "M0.5 1L13.75 1L15.5 4.5L2.25 4.5ZM0.5 6.25L13.75 6.25L15.5 9.75L2.25 9.75Z"
                + "M0.5 11.5L13.75 11.5L15.5 15L2.25 15Z",
        }],
    },
    // The first plate lies; the two to come are thin lines until they land on it.
    "stack-starting": {
        grid: 16,
        parts: [
            {
                d: "M0.5 11.5L13.75 11.5L15.5 15L2.25 15ZM2.25 8.75L13.75 8.75L13.75 9.75"
                    + "L2.25 9.75ZM2.25 3.5L13.75 3.5L13.75 4.5L2.25 4.5Z",
            },
            {
                part: "land",
                d: "M0.5 1L13.75 1L15.5 4.5L2.25 4.5ZM0.5 6.25L13.75 6.25L15.5 9.75L2.25 9.75Z",
            },
        ],
    },
    // A bed, three lines on it, and a platen on a rod that reaches out of the mark's top.
    press: {
        grid: 14,
        parts: [
            { d: "M0 12h14v2H0z" },
            { part: "platen", d: "M6 -4h2v7H6zM1 3h10.75L13 5.5H2.25z" },
            { part: "lines", d: "M3 6h8v1.2H3zM3 8.4h8v1.2H3zM3 10.8h8V12H3z" },
        ],
    },
    conveyor: {
        grid: 16,
        parts: [
            {
                d: "M2 10.5L14 10.5L15.5 12.75L14 15L2 15L0.5 12.75Z"
                    + "M4.5 12.75L4 13.62L3 13.62L2.5 12.75L3 11.88L4 11.88Z"
                    + "M9 12.75L8.5 13.62L7.5 13.62L7 12.75L7.5 11.88L8.5 11.88Z"
                    + "M13.5 12.75L13 13.62L12 13.62L11.5 12.75L12 11.88L13 11.88Z",
            },
            { part: "boxes", d: "M1.5 4L7 4L7 9.5L1.5 9.5ZM10 6.5L13 6.5L13 9.5L10 9.5Z" },
        ],
    },
};

/**
 * Puts every endless animation under `node` on one clock: it starts at the document
 * timeline's zero, whenever the mark mounted. Two marks of one period are then at the same
 * point of their cycle, so the blades of a list turn as one. An animation that plays once
 * (the conveyor) keeps its own start.
 */
function inStep(node: Element): void {
    for (const animation of node.getAnimations({ subtree: true })) {
        if (animation.effect?.getComputedTiming().iterations === Infinity) {
            animation.startTime = 0;
        }
    }
}

/**
 * Keeps the marks in step when the style sheet starts their animations again without a
 * render: a hidden page or panel is shown, or motion is switched back on.
 */
export function keepMachinesInStep(root: Document): void {
    root.addEventListener("animationstart", (event) => {
        const mark = event.target instanceof Element ? event.target.closest(".machine") : null;
        if (mark !== null) {
            inStep(mark);
        }
    });
}

/**
 * The cutter's outline for the one place that draws it at its own size: Home's big blade
 * (`HomeFactory.tsx`), which its style sheet sizes and tones. It is decoration there.
 */
export function BladeOutline() {
    return (
        <svg viewBox="0 0 16 16" fill="currentColor" fillRule="evenodd" aria-hidden="true">
            {MACHINES.blade.parts.map((part) => <path key={part.d} d={part.d} />)}
        </svg>
    );
}

export function MachineMark(props: {
    kind: MachineKind;
    size?: MachineSize | undefined;
    motion?: MachineMotion | undefined;
    state?: MachineState | undefined;
    label?: string | undefined;
    title?: string | undefined;
}) {
    const { kind, motion } = props;
    const size = props.size ?? 12;
    const node = useRef<SVGSVGElement | null>(null);
    // Before the first paint, so a mark that mounts late is never drawn out of step.
    useLayoutEffect(() => {
        if (motion === "run" && node.current !== null) {
            inStep(node.current);
        }
    }, [kind, motion]);
    const machine = MACHINES[kind];
    const named = props.label !== undefined;
    return (
        <svg
            ref={node}
            className="machine"
            data-kind={kind}
            data-motion={motion}
            data-state={props.state}
            viewBox={`0 0 ${machine.grid} ${machine.grid}`}
            width={size}
            height={size}
            fill="currentColor"
            fillRule="evenodd"
            role={named ? "img" : undefined}
            aria-label={props.label}
            aria-hidden={named ? undefined : "true"}
        >
            {props.title !== undefined && <title>{props.title}</title>}
            {machine.parts.map((part) => (
                <path
                    key={part.d}
                    className={part.part === undefined ? undefined : `machine-${part.part}`}
                    d={part.d}
                />
            ))}
        </svg>
    );
}

/** How long the press stands open over its slab after a compaction, before it leaves. */
const PRESS_SETTLE_MS = 600;

/**
 * An agent's press: it runs while pi compacts the agent's context, stands open over the one
 * slab for `PRESS_SETTLE_MS` when the compaction ends, and then leaves. Null with no press.
 */
export function usePress(compacting: boolean): MachineMotion | null {
    const [last, setLast] = useState(compacting);
    const [settling, setSettling] = useState(false);
    // Set while rendering, so the press does not leave for a frame before it settles.
    if (last !== compacting) {
        setLast(compacting);
        setSettling(last);
    }
    useEffect(() => {
        if (!settling) {
            return undefined;
        }
        const timer = window.setTimeout(() => setSettling(false), PRESS_SETTLE_MS);
        return () => window.clearTimeout(timer);
    }, [settling]);
    if (compacting) {
        return "run";
    }
    return settling ? "settle" : null;
}

/** The press beside an agent's context figure, which the compaction is about to change. */
export function PressMark(props: { compacting: boolean }) {
    const motion = usePress(props.compacting);
    if (motion === null) {
        return null;
    }
    return <MachineMark kind="press" size={14} motion={motion} title="Compacting its context" />;
}

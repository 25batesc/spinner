// The pull-request marks of a row of the sessions list (`pr-marks.ts` says which), and the
// list one of them shows beside the sessions list on hover and on keyboard focus. A mark
// is a button beside the row's button, not inside it. One list is open at a time, so
// `SessionsPane.tsx` holds the hook and every row draws from it.
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { SessionView } from "@spinner/protocol";

import { Icon } from "./PaneHead.tsx";
import {
    MARK_ICON, markList, popoverPlace,
    type MarkList, type MarkState, type PopoverRow, type PrMark,
} from "./pr-marks.ts";

/** The pointer rests on a mark this long before its list shows. */
const HOVER_MS = 150;
/** The list stays this long after the pointer left, so it can cross to it. */
const GRACE_MS = 300;
/** A mark that takes the focus may scroll the list to itself: that scroll does not close. */
const FOCUS_SCROLL_MS = 200;

export interface OpenMark {
    dir: string;
    state: MarkState;
    anchor: HTMLElement;
    /** A click pinned it: it stays until Escape or a press elsewhere. */
    pinned: boolean;
}

export interface MarkPopovers {
    open: OpenMark | null;
    /** The pointer came to rest on a mark, or left it before the delay. */
    point: (dir: string, state: MarkState, anchor: HTMLElement) => void;
    unpoint: () => void;
    /** The pointer is on the marks or on the list, or left both. */
    stay: () => void;
    leave: () => void;
    show: (dir: string, state: MarkState, anchor: HTMLElement, pinned: boolean) => void;
    close: () => void;
}

export function useMarkPopovers(): MarkPopovers {
    const [open, setOpen] = useState<OpenMark | null>(null);
    const opening = useRef<number | undefined>(undefined);
    const closing = useRef<number | undefined>(undefined);
    const unpoint = () => window.clearTimeout(opening.current);
    const stay = () => window.clearTimeout(closing.current);
    const show: MarkPopovers["show"] = (dir, state, anchor, pinned) => {
        unpoint();
        stay();
        setOpen({ dir, state, anchor, pinned });
    };
    useEffect(() => () => {
        window.clearTimeout(opening.current);
        window.clearTimeout(closing.current);
    }, []);
    useEffect(() => {
        if (open === null) {
            return;
        }
        const since = performance.now();
        const marks = open.anchor.closest(".sl-marks");
        const inMarks = (target: EventTarget | null) => (
            target instanceof Node && marks !== null && marks.contains(target)
        );
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") {
                return;
            }
            // The window's own Escape is not what he pressed it for here.
            event.stopPropagation();
            if (inMarks(document.activeElement)) {
                open.anchor.focus();
            }
            setOpen(null);
        };
        const onPress = (event: PointerEvent) => {
            if (!inMarks(event.target)) {
                setOpen(null);
            }
        };
        const onScroll = () => {
            if (performance.now() - since < FOCUS_SCROLL_MS) {
                setOpen({ ...open });
            } else {
                setOpen(null);
            }
        };
        document.addEventListener("keydown", onKey, true);
        document.addEventListener("pointerdown", onPress, true);
        window.addEventListener("scroll", onScroll, true);
        return () => {
            document.removeEventListener("keydown", onKey, true);
            document.removeEventListener("pointerdown", onPress, true);
            window.removeEventListener("scroll", onScroll, true);
        };
    }, [open]);
    return {
        open,
        point: (dir, state, anchor) => {
            stay();
            unpoint();
            if (open?.anchor !== anchor) {
                opening.current = window.setTimeout(
                    () => show(dir, state, anchor, false), HOVER_MS,
                );
            }
        },
        unpoint,
        stay,
        leave: () => {
            unpoint();
            if (open !== null && !open.pinned) {
                closing.current = window.setTimeout(() => setOpen(null), GRACE_MS);
            }
        },
        show,
        close: () => setOpen(null),
    };
}

/** A mark's glyph and count: the button's face, and the room the row keeps for it. */
export function MarkFace({ mark }: { mark: PrMark }) {
    return (
        <>
            <Icon name={MARK_ICON[mark.state]} />
            {mark.count}
        </>
    );
}

/**
 * A pull request in two lines: its title; then the state glyph in its tone, `repo#number`,
 * the size, the checks in words and the author. The popover's rows and the New tab's.
 */
export function PrLines({ row }: { row: PopoverRow }) {
    return (
        <>
            <span className="sl-pop-title" title={row.title}>{row.title}</span>
            <span className="sl-pop-facts">
                <span data-tone={row.tone}>
                    <Icon name={MARK_ICON[row.state]} />
                </span>
                <span>{row.ref}</span>
                {row.draft && <span>draft</span>}
                {row.diff !== null && (
                    <span className="sl-pop-diff">
                        <span data-tone="ok">{row.diff.additions}</span>
                        <span data-tone="fail">{row.diff.deletions}</span>
                    </span>
                )}
                {row.checks !== null && (
                    <span className="sl-pop-cut" data-tone={row.checks.tone}>
                        {row.checks.text}
                    </span>
                )}
                {row.author !== null && <span className="sl-pop-cut">{row.author}</span>}
            </span>
        </>
    );
}

function MarkPopover(props: {
    open: OpenMark;
    list: MarkList;
    /** `n more in the PRs panel`; undefined where the row cannot enter that panel. */
    onMore: (() => void) | undefined;
}) {
    const { list } = props;
    const { anchor } = props.open;
    const ref = useRef<HTMLDivElement>(null);
    const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
    useLayoutEffect(() => {
        const box = ref.current;
        const row = anchor.closest(".sl-item");
        const pane = anchor.closest(".sessions-pane");
        if (box === null || row === null || pane === null) {
            return;
        }
        setPlace(popoverPlace(
            pane.getBoundingClientRect(),
            row.getBoundingClientRect().top,
            box.getBoundingClientRect(),
            { width: window.innerWidth, height: window.innerHeight },
        ));
    }, [props.open, list.rows.length]);
    return (
        <div
            ref={ref}
            className="sl-pop ui-menu"
            role="dialog"
            aria-label={list.name}
            style={place ?? { visibility: "hidden" }}
        >
            {list.rows.map((row) => {
                const lines = <PrLines row={row} />;
                return row.href === null ? (
                    <span key={row.ref} className="sl-pop-row">{lines}</span>
                ) : (
                    <a
                        key={row.ref}
                        className="sl-pop-row"
                        href={row.href}
                        target="_blank"
                        rel="noreferrer"
                    >
                        {lines}
                    </a>
                );
            })}
            {list.more > 0 && (props.onMore === undefined ? (
                <span className="sl-pop-more">{list.more} more</span>
            ) : (
                <button type="button" className="sl-pop-more" onClick={props.onMore}>
                    {list.more} more in the PRs panel
                </button>
            ))}
        </div>
    );
}

/** The marks of one row, and the list of the one that is open. */
export function PrMarks(props: {
    dir: string;
    view: SessionView;
    marks: readonly PrMark[];
    popovers: MarkPopovers;
    onMore: (() => void) | undefined;
}) {
    const { dir, popovers } = props;
    const { open } = popovers;
    const mine = open !== null && open.dir === dir ? open : null;
    return (
        <span
            className="sl-marks"
            onPointerEnter={popovers.stay}
            onPointerLeave={popovers.leave}
            onBlur={(event) => {
                const next = event.relatedTarget;
                const inside = next instanceof Node && event.currentTarget.contains(next);
                if (mine !== null && !mine.pinned && !inside) {
                    popovers.close();
                }
            }}
        >
            {props.marks.map((mark) => (
                <Fragment key={mark.state}>
                    <button
                        type="button"
                        className="sl-mark"
                        data-state={mark.state}
                        data-tone={mark.tone}
                        aria-label={mark.label}
                        aria-haspopup="dialog"
                        aria-expanded={mine?.state === mark.state}
                        onPointerEnter={(event) => (
                            popovers.point(dir, mark.state, event.currentTarget)
                        )}
                        onPointerLeave={popovers.unpoint}
                        onFocus={(event) => {
                            if (mine?.state !== mark.state) {
                                popovers.show(dir, mark.state, event.currentTarget, false);
                            }
                        }}
                        onClick={(event) => (
                            popovers.show(dir, mark.state, event.currentTarget, true)
                        )}
                    >
                        <MarkFace mark={mark} />
                    </button>
                    {/* After its mark, so Tab goes from the mark into its list. */}
                    {mine?.state === mark.state && (
                        <MarkPopover
                            open={mine}
                            list={markList(props.view, mine.state)}
                            onMore={props.onMore}
                        />
                    )}
                </Fragment>
            ))}
        </span>
    );
}

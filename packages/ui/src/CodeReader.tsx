// The reader of the Library's `Code` root (`SessionCode.tsx`): a file as its source, with
// colours by its extension, line numbers that stay in place while long lines scroll, the
// lines he selects, a mark on the lines that carry a comment, and the comment threads
// themselves, each a block under the last line of its range that scrolls with the code. It
// never edits. He selects lines by a drag over the numbers, by a selection of the text, or
// with the keyboard: Shift and the arrows from a focused line number, Enter to comment,
// Escape to let go. The keys act only while the focus is on a line number, so a block
// between two lines takes none of them. The parent holds the selection and draws the blocks.
import {
    useEffect, useMemo, useRef, useState,
    type KeyboardEvent, type MouseEvent, type ReactNode,
} from "react";

import { code_lines_label } from "@spinner/protocol";

import {
    HIGHLIGHT_CHARS_MAX,
    languageOf,
    pressLine,
    rangeOf,
    readerParts,
    splitHighlighted,
    stepLine,
    type CodeBlock,
    type LineRange,
    type LineSelection,
    type PlacedThread,
} from "./code-view.ts";
import { highlightSource } from "./markdown.ts";
import { Icon } from "./PaneHead.tsx";

export interface CodeReaderProps {
    path: string;
    text: string;
    /** How many lines `text` has. */
    count: number;
    threads: readonly PlacedThread[];
    /** What stands between the lines (`codeBlocks`), and how one block is drawn. */
    blocks: readonly CodeBlock[];
    block: (block: CodeBlock) => ReactNode;
    selection: LineSelection | null;
    /** True while the comment box is open: the selection stays as it is. */
    composing: boolean;
    /** Lines to scroll to; `seq` moves with each ask, so the same lines show again. */
    reveal: (LineRange & { seq: number }) | null;
    onSelection: (next: LineSelection | null) => void;
    /** Opens the comment box on the selection; null where no comment can be made. */
    onComment: (() => void) | null;
}

/** How long the lines of a jump, and the thread a step of the head went to, stay lit. */
export const FLASH_MS = 1600;

/** The line of the row an event's target is in, or null outside the rows. */
function lineOf(target: EventTarget | null): number | null {
    const row = target instanceof Node
        ? (target instanceof Element ? target : target.parentElement)?.closest("[data-line]")
        : null;
    const line = Number(row?.getAttribute("data-line") ?? "");
    return Number.isInteger(line) && line > 0 ? line : null;
}

/** The lines a selection of the text covers; null when nothing of `root` is selected. */
function selectedLines(root: HTMLElement): LineSelection | null {
    const selection = window.getSelection();
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
        return null;
    }
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
        return null;
    }
    const first = lineOf(range.startContainer);
    const last = lineOf(range.endContainer);
    if (first === null || last === null) {
        return null;
    }
    // A selection that ends before the first character of a line does not hold that line.
    return { anchor: first, focus: range.endOffset === 0 && last > first ? last - 1 : last };
}

/**
 * The markup of each line of a source, with colours by the file's extension. Every
 * character of the source is escaped by highlight.js; the only markup is its own spans.
 */
export function sourceLineHtml(path: string, text: string, count: number): string[] {
    const language = text.length > HIGHLIGHT_CHARS_MAX ? null : languageOf(path);
    return splitHighlighted(highlightSource(text, language)).slice(0, count);
}

export function CodeReader(props: CodeReaderProps) {
    const {
        path, text, count, threads, blocks, selection, composing, reveal, onSelection, onComment,
    } = props;
    const root = useRef<HTMLDivElement | null>(null);
    /** The rows of the lines, by line less one: the blocks between them are not among them. */
    const rows = useRef<Element[]>([]);
    const [dragging, setDragging] = useState(false);
    const [offerTop, setOfferTop] = useState<number | null>(null);
    const lineHtml = useMemo(
        // The number is drawn from the attribute, so a copy of the text holds no numbers.
        () => sourceLineHtml(path, text, count).map((line, index) =>
            `<div class="cv-row" data-line="${index + 1}">` +
            `<span class="cv-no" role="button" tabindex="${index === 0 ? 0 : -1}" ` +
            `data-n="${index + 1}" aria-label="Line ${index + 1}"></span>` +
            `<span class="cv-text">${line}</span></div>`),
        [path, text, count],
    );
    // The lines are cut where a block stands: each run is one piece of markup, and a block
    // is drawn between two runs.
    const parts = useMemo(
        () => readerParts(lineHtml.length, blocks).map((part) => (part.kind === "block"
            ? part
            : { ...part, html: lineHtml.slice(part.first - 1, part.last).join("") })),
        [lineHtml, blocks],
    );
    const range = selection === null ? null : rangeOf(selection);

    useEffect(() => {
        rows.current = [...(root.current?.querySelectorAll(".cv-row") ?? [])];
    }, [parts]);
    useEffect(() => {
        // Only the rows: a thread in a block carries `data-comment` too, and keeps it.
        const marked = root.current?.querySelectorAll(
            ".cv-row[data-selected], .cv-row[data-comment]",
        );
        for (const row of marked ?? []) {
            row.removeAttribute("data-selected");
            row.removeAttribute("data-comment");
        }
        for (const thread of threads) {
            if (thread.place === null || thread.comment.state === "resolved") {
                continue;
            }
            for (let line = thread.place.first; line <= thread.place.last; line += 1) {
                rows.current[line - 1]?.setAttribute("data-comment", thread.comment.id);
            }
        }
        if (range === null) {
            setOfferTop(null);
            return;
        }
        for (let line = range.first; line <= range.last; line += 1) {
            rows.current[line - 1]?.setAttribute("data-selected", "");
        }
        const last = rows.current[range.last - 1];
        setOfferTop(last instanceof HTMLElement ? last.offsetTop + last.offsetHeight : null);
    }, [parts, threads, range?.first, range?.last]);

    const revealed = useRef(0);
    useEffect(() => {
        const first = reveal === null ? undefined : rows.current[reveal.first - 1];
        if (reveal === null || first === undefined || revealed.current === reveal.seq) {
            return;
        }
        revealed.current = reveal.seq;
        first.scrollIntoView({ block: "center" });
        const lit = rows.current.slice(reveal.first - 1, reveal.last);
        lit.forEach((row) => row.classList.add("cv-flash"));
        window.setTimeout(() => lit.forEach((row) => row.classList.remove("cv-flash")), FLASH_MS);
    }, [reveal, parts]);

    useEffect(() => {
        const up = () => {
            setDragging(false);
        };
        window.addEventListener("mouseup", up);
        return () => window.removeEventListener("mouseup", up);
    }, []);

    const focusLine = (line: number) => {
        const number = rows.current[line - 1]?.querySelector(".cv-no");
        if (number instanceof HTMLElement) {
            number.focus({ preventScroll: true });
            number.scrollIntoView({ block: "nearest" });
        }
    };
    const pressed = (event: MouseEvent<HTMLDivElement>) => {
        const onNumber = event.target instanceof Element && event.target.closest(".cv-no") !== null;
        const line = lineOf(event.target);
        if (!onNumber || line === null || event.button !== 0 || composing) {
            return;
        }
        // A drag over the numbers selects lines, not text.
        event.preventDefault();
        window.getSelection()?.removeAllRanges();
        setDragging(true);
        onSelection(pressLine(selection, line, event.shiftKey));
        focusLine(line);
    };
    const moved = (event: MouseEvent<HTMLDivElement>) => {
        const line = lineOf(event.target);
        if (dragging && selection !== null && line !== null && line !== selection.focus) {
            onSelection({ anchor: selection.anchor, focus: line });
        }
    };
    const released = (event: MouseEvent<HTMLDivElement>) => {
        const onNumber = event.target instanceof Element && event.target.closest(".cv-no") !== null;
        // A press in a thread, or on `Comment on …`, is not a selection of the text: the
        // selected lines stay as they are.
        const inLines = event.target instanceof Element
            && event.target.closest(".cv-lines") !== null;
        if (onNumber || !inLines || composing || root.current === null) {
            return;
        }
        const lines = selectedLines(root.current);
        if (lines !== null || selection !== null) {
            onSelection(lines);
        }
    };
    const keys = (event: KeyboardEvent<HTMLDivElement>) => {
        const onNumber = event.target instanceof Element && event.target.closest(".cv-no") !== null;
        const line = lineOf(event.target);
        if (!onNumber || line === null || event.metaKey || event.ctrlKey || event.altKey) {
            return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (composing) {
                return;
            }
            const step = event.key === "ArrowDown" ? 1 : -1;
            const next = stepLine(selection, line, step, event.shiftKey, count);
            onSelection(next.selection);
            focusLine(next.focus);
        } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (selection === null) {
                onSelection({ anchor: line, focus: line });
            } else {
                onComment?.();
            }
        } else if (event.key === "Escape" && selection !== null && !composing) {
            // The key is the reader's while lines are selected: it lets them go, and does
            // not also close the page the reader is on (a project's main checkout).
            event.preventDefault();
            event.stopPropagation();
            onSelection(null);
        }
    };
    // `Comment on …` floats under the selection, over the lines that follow. Where a thread
    // already stands under the last selected line it would cover that thread, so there it
    // is drawn in the thread's block, after the threads: where the comment box will open.
    // It takes room there, so it waits until a drag over the numbers has ended: the lines
    // under the pointer must not move during the drag.
    const blockUnder = range !== null && blocks.some((block) => block.after === range.last);
    const offer = range !== null && !composing && onComment !== null && (
        <button
            type="button"
            className="ui-btn cv-offer"
            title="Comment on the selected lines, for an agent (Enter)"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onComment}
        >
            <Icon name="comment" />
            {` Comment on ${code_lines_label(range.first, range.last)}`}
        </button>
    );
    return (
        <div
            className="cv-code"
            ref={root}
            onMouseDown={pressed}
            onMouseOver={moved}
            onMouseUp={released}
            onKeyDown={keys}
        >
            {parts.map((part) => (part.kind === "block" ? (
                <div key={`block ${part.block.after}`} className="cv-block">
                    <div className="cv-block-in">
                        {props.block(part.block)}
                        {part.block.after === range?.last && !dragging && offer}
                    </div>
                </div>
            ) : (
                <div
                    key={`lines ${part.first}`}
                    className="cv-lines"
                    // The markup is `sourceLineHtml` in the rows built above.
                    dangerouslySetInnerHTML={{ __html: part.html }}
                />
            )))}
            {offer !== false && offerTop !== null && !blockUnder && (
                <div className="cv-offer-row" style={{ top: offerTop }}>{offer}</div>
            )}
        </div>
    );
}

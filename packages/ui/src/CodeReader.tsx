// The reader of the Library's `Code` root (`SessionCode.tsx`): a file as its source, with
// colours by its extension, line numbers that stay in place while long lines scroll, the
// lines he selects, and a mark on the lines that carry a comment. It never edits. He
// selects lines by a drag over the numbers, by a selection of the text, or with the
// keyboard: Shift and the arrows from a focused line number, Enter to comment, Escape to
// let go. The keys act only while the focus is in the reader. The parent holds the selection.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { code_lines_label } from "@spinner/protocol";

import {
    HIGHLIGHT_CHARS_MAX,
    languageOf,
    pressLine,
    rangeOf,
    splitHighlighted,
    stepLine,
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
    selection: LineSelection | null;
    /** True while the comment box is open: the selection stays as it is. */
    composing: boolean;
    /** Lines to scroll to; `seq` moves with each ask, so the same lines show again. */
    reveal: (LineRange & { seq: number }) | null;
    onSelection: (next: LineSelection | null) => void;
    onComment: () => void;
}

/** How long the lines of a jump stay lit. */
const FLASH_MS = 1600;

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

export function CodeReader(props: CodeReaderProps) {
    const { path, text, count, threads, selection, composing, reveal, onSelection, onComment } =
        props;
    const rows = useRef<HTMLDivElement | null>(null);
    const dragging = useRef(false);
    const [offerTop, setOfferTop] = useState<number | null>(null);
    const html = useMemo(() => {
        const language = text.length > HIGHLIGHT_CHARS_MAX ? null : languageOf(path);
        // The number is drawn from the attribute, so a copy of the text holds no numbers.
        return splitHighlighted(highlightSource(text, language)).slice(0, count)
            .map((line, index) =>
                `<div class="cv-row" data-line="${index + 1}">` +
                `<span class="cv-no" role="button" tabindex="${index === 0 ? 0 : -1}" ` +
                `data-n="${index + 1}" aria-label="Line ${index + 1}"></span>` +
                `<span class="cv-text">${line}</span></div>`)
            .join("");
    }, [path, text, count]);
    const range = selection === null ? null : rangeOf(selection);

    useEffect(() => {
        const root = rows.current;
        if (root === null) {
            return;
        }
        for (const marked of root.querySelectorAll("[data-selected], [data-comment]")) {
            marked.removeAttribute("data-selected");
            marked.removeAttribute("data-comment");
        }
        for (const thread of threads) {
            if (thread.place === null || thread.comment.state === "resolved") {
                continue;
            }
            for (let line = thread.place.first; line <= thread.place.last; line += 1) {
                root.children[line - 1]?.setAttribute("data-comment", thread.comment.id);
            }
        }
        if (range === null) {
            setOfferTop(null);
            return;
        }
        for (let line = range.first; line <= range.last; line += 1) {
            root.children[line - 1]?.setAttribute("data-selected", "");
        }
        const last = root.children[range.last - 1];
        setOfferTop(last instanceof HTMLElement ? last.offsetTop + last.offsetHeight : null);
    }, [html, threads, range?.first, range?.last]);

    const revealed = useRef(0);
    useEffect(() => {
        const root = rows.current;
        const first = reveal === null ? undefined : root?.children[reveal.first - 1];
        if (reveal === null || first === undefined || revealed.current === reveal.seq) {
            return;
        }
        revealed.current = reveal.seq;
        first.scrollIntoView({ block: "center" });
        const lit: Element[] = [];
        for (let line = reveal.first; line <= reveal.last; line += 1) {
            const row = root?.children[line - 1];
            if (row !== undefined) {
                row.classList.add("cv-flash");
                lit.push(row);
            }
        }
        window.setTimeout(() => lit.forEach((row) => row.classList.remove("cv-flash")), FLASH_MS);
    }, [reveal, html]);

    useEffect(() => {
        const up = () => {
            dragging.current = false;
        };
        window.addEventListener("mouseup", up);
        return () => window.removeEventListener("mouseup", up);
    }, []);

    const focusLine = (line: number) => {
        const number = rows.current?.children[line - 1]?.querySelector(".cv-no");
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
        dragging.current = true;
        onSelection(pressLine(selection, line, event.shiftKey));
        focusLine(line);
    };
    const moved = (event: MouseEvent<HTMLDivElement>) => {
        const line = lineOf(event.target);
        if (dragging.current && selection !== null && line !== null && line !== selection.focus) {
            onSelection({ anchor: selection.anchor, focus: line });
        }
    };
    const released = (event: MouseEvent<HTMLDivElement>) => {
        const onNumber = event.target instanceof Element && event.target.closest(".cv-no") !== null;
        if (onNumber || composing || rows.current === null) {
            return;
        }
        const lines = selectedLines(rows.current);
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
                onComment();
            }
        } else if (event.key === "Escape" && selection !== null && !composing) {
            event.preventDefault();
            onSelection(null);
        }
    };
    return (
        <div className="cv-code">
            <div
                className="cv-lines"
                ref={rows}
                onMouseDown={pressed}
                onMouseOver={moved}
                onMouseUp={released}
                onKeyDown={keys}
                // Every character of the source is escaped by highlight.js; the only markup
                // is its own spans and the rows built above.
                dangerouslySetInnerHTML={{ __html: html }}
            />
            {range !== null && offerTop !== null && !composing && (
                <div className="cv-offer-row" style={{ top: offerTop }}>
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
                </div>
            )}
        </div>
    );
}

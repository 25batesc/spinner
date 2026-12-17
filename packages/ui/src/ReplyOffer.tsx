// The control that floats at the end of a selection in an agent's text: `Reply` puts the
// passage into the message box as a quote. The rules are `chat-quote.ts`; this reads the
// selection and draws the control.
import { useEffect, useState, type RefObject } from "react";

import {
    offerPlace, quoteOf, quotesOnKey, type OfferPlace, type Quote,
} from "./chat-quote.ts";
import { isTyping } from "./useWindowKeys.ts";

/**
 * What an agent wrote, as the chat draws it: its answer, reply or remark, the thoughts and
 * tool calls of a turn's open work, and its brief of a turn it handled alone. His own
 * message and a notice of Spinner or of another agent are none of these.
 */
const AGENT_TEXT = ".chat-assistant, .chat-work-items, .chat-handled-brief, .chat-handled-needs";

interface Offer {
    quote: Quote;
    place: OfferPlace;
}

/**
 * The last line of the text `range` selects under `within`, on screen. The range's own boxes
 * will not do: a triple click ends the range in the next block, and a mark that stands there
 * is a box of the range with none of its text selected.
 */
function lastLine(range: Range, within: Element): DOMRect | undefined {
    const texts = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
    const part = document.createRange();
    let last: DOMRect | undefined;
    for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
        if (!range.intersectsNode(node)) {
            continue;
        }
        part.selectNodeContents(node);
        if (node === range.startContainer) {
            part.setStart(node, range.startOffset);
        }
        if (node === range.endContainer) {
            part.setEnd(node, range.endOffset);
        }
        last = [...part.getClientRects()].findLast((rect) => rect.width > 0) ?? last;
    }
    return last;
}

/**
 * The selection as an offer. Null unless it lies in one text of the agent in `column` and
 * is on screen: a chat kept under another page has no line to stand at.
 */
function offerOf(column: HTMLElement): Offer | null {
    const selection = window.getSelection();
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
        return null;
    }
    const range = selection.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const within = common instanceof Element ? common : common.parentElement;
    const text = within?.closest(AGENT_TEXT) ?? null;
    const quote = quoteOf(selection.toString());
    const list = column.parentElement;
    if (within === null || text === null || !column.contains(text) || quote === null
        || list === null) {
        return null;
    }
    const end = lastLine(range, within);
    if (end === undefined) {
        return null;
    }
    const place = offerPlace(end, column.getBoundingClientRect(), list.getBoundingClientRect());
    return { quote, place };
}

/**
 * Native Copy takes the selection. Copy Code takes the whole block without its Run control.
 * Only a chat column that can accept a quote supplies `reply`.
 */
export function textMenu(event: MouseEvent, reply?: (quote: Quote) => void): void {
    const menu = window.spinnerDesktop?.textMenu;
    const target = event.target;
    if (!menu || event.defaultPrevented || !(target instanceof Element)) {
        return;
    }
    if (target.closest("a, img, input, textarea, [contenteditable], .term-pane")) {
        return;
    }
    const column = target.closest<HTMLElement>(".chat-column");
    const offer = reply && column ? offerOf(column) : null;
    const code = target.closest("pre")?.querySelector(":scope > code")?.textContent;
    if (!code && !offer) {
        return;
    }
    event.preventDefault();
    const selected = window.getSelection()?.isCollapsed === false;
    void menu({ selected, code: Boolean(code), reply: Boolean(offer) }).then(async (action) => {
        if (action === "code" && code) {
            await navigator.clipboard.writeText(code);
        } else if (action === "reply" && offer && target.isConnected) {
            reply?.(offer.quote);
        }
    }).catch((error) => console.error("Could not use the text menu:", error));
}

export interface ReplyOfferProps {
    /** The chat's column: the control stands in it, so it moves with the list. */
    column: RefObject<HTMLDivElement | null>;
    onQuote: (quote: Quote) => void;
}

/**
 * `Reply` at the end of the selection, and the key that does the same (`quotesOnKey`). It
 * shows once the button is up, so it does not stand under the pointer of a drag, and it
 * goes when the selection goes. It is absolute in the column: nothing in the list moves.
 */
export function ReplyOffer({ column, onQuote }: ReplyOfferProps) {
    const [offer, setOffer] = useState<Offer | null>(null);
    useEffect(() => {
        const list = column.current?.parentElement ?? null;
        let pressed = false;
        const read = () => {
            const node = column.current;
            setOffer(pressed || node === null ? null : offerOf(node));
        };
        const press = () => {
            pressed = true;
        };
        const release = () => {
            pressed = false;
            read();
        };
        document.addEventListener("selectionchange", read);
        document.addEventListener("mousedown", press, true);
        document.addEventListener("mouseup", release, true);
        // A tool call's output scrolls in its own box, and the selection moves with it.
        list?.addEventListener("scroll", read, true);
        // The box was full and has room again: the selection he still holds is offered.
        read();
        return () => {
            document.removeEventListener("selectionchange", read);
            document.removeEventListener("mousedown", press, true);
            document.removeEventListener("mouseup", release, true);
            list?.removeEventListener("scroll", read, true);
        };
    }, [column]);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const typing = isTyping(event.target);
            const { key, metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift } = event;
            if (!quotesOnKey({ key, meta, ctrl, alt, shift, typing })) {
                return;
            }
            // Read at the key: the chat may have been put under a page since the selection.
            const now = column.current === null ? null : offerOf(column.current);
            if (now !== null) {
                event.preventDefault();
                onQuote(now.quote);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [column, onQuote]);
    if (offer === null) {
        return null;
    }
    return (
        <button
            type="button"
            className="ui-btn chat-reply"
            style={{ left: offer.place.left, top: offer.place.top }}
            data-before={offer.place.before}
            data-above={offer.place.above}
            title="Reply to the selected text (R)"
            // The selection must outlive the press, so the press does not take the focus.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onQuote(offer.quote)}
        >
            Reply
        </button>
    );
}

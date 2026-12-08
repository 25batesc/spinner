// A path of a session repo that a document or a chat message names is a link into the
// Library's `Code` root (the operator's screenshot of 2026-12-07: a document that said
// `src/domain`, and no way to look at it). A session file is known by its path alone
// (`file-links.ts`); a repo path is not, so the daemon is asked which candidates exist:
// one request for the candidates of a rendered text, at most `CODE_RESOLVE_MAX` of them, and
// the answers are kept per session and worktree state. A string that only looks like a path
// is never a link. The link is an address of the app (`route.ts`), so Back returns from it.
import {
    CODE_RESOLVE_MAX,
    library_inside,
    type CodeResolved,
    type LibraryPlace,
} from "@spinner/protocol";

import type { CodeTarget } from "./code-view.ts";
import { formatRoute } from "./route.ts";

/** The lines a path may end with: `:12`, `:12-20`, `#L12`, `#L12-20`, `#L12-L20`. */
const LINES = String.raw`(?::\d{1,6}(?:-\d{1,6})?|#L\d{1,6}(?:-L?\d{1,6})?)?`;
const PART = String.raw`[\w.@+-]+`;
/** A path with at least one `/`, with an optional `repo:` before it and lines after it. */
const PATH = String.raw`(?:[A-Za-z0-9][\w.-]*:)?(?:\.\/|\/)?${PART}(?:\/${PART})+\/?${LINES}`;
/** A file name with an extension and no directory: a candidate in inline code only. */
const NAME = String.raw`(?:[A-Za-z0-9][\w.-]*:)?[\w@+-][\w.@+-]*\.[A-Za-z0-9]{1,8}${LINES}`;
const IN_TEXT = new RegExp(PATH, "g");
const WHOLE = new RegExp(`^(?:${PATH}|${NAME})$`);
/** What sentence punctuation leaves on the end of a path: `…tile.ts.` or `…domain),`. */
const TRAILING = /[.,;:!?)\]]+$/;
/** A match that follows one of these is the middle of something else (a URL, an e-mail). */
const GLUED = /[\w/:@.~-]$/;

/** One piece of a text: plain, or a candidate with the text that named it. */
export interface CodePiece {
    text: string;
    candidate: string | null;
}

/**
 * True for an absolute path the daemon is not asked about: only one under the session
 * directory can be a worktree's file.
 */
function elsewhere(candidate: string, sessionPath: string): boolean {
    return candidate.startsWith("/") && !candidate.startsWith(`${sessionPath}/`);
}

/** The candidate that inline code names with its whole text, or null. */
export function inlineCandidate(code: string, sessionPath: string): string | null {
    const text = code.trim();
    return WHOLE.test(text) && !elsewhere(text, sessionPath) ? text : null;
}

/**
 * `text` cut into the runs that may name a path and the text between them, in order.
 * Punctuation that ends a sentence stays outside the candidate.
 */
export function codePieces(text: string, sessionPath: string): CodePiece[] {
    const pieces: CodePiece[] = [];
    let at = 0;
    for (const match of text.matchAll(IN_TEXT)) {
        const found = match[0].replace(TRAILING, "");
        const start = match.index;
        if (GLUED.test(text.slice(0, start)) || elsewhere(found, sessionPath) || start < at) {
            continue;
        }
        if (start > at) {
            pieces.push({ text: text.slice(at, start), candidate: null });
        }
        pieces.push({ text: found, candidate: found });
        at = start + found.length;
    }
    if (at < text.length) {
        pieces.push({ text: text.slice(at), candidate: null });
    }
    return pieces;
}

/** The place a resolved candidate names. */
export function targetOf(found: CodeResolved): CodeTarget {
    const { repo, path, kind, first, last } = found;
    return { repo, path, kind, first, last };
}

/** The app's address of a place in a session's code. */
export function codeHref(dir: string, target: CodeTarget): string {
    return formatRoute({ show: "session", dir, open: { kind: "code", target } });
}

/** What the pointer reads on a link: the repo, the path and where it opens. */
export function codeLinkTitle(target: CodeTarget): string {
    const lines = target.first === null
        ? ""
        : `:${target.first}${target.last === target.first ? "" : `-${target.last}`}`;
    const path = target.path === "" ? "the repo" : `${target.path}${lines}`;
    return `${target.repo} · ${path} · open in the Library`;
}

/** What is known of a session's candidates: the place each names, or null for none. */
export type CodeAnswers = ReadonlyMap<string, CodeResolved | null>;

/** Text inside these is never linked: a link, a code block, a control. */
const SKIPPED = "a, pre, button, textarea";

/** The text nodes of `root` that may hold a path, and its inline code elements. */
function linkable(root: DocumentFragment): { texts: Text[]; codes: Element[] } {
    const texts: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (parent !== null && parent.closest(`${SKIPPED}, code`) === null) {
            texts.push(node as Text);
        }
    }
    const codes = [...root.querySelectorAll("code")]
        .filter((code) => code.closest(SKIPPED) === null);
    return { texts, codes };
}

/** The candidates of a rendered text, at most `CODE_RESOLVE_MAX`, each once. Needs a DOM. */
export function codeCandidatesIn(html: string, sessionPath: string): string[] {
    const holder = document.createElement("template");
    holder.innerHTML = html;
    const { texts, codes } = linkable(holder.content);
    const candidates = new Set<string>();
    for (const code of codes) {
        const candidate = inlineCandidate(code.textContent ?? "", sessionPath);
        if (candidate !== null) {
            candidates.add(candidate);
        }
    }
    for (const text of texts) {
        for (const piece of codePieces(text.data, sessionPath)) {
            if (piece.candidate !== null) {
                candidates.add(piece.candidate);
            }
        }
    }
    return [...candidates].slice(0, CODE_RESOLVE_MAX);
}

function linkTo(
    dir: string,
    found: CodeResolved,
    library?: LibraryPlace | undefined,
): HTMLAnchorElement {
    const link = document.createElement("a");
    if (
        library !== undefined
        && library.repo !== null
        && found.kind === "file"
        && found.first === null
        && found.repo === library.repo
    ) {
        const inside = library_inside(library, found.path);
        if (inside !== null && inside !== "") {
            link.setAttribute("href", formatRoute({
                show: "session", dir, open: { kind: "library", path: inside },
            }));
            link.setAttribute("class", "code-link");
            link.setAttribute("title", `Project library · ${inside} · open in the Library`);
            return link;
        }
    }
    const target = targetOf(found);
    link.setAttribute("href", codeHref(dir, target));
    link.setAttribute("class", "code-link");
    link.setAttribute("title", codeLinkTitle(target));
    return link;
}

/**
 * `html` with every candidate the daemon found made a link to its place in the `Code` root,
 * or to the `Project` root when the file sits inside the project's library folder and names
 * no line numbers. Inline code keeps its look and gains the link. Needs a DOM; the HTML was
 * sanitized before.
 */
export function linkCode(
    html: string,
    dir: string,
    sessionPath: string,
    answers: CodeAnswers,
    library?: LibraryPlace | undefined,
): string {
    const holder = document.createElement("template");
    holder.innerHTML = html;
    const { texts, codes } = linkable(holder.content);
    let linked = false;
    for (const code of codes) {
        const candidate = inlineCandidate(code.textContent ?? "", sessionPath);
        const found = candidate === null ? null : (answers.get(candidate) ?? null);
        if (found !== null) {
            const link = linkTo(dir, found, library);
            code.replaceWith(link);
            link.append(code);
            linked = true;
        }
    }
    for (const text of texts) {
        const pieces = codePieces(text.data, sessionPath);
        if (!pieces.some((piece) => piece.candidate !== null && answers.get(piece.candidate))) {
            continue;
        }
        const nodes = pieces.map((piece) => {
            const found = piece.candidate === null ? null : (answers.get(piece.candidate) ?? null);
            if (found === null) {
                return document.createTextNode(piece.text);
            }
            const link = linkTo(dir, found, library);
            link.textContent = piece.text;
            return link;
        });
        text.replaceWith(...nodes);
        linked = true;
    }
    return linked ? holder.innerHTML : html;
}

// Markdown to safe HTML for the Context tab's files and the mission's source view. The stack
// is mdview's (markdown-it with anchors, footnotes and task lists, highlight.js for fences),
// and DOMPurify strips what a file could smuggle in, since AGENTS.md and MISSION.md are
// written by agents and by hand. Task-list boxes render disabled: the file is edited as text.
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import MarkdownIt, { type Env, type RendererRule, type Token } from "markdown-it";
import anchor from "markdown-it-anchor";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";

import { isProseCell, PROSE_CELL_CLASS } from "./chat-table.ts";
import {
    fileCardParts,
    filePieces,
    privateLibraryFileOf,
    sessionFileOf,
} from "./file-links.ts";
import { commandOf, RUN_TITLE } from "./run-command.ts";
import { rawUrl } from "./session-files.ts";

// A short list keeps the bundle small; an unknown language renders as plain escaped text.
const LANGUAGES: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
    bash, sh: bash, shell: bash, css, diff, json, markdown, md: markdown, python, py: python,
    sql, typescript, ts: typescript, javascript: typescript, js: typescript, tsx: typescript,
    jsx: typescript, xml, html: xml, yaml, yml: yaml,
};
for (const [name, language] of Object.entries(LANGUAGES)) {
    hljs.registerLanguage(name, language);
}

const escape = (text: string): string =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

function highlight(code: string, lang: string): string {
    const language = lang !== "" && hljs.getLanguage(lang) !== undefined ? lang : null;
    const body = language === null
        ? escape(code)
        : hljs.highlight(code, { language, ignoreIllegals: true }).value;
    const label = lang === "" ? "" : ` data-lang="${escape(lang)}"`;
    return `<pre class="code"${label}><code class="hljs">${body}</code></pre>`;
}

/**
 * A source as highlight.js HTML, for the Library's code reader: every character of the text
 * is escaped, and the only markup is the `hljs-` spans. `language` is one of the names
 * registered above; null, or a name that is not, gives the escaped text alone.
 */
export function highlightSource(code: string, language: string | null): string {
    return language !== null && hljs.getLanguage(language) !== undefined
        ? hljs.highlight(code, { language, ignoreIllegals: true }).value
        : escape(code);
}

const md = new MarkdownIt({ html: true, linkify: true, highlight });
md.use(anchor, { level: [1, 2, 3, 4, 5, 6], tabIndex: false });
md.use(footnote);
md.use(taskLists, { enabled: false, label: true });
/** A table is the shared `.ui-table` in a wrap that scrolls when the table is too wide. */
function sharedTables(target: InstanceType<typeof MarkdownIt>): void {
    target.renderer.rules.table_open = () => '<div class="table-wrap"><table class="ui-table">\n';
    target.renderer.rules.table_close = () => "</table></div>\n";
}
sharedTables(md);
/** The attribute of a link to a session file; the chat opens it in the Files view. */
export const SESSION_FILE_ATTR = "data-session-file";
/** The attribute of a link to a private project library file; the chat opens it in Project. */
export const LIBRARY_FILE_ATTR = "data-library-file";

// Links leave the app in a new tab; the page keeps its sockets. A link to a session or
// library file stays in the app.
const linkOpen: RendererRule = (tokens, idx, options, _env, self) => {
    const token = tokens[idx];
    if (
        token !== undefined
        && token.attrGet(SESSION_FILE_ATTR) === null
        && token.attrGet(LIBRARY_FILE_ATTR) === null
    ) {
        token.attrSet("target", "_blank");
        token.attrSet("rel", "noopener noreferrer");
    }
    return self.renderToken(tokens, idx, options);
};
md.renderer.rules["link_open"] = linkOpen;

/** `ADD_ATTR` keeps the new-tab links; DOMPurify drops `target` by default. */
const PURIFY = { ADD_ATTR: ["target"] };

/** The markdown-it stage alone, for the node tests; `renderMarkdown` is what the UI calls. */
export function renderMarkdownUnsafe(text: string): string {
    return md.render(text);
}

/**
 * The chat's renderer: as `md`, with a line break for each newline of a paragraph. An agent
 * writes a short list or a count as lines; a document's renderer would join them.
 */
const chat = new MarkdownIt({ html: true, linkify: true, breaks: true, highlight });
chat.use(footnote);
chat.use(taskLists, { enabled: false, label: true });
// Chat tables sit in a `.table-slot` so CSS can centre a wide table on the column without
// `transform`, while keeping the unused side room transparent to clicks (`chat.css`).
chat.renderer.rules.table_open = () =>
    '<div class="table-slot"><div class="table-wrap"><table class="ui-table">\n';
chat.renderer.rules.table_close = () => "</table></div></div>\n";
chat.renderer.rules["link_open"] = linkOpen;

/** `Run` beside the commands of a text: `off` says why none can run now, null when one can. */
export interface RunOffer {
    off: string | null;
}

/** What the chat's renderer knows of the session whose agent wrote the text. */
interface ChatEnv extends Env {
    /** The absolute path of the session directory; absent when the text has no session. */
    sessionPath?: string;
    /** The absolute path of a private project library, when the session's project has one. */
    libraryPath?: string;
    /** Absent where no terminal can open: a command is then a code block like any other. */
    run?: RunOffer;
}

/** The class of the wrap of a command and its `Run`, and of the control in it. */
export const RUN_BLOCK_CLASS = "code-run-block";
export const RUN_CONTROL_CLASS = "code-run";

/** The `play` outline of the app's icon set (`PaneHead.tsx`), 16 by 16, stroked as there. */
const RUN_ICON_PATH = "M6 3.5v9l7-4.5z";

/**
 * The control of a command block. It names no command: the chat reads the block it stands
 * beside when it is clicked (`commandOf`), so what runs is what the block shows.
 */
function runControl(offer: RunOffer): string {
    const state = offer.off === null
        ? ` title="${RUN_TITLE}"`
        : ` title="${escape(offer.off)}" disabled`;
    return `<button type="button" class="${RUN_CONTROL_CLASS}"${state}>` +
        '<svg class="code-run-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
        'stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" ' +
        `aria-hidden="true"><path d="${RUN_ICON_PATH}"></path></svg>Run</button>`;
}

/**
 * True when the fence has its closing line. A reply that still streams ends in a fence
 * that is open, and its last line is not whole yet: such a block is no command to run. The
 * token's lines are the opening line, the content's, and the closing line when there is one.
 */
function fenceClosed(token: Token): boolean {
    const content = token.content === "" ? [] : token.content.replace(/\n$/, "").split("\n");
    return token.map !== null && token.map[1] - token.map[0] === content.length + 2;
}

// A fenced block that is a command (`commandOf`) stands in a wrap with its `Run`. The
// control is markup of the renderer, as a file card is, and the sanitizer passes it with
// its own rules: a button with a class and a title, and no handler.
const fence = chat.renderer.rules.fence;
chat.renderer.rules.fence = (tokens, idx, options, env: ChatEnv | undefined, self) => {
    const block = fence?.(tokens, idx, options, env, self) ?? "";
    const token = tokens[idx];
    const run = env?.run;
    if (token === undefined || run === undefined || !fenceClosed(token)) {
        return block;
    }
    const lang = token.info.trim().split(/\s+/)[0] ?? "";
    if (commandOf(lang, token.content) === null) {
        return block;
    }
    return `<div class="${RUN_BLOCK_CLASS}">${block.trimEnd()}${runControl(run)}</div>\n`;
};

/** `a%20b.md` as `a b.md`; a target that is not valid percent-encoding stays as written. */
function decodedHref(href: string): string {
    try {
        return decodeURI(href);
    } catch {
        return href;
    }
}

/**
 * An image whose source is a session file, pointed at the daemon's bytes of that file. The
 * operator, 2026-12-17, on 4 pictures a lead put in its answer as
 * `![Outer Meadows](artifacts/outer-meadows/shots/trail.png)`: "the photos are not
 * rendering". The page read the path against its own address, which serves no session
 * file. The session's directory name is the last part of its path.
 */
function sessionImage(image: Token, sessionPath: string): Token {
    const file = sessionFileOf(decodedHref(String(image.attrGet("src") ?? "")), sessionPath);
    const dir = sessionPath.replace(/\/+$/, "").split("/").pop() ?? "";
    if (file !== null && dir !== "") {
        image.attrSet("src", rawUrl(dir, file));
    }
    return image;
}

/** The document outline of the app's icon set (`PaneHead.tsx`, `file`), 16 by 16. */
const FILE_ICON_PATH = "M4 2.5h5l3 3v8h-8zM9 2.5v3h3";

/**
 * A session file that a message names by its path, as a card: an icon, the file's name and
 * its folder (the operator's ask of 2026-12-01: "display as a file card that I can click to
 * open and view instead of a path"). The path itself is the card's tooltip. A click opens
 * the file in the Library, as the link did.
 */
function fileCard(
    state: { Token: typeof Token },
    file: string,
    attr: string = SESSION_FILE_ATTR,
    folderPrefix: string = "",
): Token[] {
    const open = new state.Token("link_open", "a", 1);
    open.attrSet("href", "#");
    open.attrSet("class", "file-card");
    open.attrSet(attr, file);
    const where = folderPrefix === "" ? file : `${folderPrefix}/${file}`;
    open.attrSet("title", `${where} · open in the Library`);
    const { name, folder } = fileCardParts(file);
    const shownFolder = folderPrefix === ""
        ? folder
        : folder === "" ? folderPrefix : `${folderPrefix}/${folder}`;
    const escape = chat.utils.escapeHtml;
    const body = new state.Token("html_inline", "", 0);
    body.content =
        '<svg class="file-card-icon" viewBox="0 0 16 16" aria-hidden="true">' +
        `<path d="${FILE_ICON_PATH}"></path></svg>` +
        `<span class="file-card-name">${escape(name)}</span>` +
        (shownFolder === "" ? "" : `<span class="file-card-folder">${escape(shownFolder)}</span>`);
    return [open, body, new state.Token("link_close", "a", -1)];
}

/**
 * The children of one inline token with every session file made openable (`file-links.ts`):
 * a path in plain text or in backticks becomes a file card, and a markdown link whose target
 * is a session file keeps the words its author gave it. Text inside a link that goes
 * elsewhere stays as it is.
 */
function linkSessionFiles(
    state: { Token: typeof Token },
    children: Token[],
    sessionPath: string,
    libraryPath?: string,
): Token[] {
    const out: Token[] = [];
    let inLink = 0;
    for (const child of children) {
        if (child.type === "image") {
            out.push(sessionImage(child, sessionPath));
        } else if (child.type === "link_open") {
            inLink += 1;
            const href = decodedHref(String(child.attrGet("href") ?? ""));
            const file = sessionFileOf(href, sessionPath);
            const lib = file === null && libraryPath !== undefined
                ? privateLibraryFileOf(href, libraryPath)
                : null;
            if (file !== null) {
                child.attrSet("href", "#");
                child.attrJoin("class", "file-link");
                child.attrSet(SESSION_FILE_ATTR, file);
                child.attrSet("title", "Open in Files");
            } else if (lib !== null) {
                child.attrSet("href", "#");
                child.attrJoin("class", "file-link");
                child.attrSet(LIBRARY_FILE_ATTR, lib);
                child.attrSet("title", "Open in Project library");
            }
            out.push(child);
        } else if (child.type === "link_close") {
            inLink -= 1;
            out.push(child);
        } else if (inLink > 0) {
            out.push(child);
        } else if (child.type === "code_inline") {
            const file = sessionFileOf(child.content, sessionPath);
            const lib = file === null && libraryPath !== undefined
                ? privateLibraryFileOf(child.content, libraryPath)
                : null;
            if (file !== null) {
                out.push(...fileCard(state, file));
            } else if (lib !== null) {
                out.push(...fileCard(state, lib, LIBRARY_FILE_ATTR, "Project"));
            } else {
                out.push(child);
            }
        } else if (child.type === "text") {
            for (const piece of filePieces(child.content, sessionPath, libraryPath)) {
                const text = new state.Token("text", "", 0);
                text.content = piece.text;
                if (piece.file !== null) {
                    out.push(...fileCard(state, piece.file));
                } else if (piece.library != null) {
                    out.push(...fileCard(state, piece.library, LIBRARY_FILE_ATTR, "Project"));
                } else {
                    out.push(text);
                }
            }
        } else {
            out.push(child);
        }
    }
    return out;
}

// After `linkify`, so a web address that holds a path (`https://x/artifacts/a.md`) is one
// link already and its text is left alone.
chat.core.ruler.push("session_files", (state) => {
    const env = state.env as ChatEnv;
    const sessionPath = env.sessionPath;
    if (sessionPath === undefined || sessionPath === "") {
        return;
    }
    for (const token of state.tokens) {
        if (token.type === "inline" && token.children !== null) {
            token.children = linkSessionFiles(state, token.children, sessionPath, env.libraryPath);
        }
    }
});

/**
 * Visible text of a table cell's inline children outside file cards, so a prose column next
 * to a file card earns the minimum prose width while the file card's own cell stays compact.
 */
function cellProseText(children: readonly Token[]): string {
    const parts: string[] = [];
    let inCard = 0;
    for (const child of children) {
        if (child.type === "link_open") {
            const classes = String(child.attrGet("class") ?? "");
            if (inCard > 0 || classes.split(/\s+/).includes("file-card")) {
                inCard += 1;
            }
        } else if (child.type === "link_close") {
            if (inCard > 0) {
                inCard -= 1;
            }
        } else if (inCard > 0) {
            continue;
        } else if (child.type === "text" || child.type === "code_inline") {
            parts.push(child.content);
        } else if (child.type === "softbreak" || child.type === "hardbreak") {
            parts.push(" ");
        }
    }
    return parts.join("");
}

// After `session_files`, so file cards are already links and do not count as running prose.
chat.core.ruler.push("chat_table_cells", (state) => {
    const tokens = state.tokens;
    for (let idx = 0; idx + 1 < tokens.length; idx += 1) {
        const open = tokens[idx];
        const content = tokens[idx + 1];
        if (open?.type !== "td_open" || content?.type !== "inline" || content.children === null) {
            continue;
        }
        if (isProseCell(cellProseText(content.children))) {
            open.attrJoin("class", PROSE_CELL_CLASS);
        }
    }
});

/**
 * The markdown-it stage of the chat's renderer alone, for the node tests. With `sessionPath`
 * a session file the text names is a link the chat opens in the Files view. With `run` a
 * command block has its `Run`.
 */
export function renderChatMarkdownUnsafe(
    text: string,
    sessionPath?: string,
    run?: RunOffer,
    libraryPath?: string,
): string {
    const env: ChatEnv = {};
    if (sessionPath !== undefined) {
        env.sessionPath = sessionPath;
    }
    if (libraryPath !== undefined) {
        env.libraryPath = libraryPath;
    }
    if (run !== undefined) {
        env.run = run;
    }
    return chat.render(text, env);
}

/** An agent's answer as HTML that is safe to set as a node's content. Needs a DOM. */
export function renderChatMarkdown(
    text: string,
    sessionPath?: string,
    run?: RunOffer,
    libraryPath?: string,
): string {
    return DOMPurify.sanitize(
        renderChatMarkdownUnsafe(text, sessionPath, run, libraryPath),
        PURIFY,
    );
}

/** Renders markdown to HTML that is safe to set as a node's content. Needs a DOM. */
export function renderMarkdown(text: string): string {
    return DOMPurify.sanitize(renderMarkdownUnsafe(text), PURIFY);
}

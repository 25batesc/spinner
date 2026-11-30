// The pure half of the Files view (`SessionFiles.tsx`): the tree of the session directory
// from the daemon's flat listing, the filter, the recent documents, how a file is shown, the
// links and images of a document, and where a comment's quoted text sits among the blocks of
// the page. Nothing here touches the DOM or the network.
import type { Comment, SessionFileEntry } from "@spinner/protocol";

/** One row of the tree. A directory carries its entries, directories first. */
export interface FileNode {
    name: string;
    /** Relative to the session directory. */
    path: string;
    kind: "file" | "dir";
    bytes: number;
    mtime: string;
    children: FileNode[];
    /** The files under a directory, at any depth; 1 for a file. */
    files: number;
}

/** How the reader shows a file. `binary` is a card, not a text fetch. */
export type FileViewer =
    | "markdown"
    | "image"
    | "text"
    | "page"
    | "audio"
    | "video"
    | "pdf"
    | "model"
    | "binary";

/** The documents the `Recent` list offers. */
export const RECENT_FILES_MAX = 8;
/** A document folder shows this many rows, then `show all`. */
export const FOLDER_ROWS = 6;
/** A file past this size is not reloaded by itself when it changes; a chip offers it. */
export const LIVE_RELOAD_BYTES_MAX = 200 * 1024;
/** The tree is read again this often while the Files view shows. */
export const FILES_POLL_MS = 3000;
/** An adult reads about this many words of prose a minute. */
const WORDS_PER_MINUTE = 230;

/**
 * Spinner's own files. The library folds them under `Session` so the agents' documents are
 * not listed beside the plumbing that carries them.
 */
export const PLUMBING_ROOTS = [
    "MISSION.md", "AGENTS.md", "session.yaml",
    "agents", "inbox", "threads", "skills", "stack",
] as const;

/** How a path is listed: an icon and which section of the library it belongs to. */
export type FileKind =
    | "markdown"
    | "html"
    | "pdf"
    | "image"
    | "audio"
    | "video"
    | "model"
    | "code"
    | "data"
    | "log"
    | "text";

/** Extension to kind. A name with no listed extension is `text` (a working file). */
const KIND_BY_EXTENSION: Record<string, FileKind> = {
    md: "markdown", markdown: "markdown",
    html: "html", htm: "html",
    pdf: "pdf",
    png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
    svg: "image", avif: "image",
    mp3: "audio", wav: "audio", ogg: "audio", m4a: "audio", flac: "audio",
    mp4: "video", webm: "video", mov: "video", mkv: "video",
    glb: "model", gltf: "model", obj: "model", stl: "model", usdz: "model",
    py: "code", ts: "code", tsx: "code", js: "code", jsx: "code", sh: "code",
    go: "code", rs: "code", css: "code",
    json: "data", jsonl: "data", csv: "data", yaml: "data", yml: "data",
    xml: "data", toml: "data", sql: "data",
    log: "log", out: "log",
    txt: "text",
};

const DOCUMENT_KINDS = new Set<FileKind>([
    "markdown", "html", "pdf", "image", "audio", "video", "model",
]);

/** `a2.md` before `a10.md`, and case does not matter. */
const NAMES = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function parentOf(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash < 0 ? "" : path.slice(0, slash);
}

function nameOf(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * The entries as a tree: the session directory's own entries, each directory with its
 * entries, directories first, then by name. An entry whose directory is not in the list (a
 * truncated walk) is dropped.
 */
export function fileTree(entries: readonly SessionFileEntry[]): FileNode[] {
    const root: FileNode[] = [];
    const nodes = new Map<string, FileNode>();
    // A directory sorts before its entries, so the parent is always there first.
    const ordered = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const entry of ordered) {
        const node: FileNode = {
            name: nameOf(entry.path), path: entry.path, kind: entry.kind, bytes: entry.bytes,
            mtime: entry.mtime, children: [], files: entry.kind === "file" ? 1 : 0,
        };
        const parent = parentOf(entry.path);
        const siblings = parent === "" ? root : nodes.get(parent)?.children;
        if (siblings === undefined) {
            continue;
        }
        siblings.push(node);
        nodes.set(entry.path, node);
        if (entry.kind === "file") {
            for (let up = parent; up !== ""; up = parentOf(up)) {
                const above = nodes.get(up);
                if (above !== undefined) {
                    above.files += 1;
                }
            }
        }
    }
    const sort = (list: FileNode[]): void => {
        list.sort((a, b) =>
            a.kind === b.kind ? NAMES.compare(a.name, b.name) : a.kind === "dir" ? -1 : 1);
        for (const node of list) {
            sort(node.children);
        }
    };
    sort(root);
    return root;
}

/**
 * The entries a filter keeps: the files whose path has `query` in it, case ignored, and the
 * directories above them. An empty query keeps everything.
 */
export function filterEntries(
    entries: readonly SessionFileEntry[],
    query: string,
): SessionFileEntry[] {
    const needle = query.trim().toLowerCase();
    if (needle === "") {
        return [...entries];
    }
    const kept = new Set<string>();
    for (const entry of entries) {
        if (entry.kind === "file" && entry.path.toLowerCase().includes(needle)) {
            kept.add(entry.path);
            for (let up = parentOf(entry.path); up !== ""; up = parentOf(up)) {
                kept.add(up);
            }
        }
    }
    return entries.filter((entry) => kept.has(entry.path));
}

/** True for a Markdown file. */
function isDocument(path: string): boolean {
    return /\.(md|markdown)$/i.test(path);
}

/** The kind a list row shows. Not how the reader renders the file (`viewerOf`). */
export function fileKind(path: string): FileKind {
    const name = nameOf(path);
    const dot = name.lastIndexOf(".");
    const extension = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
    return KIND_BY_EXTENSION[extension] ?? "text";
}

/** A file a person reads: Markdown, HTML, PDF, an image, audio, video or a 3D model. */
export function isDocumentKind(kind: FileKind): boolean {
    return DOCUMENT_KINDS.has(kind);
}

/** True when `path` is Spinner's own file or sits under one of `PLUMBING_ROOTS`. */
export function isPlumbing(path: string): boolean {
    const root = path.split("/")[0] ?? path;
    return (PLUMBING_ROOTS as readonly string[]).includes(root);
}

/** The name without its last extension. */
function stemOf(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * A title for a row: the file name without its last extension, `_` and `-` read as spaces.
 * An `index` file is the page of its folder, so it takes the folder's name: two artifacts
 * must not both read `index`. The first heading of the file is a later step; the daemon
 * does not send it.
 */
export function fileTitle(path: string): string {
    const parent = nameOf(parentOf(path));
    const stem = stemOf(nameOf(path));
    const named = stem.toLowerCase() === "index" && parent !== "" ? parent : stem;
    return named.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * The extension a row shows beside the title, or "" for a Markdown document, which is what
 * a row is unless it says otherwise. It tells `export button` the note from `export button`
 * the picture.
 */
export function fileTag(path: string): string {
    const name = nameOf(path);
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    return isDocument(path) ? "" : extension;
}

/** The folder path of a file, or "" at the session root. */
export function folderOf(path: string): string {
    return parentOf(path);
}

/** Each folder above a file, from the session root down, so a breadcrumb can filter home. */
export function breadcrumbs(path: string): { label: string; folder: string }[] {
    const parts = path.split("/");
    return parts.slice(0, -1).map((label, index) => ({
        label,
        folder: parts.slice(0, index + 1).join("/"),
    }));
}

function byNewest(a: SessionFileEntry, b: SessionFileEntry): number {
    return a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : NAMES.compare(a.path, b.path);
}

function readableFiles(entries: readonly SessionFileEntry[]): SessionFileEntry[] {
    return entries.filter((entry) =>
        entry.kind === "file"
        && isDocumentKind(fileKind(entry.path))
        && !isPlumbing(entry.path));
}

/**
 * The documents changed last, newest first, outside Spinner's own files. An image or an HTML
 * page counts: it is something a person opens, not only Markdown.
 */
export function recentFiles(
    entries: readonly SessionFileEntry[],
    max: number = RECENT_FILES_MAX,
): SessionFileEntry[] {
    return readableFiles(entries).sort(byNewest).slice(0, max);
}

/** One folder of documents, newest file first. `folder` is "" at the session root. */
export interface FolderGroup {
    folder: string;
    files: SessionFileEntry[];
}

/**
 * The documents outside the plumbing, grouped by folder. Folders with the newest document
 * come first, so the work of this week is not under last month's folder.
 */
export function documentGroups(entries: readonly SessionFileEntry[]): FolderGroup[] {
    const byFolder = new Map<string, SessionFileEntry[]>();
    for (const file of readableFiles(entries)) {
        const folder = parentOf(file.path);
        const list = byFolder.get(folder) ?? [];
        list.push(file);
        byFolder.set(folder, list);
    }
    return [...byFolder.entries()]
        .map(([folder, files]) => ({ folder, files: [...files].sort(byNewest) }))
        .sort((a, b) => {
            const left = a.files[0]?.mtime ?? "";
            const right = b.files[0]?.mtime ?? "";
            return left < right ? 1 : left > right ? -1 : NAMES.compare(a.folder, b.folder);
        });
}

/**
 * The first `max` rows of a folder, or every row when the operator asked for them all.
 * A short folder is never cut.
 */
export function foldedRows<T>(rows: readonly T[], open: boolean, max: number = FOLDER_ROWS): T[] {
    return open || rows.length <= max ? [...rows] : rows.slice(0, max);
}

/**
 * Working files and the directories above them: everything a person does not read and
 * Spinner does not own. The tree starts closed; the count on a folder is these files.
 */
export function workingEntries(entries: readonly SessionFileEntry[]): SessionFileEntry[] {
    const files = entries.filter((entry) =>
        entry.kind === "file"
        && !isPlumbing(entry.path)
        && !isDocumentKind(fileKind(entry.path)));
    const kept = new Set<string>();
    for (const file of files) {
        kept.add(file.path);
        for (let up = parentOf(file.path); up !== ""; up = parentOf(up)) {
            kept.add(up);
        }
    }
    return entries.filter((entry) => kept.has(entry.path));
}

/** Spinner's own files and the directories that hold them. */
export function plumbingEntries(entries: readonly SessionFileEntry[]): SessionFileEntry[] {
    return entries.filter((entry) => isPlumbing(entry.path));
}

/** True when `path` shows. Folders start closed; a toggle wins. */
export function dirOpen(path: string, toggled: Readonly<Record<string, boolean>>): boolean {
    return toggled[path] ?? false;
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"]);
const PAGE_EXT = new Set([".html", ".htm"]);
const AUDIO_EXT = new Set([".mp3", ".wav", ".ogg", ".m4a", ".flac"]);
const VIDEO_EXT = new Set([".mp4", ".webm", ".mov"]);
const MODEL_EXT = new Set([".glb", ".gltf", ".obj", ".fbx"]);
/** Opened as a card. A page may still load these through the site route. */
const BINARY_EXT = new Set([
    ".zip", ".gz", ".tgz", ".tar", ".bz2", ".7z", ".rar", ".psd", ".blend",
    ".ttf", ".otf", ".woff", ".woff2", ".wasm", ".exe", ".dmg", ".iso",
    ".sqlite", ".db", ".bin", ".jar", ".class",
]);

function extensionOf(path: string): string {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

export function viewerOf(path: string): FileViewer {
    if (isDocument(path)) {
        return "markdown";
    }
    const ext = extensionOf(path);
    if (IMAGE_EXT.has(ext)) {
        return "image";
    }
    if (PAGE_EXT.has(ext)) {
        return "page";
    }
    if (AUDIO_EXT.has(ext)) {
        return "audio";
    }
    if (VIDEO_EXT.has(ext)) {
        return "video";
    }
    if (ext === ".pdf") {
        return "pdf";
    }
    if (MODEL_EXT.has(ext)) {
        return "model";
    }
    if (BINARY_EXT.has(ext)) {
        return "binary";
    }
    return "text";
}

/** The daemon's URL of a file's bytes: an image shows inline, anything else downloads. */
export function rawUrl(dir: string, path: string): string {
    return `/sessions/${dir}/files/raw?path=${encodeURIComponent(path)}`;
}

/**
 * Where a relative link or image of the document `from` points, as a path relative to the
 * session directory. Null for a link with a scheme, one that starts with `/` or `#`, and one
 * that climbs above the session directory.
 */
export function resolveLink(from: string, href: string): string | null {
    if (href === "" || /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) {
        return null;
    }
    let target = href.split("#")[0]?.split("?")[0] ?? "";
    try {
        target = decodeURIComponent(target);
    } catch {
        return null;
    }
    const parts = parentOf(from) === "" ? [] : parentOf(from).split("/");
    for (const part of target.split("/")) {
        if (part === "" || part === ".") {
            continue;
        }
        if (part === "..") {
            if (parts.length === 0) {
                return null;
            }
            parts.pop();
        } else {
            parts.push(part);
        }
    }
    return parts.length === 0 ? null : parts.join("/");
}

/** `1,204 words · 6 min read`. */
export function docStats(text: string): string {
    const words = text.split(/\s+/).filter((word) => word !== "").length;
    const minutes = Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
    const count = `${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"}`;
    return `${count} · ${minutes} min read`;
}

/** `812 B`, `14 KB`, `2.3 MB`. */
export function sizeLabel(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${Math.round(bytes / 1024)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How long ago a file changed, in the tree's narrow column: `now`, `5m`, `3h`, `2d`, `Nov 3`. */
export function ageLabel(mtime: string, now: Date): string {
    const then = new Date(mtime);
    const seconds = Math.floor((now.getTime() - then.getTime()) / 1000);
    if (Number.isNaN(seconds)) {
        return "";
    }
    if (seconds < 60) {
        return "now";
    }
    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m`;
    }
    if (seconds < 86_400) {
        return `${Math.floor(seconds / 3600)}h`;
    }
    if (seconds < 7 * 86_400) {
        return `${Math.floor(seconds / 86_400)}d`;
    }
    return then.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** The comments on one file: the open ones by their line, then the resolved ones. */
export function commentsOn(comments: readonly Comment[], path: string): Comment[] {
    const line = (comment: Comment): number =>
        comment.anchor.kind === "doc" && comment.anchor.line !== null
            ? comment.anchor.line
            : Number.MAX_SAFE_INTEGER;
    return comments
        .filter((comment) => comment.anchor.kind === "doc" && comment.anchor.path === path)
        .sort((a, b) => {
            const resolved = Number(a.state === "resolved") - Number(b.state === "resolved");
            return resolved !== 0
                ? resolved
                : line(a) - line(b) || a.created.localeCompare(b.created);
        });
}

/** The count of unresolved comments on each file, by path. */
export function openCommentCounts(comments: readonly Comment[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const comment of comments) {
        if (comment.anchor.kind === "doc" && comment.state !== "resolved") {
            counts[comment.anchor.path] = (counts[comment.anchor.path] ?? 0) + 1;
        }
    }
    return counts;
}

function squeeze(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

/**
 * The index of the block (a paragraph, a list item, a heading, a cell, a code block) that
 * holds a comment's quoted text, or -1. `blocks` are the blocks' texts in page order. The
 * search uses the first line of the quote, then shorter starts of it: a selection that
 * spans two blocks matches the first.
 */
export function blockOfQuote(quote: string, blocks: readonly string[]): number {
    const first = quote.split("\n").map(squeeze).find((line) => line !== "");
    if (first === undefined) {
        return -1;
    }
    const texts = blocks.map(squeeze);
    for (const length of [120, 60, 30, 12]) {
        const needle = first.slice(0, length);
        const at = texts.findIndex((text) => text.includes(needle));
        if (at >= 0) {
            return at;
        }
    }
    return -1;
}

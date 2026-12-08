// The pure half of the file browser: the places, the rows of a place, and the sort.
// A folder sorts before a file whatever the column says. Nothing here touches the DOM.
import {
    session_file_fixed,
    session_file_sealed,
    type CodeRepo,
    type LibraryPlace,
    type SessionFileEntry,
} from "@spinner/protocol";

import { libraryPlaceLabel } from "./project-library.ts";

import {
    fileKind,
    folderOf,
    isDocumentKind,
    isPlumbing,
    sizeLabel,
    viewerOf,
    type FileKind,
    type FileViewer,
} from "./session-files.ts";

/** Recent shows this many documents, newest first, unless a sort says otherwise. */
export const RECENT_PLACE_MAX = 40;
/** A drop from the desktop puts at most this many files in. */
export const DROP_FILES_MAX = 40;
/** A spare name tries `name 2.ext` up to this number. */
const SPARE_NAMES_MAX = 50;

export type SortKey = "name" | "kind" | "size" | "modified";
export type SortDir = "asc" | "desc";

export interface Sort {
    key: SortKey;
    dir: SortDir;
}

/**
 * Where the browser is looking. `path` is the folder for `folder`, the repo's key for `code`
 * (the session's code, which has its own view: `SessionCode.tsx`), and "" otherwise.
 */
export interface BrowserPlace {
    kind: "recent" | "documents" | "comments" | "plumbing" | "folder" | "project" | "code";
    path: string;
}

export interface PlaceItem {
    id: string;
    label: string;
    place: BrowserPlace;
    /** Nested under Session folder. */
    nested: boolean;
    /** Spinner's own files, drawn quieter. */
    quiet: boolean;
}

export interface BrowserRow {
    entry: SessionFileEntry;
    /** The file name, extension included. */
    name: string;
    kindLabel: string;
    /** Bytes for a file, the number of direct children for a folder. */
    size: number;
    sizeText: string;
    /** The folder the file sits in, for a flat place. */
    folder: string;
}

const NAMES = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const KIND_LABEL: Record<FileKind, string> = {
    markdown: "Markdown",
    html: "Web page",
    pdf: "PDF",
    image: "Image",
    audio: "Audio",
    video: "Video",
    model: "3D model",
    code: "Code",
    data: "Data",
    log: "Log",
    text: "Text",
};

export function placeId(place: BrowserPlace): string {
    return place.kind === "folder" || place.kind === "code" || place.kind === "project"
        ? `${place.kind}:${place.path}`
        : place.kind;
}

export function samePlace(a: BrowserPlace, b: BrowserPlace): boolean {
    return a.kind === b.kind && a.path === b.path;
}

function nameOf(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

function extensionOf(path: string): string {
    const name = nameOf(path);
    const dot = name.lastIndexOf(".");
    return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function readable(entry: SessionFileEntry): boolean {
    return entry.kind === "file"
        && isDocumentKind(fileKind(entry.path))
        && !isPlumbing(entry.path);
}

/**
 * The kind a column shows. It follows `viewerOf`, so a file the reader treats as binary
 * is never called Text. A text file may still name its own kind (code, data, a log).
 */
export function kindLabel(path: string, kind: "file" | "dir"): string {
    if (kind === "dir") {
        return "Folder";
    }
    const viewer = viewerOf(path);
    if (viewer !== "text") {
        return VIEWER_LABEL[viewer];
    }
    const textKind = fileKind(path);
    if (textKind === "data") {
        const extension = extensionOf(path);
        return extension === "json" || extension === "jsonl" ? "JSON" : "Data";
    }
    if (textKind === "code" || textKind === "log") {
        return KIND_LABEL[textKind];
    }
    return "Text";
}

const VIEWER_LABEL: Record<Exclude<FileViewer, "text">, string> = {
    markdown: "Markdown",
    page: "Web page",
    image: "Image",
    audio: "Audio",
    video: "Video",
    pdf: "PDF",
    model: "3D model",
    binary: "Binary",
};

/** How many entries sit directly in each folder. `""` is the session root. */
export function childCounts(entries: readonly SessionFileEntry[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const entry of entries) {
        const folder = folderOf(entry.path);
        counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
    return counts;
}

/** The entries whose parent is `folder`. */
export function childrenOf(
    entries: readonly SessionFileEntry[],
    folder: string,
): SessionFileEntry[] {
    return entries.filter((entry) => folderOf(entry.path) === folder);
}

function under(path: string, folder: string): boolean {
    return folder === "" || path === folder || path.startsWith(`${folder}/`);
}

/**
 * The rows of a place. A query keeps the name match: in a folder, that is the folder and
 * everything under it, flat. Recent is the documents changed last, capped.
 */
export function rowsFor(
    entries: readonly SessionFileEntry[],
    place: BrowserPlace,
    query: string,
    counts: ReadonlyMap<string, number>,
): BrowserRow[] {
    const needle = query.trim().toLowerCase();
    let source: SessionFileEntry[];
    if (place.kind === "recent" || place.kind === "documents") {
        source = entries.filter(readable);
        if (place.kind === "recent" && needle === "") {
            source = [...source].sort(byNewest).slice(0, RECENT_PLACE_MAX);
        }
    } else if (place.kind === "plumbing") {
        source = entries.filter((entry) => isPlumbing(entry.path) && folderOf(entry.path) === "");
    } else if (place.kind === "comments" || place.kind === "code" || place.kind === "project") {
        source = [];
    } else if (needle !== "") {
        source = entries.filter((entry) =>
            entry.path !== place.path && under(entry.path, place.path));
    } else {
        source = childrenOf(entries, place.path);
    }
    const matched = needle === ""
        ? source
        : source.filter((entry) => entry.path.toLowerCase().includes(needle));
    return matched.map((entry) => rowOf(entry, counts));
}

function rowOf(entry: SessionFileEntry, counts: ReadonlyMap<string, number>): BrowserRow {
    const folder = entry.kind === "dir";
    const size = folder ? (counts.get(entry.path) ?? 0) : entry.bytes;
    return {
        entry,
        name: nameOf(entry.path),
        kindLabel: kindLabel(entry.path, entry.kind),
        size,
        sizeText: folder ? `${size}` : sizeLabel(entry.bytes),
        folder: folderOf(entry.path),
    };
}

function byNewest(a: SessionFileEntry, b: SessionFileEntry): number {
    return a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : NAMES.compare(a.path, b.path);
}

/** Folders first, then the column. A tie keeps path order, so the sort is stable. */
export function compareRows(a: BrowserRow, b: BrowserRow, sort: Sort): number {
    if (a.entry.kind !== b.entry.kind) {
        return a.entry.kind === "dir" ? -1 : 1;
    }
    const sign = sort.dir === "asc" ? 1 : -1;
    let compared = 0;
    if (sort.key === "name") {
        compared = NAMES.compare(a.name, b.name);
    } else if (sort.key === "kind") {
        compared = NAMES.compare(a.kindLabel, b.kindLabel);
    } else if (sort.key === "size") {
        compared = a.size - b.size;
    } else {
        compared = a.entry.mtime < b.entry.mtime ? -1 : a.entry.mtime > b.entry.mtime ? 1 : 0;
    }
    if (compared === 0) {
        return NAMES.compare(a.entry.path, b.entry.path);
    }
    return compared * sign;
}

export function sortRows(rows: readonly BrowserRow[], sort: Sort): BrowserRow[] {
    return [...rows].sort((a, b) => compareRows(a, b, sort));
}

export function defaultSort(place: BrowserPlace): Sort {
    if (place.kind === "recent") {
        return { key: "modified", dir: "desc" };
    }
    return { key: "name", dir: "asc" };
}

/** A second click on the same column reverses it. Modified starts newest first. */
export function nextSort(current: Sort, key: SortKey): Sort {
    if (current.key === key) {
        return { key, dir: current.dir === "asc" ? "desc" : "asc" };
    }
    return { key, dir: key === "modified" ? "desc" : "asc" };
}

/**
 * The places column. Session folder, then each top-level folder that is not plumbing, then
 * the `Code` root: one entry per repo of the session that has a worktree, and none in a
 * session without one. Recent is the place a session with documents opens on.
 */
export function placeItems(
    entries: readonly SessionFileEntry[],
    repos: readonly CodeRepo[] = [],
    library?: LibraryPlace | undefined,
): PlaceItem[] {
    const tops = childrenOf(entries, "")
        .filter((entry) => entry.kind === "dir" && !isPlumbing(entry.path))
        .sort((a, b) => NAMES.compare(a.path, b.path));
    const items: PlaceItem[] = [
        {
            id: "recent", label: "Recent",
            place: { kind: "recent", path: "" }, nested: false, quiet: false,
        },
        {
            id: "documents", label: "Documents",
            place: { kind: "documents", path: "" }, nested: false, quiet: false,
        },
        {
            id: "comments", label: "Comments",
            place: { kind: "comments", path: "" }, nested: false, quiet: false,
        },
        {
            id: "folder:", label: "Session folder",
            place: { kind: "folder", path: "" }, nested: false, quiet: false,
        },
    ];
    for (const top of tops) {
        items.push({
            id: `folder:${top.path}`,
            label: top.path,
            place: { kind: "folder", path: top.path },
            nested: true,
            quiet: false,
        });
    }
    if (library !== undefined) {
        items.push({
            id: "project:",
            label: libraryPlaceLabel(library),
            place: { kind: "project", path: "" },
            nested: false,
            quiet: false,
        });
    }
    for (const repo of repos) {
        items.push({
            id: `code:${repo.key}`,
            label: repo.key,
            place: { kind: "code", path: repo.key },
            nested: false,
            quiet: false,
        });
    }
    items.push({
        id: "plumbing",
        label: "Spinner files",
        place: { kind: "plumbing", path: "" },
        nested: false,
        quiet: true,
    });
    return items;
}

/** Recent when a person has a document to read; otherwise the session folder. */
export function defaultPlace(entries: readonly SessionFileEntry[]): BrowserPlace {
    return entries.some(readable)
        ? { kind: "recent", path: "" }
        : { kind: "folder", path: "" };
}

/** True when the list is flat and should name the folder each file is in. */
export function flatPlace(place: BrowserPlace, query: string): boolean {
    if (place.kind === "recent" || place.kind === "documents") {
        return true;
    }
    return place.kind === "folder" && query.trim() !== "";
}

export type SelectGesture = "plain" | "toggle" | "range";

/** Click, Cmd-click and Shift-click. The anchor is the plain click a range grows from. */
export function selectRows(
    order: readonly string[],
    selected: readonly string[],
    anchor: string | null,
    path: string,
    gesture: SelectGesture,
): { selected: string[]; anchor: string | null } {
    if (gesture === "toggle") {
        const next = selected.includes(path)
            ? selected.filter((item) => item !== path)
            : [...selected, path];
        return { selected: next, anchor: path };
    }
    if (gesture === "range" && anchor !== null) {
        const start = order.indexOf(anchor);
        const end = order.indexOf(path);
        if (start >= 0 && end >= 0) {
            const [from, to] = start < end ? [start, end] : [end, start];
            return { selected: order.slice(from, to + 1), anchor };
        }
    }
    return { selected: [path], anchor: path };
}

/** Arrow keys move a single selection. A range collapses to the row beside its end. */
export function stepSelection(
    order: readonly string[],
    selected: readonly string[],
    step: -1 | 1,
): string | null {
    if (order.length === 0) {
        return null;
    }
    const current = selected.length === 0
        ? -1
        : order.indexOf(selected[selected.length - 1] ?? "");
    const next = current < 0 ? 0 : Math.min(order.length - 1, Math.max(0, current + step));
    return order[next] ?? null;
}

/** Why a move into `folder` is refused, or null when the drop can land. */
export function dropRefusal(from: readonly string[], folder: string): string | null {
    if (session_file_sealed(folder)) {
        return `Spinner keeps ${folder}; it cannot be written into`;
    }
    for (const path of from) {
        if (session_file_fixed(path)) {
            return `Spinner keeps ${path}; it cannot be moved`;
        }
        if (path === folder || folder.startsWith(`${path}/`)) {
            return `${path} cannot be moved into itself`;
        }
    }
    return null;
}

/** `name 2.ext` when `name` is taken. The set gains nothing; the caller records the choice. */
export function spareName(name: string, taken: ReadonlySet<string>): string {
    if (!taken.has(name)) {
        return name;
    }
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let n = 2; n <= SPARE_NAMES_MAX; n += 1) {
        const next = `${stem} ${n}${ext}`;
        if (!taken.has(next)) {
            return next;
        }
    }
    return `${stem} ${SPARE_NAMES_MAX + 1}${ext}`;
}

/** Where a moved path is now, including a file under a moved folder. */
export function pathAfterMove(
    path: string,
    moved: readonly { from: string; to: string }[],
): string | null {
    let best: { from: string; to: string } | null = null;
    for (const pair of moved) {
        const hit = path === pair.from || path.startsWith(`${pair.from}/`);
        if (hit && (best === null || pair.from.length > best.from.length)) {
            best = pair;
        }
    }
    return best === null ? null : `${best.to}${path.slice(best.from.length)}`;
}

/** Why a toolbar action does not apply, or null when it does. */
export function actionRefusal(
    paths: readonly string[],
    kinds: ReadonlyMap<string, "file" | "dir">,
    action: "rename" | "trash" | "reveal" | "download" | "copy",
): string | null {
    if (paths.length === 0) {
        return "Select a file";
    }
    if ((action === "rename" || action === "reveal" || action === "download") && paths.length > 1) {
        return "Select one file";
    }
    const path = paths[0] ?? "";
    if (action === "download" && kinds.get(path) === "dir") {
        return "A folder is not downloaded";
    }
    if ((action === "rename" || action === "trash") && paths.some(session_file_fixed)) {
        const kept = paths.find(session_file_fixed) ?? path;
        return `Spinner keeps ${kept}`;
    }
    return null;
}

/** Each part of a folder path, from the session root down. */
export function crumbParts(path: string): { label: string; path: string }[] {
    if (path === "") {
        return [];
    }
    const parts = path.split("/");
    return parts.map((label, index) => ({
        label,
        path: parts.slice(0, index + 1).join("/"),
    }));
}

/** Shift is a range, Cmd or Ctrl toggles, and a plain click replaces the selection. */
export function selectGesture(shift: boolean, meta: boolean, ctrl: boolean): SelectGesture {
    if (shift) {
        return "range";
    }
    if (meta || ctrl) {
        return "toggle";
    }
    return "plain";
}

/**
 * The row an arrow key selects. A multi-selection has no single row, so the first arrow
 * lands on the first row, matching a click that had not chosen one file.
 */
export function arrowSelection(
    order: readonly string[],
    one: string | null,
    step: -1 | 1,
): string | null {
    if (order.length === 0) {
        return null;
    }
    const index = one === null ? -1 : order.indexOf(one);
    const at = index < 0 ? 0 : Math.min(order.length - 1, Math.max(0, index + step));
    return order[at] ?? null;
}

/** Paths that move when `path` is dragged: the selection if it is in it, otherwise just it. */
export function pathsToDrag(selected: readonly string[], path: string): string[] {
    return selected.includes(path) ? [...selected] : [path];
}

/** Why a drag cannot land, or "" when it can. A desktop drop only checks the folder. */
export function dragDropWhy(
    from: readonly string[],
    folder: string,
    external: boolean,
): string {
    if (external) {
        return session_file_sealed(folder)
            ? `Spinner keeps ${folder}; it cannot be written into`
            : "";
    }
    return dropRefusal(from, folder) ?? "";
}

/** Why New folder is refused, or null when this place can take a folder. */
export function folderReason(place: BrowserPlace): string | null {
    if (place.kind !== "folder") {
        return "Open a folder first";
    }
    if (session_file_sealed(place.path)) {
        return `Spinner keeps ${place.path}; it cannot be written into`;
    }
    return null;
}

/** The crumb label of a place that is not a folder. */
export function placeTitle(place: BrowserPlace): string {
    if (place.kind === "recent") {
        return "Recent";
    }
    if (place.kind === "documents") {
        return "Documents";
    }
    if (place.kind === "plumbing") {
        return "Spinner files";
    }
    return "Session";
}

export interface EmptyPlace {
    title: string;
    hint: string;
}

/** The line an empty list shows, and a hint when the place can take a drop. */
export function emptyLine(place: BrowserPlace, searching: boolean): EmptyPlace {
    if (searching) {
        return { title: "No files match.", hint: "" };
    }
    if (place.kind === "folder") {
        return {
            title: "This folder is empty.",
            hint: "Drop files here, or ask an agent to write here.",
        };
    }
    if (place.kind === "recent") {
        return { title: "The agents' documents will appear here.", hint: "" };
    }
    if (place.kind === "documents") {
        return { title: "No documents yet.", hint: "" };
    }
    return { title: "Nothing here.", hint: "" };
}

/** How long the note keeps offering Undo after a trash. */
export const UNDO_OFFER_MS = 2 * 60 * 1000;
/** Names fit in the confirm up to this many items; past it, a count. */
export const TRASH_CONFIRM_LIST_MAX = 4;

/** The paths a row action applies to: the selection when the row is in it, else the row. */
export function trashTarget(selected: readonly string[], path: string): string[] {
    return selected.includes(path) ? [...selected] : [path];
}

function fileName(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash < 0 ? path : path.slice(slash + 1);
}

/**
 * What the confirm names. One file is its name; a few are listed; many are a count,
 * with how many of them are folders.
 */
export function trashConfirmLine(
    paths: readonly string[],
    kinds: ReadonlyMap<string, "file" | "dir">,
): string {
    if (paths.length <= 1) {
        return fileName(paths[0] ?? "");
    }
    if (paths.length <= TRASH_CONFIRM_LIST_MAX) {
        return `${paths.length} items: ${paths.map(fileName).join(", ")}`;
    }
    const folders = paths.filter((path) => kinds.get(path) === "dir").length;
    if (folders === 0) {
        return `${paths.length} items`;
    }
    const noun = folders === 1 ? "folder" : "folders";
    return `${paths.length} items, including ${folders} ${noun}`;
}

/** `Moved 1 item to the trash` or `Moved 3 items to the trash`, for the note after a trash. */
export function trashNote(count: number): string {
    const noun = count === 1 ? "item" : "items";
    return `Moved ${count} ${noun} to the trash`;
}

/** `Restored 1 item` or `Restored 3 items`, for the note after an undo. */
export function restoreNote(count: number): string {
    const noun = count === 1 ? "item" : "items";
    return `Restored ${count} ${noun}`;
}

/**
 * Breadcrumbs with the middle collapsed once `limit` parts would not fit. The first and
 * the last stay; `path: null` is the ellipsis and is not a place.
 */
export function collapsedCrumbs(
    parts: readonly { label: string; path: string }[],
    limit: number,
): { label: string; path: string | null }[] {
    if (parts.length <= limit) {
        return parts.map((part) => ({ label: part.label, path: part.path }));
    }
    const tail = Math.max(1, limit - 2);
    return [
        { label: parts[0]?.label ?? "", path: parts[0]?.path ?? "" },
        { label: "…", path: null },
        ...parts.slice(parts.length - tail).map((part) => ({
            label: part.label,
            path: part.path,
        })),
    ];
}

/** The first row that remains under a removed selection, or the row above if it was last. */
export function rowAfterRemoval(
    order: readonly string[],
    removed: readonly string[],
): string | null {
    const gone = new Set(removed);
    const index = order.findIndex((path) => gone.has(path));
    if (index < 0) {
        return null;
    }
    for (let at = index + 1; at < order.length; at += 1) {
        const path = order[at];
        if (path !== undefined && !gone.has(path)) {
            return path;
        }
    }
    for (let at = index - 1; at >= 0; at -= 1) {
        const path = order[at];
        if (path !== undefined && !gone.has(path)) {
            return path;
        }
    }
    return null;
}

/** Keeps a menu inside the pane, including when it opens near the right or bottom edge. */
export function clampMenu(
    x: number,
    y: number,
    width: number,
    height: number,
    bounds: { left: number; top: number; right: number; bottom: number },
    pad: number,
): { x: number; y: number } {
    const maxX = bounds.right - width - pad;
    const maxY = bounds.bottom - height - pad;
    return {
        x: Math.max(bounds.left + pad, Math.min(x, maxX)),
        y: Math.max(bounds.top + pad, Math.min(y, maxY)),
    };
}

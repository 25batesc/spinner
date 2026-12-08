// The New tab: the tab a dock group's `+` opens, whose page lets the operator choose what
// the tab becomes (the operator, 2026-12-03: "a multi-faceted tab where we can choose the
// content"). The page lists the closed panels, the session's pull requests and its
// artifact files, with one search over all three. This file is the rules, so `NewTab.tsx`
// only draws: the entries of each section, the search, the bounds, each row's name, and
// the group `⌘T` opens the tab in. What a choice does to the dock is `choosePanel` in
// `dock.ts`.
import {
    library_repo_path,
    SESSION_FILES_PLANS_ROOT,
    terminal_slot_number,
    type LibraryPlace,
    type SessionFileEntry,
    type SessionView,
} from "@spinner/protocol";

import { allPanels, isOpen, panelLabel, walk, type DockTree, type PanelId } from "./dock.ts";
import { fileCardParts } from "./file-links.ts";
import { sessionPrs, type PopoverRow } from "./pr-marks.ts";
import type { TerminalAddEntry } from "./terminal.ts";

/** A section shows this many rows, then `n more`. */
export const SECTION_ROWS = 5;
/** A section shows at most this many rows, after `n more` and under a search. */
export const SECTION_ROWS_MAX = 100;

export interface KeyFacts {
    /** The work area shows a session. Home and a page show no dock. */
    inSession: boolean;
    tree: DockTree;
    /** The group of the element that holds the keyboard focus, or null. */
    focus: string | null;
    /** The group that was last active, if the dock knows one. */
    last: string | null;
}

/**
 * The group `⌘T` opens the New tab in: the one that holds the keyboard focus; with the
 * focus in no group, the one that was last active; else the first. Undefined where no dock
 * shows and in a dock with no group: the key does nothing there.
 */
export function newTabGroup(facts: KeyFacts): string | undefined {
    if (!facts.inSession) {
        return undefined;
    }
    const groups = walk(facts.tree).groups;
    const known = (id: string | null) => groups.find((group) => group.id === id)?.id;
    return known(facts.focus) ?? known(facts.last) ?? groups[0]?.id;
}

/** A closed panel, or `New terminal` (`fresh`: the panel opens and a shell starts in it). */
export interface PanelEntry {
    kind: "panel";
    panel: PanelId;
    label: string;
    fresh: boolean;
}

/** A pull request of the session; `change` is the change whose PR view shows it. */
export interface PrEntry {
    kind: "pr";
    change: string;
    row: PopoverRow;
}

/** An artifact file of the session. */
export interface FileEntry {
    kind: "file";
    entry: SessionFileEntry;
    name: string;
    /** The folder it is in: `artifacts/specs`. */
    folder: string;
}

/** A document of the project library. */
export interface LibraryFileEntry {
    kind: "library";
    entry: SessionFileEntry;
    name: string;
    /** `Project`, or `Project/<subfolder>` when nested. */
    folder: string;
    /** Path in the repo (`docs/overview.md`), or inside the private folder, for search. */
    repoPath: string;
}

export type NewTabEntry = PanelEntry | PrEntry | FileEntry | LibraryFileEntry;

/**
 * True for a closed Terminal panel that holds shells: its row has `end` beside it, so a
 * shell whose panel is closed can be ended without opening the panel first. A closed
 * Terminal panel with no shell has no row, and `New terminal` has nothing to end.
 */
export function holdsShells(entry: PanelEntry): boolean {
    return !entry.fresh && terminal_slot_number(entry.panel) !== null;
}

/**
 * The `Panels` section: every closed panel of this build that is not switched off, then
 * each closed Terminal panel that holds shells and `New terminal` (`terminalAddEntries`).
 */
export function panelEntries(
    tree: DockTree,
    off: readonly PanelId[],
    terminals: readonly TerminalAddEntry[],
): PanelEntry[] {
    const entries: PanelEntry[] = [];
    for (const panel of allPanels()) {
        if (!isOpen(tree, panel) && !off.includes(panel) && terminal_slot_number(panel) === null) {
            entries.push({ kind: "panel", panel, label: panelLabel(panel), fresh: false });
        }
    }
    for (const entry of terminals) {
        entries.push({ kind: "panel", ...entry });
    }
    return entries;
}

/** The `Pull requests` section: the open ones (newest first), then merged, then closed. */
export function prEntries(view: SessionView): PrEntry[] {
    return sessionPrs(view).map((pr) => ({ kind: "pr", ...pr }));
}

/** The folders whose files are the session's artifacts: its own, and its plans library. */
const FILE_ROOTS: readonly string[] = ["artifacts", SESSION_FILES_PLANS_ROOT];

/** The `Files` section: the artifact files of the Library's listing, the last changed first. */
export function fileEntries(listing: readonly SessionFileEntry[]): FileEntry[] {
    const entries: FileEntry[] = [];
    for (const entry of listing) {
        if (entry.kind === "file" && FILE_ROOTS.includes(entry.path.split("/")[0] ?? "")) {
            entries.push({ kind: "file", entry, ...fileCardParts(entry.path) });
        }
    }
    return entries.sort((a, b) => (
        a.entry.mtime === b.entry.mtime
            ? a.entry.path.localeCompare(b.entry.path)
            : a.entry.mtime < b.entry.mtime ? 1 : -1
    ));
}

/** The project library documents for the New tab's `Files` section, last changed first. */
export function libraryFileEntries(
    listing: readonly SessionFileEntry[],
    place: LibraryPlace,
): LibraryFileEntry[] {
    const entries: LibraryFileEntry[] = [];
    for (const entry of listing) {
        if (entry.kind !== "file") {
            continue;
        }
        const { name, folder } = fileCardParts(entry.path);
        entries.push({
            kind: "library",
            entry,
            name,
            folder: folder === "" ? "Project" : `Project/${folder}`,
            repoPath: library_repo_path(place, entry.path),
        });
    }
    return entries.sort((a, b) => (
        a.entry.mtime === b.entry.mtime
            ? a.entry.path.localeCompare(b.entry.path)
            : a.entry.mtime < b.entry.mtime ? 1 : -1
    ));
}

/** Merges session files and project library documents, last changed first. */
export function allFileEntries(
    sessionFiles: readonly FileEntry[],
    libraryFiles: readonly LibraryFileEntry[],
): (FileEntry | LibraryFileEntry)[] {
    return [...sessionFiles, ...libraryFiles].sort((a, b) => (
        a.entry.mtime === b.entry.mtime
            ? a.entry.path.localeCompare(b.entry.path)
            : a.entry.mtime < b.entry.mtime ? 1 : -1
    ));
}

/** The texts a search reads: a panel's name, a pull request's title and ref, a file's path. */
function searched(entry: NewTabEntry): string[] {
    if (entry.kind === "panel") {
        return [entry.label];
    }
    if (entry.kind === "pr") {
        return [entry.row.title, entry.row.ref];
    }
    if (entry.kind === "library") {
        return [entry.entry.path, entry.repoPath, entry.folder];
    }
    return [entry.entry.path];
}

/** True while the search box holds more than spaces. */
export function searching(query: string): boolean {
    return query.trim() !== "";
}

/** The entries a search keeps: those with the text in one of their fields, in any case. */
export function searchEntries<Entry extends NewTabEntry>(
    entries: readonly Entry[],
    query: string,
): Entry[] {
    const needle = query.trim().toLowerCase();
    if (needle === "") {
        return [...entries];
    }
    return entries.filter((entry) => (
        searched(entry).some((text) => text.toLowerCase().includes(needle))
    ));
}

export interface SectionRows<Entry> {
    rows: Entry[];
    /** The count of `n more`, which shows the rest in place; 0 draws none. */
    more: number;
    /** Entries past `SECTION_ROWS_MAX`, which one line counts; 0 draws none. */
    unshown: number;
}

/**
 * The rows a section draws. `all` is true after `n more` and under a search: every entry
 * shows, up to the bound.
 */
export function sectionRows<Entry>(entries: readonly Entry[], all: boolean): SectionRows<Entry> {
    if (all) {
        return {
            rows: entries.slice(0, SECTION_ROWS_MAX),
            more: 0,
            unshown: Math.max(0, entries.length - SECTION_ROWS_MAX),
        };
    }
    return {
        rows: entries.slice(0, SECTION_ROWS),
        more: Math.max(0, entries.length - SECTION_ROWS),
        unshown: 0,
    };
}

/** A row's name for a screen reader: what it is, and for a pull request its state. */
export function entryName(entry: NewTabEntry): string {
    if (entry.kind === "panel") {
        return entry.fresh
            ? "Open a new Terminal panel with a shell"
            : `Open the ${entry.label} panel`;
    }
    if (entry.kind === "pr") {
        const state = entry.row.draft ? "draft" : entry.row.state;
        return `Pull request ${entry.row.ref}: ${entry.row.title}, ${state}`;
    }
    if (entry.kind === "library") {
        return `Project library file ${entry.name} in ${entry.folder}`;
    }
    return entry.folder === ""
        ? `File ${entry.name}`
        : `File ${entry.name} in ${entry.folder}`;
}

/** The panel a choice shows: the entry's own, the PRs panel, or the Library. */
export function entryPanel(entry: NewTabEntry): PanelId {
    if (entry.kind === "panel") {
        return entry.panel;
    }
    return entry.kind === "pr" ? "prs" : "library";
}

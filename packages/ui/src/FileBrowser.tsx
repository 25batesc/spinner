// The home of the Files view: places on the left, a sortable list on the right. A single
// click selects a row. A double click, or Enter on the selection, opens a folder or a file.
// The parent holds the place, the sort and the selection, so the reader can come back to
// the folder a file was in.
import { useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";

import type { CodeRepo, LibraryPlace, SessionFileEntry } from "@spinner/protocol";

import {
    actionRefusal,
    emptyLine,
    rowAfterRemoval,
    trashConfirmLine,
    trashTarget,
    type BrowserPlace,
    type BrowserRow,
    type Sort,
} from "./file-browser.ts";
import {
    choosePath,
    useBrowserKeys,
    useBrowserRows,
    useDraftEdit,
    useFileDrag,
    useScrollSelection,
} from "./file-browser-hooks.ts";
import { FileBrowserIcons } from "./FileBrowserIcons.tsx";
import { FileBrowserList, FileBrowserScroll } from "./FileBrowserList.tsx";
import { FileBrowserMenu } from "./FileBrowserMenu.tsx";
import { FileBrowserPlaces } from "./FileBrowserPlaces.tsx";
import {
    FileBrowserBar,
    FileBrowserNote,
    FileBrowserTools,
} from "./FileBrowserToolbar.tsx";

import "./file-browser.css";

export interface FileBrowserProps {
    entries: SessionFileEntry[] | undefined;
    /** The session's repos that have a worktree: the entries of the `Code` root. */
    repos: readonly CodeRepo[];
    /** The session's project library: the `Project` root; absent when the project has none. */
    library?: LibraryPlace | undefined;
    siteToken: string;
    error: string | null;
    truncated: boolean;
    query: string;
    onQuery: (query: string) => void;
    filterRef: RefObject<HTMLInputElement | null>;
    place: BrowserPlace;
    onPlace: (place: BrowserPlace) => void;
    sort: Sort;
    onSort: (sort: Sort) => void;
    selected: readonly string[];
    anchor: string | null;
    onSelection: (selected: string[], anchor: string | null) => void;
    /** A file opens in the reader. A folder is handled here. */
    onOpenFile: (path: string) => void;
    onMove: (from: string[], folder: string) => void;
    onRename: (path: string, name: string) => void;
    onNewFolder: (path: string) => void;
    onTrash: (paths: string[]) => void;
    onReveal: (path: string) => void;
    onDownload: (path: string) => void;
    onCopy: (path: string) => void;
    onDropFiles: (folder: string, files: File[]) => void;
    counts: Record<string, number>;
    openComments: number;
    now: Date;
    /** Bumps when the reader returns, so the selected row scrolls into view. */
    scrollToken: number;
    note: string;
    noteBad: boolean;
    onNoteReveal?: (() => void) | undefined;
    /** Puts the last trash back, while that note is showing. */
    onUndo?: (() => void) | undefined;
    /** The session directory, for an image tile. */
    dir: string;
    comments: ReactNode;
}

function useBrowserActions(
    props: FileBrowserProps,
    rows: ReturnType<typeof useBrowserRows>,
    draft: ReturnType<typeof useDraftEdit>,
    menu: { x: number; y: number } | null,
    setMenu: (menu: { x: number; y: number } | null) => void,
    cursor: string | null,
    onTrash: () => void,
    confirmOpen: boolean,
    onCancelConfirm: () => void,
    onUndo: (() => void) | undefined,
    root: RefObject<HTMLDivElement | null>,
) {
    const openRow = (row: BrowserRow) => {
        if (row.entry.kind === "dir") {
            props.onPlace({ kind: "folder", path: row.entry.path });
            props.onQuery("");
            return;
        }
        props.onOpenFile(row.entry.path);
    };
    useBrowserKeys({
        scope: root,
        selected: props.selected,
        order: rows.order,
        kinds: rows.kinds,
        one: rows.one,
        rows: rows.rows,
        onSelection: props.onSelection,
        onTrash: () => onTrash(),
        confirmOpen,
        onCancelConfirm,
        onUndo,
        beginRename: draft.beginRename,
        setDraft: draft.setDraft,
        menuOpen: menu !== null,
        setMenu,
        cursor,
        openRow,
    });
    const reveal = () => {
        if (rows.one !== null) {
            props.onReveal(rows.one);
        }
    };
    const download = () => {
        if (rows.one !== null) {
            props.onDownload(rows.one);
        }
    };
    return {
        openRow,
        reveal,
        download,
        choose: (path: string, event: MouseEvent) => choosePath(
            rows.order, props.selected, props.anchor, path, event, props.onSelection,
        ),
        onContext: (event: MouseEvent, path: string) => {
            event.preventDefault();
            if (!props.selected.includes(path)) {
                props.onSelection([path], path);
            }
            setMenu({ x: event.clientX, y: event.clientY });
        },
    };
}

export function FileBrowser(props: FileBrowserProps) {
    const root = useRef<HTMLDivElement | null>(null);
    const list = useRef<HTMLDivElement | null>(null);
    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
    const [icons, setIcons] = useState(false);
    const [cursor, setCursor] = useState<string | null>(null);
    const [pendingTrash, setPendingTrash] = useState<string[] | null>(null);
    const rows = useBrowserRows(
        props.entries, props.place, props.query, props.sort, props.selected, props.repos,
        props.library,
    );
    const drag = useFileDrag(props.selected, props.onMove, props.onDropFiles);
    const draft = useDraftEdit(
        props.place, props.selected, rows.kinds, rows.one,
        props.onRename, props.onNewFolder, () => setMenu(null),
    );
    const present = rows.one !== null && rows.order.includes(rows.one);
    useScrollSelection(list, rows.one, props.scrollToken, present);
    const askTrash = (paths: string[]) => {
        if (paths.length === 0 || actionRefusal(paths, rows.kinds, "trash") !== null) {
            return;
        }
        setMenu(null);
        setPendingTrash(paths);
    };
    const confirmTrash = () => {
        if (pendingTrash === null) {
            return;
        }
        const paths = pendingTrash;
        setPendingTrash(null);
        const rest = props.selected.filter((path) => !paths.includes(path));
        if (rest.length !== props.selected.length) {
            setCursor(rowAfterRemoval(rows.order, paths));
            props.onSelection(rest, rest[0] ?? null);
        }
        props.onTrash(paths);
        list.current?.focus();
    };
    const actions = useBrowserActions(
        props, rows, draft, menu, setMenu, cursor,
        () => askTrash([...props.selected]),
        pendingTrash !== null,
        () => setPendingTrash(null),
        props.onUndo,
        root,
    );
    return (
        <div className="fb" ref={root}>
            <FileBrowserPlaces
                places={rows.places}
                place={props.place}
                openComments={props.openComments}
                dropTarget={drag.dropTarget}
                dropWhy={drag.dropWhy}
                onPlace={props.onPlace}
                onDragOver={drag.overFolder}
                onDrop={drag.dropOn}
            />
            <BrowserMain
                props={props}
                rows={rows}
                icons={icons}
                setIcons={setIcons}
                list={list}
                drag={drag}
                draft={draft}
                openRow={actions.openRow}
                choose={actions.choose}
                onContext={actions.onContext}
                reveal={actions.reveal}
                download={actions.download}
                onRowTrash={(path) => askTrash(trashTarget(props.selected, path))}
                onRowRename={(path) => draft.beginRename(path)}
                trashReason={(path) => actionRefusal(
                    trashTarget(props.selected, path), rows.kinds, "trash",
                )}
                renameReason={(path) => actionRefusal(
                    trashTarget(props.selected, path), rows.kinds, "rename",
                )}
            />
            {pendingTrash !== null && (
                <TrashConfirm
                    line={trashConfirmLine(pendingTrash, rows.kinds)}
                    onCancel={() => {
                        setPendingTrash(null);
                        list.current?.focus();
                    }}
                    onConfirm={confirmTrash}
                />
            )}
            {menu !== null && (
                <FileBrowserMenu
                    x={menu.x}
                    y={menu.y}
                    bounds={root.current?.getBoundingClientRect() ?? null}
                    place={props.place}
                    selected={props.selected}
                    kinds={rows.kinds}
                    one={rows.one}
                    onClose={() => setMenu(null)}
                    onFolder={draft.beginFolder}
                    onRename={draft.beginRename}
                    onTrash={() => askTrash([...props.selected])}
                    onReveal={actions.reveal}
                    onDownload={actions.download}
                    onCopy={() => props.onCopy(props.selected[0] ?? "")}
                />
            )}
        </div>
    );
}

function BrowserMain(props: {
    props: FileBrowserProps;
    rows: ReturnType<typeof useBrowserRows>;
    icons: boolean;
    setIcons: (next: (old: boolean) => boolean) => void;
    list: RefObject<HTMLDivElement | null>;
    drag: ReturnType<typeof useFileDrag>;
    draft: ReturnType<typeof useDraftEdit>;
    openRow: (row: BrowserRow) => void;
    choose: (path: string, event: MouseEvent) => void;
    onContext: (event: MouseEvent, path: string) => void;
    reveal: () => void;
    download: () => void;
    onRowTrash: (path: string) => void;
    onRowRename: (path: string) => void;
    trashReason: (path: string) => string | null;
    renameReason: (path: string) => string | null;
}) {
    const { props: browser, rows, drag, draft } = props;
    return (
        <div className="fb-main">
            <FileBrowserBar
                places={rows.places}
                place={browser.place}
                query={browser.query}
                filterRef={browser.filterRef}
                onPlace={browser.onPlace}
                onQuery={browser.onQuery}
            />
            <FileBrowserTools
                icons={props.icons}
                sort={browser.sort}
                place={browser.place}
                selected={browser.selected}
                kinds={rows.kinds}
                one={rows.one}
                dropTarget={drag.dropTarget}
                dropWhy={drag.dropWhy}
                onIcons={(next) => props.setIcons(() => next)}
                onSort={browser.onSort}
                onPlace={browser.onPlace}
                onDragOver={drag.overFolder}
                onDrop={drag.dropOn}
                onFolder={draft.beginFolder}
                onReveal={props.reveal}
                onDownload={props.download}
                onCopy={() => browser.onCopy(browser.selected[0] ?? "")}
            />
            <FileBrowserNote
                note={browser.note}
                noteBad={browser.noteBad}
                onReveal={browser.onNoteReveal}
                onUndo={browser.onUndo}
            />
            {browser.truncated && (
                <p className="fb-note">The list stopped at its limit. Some files are not shown.</p>
            )}
            {browser.error !== null && (
                <p className="ui-notice ui-notice-fail">{browser.error}</p>
            )}
            {browser.place.kind === "comments" ? browser.comments : <BrowserBody {...props} />}
        </div>
    );
}

function BrowserBody(props: Parameters<typeof BrowserMain>[0]) {
    const { props: browser, rows, drag, draft } = props;
    return (
        <FileBrowserScroll
            listRef={props.list}
            place={browser.place}
            onDragOver={drag.overFolder}
            onDrop={drag.dropOn}
        >
            {props.icons ? (
                <FileBrowserIcons
                    rows={rows.rows}
                    selected={browser.selected}
                    dir={browser.dir}
                    siteToken={browser.siteToken}
                    onChoose={props.choose}
                    onOpen={props.openRow}
                    onContext={props.onContext}
                    onDragStart={drag.dragStart}
                    onDragEnd={drag.dragEnd}
                    onDragOver={drag.overFolder}
                    onDrop={drag.dropOn}
                    dragging={drag.draggingPaths}
                    onRowTrash={props.onRowTrash}
                    onRowRename={props.onRowRename}
                    trashReason={props.trashReason}
                    renameReason={props.renameReason}
                />
            ) : (
                <FileBrowserList
                    flat={rows.flat}
                    sort={browser.sort}
                    rows={rows.rows}
                    entriesReady={browser.entries !== undefined}
                    error={browser.error}
                    empty={emptyLine(browser.place, rows.searching)}
                    selected={browser.selected}
                    counts={browser.counts}
                    now={browser.now}
                    draft={draft.draft}
                    draftValue={draft.draftValue}
                    editRef={draft.editRef}
                    dropTarget={drag.dropTarget}
                    dropWhy={drag.dropWhy}
                    onSort={browser.onSort}
                    onDraft={draft.setDraftValue}
                    onCommit={draft.commitDraft}
                    onCancelDraft={() => draft.setDraft("")}
                    onChoose={props.choose}
                    onOpen={props.openRow}
                    onContext={props.onContext}
                    onDragStart={drag.dragStart}
                    onDragEnd={drag.dragEnd}
                    onDragOver={drag.overFolder}
                    onDrop={drag.dropOn}
                    onPlace={browser.onPlace}
                    dragging={drag.draggingPaths}
                    onRowTrash={props.onRowTrash}
                    onRowRename={props.onRowRename}
                    trashReason={props.trashReason}
                    renameReason={props.renameReason}
                />
            )}
        </FileBrowserScroll>
    );
}

function TrashConfirm(props: { line: string; onCancel: () => void; onConfirm: () => void }) {
    return (
        <div className="confirm ui-dialog" role="dialog" aria-label="Move to trash?">
            <h3>Move to trash?</h3>
            <p>{props.line}</p>
            <p>It moves to this session's trash. You can undo.</p>
            <span className="ui-dialog-actions">
                <button type="button" className="ui-btn" onClick={props.onCancel}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="ui-btn ui-btn-fill"
                    autoFocus
                    onClick={props.onConfirm}
                >
                    Move to trash
                </button>
            </span>
        </div>
    );
}

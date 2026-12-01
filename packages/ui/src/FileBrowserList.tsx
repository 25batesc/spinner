// The sortable list: header, rows, and the inline rename and new-folder fields.
import type { DragEvent, MouseEvent, ReactNode, RefObject } from "react";

import {
    nextSort,
    type BrowserPlace,
    type BrowserRow,
    type EmptyPlace,
    type Sort,
    type SortKey,
} from "./file-browser.ts";
import { iconFor } from "./FileBrowserIcons.tsx";
import { FileRowActions } from "./FileBrowserToolbar.tsx";
import { Icon } from "./PaneHead.tsx";
import { ageLabel } from "./session-files.ts";

export function FileBrowserScroll(props: {
    listRef: RefObject<HTMLDivElement | null>;
    place: BrowserPlace;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
    children: ReactNode;
}) {
    return (
        <div
            className="fb-scroll"
            ref={props.listRef}
            tabIndex={0}
            onDragOver={(event) => {
                if (props.place.kind === "folder") {
                    props.onDragOver(event, props.place.path);
                }
            }}
            onDrop={(event) => {
                if (props.place.kind === "folder") {
                    props.onDrop(event, props.place.path);
                }
            }}
            onDoubleClick={(event) => {
                if (event.target === event.currentTarget) {
                    event.preventDefault();
                }
            }}
        >
            {props.children}
        </div>
    );
}

function exactDate(mtime: string): string {
    const then = new Date(mtime);
    return Number.isNaN(then.getTime()) ? "" : then.toLocaleString();
}

export function FileBrowserList(props: {
    flat: boolean;
    sort: Sort;
    rows: readonly BrowserRow[];
    entriesReady: boolean;
    error: string | null;
    empty: EmptyPlace;
    selected: readonly string[];
    counts: Record<string, number>;
    now: Date;
    draft: "" | "folder" | string;
    draftValue: string;
    editRef: RefObject<HTMLInputElement | null>;
    dropTarget: string | null;
    dropWhy: string;
    onSort: (sort: Sort) => void;
    onDraft: (value: string) => void;
    onCommit: () => void;
    onCancelDraft: () => void;
    onChoose: (path: string, event: MouseEvent) => void;
    onOpen: (row: BrowserRow) => void;
    onContext: (event: MouseEvent, path: string) => void;
    onDragStart: (event: DragEvent, path: string) => void;
    onDragEnd: () => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
    onPlace: (place: BrowserPlace) => void;
    dragging: readonly string[];
    onRowTrash: (path: string) => void;
    onRowRename: (path: string) => void;
    trashReason: (path: string) => string | null;
    renameReason: (path: string) => string | null;
}) {
    const head = (key: SortKey, label: string, className: string) => (
        <button
            type="button"
            className={className}
            data-on={props.sort.key === key}
            aria-sort={props.sort.key !== key
                ? "none"
                : props.sort.dir === "asc" ? "ascending" : "descending"}
            onClick={() => props.onSort(nextSort(props.sort, key))}
        >
            {label}
            {props.sort.key === key && (
                <span aria-hidden="true">{props.sort.dir === "asc" ? "↑" : "↓"}</span>
            )}
        </button>
    );
    return (
        <div className={props.flat ? "fb-table fb-flat" : "fb-table"} role="table">
            <div className="fb-head" role="row">
                {head("name", "Name", "fb-name-col")}
                {head("kind", "Kind", "fb-kind")}
                {head("size", "Size", "fb-size")}
                {head("modified", "Modified", "fb-mod")}
                {props.flat && <span className="fb-folder-col">Folder</span>}
                <span className="fb-actions-col" />
            </div>
            {props.rows.length === 0 && props.entriesReady && (
                <p className="fb-empty">
                    {props.empty.title}
                    {props.empty.hint !== "" && (
                        <span className="fb-empty-hint">{props.empty.hint}</span>
                    )}
                </p>
            )}
            {props.entriesReady === false && props.error === null && (
                <p className="fb-empty">Loading…</p>
            )}
            {props.draft === "folder" && (
                <NewFolderRow
                    editRef={props.editRef}
                    value={props.draftValue}
                    onDraft={props.onDraft}
                    onCommit={props.onCommit}
                    onCancel={props.onCancelDraft}
                />
            )}
            {props.rows.map((row) => (
                <FileRow key={row.entry.path} row={row} head={props} />
            ))}
        </div>
    );
}

function NewFolderRow(props: {
    editRef: RefObject<HTMLInputElement | null>;
    value: string;
    onDraft: (value: string) => void;
    onCommit: () => void;
    onCancel: () => void;
}) {
    return (
        <div className="fb-row ui-row" role="row">
            <span className="fb-name" role="cell">
                <Icon name="folder" />
                <input
                    ref={props.editRef}
                    className="fb-edit ui-input"
                    aria-label="New folder"
                    value={props.value}
                    onChange={(event) => props.onDraft(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            props.onCommit();
                        } else if (event.key === "Escape") {
                            props.onCancel();
                        }
                    }}
                    onBlur={props.onCommit}
                />
            </span>
        </div>
    );
}

function FileRow(props: { row: BrowserRow; head: Parameters<typeof FileBrowserList>[0] }) {
    const { row, head } = props;
    const folder = row.entry.kind === "dir";
    const renaming = head.draft === row.entry.path;
    return (
        <div
            className="fb-row ui-row"
            role="row"
            data-path={row.entry.path}
            data-drop={folder && head.dropTarget === row.entry.path}
            data-dragging={head.dragging.includes(row.entry.path)}
            aria-selected={head.selected.includes(row.entry.path)}
            title={head.dropTarget === row.entry.path && head.dropWhy !== ""
                ? head.dropWhy
                : row.entry.path}
            draggable={head.draft !== row.entry.path}
            onClick={(event) => head.onChoose(row.entry.path, event)}
            onDoubleClick={() => head.onOpen(row)}
            onContextMenu={(event) => head.onContext(event, row.entry.path)}
            onDragStart={(event) => head.onDragStart(event, row.entry.path)}
            onDragEnd={head.onDragEnd}
            onDragOver={folder ? (event) => head.onDragOver(event, row.entry.path) : undefined}
            onDrop={folder ? (event) => head.onDrop(event, row.entry.path) : undefined}
        >
            <span className="fb-name" role="cell">
                <span className={folder ? "fb-kind-icon fb-folder-icon" : "fb-kind-icon"}>
                    <Icon name={iconFor(row)} />
                </span>
                {renaming ? (
                    <input
                        ref={head.editRef}
                        className="fb-edit ui-input"
                        aria-label={`Rename ${row.name}`}
                        value={head.draftValue}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => head.onDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                head.onCommit();
                            } else if (event.key === "Escape") {
                                event.stopPropagation();
                                head.onCancelDraft();
                            }
                        }}
                        onBlur={head.onCommit}
                    />
                ) : (
                    <span className="fb-name-text">
                        <span className="fb-filename">{row.name}</span>
                        {head.flat && (
                            <span className="fb-sub">
                                {row.folder === "" ? "Session" : row.folder}
                            </span>
                        )}
                    </span>
                )}
                {(head.counts[row.entry.path] ?? 0) > 0 && (
                    <span className="ui-badge fb-count">
                        {head.counts[row.entry.path]}
                    </span>
                )}
            </span>
            <span className="fb-kind" role="cell">{row.kindLabel}</span>
            <span className="fb-size" role="cell">{row.sizeText}</span>
            <span className="fb-mod" role="cell" title={exactDate(row.entry.mtime)}>
                {ageLabel(row.entry.mtime, head.now)}
            </span>
            {head.flat && <FolderCell row={row} onPlace={head.onPlace} />}
            <FileRowActions
                trashReason={head.trashReason(row.entry.path)}
                renameReason={head.renameReason(row.entry.path)}
                onTrash={() => head.onRowTrash(row.entry.path)}
                onRename={() => head.onRowRename(row.entry.path)}
            />
        </div>
    );
}

function FolderCell(props: { row: BrowserRow; onPlace: (place: BrowserPlace) => void }) {
    return (
        <span role="cell" className="fb-folder-col">
            {props.row.folder === "" ? (
                <span className="fb-folder-name">Session</span>
            ) : (
                <button
                    type="button"
                    className="fb-folder-btn"
                    onClick={(event) => {
                        event.stopPropagation();
                        props.onPlace({ kind: "folder", path: props.row.folder });
                    }}
                >
                    {props.row.folder}
                </button>
            )}
        </span>
    );
}

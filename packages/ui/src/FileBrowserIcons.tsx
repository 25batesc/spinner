// Icon tiles. A picture shows its thumbnail; everything else shows a glyph.
import type { DragEvent, MouseEvent } from "react";

import type { SessionFileEntry } from "@spinner/protocol";

import type { BrowserRow } from "./file-browser.ts";
import { FileRowActions } from "./FileBrowserToolbar.tsx";
import { imageUrl } from "./file-viewers.ts";
import { Icon, type IconName } from "./PaneHead.tsx";
import { fileKind, viewerOf, type FileKind } from "./session-files.ts";

const KIND_ICON: Record<FileKind, IconName> = {
    markdown: "file",
    html: "file",
    pdf: "file",
    image: "image",
    audio: "play",
    video: "play",
    model: "box",
    code: "code",
    data: "code",
    log: "code",
    text: "file",
};

export function iconFor(row: BrowserRow): IconName {
    return entryIcon(row.entry);
}

/** The file-type mark of a file or a folder, wherever the Library or the New tab lists it. */
export function entryIcon(entry: SessionFileEntry): IconName {
    if (entry.kind === "dir") {
        return "folder";
    }
    const viewer = viewerOf(entry.path);
    if (viewer === "page") {
        return "page";
    }
    if (viewer === "audio") {
        return "audio";
    }
    if (viewer === "video") {
        return "video";
    }
    if (viewer === "binary") {
        return "file";
    }
    const kind = fileKind(entry.path);
    if (kind === "data") {
        return "data";
    }
    if (kind === "log") {
        return "log";
    }
    return KIND_ICON[kind];
}

export function FileBrowserIcons(props: {
    rows: readonly BrowserRow[];
    selected: readonly string[];
    dir: string;
    siteToken: string;
    onChoose: (path: string, event: MouseEvent) => void;
    onOpen: (row: BrowserRow) => void;
    onContext: (event: MouseEvent, path: string) => void;
    onDragStart: (event: DragEvent, path: string) => void;
    onDragEnd: () => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
    dragging: readonly string[];
    onRowTrash: (path: string) => void;
    onRowRename: (path: string) => void;
    trashReason: (path: string) => string | null;
    renameReason: (path: string) => string | null;
}) {
    return (
        <div className="fb-icons">
            {props.rows.map((row) => (
                <Tile key={row.entry.path} row={row} {...props} />
            ))}
        </div>
    );
}

function Tile(props: {
    row: BrowserRow;
    selected: readonly string[];
    dir: string;
    siteToken: string;
    onChoose: (path: string, event: MouseEvent) => void;
    onOpen: (row: BrowserRow) => void;
    onContext: (event: MouseEvent, path: string) => void;
    onDragStart: (event: DragEvent, path: string) => void;
    onDragEnd: () => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
    dragging: readonly string[];
    onRowTrash: (path: string) => void;
    onRowRename: (path: string) => void;
    trashReason: (path: string) => string | null;
    renameReason: (path: string) => string | null;
}) {
    const { row } = props;
    const folder = row.entry.kind === "dir";
    return (
        <div
            className="fb-tile"
            data-path={row.entry.path}
            data-kind={row.entry.kind}
            data-dragging={props.dragging.includes(row.entry.path)}
            aria-selected={props.selected.includes(row.entry.path)}
            title={row.entry.path}
            draggable
            onClick={(event) => props.onChoose(row.entry.path, event)}
            onDoubleClick={() => props.onOpen(row)}
            onContextMenu={(event) => props.onContext(event, row.entry.path)}
            onDragStart={(event) => props.onDragStart(event, row.entry.path)}
            onDragEnd={props.onDragEnd}
            onDragOver={folder ? (event) => props.onDragOver(event, row.entry.path) : undefined}
            onDrop={folder ? (event) => props.onDrop(event, row.entry.path) : undefined}
        >
            {row.entry.kind === "file" && fileKind(row.entry.path) === "image" ? (
                <img
                    className="fb-thumb"
                    alt=""
                    loading="lazy"
                    src={imageUrl(props.dir, row.entry.path, props.siteToken)}
                />
            ) : (
                <span className="fb-glyph">
                    <Icon name={iconFor(row)} />
                </span>
            )}
            <span className="fb-tile-name">{row.name}</span>
            <FileRowActions
                trashReason={props.trashReason(row.entry.path)}
                renameReason={props.renameReason(row.entry.path)}
                onTrash={() => props.onRowTrash(row.entry.path)}
                onRename={() => props.onRowRename(row.entry.path)}
            />
        </div>
    );
}

// The find row, the action buttons, the note and the breadcrumbs.
import type { DragEvent, RefObject } from "react";

import {
    actionRefusal,
    collapsedCrumbs,
    crumbParts,
    folderReason,
    placeTitle,
    type BrowserPlace,
    type PlaceItem,
    type Sort,
} from "./file-browser.ts";
import { FileBrowserPlaceSelect } from "./FileBrowserPlaces.tsx";
import { IconButton, type IconName } from "./PaneHead.tsx";

export function Tool(props: { label: string; reason: string | null; onClick: () => void }) {
    return (
        <button
            type="button"
            className="ui-menu-item"
            disabled={props.reason !== null}
            title={props.reason ?? props.label}
            onClick={props.onClick}
        >
            {props.label}
        </button>
    );
}

export function FileBrowserBar(props: {
    places: PlaceItem[];
    place: BrowserPlace;
    query: string;
    filterRef: RefObject<HTMLInputElement | null>;
    onPlace: (place: BrowserPlace) => void;
    onQuery: (query: string) => void;
}) {
    return (
        <div className="fb-bar">
            <FileBrowserPlaceSelect
                places={props.places}
                place={props.place}
                onPlace={props.onPlace}
            />
            <input
                ref={props.filterRef}
                className="ui-input"
                type="search"
                aria-label="Filter the files"
                placeholder="Find a file"
                value={props.query}
                onChange={(event) => props.onQuery(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        props.onQuery("");
                        event.currentTarget.blur();
                    }
                }}
            />
        </div>
    );
}

export function FileBrowserTools(props: {
    icons: boolean;
    sort: Sort;
    place: BrowserPlace;
    selected: readonly string[];
    kinds: ReadonlyMap<string, "file" | "dir">;
    one: string | null;
    dropTarget: string | null;
    dropWhy: string;
    onIcons: (icons: boolean) => void;
    onSort: (sort: Sort) => void;
    onPlace: (place: BrowserPlace) => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
    onFolder: () => void;
    onReveal: () => void;
    onDownload: () => void;
    onCopy: () => void;
}) {
    const chosen = props.selected.length > 0;
    return (
        <div className="fb-tools ui-toolbar">
            <FileBrowserCrumbs
                place={props.place}
                dropTarget={props.dropTarget}
                dropWhy={props.dropWhy}
                onPlace={props.onPlace}
                onDragOver={props.onDragOver}
                onDrop={props.onDrop}
            />
            <span className="fb-tool-actions">
                <Action
                    icon="folder-plus"
                    label="New folder"
                    reason={folderReason(props.place)}
                    shown
                    onClick={props.onFolder}
                />
                <Action
                    icon="folder"
                    label="Show in Finder"
                    reason={actionRefusal(props.selected, props.kinds, "reveal")}
                    shown={chosen}
                    onClick={props.onReveal}
                />
                <Action
                    icon="download"
                    label="Download"
                    reason={actionRefusal(props.selected, props.kinds, "download")}
                    shown={chosen}
                    onClick={props.onDownload}
                />
                <Action
                    icon="copy"
                    label="Copy path"
                    reason={actionRefusal(props.selected, props.kinds, "copy")}
                    shown={chosen}
                    onClick={props.onCopy}
                />
                {props.icons && <SortSelect sort={props.sort} onSort={props.onSort} />}
                <span className="fb-view" role="group" aria-label="Layout">
                    <IconButton
                        icon="list"
                        label="List"
                        active={!props.icons}
                        onClick={() => props.onIcons(false)}
                    />
                    <IconButton
                        icon="grid"
                        label="Icons"
                        active={props.icons}
                        onClick={() => props.onIcons(true)}
                    />
                </span>
            </span>
        </div>
    );
}

function Action(props: {
    icon: IconName;
    label: string;
    reason: string | null;
    shown: boolean;
    onClick: () => void;
}) {
    if (!props.shown) {
        return null;
    }
    return (
        <IconButton
            icon={props.icon}
            label={props.label}
            title={props.reason ?? props.label}
            disabled={props.reason !== null}
            onClick={props.onClick}
        />
    );
}

function SortSelect(props: { sort: Sort; onSort: (sort: Sort) => void }) {
    return (
        <select
            className="fb-sort ui-select"
            aria-label="Sort"
            value={`${props.sort.key}:${props.sort.dir}`}
            onChange={(event) => {
                const [key, dir] = event.target.value.split(":");
                if (isSortKey(key)) {
                    props.onSort({ key, dir: dir === "desc" ? "desc" : "asc" });
                }
            }}
        >
            <option value="name:asc">Name</option>
            <option value="name:desc">Name, reversed</option>
            <option value="kind:asc">Kind</option>
            <option value="size:desc">Largest</option>
            <option value="modified:desc">Newest</option>
        </select>
    );
}

export function FileBrowserNote(props: {
    note: string;
    noteBad: boolean;
    onReveal?: (() => void) | undefined;
    onUndo?: (() => void) | undefined;
}) {
    if (props.note === "") {
        return null;
    }
    return (
        <p className={props.noteBad ? "ui-notice ui-notice-fail fb-note" : "fb-note"}>
            {props.note}
            {props.onUndo !== undefined && (
                <>
                    {" "}
                    <button type="button" className="link" onClick={props.onUndo}>
                        Undo
                    </button>
                </>
            )}
            {props.onReveal !== undefined && (
                <>
                    {" "}
                    <button type="button" className="link" onClick={props.onReveal}>
                        show in Finder
                    </button>
                </>
            )}
        </p>
    );
}

/** Rename and trash on the row. The click stays on the button, not the row. */
export function FileRowActions(props: {
    trashReason: string | null;
    renameReason: string | null;
    onTrash: () => void;
    onRename: () => void;
}) {
    return (
        <span
            className="fb-actions"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
        >
            <IconButton
                className="fb-rename"
                icon="edit"
                label="Rename"
                title={props.renameReason ?? "Rename"}
                disabled={props.renameReason !== null}
                onClick={props.onRename}
            />
            <IconButton
                className="fb-trash"
                icon="trash"
                label="Move to trash"
                title={props.trashReason ?? "Move to trash"}
                disabled={props.trashReason !== null}
                onClick={props.onTrash}
            />
        </span>
    );
}

export function FileBrowserCrumbs(props: {
    place: BrowserPlace;
    dropTarget: string | null;
    dropWhy: string;
    onPlace: (place: BrowserPlace) => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
}) {
    if (props.place.kind === "comments") {
        return null;
    }
    const { place, dropTarget, dropWhy, onPlace, onDragOver, onDrop } = props;
    const parts = place.kind === "folder"
        ? collapsedCrumbs([{ label: "Session", path: "" }, ...crumbParts(place.path)], 4)
        : [{ label: "Session", path: "" }, { label: placeTitle(place), path: null }];
    return (
        <div className="fb-crumbs" aria-label="Folder">
            {parts.map((crumb, index) => (
                <span key={`${crumb.label}:${crumb.path ?? "gap"}`} className="fb-crumb-gap">
                    {index > 0 && <span aria-hidden="true">/</span>}
                    {crumb.path === null ? (
                        <span className="fb-crumb">{crumb.label}</span>
                    ) : (
                        <Crumb
                            label={crumb.label}
                            path={crumb.path}
                            dropTarget={dropTarget}
                            dropWhy={dropWhy}
                            onPlace={onPlace}
                            onDragOver={onDragOver}
                            onDrop={onDrop}
                        />
                    )}
                </span>
            ))}
        </div>
    );
}

function Crumb(props: {
    label: string;
    path: string;
    dropTarget: string | null;
    dropWhy: string;
    onPlace: (place: BrowserPlace) => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
}) {
    return (
        <button
            type="button"
            className="fb-crumb"
            data-drop={props.dropTarget === props.path}
            title={props.dropTarget === props.path ? props.dropWhy : undefined}
            onClick={() => props.onPlace({ kind: "folder", path: props.path })}
            onDragOver={(event) => props.onDragOver(event, props.path)}
            onDrop={(event) => props.onDrop(event, props.path)}
        >
            {props.label}
        </button>
    );
}

function isSortKey(value: string | undefined): value is Sort["key"] {
    return value === "name" || value === "kind" || value === "size" || value === "modified";
}

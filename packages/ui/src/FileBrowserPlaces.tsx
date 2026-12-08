// The places column, and the select that replaces it in a narrow pane.
import type { DragEvent } from "react";

import { placeId, samePlace, type BrowserPlace, type PlaceItem } from "./file-browser.ts";
import { Icon, type IconName } from "./PaneHead.tsx";

const PLACE_ICON: Record<string, IconName> = {
    recent: "clock",
    documents: "file",
    comments: "comment",
    plumbing: "gear",
};

function iconFor(item: PlaceItem): IconName {
    if (item.place.kind === "folder") {
        return "folder";
    }
    if (item.place.kind === "project") {
        return "projects";
    }
    if (item.place.kind === "code") {
        return "code";
    }
    return PLACE_ICON[item.id] ?? "file";
}

export function FileBrowserPlaces(props: {
    places: PlaceItem[];
    place: BrowserPlace;
    openComments: number;
    dropTarget: string | null;
    dropWhy: string;
    onPlace: (place: BrowserPlace) => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
}) {
    const library = props.places.filter((item) =>
        item.id === "recent" || item.id === "documents" || item.id === "comments");
    const folders = props.places.filter((item) => item.place.kind === "folder");
    const project = props.places.filter((item) => item.place.kind === "project");
    const code = props.places.filter((item) => item.place.kind === "code");
    const spinner = props.places.filter((item) => item.id === "plumbing");
    return (
        <nav className="fb-places" aria-label="Places">
            <PlaceSection label="Library" items={library} {...props} />
            <PlaceSection label="Folders" items={folders} {...props} />
            {project.length > 0 && <PlaceSection label="Project" items={project} {...props} />}
            {code.length > 0 && <PlaceSection label="Code" items={code} {...props} />}
            <PlaceSection label="Spinner" items={spinner} {...props} />
        </nav>
    );
}

function PlaceSection(props: {
    label: string;
    items: PlaceItem[];
    place: BrowserPlace;
    openComments: number;
    dropTarget: string | null;
    dropWhy: string;
    onPlace: (place: BrowserPlace) => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
}) {
    return (
        <div className="fb-place-section">
            <p className="fb-place-label ui-label">{props.label}</p>
            {props.items.map((item) => (
                <PlaceButton key={item.id} item={item} {...props} />
            ))}
        </div>
    );
}

function PlaceButton(props: {
    item: PlaceItem;
    place: BrowserPlace;
    openComments: number;
    dropTarget: string | null;
    dropWhy: string;
    onPlace: (place: BrowserPlace) => void;
    onDragOver: (event: DragEvent, folder: string) => void;
    onDrop: (event: DragEvent, folder: string) => void;
}) {
    const { item, dropTarget, dropWhy } = props;
    const folder = item.place.kind === "folder";
    const dropping = folder && dropTarget === item.place.path;
    const current = samePlace(item.place, props.place);
    return (
        <button
            type="button"
            className="fb-place ui-row"
            data-nested={item.nested}
            data-quiet={item.quiet}
            data-selected={current ? "" : undefined}
            aria-current={current}
            data-drop={dropping}
            title={dropping ? dropWhy : undefined}
            onClick={() => props.onPlace(item.place)}
            onDragOver={folder ? (event) => props.onDragOver(event, item.place.path) : undefined}
            onDrop={folder ? (event) => props.onDrop(event, item.place.path) : undefined}
        >
            <Icon name={iconFor(item)} />
            <span>{item.label}</span>
            {item.id === "comments" && props.openComments > 0 && (
                <span className="ui-badge">{props.openComments}</span>
            )}
        </button>
    );
}

export function FileBrowserPlaceSelect(props: {
    places: PlaceItem[];
    place: BrowserPlace;
    onPlace: (place: BrowserPlace) => void;
}) {
    return (
        <select
            className="fb-place-select"
            aria-label="Place"
            value={placeId(props.place)}
            onChange={(event) => {
                const next = props.places.find((item) => item.id === event.target.value);
                if (next !== undefined) {
                    props.onPlace(next.place);
                }
            }}
        >
            {props.places.map((item) => (
                <option key={item.id} value={item.id}>
                    {item.place.kind === "code"
                        ? `Code · ${item.label}`
                        : item.place.kind === "project"
                            ? `Project · ${item.label}`
                            : item.label}
                </option>
            ))}
        </select>
    );
}

// Selection, rename draft, drag and keyboard for the file browser. The rules live in
// `file-browser.ts`; this file only holds the state the list needs while it is open.
import {
    useEffect, useMemo, useRef, useState,
    type DragEvent, type RefObject,
} from "react";

import {
    session_file_sealed,
    type CodeRepo,
    type LibraryPlace,
    type SessionFileEntry,
} from "@spinner/protocol";

import {
    actionRefusal,
    arrowSelection,
    childCounts,
    dragDropWhy,
    flatPlace,
    pathsToDrag,
    placeItems,
    rowsFor,
    selectGesture,
    selectRows,
    sortRows,
    type BrowserPlace,
    type BrowserRow,
    type Sort,
} from "./file-browser.ts";


export interface BrowserRows {
    places: ReturnType<typeof placeItems>;
    flat: boolean;
    rows: BrowserRow[];
    searching: boolean;
    order: string[];
    kinds: Map<string, "file" | "dir">;
    one: string | null;
}

export function useBrowserRows(
    entries: SessionFileEntry[] | undefined,
    place: BrowserPlace,
    query: string,
    sort: Sort,
    selected: readonly string[],
    repos: readonly CodeRepo[],
    library?: LibraryPlace | undefined,
): BrowserRows {
    const all = entries ?? [];
    const counts = useMemo(() => childCounts(all), [all]);
    const places = useMemo(() => placeItems(all, repos, library), [all, repos, library]);
    const rows = useMemo(
        () => sortRows(rowsFor(all, place, query, counts), sort),
        [all, place, query, counts, sort],
    );
    const order = rows.map((row) => row.entry.path);
    const kinds = new Map(rows.map((row) => [row.entry.path, row.entry.kind] as const));
    const one = selected.length === 1 ? selected[0] ?? null : null;
    return {
        places,
        flat: flatPlace(place, query),
        rows,
        searching: query.trim() !== "",
        order,
        kinds,
        one,
    };
}

export function useScrollSelection(
    list: RefObject<HTMLDivElement | null>,
    one: string | null,
    scrollToken: number,
    present: boolean,
): void {
    useEffect(() => {
        if (one === null) {
            return;
        }
        const node = list.current?.querySelector(`[data-path="${CSS.escape(one)}"]`);
        if (node instanceof HTMLElement) {
            node.scrollIntoView({ block: "nearest" });
        }
    }, [list, scrollToken, one, present]);
}

export interface DraftEdit {
    draft: "" | "folder" | string;
    draftValue: string;
    editRef: RefObject<HTMLInputElement | null>;
    setDraft: (next: "" | "folder" | string) => void;
    setDraftValue: (next: string) => void;
    beginRename: (path?: string) => void;
    beginFolder: () => void;
    commitDraft: () => void;
}

export function useDraftEdit(
    place: BrowserPlace,
    selected: readonly string[],
    kinds: ReadonlyMap<string, "file" | "dir">,
    one: string | null,
    onRename: (path: string, name: string) => void,
    onNewFolder: (path: string) => void,
    closeMenu: () => void,
): DraftEdit {
    const [draft, setDraft] = useState<"" | "folder" | string>("");
    const [draftValue, setDraftValue] = useState("");
    const editRef = useRef<HTMLInputElement | null>(null);
    const draftRef = useRef(draft);
    draftRef.current = draft;
    useEffect(() => {
        const input = editRef.current;
        if (input === null || draft === "") {
            return;
        }
        const dot = input.value.lastIndexOf(".");
        const end = draft === "folder" || dot <= 0 ? input.value.length : dot;
        input.focus();
        input.setSelectionRange(0, end);
    }, [draft]);
    const beginRename = (path?: string) => {
        const target = path ?? one;
        const paths = path === undefined ? selected : [path];
        if (target === null || actionRefusal(paths, kinds, "rename") !== null) {
            return;
        }
        setDraft(target);
        setDraftValue(target.slice(target.lastIndexOf("/") + 1));
        closeMenu();
    };
    const beginFolder = () => {
        if (place.kind !== "folder" || session_file_sealed(place.path)) {
            return;
        }
        setDraft("folder");
        setDraftValue("");
        closeMenu();
    };
    const commitDraft = () => {
        const mode = draftRef.current;
        if (mode === "") {
            return;
        }
        draftRef.current = "";
        setDraft("");
        const name = draftValue.trim();
        if (name === "") {
            return;
        }
        if (mode === "folder") {
            const path = place.path === "" ? name : `${place.path}/${name}`;
            onNewFolder(path);
            return;
        }
        onRename(mode, name);
    };
    return {
        draft, draftValue, editRef, setDraft, setDraftValue,
        beginRename, beginFolder, commitDraft,
    };
}

export interface FileDrag {
    dropTarget: string | null;
    dropWhy: string;
    draggingPaths: readonly string[];
    dragStart: (event: DragEvent, path: string) => void;
    dragEnd: () => void;
    overFolder: (event: DragEvent, folder: string) => void;
    dropOn: (event: DragEvent, folder: string) => void;
}

export function useFileDrag(
    selected: readonly string[],
    onMove: (from: string[], folder: string) => void,
    onDropFiles: (folder: string, files: File[]) => void,
): FileDrag {
    const ghost = useRef<HTMLElement | null>(null);
    const dragging = useRef<string[]>([]);
    const [dropTarget, setDropTarget] = useState<string | null>(null);
    const [dropWhy, setDropWhy] = useState("");
    const [draggingPaths, setDraggingPaths] = useState<readonly string[]>([]);
    const dragStart = (event: DragEvent, path: string) => {
        const paths = pathsToDrag(selected, path);
        dragging.current = paths;
        event.dataTransfer.setData("application/x-spinner-files", JSON.stringify(paths));
        event.dataTransfer.effectAllowed = "move";
        const node = document.createElement("div");
        node.className = "fb-drag-ghost";
        node.textContent = `${paths.length} items`;
        document.body.append(node);
        event.dataTransfer.setDragImage(node, 8, 8);
        ghost.current = node;
        setDraggingPaths(paths);
    };
    const overFolder = (event: DragEvent, folder: string) => {
        event.preventDefault();
        event.stopPropagation();
        const from = dragging.current.length > 0 ? dragging.current : selected;
        const why = dragDropWhy(from, folder, event.dataTransfer.types.includes("Files"));
        event.dataTransfer.dropEffect = why === "" ? "move" : "none";
        setDropTarget(folder);
        setDropWhy(why);
    };
    const dropOn = (event: DragEvent, folder: string) => {
        event.preventDefault();
        event.stopPropagation();
        const files = [...event.dataTransfer.files];
        setDropTarget(null);
        if (files.length > 0) {
            if (!session_file_sealed(folder)) {
                onDropFiles(folder, files);
            }
            return;
        }
        const from = dragging.current;
        if (dragDropWhy(from, folder, false) === "" && from.length > 0) {
            onMove(from, folder);
        }
    };
    return {
        dropTarget,
        dropWhy,
        dragStart,
        draggingPaths,
        dragEnd: () => {
            ghost.current?.remove();
            setDraggingPaths([]);
        },
        overFolder,
        dropOn,
    };
}

function typingTarget(target: EventTarget | null): boolean {
    return target instanceof HTMLElement && (
        target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
    );
}

/**
 * Whether a key pressed on `target` is the file browser's. The listener is on the window,
 * so a key reaches it from anywhere: it is the browser's when the focus is inside the
 * browser, or on nothing while the browser is on screen. A key on a button of another
 * panel is that panel's: before this rule, Down and Enter on any focused button moved the
 * Library's selection and opened its file, and the button never got its Enter.
 */
export function keyBelongs(root: HTMLElement | null, target: EventTarget | null): boolean {
    if (root === null || root.offsetParent === null) {
        return false;
    }
    if (target instanceof Node && root.contains(target)) {
        return true;
    }
    return target === root.ownerDocument.body;
}

export function useBrowserKeys(args: {
    /** The browser's own element: the keys are its while the focus is in it. */
    scope: { readonly current: HTMLElement | null };
    selected: readonly string[];
    order: readonly string[];
    kinds: ReadonlyMap<string, "file" | "dir">;
    one: string | null;
    rows: readonly BrowserRow[];
    onSelection: (selected: string[], anchor: string | null) => void;
    onTrash: (paths: string[]) => void;
    confirmOpen: boolean;
    onCancelConfirm: () => void;
    onUndo: (() => void) | undefined;
    beginRename: () => void;
    setDraft: (next: "") => void;
    menuOpen: boolean;
    setMenu: (menu: null) => void;
    cursor: string | null;
    openRow: (row: BrowserRow) => void;
}): void {
    const {
        scope, selected, order, kinds, one, rows, onSelection, onTrash,
        confirmOpen, onCancelConfirm, onUndo,
        beginRename, setDraft, menuOpen, setMenu, cursor, openRow,
    } = args;
    useEffect(() => {
        const keys = (event: globalThis.KeyboardEvent) => {
            if (typingTarget(event.target) || !keyBelongs(scope.current, event.target)) {
                return;
            }
            if (confirmOpen) {
                if (event.key === "Escape") {
                    event.preventDefault();
                    onCancelConfirm();
                }
                return;
            }
            const undo = (event.metaKey || event.ctrlKey)
                && event.key.toLowerCase() === "z"
                && !event.shiftKey;
            if (undo) {
                if (onUndo !== undefined) {
                    event.preventDefault();
                    onUndo();
                }
                return;
            }
            if (event.key === "Escape") {
                if (menuOpen) {
                    setMenu(null);
                    return;
                }
                setDraft("");
                onSelection([], null);
                return;
            }
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
                event.preventDefault();
                onSelection([...order], order[0] ?? null);
                return;
            }
            if (event.key === "F2") {
                event.preventDefault();
                beginRename();
                return;
            }
            if (event.key === "Backspace" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (actionRefusal(selected, kinds, "trash") === null) {
                    onTrash([...selected]);
                }
                return;
            }
            if (event.key === "Enter" && one !== null) {
                const row = rows.find((item) => item.entry.path === one);
                if (row !== undefined) {
                    event.preventDefault();
                    openRow(row);
                }
                return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (one === null && cursor !== null && order.includes(cursor)) {
                    onSelection([cursor], cursor);
                    return;
                }
                const step = event.key === "ArrowDown" ? 1 : -1;
                const next = arrowSelection(order, one, step);
                if (next !== null) {
                    onSelection([next], next);
                }
            }
        };
        window.addEventListener("keydown", keys);
        return () => window.removeEventListener("keydown", keys);
    });
}

export function choosePath(
    order: readonly string[],
    selected: readonly string[],
    anchor: string | null,
    path: string,
    event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
    onSelection: (selected: string[], anchor: string | null) => void,
): void {
    const gesture = selectGesture(event.shiftKey, event.metaKey, event.ctrlKey);
    const next = selectRows(order, selected, anchor, path, gesture);
    onSelection(next.selected, next.anchor);
}

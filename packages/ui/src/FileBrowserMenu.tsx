// The row context menu. It closes on a press outside itself.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { actionRefusal, clampMenu, folderReason, type BrowserPlace } from "./file-browser.ts";
import { Tool } from "./FileBrowserToolbar.tsx";

export function FileBrowserMenu(props: {
    x: number;
    y: number;
    bounds: DOMRect | null;
    place: BrowserPlace;
    selected: readonly string[];
    kinds: ReadonlyMap<string, "file" | "dir">;
    one: string | null;
    onClose: () => void;
    onFolder: () => void;
    onRename: () => void;
    onTrash: () => void;
    onReveal: () => void;
    onDownload: () => void;
    onCopy: () => void;
}) {
    const node = useRef<HTMLDivElement | null>(null);
    const close = useRef(props.onClose);
    close.current = props.onClose;
    const [at, setAt] = useState({ x: props.x, y: props.y });
    useLayoutEffect(() => {
        const menu = node.current;
        const bounds = props.bounds;
        if (menu === null || bounds === null) {
            setAt({ x: props.x, y: props.y });
            return;
        }
        setAt(clampMenu(
            props.x, props.y, menu.offsetWidth, menu.offsetHeight,
            bounds, 8,
        ));
    }, [props.bounds, props.x, props.y]);
    useEffect(() => {
        const onPointer = () => close.current();
        window.addEventListener("pointerdown", onPointer);
        return () => window.removeEventListener("pointerdown", onPointer);
    }, []);
    const { selected, kinds } = props;
    return (
        <div
            className="fb-menu ui-menu"
            ref={node}
            style={{ left: at.x, top: at.y }}
            role="menu"
            onPointerDown={(event) => event.stopPropagation()}
        >
            <Tool label="New folder" reason={folderReason(props.place)} onClick={props.onFolder} />
            <Tool
                label="Rename"
                reason={actionRefusal(selected, kinds, "rename")}
                onClick={props.onRename}
            />
            <Tool
                label="Move to trash"
                reason={actionRefusal(selected, kinds, "trash")}
                onClick={() => {
                    props.onClose();
                    props.onTrash();
                }}
            />
            <Tool
                label="Show in Finder"
                reason={actionRefusal(selected, kinds, "reveal")}
                onClick={() => {
                    props.onClose();
                    if (props.one !== null) {
                        props.onReveal();
                    }
                }}
            />
            <Tool
                label="Download"
                reason={actionRefusal(selected, kinds, "download")}
                onClick={() => {
                    props.onClose();
                    if (props.one !== null) {
                        props.onDownload();
                    }
                }}
            />
            <Tool
                label="Copy path"
                reason={actionRefusal(selected, kinds, "copy")}
                onClick={() => {
                    props.onClose();
                    props.onCopy();
                }}
            />
        </div>
    );
}

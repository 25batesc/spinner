// The slim head of an open file: back to the library, breadcrumbs, the title, and the
// actions as icon buttons. The outline is a popover here; a wide pane shows it as a column.
import type { ReactNode } from "react";

import { sendDraftsLabel } from "./comment-review.ts";
import { IconButton } from "./PaneHead.tsx";
import type { OutlineItem } from "./SessionFileDoc.tsx";
import { useMenu } from "./useMenu.ts";

export interface Crumb {
    label: string;
    folder: string;
}

export interface ReaderHeadProps {
    title: string;
    crumbs: Crumb[];
    facts: string;
    note: string;
    noteBad: boolean;
    treeShown: boolean;
    editing: boolean;
    markdown: boolean;
    raw: boolean;
    wrap: boolean;
    showWrap: boolean;
    stale: boolean;
    canAct: boolean;
    /** False when comments are off (main checkout or project page); defaults to canAct. */
    canComment?: boolean | undefined;
    canEdit: boolean;
    /** Unsent draft comments on this file; when positive, shows the send control in the head. */
    draftCount?: number | undefined;
    onSendDrafts?: (() => void) | undefined;
    outline: OutlineItem[];
    /** Optional quiet line rendered below `facts` inside `.sf-top`. */
    extra?: ReactNode | undefined;
    onBack: () => void;
    onTree: () => void;
    onCrumb: (folder: string) => void;
    onRaw: () => void;
    onWrap: () => void;
    onReload: () => void;
    onComment: () => void;
    onEdit: () => void;
    onCancel: () => void;
    onSave: () => void;
    onCopy: () => void;
    onReveal: () => void;
    onDownload: () => void;
    onJump: (item: OutlineItem) => void;
}

function OutlineList(props: { items: OutlineItem[]; onJump: (item: OutlineItem) => void }) {
    return (
        <div className="sf-outline">
            <p className="sf-label ui-label">On this page</p>
            {props.items.map((item) => (
                <button
                    key={item.index}
                    type="button"
                    className="sf-outline-item ui-menu-item"
                    style={{ paddingLeft: `${4 + (item.level - 1) * 10}px` }}
                    onClick={() => props.onJump(item)}
                >
                    {item.text}
                </button>
            ))}
        </div>
    );
}

export function ReaderHead(props: ReaderHeadProps) {
    const menu = useMenu<HTMLDivElement>();
    const outline = props.outline.length > 1;
    return (
        <div className="sf-top">
            <header className="sf-head ui-toolbar">
                <IconButton icon="back" label="Back to the folder" onClick={props.onBack} />
                <IconButton
                    icon="panel-left"
                    label={`${props.treeShown ? "Hide" : "Show"} the file list (\\)`}
                    active={props.treeShown}
                    onClick={props.onTree}
                />
                <span className="sf-identity">
                    {props.crumbs.length > 0 && (
                        <span className="sf-crumbs">
                            {props.crumbs.map((crumb) => (
                                <button
                                    key={crumb.folder}
                                    type="button"
                                    className="sf-crumb"
                                    onClick={() => props.onCrumb(crumb.folder)}
                                >
                                    {crumb.label}
                                </button>
                            ))}
                        </span>
                    )}
                    <span className="sf-title" title={props.title}>{props.title}</span>
                </span>
                {props.note !== "" && (
                    <span
                        className={props.noteBad
                            ? "ui-notice ui-notice-fail sf-note"
                            : "sf-note"}
                        title={props.note}
                    >
                        {props.note}
                    </span>
                )}
                {props.editing ? (
                    <span className="sf-actions">
                        <IconButton icon="close" label="Cancel the edit" onClick={props.onCancel} />
                        <IconButton
                            icon="check"
                            label="Save the file (⌘S)"
                            onClick={props.onSave}
                        />
                    </span>
                ) : (
                    <span className="sf-actions">
                        {(props.draftCount ?? 0) > 0 && props.onSendDrafts !== undefined && (
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary sf-send-review"
                                onClick={props.onSendDrafts}
                            >
                                {sendDraftsLabel(props.draftCount ?? 0, "file")}
                            </button>
                        )}
                        {props.stale && (
                            <IconButton
                                icon="reload"
                                label="The file changed on disk; reload it"
                                onClick={props.onReload}
                            />
                        )}
                        {outline && (
                            <span className="sf-outline-anchor" ref={menu.ref}>
                                <IconButton
                                    icon="list"
                                    label="On this page"
                                    active={menu.open}
                                    onClick={menu.toggle}
                                />
                                {menu.open && (
                                    <div className="sf-pop ui-menu">
                                        <OutlineList
                                            items={props.outline}
                                            onJump={(item) => {
                                                props.onJump(item);
                                                menu.close();
                                            }}
                                        />
                                    </div>
                                )}
                            </span>
                        )}
                        {props.markdown && (
                            <IconButton
                                icon="devtools"
                                label={props.raw ? "Show the rendered file" : "Show the source"}
                                active={props.raw}
                                onClick={props.onRaw}
                            />
                        )}
                        {props.showWrap && (
                            <IconButton
                                icon="wrap"
                                label={props.wrap ? "Scroll long lines" : "Wrap long lines"}
                                active={props.wrap}
                                onClick={props.onWrap}
                            />
                        )}
                        {(props.canComment ?? props.canAct) && (
                            <IconButton
                                icon="comment"
                                label="Comment on the selected text, or on the file"
                                onClick={props.onComment}
                            />
                        )}
                        {props.canEdit && (
                            <IconButton icon="edit" label="Edit the file" onClick={props.onEdit} />
                        )}
                        {props.canAct && (
                            <IconButton
                                icon="copy"
                                label="Copy the file's text"
                                onClick={props.onCopy}
                            />
                        )}
                        <IconButton
                            icon="folder"
                            label="Show the file in the file manager"
                            onClick={props.onReveal}
                        />
                        <IconButton
                            icon="download"
                            label="Copy the file to the Downloads folder"
                            onClick={props.onDownload}
                        />
                    </span>
                )}
            </header>
            {props.facts !== "" && <p className="sf-facts">{props.facts}</p>}
            {props.extra}
        </div>
    );
}

export function OutlineColumn(props: {
    items: OutlineItem[];
    onJump: (item: OutlineItem) => void;
}) {
    return (
        <div className="sf-outline-col">
            <OutlineList items={props.items} onJump={props.onJump} />
        </div>
    );
}

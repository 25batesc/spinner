// The library of a session, and the same sections in the reader's drawer. The parent holds
// the listing, the filter and what is open; the grouping lives in `session-files.ts`.
import { useState, type ReactNode, type RefObject } from "react";

import type { SessionFileEntry } from "@spinner/protocol";

import { Icon, IconButton } from "./PaneHead.tsx";
import type { IconName } from "./PaneHead.tsx";
import { ALL_COMMENTS, SESSION_NAMES, Tree } from "./SessionFileTree.tsx";
import {
    ageLabel,
    documentGroups,
    fileKind,
    fileTag,
    fileTitle,
    fileTree,
    filterEntries,
    foldedRows,
    folderOf,
    plumbingEntries,
    recentFiles,
    workingEntries,
    type FileKind,
} from "./session-files.ts";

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

export interface SessionFilesHomeProps {
    entries: SessionFileEntry[] | undefined;
    error: string | null;
    truncated: boolean;
    query: string;
    onQuery: (query: string) => void;
    filterRef: RefObject<HTMLInputElement | null>;
    shown: string | null;
    toggled: Record<string, boolean>;
    counts: Record<string, number>;
    openComments: number;
    now: Date;
    /** The drawer is the same library, denser, with a close control. */
    drawer: boolean;
    onPick: (path: string) => void;
    onToggle: (path: string, open: boolean) => void;
    onReveal: () => void;
    onClose?: (() => void) | undefined;
}

function DocRow(props: {
    path: string;
    mtime: string;
    folder: string;
    count: number;
    now: Date;
    onPick: (path: string) => void;
}) {
    const { path, folder, count, now, onPick } = props;
    const tag = fileTag(path);
    return (
        <li>
            <button
                type="button"
                className="sf-lib-row"
                data-path={path}
                title={path}
                onClick={() => onPick(path)}
            >
                <Icon name={KIND_ICON[fileKind(path)]} />
                <span className="sf-lib-text">
                    <span className="sf-lib-title">
                        {fileTitle(path)}
                        {tag !== "" && <span className="sf-lib-tag">{tag}</span>}
                    </span>
                    {folder !== "" && <span className="sf-lib-folder">{folder}</span>}
                </span>
                <span className="sf-lib-end">
                    {count > 0 && <span className="pill pill-accent">{count}</span>}
                    <span className="sf-meta">{ageLabel(props.mtime, now)}</span>
                </span>
            </button>
        </li>
    );
}

function Fold(props: {
    title: string;
    count: number;
    open: boolean;
    onToggle: () => void;
    children: ReactNode;
}) {
    return (
        <section className="sf-section">
            <button
                type="button"
                className="sf-fold"
                aria-expanded={props.open}
                onClick={props.onToggle}
            >
                <span className="sf-twist" aria-hidden="true">{props.open ? "▾" : "▸"}</span>
                <span>{props.title}</span>
                <span className="sf-meta">{props.count}</span>
            </button>
            {props.open && props.children}
        </section>
    );
}

export function SessionFilesHome(props: SessionFilesHomeProps) {
    const { entries, query, shown, now, counts, onPick } = props;
    const [foldersOpen, setFoldersOpen] = useState<Record<string, boolean>>({});
    const [workingOpen, setWorkingOpen] = useState(false);
    const [sessionOpen, setSessionOpen] = useState(false);
    const all = entries ?? [];
    const filtering = query.trim() !== "";
    const filtered = filterEntries(all, query);
    const recent = recentFiles(filtered);
    const groups = documentGroups(filtered);
    const working = fileTree(workingEntries(filtered));
    const session = fileTree(plumbingEntries(filtered));
    const workingCount = working.reduce((sum, node) => sum + node.files, 0);
    const sessionCount = session.reduce(
        (sum, node) => sum + (node.kind === "dir" ? node.files : 1), 0);
    const quiet = entries !== undefined && groups.length === 0 && workingCount === 0;
    const showWorking = filtering ? working.length > 0 : workingOpen;
    const showSession = filtering ? session.length > 0 : sessionOpen;

    return (
        <div className={props.drawer ? "sf-drawer" : "sf-home"} data-compact={props.drawer}>
            <div className="sf-library">
                <div className="sf-filter">
                    <input
                        ref={props.filterRef}
                        type="search"
                        aria-label="Filter the files"
                        placeholder="Find a file"
                        value={query}
                        onChange={(event) => props.onQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") {
                                props.onQuery("");
                                event.currentTarget.blur();
                            }
                        }}
                    />
                    {props.drawer && props.onClose !== undefined && (
                        <IconButton
                            icon="close"
                            label="Close the file list"
                            onClick={props.onClose}
                        />
                    )}
                    <IconButton
                        icon="folder"
                        label="Show the session folder in the file manager"
                        onClick={props.onReveal}
                    />
                </div>
                <button
                    type="button"
                    className="sf-lib-row"
                    aria-pressed={shown === ALL_COMMENTS}
                    onClick={() => onPick(ALL_COMMENTS)}
                >
                    <Icon name="comment" />
                    <span className="sf-lib-text">
                        <span className="sf-lib-title">Comments</span>
                    </span>
                    {props.openComments > 0 && (
                        <span className="pill pill-accent">{props.openComments}</span>
                    )}
                </button>
                {entries === undefined && props.error === null && (
                    <p className="muted sf-empty">Loading…</p>
                )}
                {props.error !== null && <p className="needs-human">{props.error}</p>}
                {quiet && !filtering && (
                    <p className="sf-calm">Documents the agents write will appear here.</p>
                )}
                {filtering && recent.length === 0 && groups.length === 0
                    && working.length === 0 && session.length === 0 && (
                    <p className="muted sf-empty">No file matches.</p>
                )}
                {recent.length > 0 && (
                    <section className="sf-section">
                        <h2 className="sf-label">Recent</h2>
                        <ul className="sf-lines">
                            {recent.map((item) => (
                                <DocRow
                                    key={item.path}
                                    path={item.path}
                                    mtime={item.mtime}
                                    folder={folderOf(item.path)}
                                    count={counts[item.path] ?? 0}
                                    now={now}
                                    onPick={onPick}
                                />
                            ))}
                        </ul>
                    </section>
                )}
                {groups.length > 0 && (
                    <section className="sf-section">
                        <h2 className="sf-label">Documents</h2>
                        {groups.map((group) => {
                            const open = foldersOpen[group.folder] === true;
                            const rows = foldedRows(group.files, open);
                            const folder = group.folder === "" ? "Session folder" : group.folder;
                            return (
                                <div key={group.folder} className="sf-group">
                                    <h3 className="sf-group-name">
                                        <span>{folder}</span>
                                        <span className="sf-meta">{group.files.length}</span>
                                    </h3>
                                    <ul className="sf-lines">
                                        {rows.map((item) => (
                                            <DocRow
                                                key={item.path}
                                                path={item.path}
                                                mtime={item.mtime}
                                                folder=""
                                                count={counts[item.path] ?? 0}
                                                now={now}
                                                onPick={onPick}
                                            />
                                        ))}
                                    </ul>
                                    {rows.length < group.files.length && (
                                        <button
                                            type="button"
                                            className="link sf-more"
                                            onClick={() => setFoldersOpen((old) => ({
                                                ...old, [group.folder]: true,
                                            }))}
                                        >
                                            show all {group.files.length}
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </section>
                )}
                {working.length > 0 && (
                    <Fold
                        title="Working files"
                        count={workingCount}
                        open={showWorking}
                        onToggle={() => {
                            if (!filtering) {
                                setWorkingOpen((old) => !old);
                            }
                        }}
                    >
                        <Tree
                            nodes={working}
                            depth={0}
                            shown={shown}
                            allOpen={filtering}
                            toggled={props.toggled}
                            counts={counts}
                            now={now}
                            onPick={onPick}
                            onToggle={props.onToggle}
                        />
                    </Fold>
                )}
                {session.length > 0 && (
                    <Fold
                        title="Session"
                        count={sessionCount}
                        open={showSession}
                        onToggle={() => {
                            if (!filtering) {
                                setSessionOpen((old) => !old);
                            }
                        }}
                    >
                        <Tree
                            nodes={session}
                            depth={0}
                            shown={shown}
                            allOpen={filtering}
                            toggled={props.toggled}
                            counts={counts}
                            now={now}
                            names={SESSION_NAMES}
                            onPick={onPick}
                            onToggle={props.onToggle}
                        />
                    </Fold>
                )}
                {props.truncated && (
                    <p className="muted sf-empty">The folder has more files than the list shows.</p>
                )}
            </div>
        </div>
    );
}

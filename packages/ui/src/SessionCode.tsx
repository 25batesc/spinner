// The Library's `Code` root (a trial; the operator, 2026-12-07: "it makes me want to peak
// into the code and see the repo structure and view the models"): a repo worktree of the
// session, read-only, as it is on disk now. A tree that reads one directory per request, a
// reader, and the comment threads beside it. Spinner shows the code and takes comments on
// its lines; `Open in VS Code` is the way out for everything else. The tree and the changed
// list are read on open, on Refresh, and when the session's own events say a worktree
// changed (`worktreeState`); there is no timer. The pure rules are in `code-view.ts`.
import { useEffect, useMemo, useRef, useState } from "react";

import type { CodeRepo, Comment } from "@spinner/protocol";

import { CodeReader } from "./CodeReader.tsx";
import {
    changedRows,
    changedSummary,
    changeMarks,
    changeTitle,
    codeRows,
    commentsOnCode,
    dirsAbove,
    fileFacts,
    fileNote,
    lineInView,
    openCodeCounts,
    placeThreads,
    rangeOf,
    selectionLabel,
    sourceLines,
    threadPlace,
    type CodeRow,
    type CodeTarget,
    type LineRange,
    type LineSelection,
    type LoadedDir,
} from "./code-view.ts";
import { IconButton } from "./PaneHead.tsx";
import {
    codeImageUrl,
    fetchCodeChanged,
    fetchCodeDir,
    fetchCodeFile,
    openInEditor,
    postComment,
    useLoaded,
} from "./remote.ts";
import { FileAside } from "./SessionFileAside.tsx";
import { Composer } from "./SessionFileDoc.tsx";
import { StateMark } from "./StateMark.tsx";

import "./code-view.css";

export interface SessionCodeProps {
    dir: string;
    /** The session's repos that have a worktree. */
    repos: readonly CodeRepo[];
    /** True when the daemon's machine can open VS Code; the control is not drawn otherwise. */
    vscode: boolean;
    /** The place to show. `seq` moves with each ask, so the same place can be asked twice. */
    target: CodeTarget & { seq: number };
    /** Every comment of the session. */
    comments: readonly Comment[];
    agents: string[];
    /** `worktreeState` of the session's view. */
    state: string;
    /** Back to the Library. */
    onClose: () => void;
    /** He moved to another place here: the app's address follows. */
    onTarget: (target: CodeTarget) => void;
    /** Refresh: what is known of the session's paths is read again too. */
    onRefresh: () => void;
}

/** Under this width the view shows the tree or the file, not both (`code-view.css`). */
const NARROW_PX = 640;
/** How long `opened in VS Code` stays in the head. */
const NOTE_SHOWN_MS = 4000;

function reason(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

function TreeRow(props: {
    row: CodeRow;
    shown: string | null;
    count: number;
    /** False in `changed only`, where every directory is open. */
    folds: boolean;
    onPick: (row: CodeRow) => void;
}) {
    const { row, shown, count, folds } = props;
    if (row.kind === "note") {
        return (
            <li role="none">
                <p className="cv-tree-note" style={{ paddingLeft: `${8 + row.depth * 14}px` }}>
                    {row.name}
                </p>
            </li>
        );
    }
    const dir = row.kind === "dir";
    const changed = row.change !== null || row.changedUnder > 0;
    return (
        <li role="treeitem" aria-level={row.depth + 1} aria-expanded={dir ? row.open : undefined}>
            <button
                type="button"
                className="sf-row ui-row"
                style={{ paddingLeft: `${8 + row.depth * 14}px` }}
                data-path={row.path}
                data-kind={row.kind}
                data-changed={changed ? "" : undefined}
                aria-pressed={dir ? undefined : row.path === shown}
                data-selected={row.path === shown ? "" : undefined}
                title={row.path}
                onClick={() => (dir && !folds ? undefined : props.onPick(row))}
            >
                <span className="sf-twist" aria-hidden="true">
                    {dir ? (row.open ? "▾" : "▸") : ""}
                </span>
                <span className="sf-name">{row.name}</span>
                {count > 0 && <span className="ui-badge">{count}</span>}
                {changed && <StateMark state="plain" size={10} title={changeTitle(row)} />}
            </button>
        </li>
    );
}

/** The directories of one worktree read so far, and the reads that fill them. */
function useCodeDirs(dir: string, repo: string, open: Record<string, boolean>, readKey: string) {
    const [dirs, setDirs] = useState<Record<string, LoadedDir>>({});
    const asked = useRef<{ key: string; paths: Set<string> }>({ key: "", paths: new Set() });
    useEffect(() => setDirs({}), [dir, repo]);
    useEffect(() => {
        const key = `${dir}#${repo}#${readKey}`;
        if (asked.current.key !== key) {
            asked.current = { key, paths: new Set() };
        }
        const round = asked.current;
        const wanted = ["", ...Object.keys(open).filter((path) => open[path] === true)];
        for (const path of wanted) {
            if (round.paths.has(path)) {
                continue;
            }
            round.paths.add(path);
            const put = (loaded: LoadedDir) => {
                // An answer for a worktree or a read that is no longer shown is dropped.
                if (asked.current === round) {
                    setDirs((old) => ({ ...old, [path]: loaded }));
                }
            };
            fetchCodeDir(dir, repo, path).then(
                (body) => put({ entries: body.entries, more: body.more }),
                (failure: unknown) => put({ error: reason(failure) }),
            );
        }
    }, [dir, repo, open, readKey]);
    return dirs;
}

export function SessionCode(props: SessionCodeProps) {
    const { dir, repos, vscode, target, comments, agents, state } = props;
    const [repo, setRepo] = useState(target.repo);
    const [picked, setPicked] = useState<string | null>(null);
    const [focusDir, setFocusDir] = useState<string | null>(null);
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const [changedOnly, setChangedOnly] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const [selection, setSelection] = useState<LineSelection | null>(null);
    const [composing, setComposing] = useState<LineRange | null>(null);
    const [reveal, setReveal] = useState<(LineRange & { seq: number }) | null>(null);
    const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
    const root = useRef<HTMLDivElement | null>(null);
    const scroller = useRef<HTMLElement | null>(null);
    const tree = useRef<HTMLElement | null>(null);

    // The text under a selection or a comment box must not shift: the file is read again
    // once he lets go.
    const frozen = selection !== null || composing !== null;
    const liveKey = `${state}#${refresh}`;
    const [fileKey, setFileKey] = useState(liveKey);
    useEffect(() => {
        if (!frozen) {
            setFileKey(liveKey);
        }
    }, [liveKey, frozen]);

    const dirs = useCodeDirs(dir, repo, open, liveKey);
    const changed = useLoaded(`${dir}#code-changed#${repo}#${liveKey}`, (signal) =>
        fetchCodeChanged(dir, repo, signal));
    const loaded = useLoaded(`${dir}#code-file#${repo}#${picked ?? ""}#${fileKey}`, (signal) =>
        picked === null ? Promise.resolve(undefined) : fetchCodeFile(dir, repo, picked, signal));
    const held = loaded.value;
    const file = held?.repo === repo && held.path === picked ? held : undefined;
    const lines = useMemo(() => (file === undefined ? [] : sourceLines(file.text)), [file]);
    const files = useMemo(() => changed.value?.files ?? [], [changed.value]);
    const marks = useMemo(() => changeMarks(files), [files]);
    const rows = useMemo(
        () => (changedOnly ? changedRows(files) : codeRows(dirs, open, marks)),
        [changedOnly, files, dirs, open, marks],
    );
    const counts = useMemo(() => openCodeCounts(comments, repo), [comments, repo]);
    const threads = useMemo(
        () => placeThreads(picked === null ? [] : commentsOnCode(comments, repo, picked), lines),
        [comments, repo, picked, lines],
    );
    const places = useMemo(
        () => Object.fromEntries(threads.map((thread) => [thread.comment.id, threadPlace(thread)])),
        [threads],
    );

    const show = (next: CodeTarget, seq: number) => {
        const sameRepo = next.repo === repo;
        setRepo(next.repo);
        setNote(null);
        setComposing(null);
        setOpen((old) => {
            const above = dirsAbove(next.path);
            const opened = next.kind === "dir" && next.path !== "" ? [...above, next.path] : above;
            const added = Object.fromEntries(opened.map((path) => [path, true]));
            return { ...(sameRepo ? old : {}), ...added };
        });
        if (next.kind === "dir") {
            // A directory shows in the tree; a narrow pane has room for the tree alone.
            setFocusDir(next.path === "" ? null : next.path);
            if (!sameRepo || (root.current?.clientWidth ?? NARROW_PX) < NARROW_PX) {
                setPicked(null);
                setSelection(null);
            }
            return;
        }
        setFocusDir(null);
        setPicked(next.path);
        const range = next.first === null
            ? null
            : { first: next.first, last: next.last ?? next.first };
        setSelection(range === null ? null : { anchor: range.first, focus: range.last });
        setReveal(range === null ? null : { ...range, seq });
        if (range === null) {
            scroller.current?.scrollTo({ top: 0 });
        }
    };
    useEffect(() => show(target, target.seq), [target.seq]);
    useEffect(() => {
        if (note === null || note.bad) {
            return;
        }
        const timer = window.setTimeout(() => setNote(null), NOTE_SHOWN_MS);
        return () => window.clearTimeout(timer);
    }, [note]);
    // The row a link named scrolls into the tree's view once its directory was read.
    const marked = picked ?? focusDir;
    useEffect(() => {
        if (marked !== null) {
            tree.current?.querySelector(`[data-path="${CSS.escape(marked)}"]`)
                ?.scrollIntoView({ block: "nearest" });
        }
    }, [marked, rows.length]);

    const go = (next: CodeTarget) => {
        show(next, Date.now());
        props.onTarget(next);
    };
    const pick = (row: CodeRow) => {
        if (row.kind === "dir") {
            setOpen((old) => ({ ...old, [row.path]: !row.open }));
        } else if (row.kind === "file") {
            go({ repo, path: row.path, kind: "file", first: null, last: null });
        }
    };
    const back = () => {
        const narrow = (root.current?.clientWidth ?? NARROW_PX) < NARROW_PX;
        if (picked !== null && narrow) {
            go({ repo, path: "", kind: "dir", first: null, last: null });
        } else {
            props.onClose();
        }
    };
    const act = (work: Promise<void>, done: string) => {
        work.then(
            () => setNote({ text: done, bad: false }),
            (failure: unknown) => setNote({ text: reason(failure), bad: true }),
        );
    };
    const openEditor = (path: string) => {
        const top = scroller.current?.scrollTop ?? 0;
        const height = scroller.current?.querySelector(".cv-row")?.getBoundingClientRect().height;
        const line = selection === null
            ? lineInView(top, height ?? 0, lines.length)
            : rangeOf(selection).first;
        const request = path === "" ? { repo, path } : { repo, path, line };
        act(openInEditor(dir, request), "opened in VS Code");
    };
    const compose = () => {
        if (selection !== null && file?.kind === "text") {
            setComposing(rangeOf(selection));
        }
    };
    const sendComment = async (agent: string, text: string) => {
        if (composing === null || picked === null) {
            return;
        }
        // The daemon reads the quote, the commit and the flag from the worktree itself.
        const anchor = {
            kind: "code" as const, repo, path: picked, first: composing.first,
            last: composing.last, quote: "", commit: null, dirty: false,
        };
        await postComment(dir, { agent, text, anchor });
        setComposing(null);
        setSelection(null);
        window.getSelection()?.removeAllRanges();
    };
    const showThread = (comment: Comment) => {
        const place = threads.find((thread) => thread.comment.id === comment.id)?.place;
        if (place == null) {
            scroller.current?.scrollTo({ top: 0 });
        } else {
            setReveal({ ...place, seq: Date.now() });
        }
    };

    const railOn = picked !== null && (composing !== null || threads.length > 0);
    const crumbs = picked === null ? [] : dirsAbove(picked);
    const facts = file === undefined
        ? ""
        : fileFacts(file, lines.length, marks.files.get(file.path) ?? null);
    const cut = file === undefined ? "" : fileNote(file, lines.length);
    const summary = changed.value === undefined
        ? ""
        : changedSummary(files, changed.value.truncated);
    return (
        <div className="cv" ref={root} data-file={picked !== null} data-comments={railOn}>
            <div className="sf-top">
                <header className="sf-head ui-toolbar">
                    <IconButton icon="back" label="Back to the Library" onClick={back} />
                    <span className="sf-identity">
                        <span className="sf-crumbs">
                            <button
                                type="button"
                                className="sf-crumb"
                                onClick={() => go({
                                    repo, path: "", kind: "dir", first: null, last: null,
                                })}
                            >
                                {repo}
                            </button>
                            {crumbs.map((path) => (
                                <button
                                    key={path}
                                    type="button"
                                    className="sf-crumb"
                                    onClick={() => go({
                                        repo, path, kind: "dir", first: null, last: null,
                                    })}
                                >
                                    {path.slice(path.lastIndexOf("/") + 1)}
                                </button>
                            ))}
                        </span>
                        {picked !== null && (
                            <span className="sf-title" title={picked}>
                                {picked.slice(picked.lastIndexOf("/") + 1)}
                            </span>
                        )}
                    </span>
                    {note !== null && (
                        <span className={note.bad ? "ui-notice ui-notice-fail sf-note" : "sf-note"}>
                            {note.text}
                        </span>
                    )}
                    <span className="sf-actions">
                        {file?.kind === "text" && (
                            <IconButton
                                icon="comment"
                                label={selection === null
                                    ? "Select lines to comment on them"
                                    : "Comment on the selected lines"}
                                disabled={selection === null}
                                onClick={compose}
                            />
                        )}
                        {file !== undefined && (
                            <IconButton
                                icon="copy"
                                label="Copy the file's path"
                                onClick={() => act(
                                    navigator.clipboard.writeText(file.absolute), "path copied",
                                )}
                            />
                        )}
                        {vscode && (
                            <IconButton
                                icon="pop-out"
                                label={picked === null
                                    ? `Open ${repo} in VS Code`
                                    : "Open in VS Code, at the line in view"}
                                onClick={() => openEditor(picked ?? "")}
                            />
                        )}
                    </span>
                </header>
                {facts !== "" && <p className="sf-facts">{facts}</p>}
            </div>
            <nav className="cv-tree" aria-label={`Code of ${repo}`} ref={tree}>
                <div className="cv-tree-head">
                    {repos.length > 1 ? (
                        <select
                            className="ui-select cv-repo"
                            aria-label="Repo"
                            value={repo}
                            onChange={(event) => go({
                                repo: event.target.value, path: "", kind: "dir",
                                first: null, last: null,
                            })}
                        >
                            {repos.map((item) => <option key={item.key}>{item.key}</option>)}
                        </select>
                    ) : (
                        <span className="cv-repo ui-label">{repo}</span>
                    )}
                    <button
                        type="button"
                        className="ui-btn cv-changed"
                        aria-pressed={changedOnly}
                        title={summary === ""
                            ? "Show only what this session changed"
                            : `Show only what this session changed: ${summary}`}
                        onClick={() => setChangedOnly((old) => !old)}
                    >
                        changed only
                    </button>
                    <IconButton
                        icon="reload"
                        label="Refresh: read the tree and the changes again"
                        onClick={() => {
                            setRefresh((old) => old + 1);
                            props.onRefresh();
                        }}
                    />
                </div>
                {changed.error !== null && <p className="cv-tree-note">{changed.error}</p>}
                {changedOnly && changed.value !== undefined && rows.length === 0 && (
                    <p className="cv-tree-note">This session changed nothing here.</p>
                )}
                <ul className="sf-tree" role="tree">
                    {rows.map((row) => (
                        <TreeRow
                            key={row.path}
                            row={row}
                            shown={marked}
                            count={row.kind === "file" ? (counts[row.path] ?? 0) : 0}
                            folds={!changedOnly}
                            onPick={pick}
                        />
                    ))}
                </ul>
            </nav>
            {railOn && (
                <div className="sf-rail">
                    <FileAside
                        dir={dir}
                        comments={threads.map((thread) => thread.comment)}
                        places={places}
                        onShow={showThread}
                    >
                        {composing !== null && picked !== null && (
                            <Composer
                                passage={{
                                    quote: selectionLabel(picked, composing), heading: null,
                                }}
                                agents={agents}
                                onSend={sendComment}
                                onCancel={() => setComposing(null)}
                            />
                        )}
                    </FileAside>
                </div>
            )}
            <section className="sf-scroll cv-scroll" ref={scroller} aria-label={picked ?? repo}>
                {picked === null && (
                    <p className="muted sf-empty">Pick a file to read it.</p>
                )}
                {picked !== null && file === undefined && (
                    <p className={`${loaded.error === null ? "muted" : "needs-human"} sf-empty`}>
                        {loaded.error ?? `Loading ${picked}…`}
                    </p>
                )}
                {cut !== "" && <p className="cv-cut">{cut}</p>}
                {file?.kind === "image" && (
                    <img
                        className="sf-image"
                        src={codeImageUrl(dir, repo, file.path)}
                        alt={file.path}
                    />
                )}
                {file?.kind === "text" && (
                    <CodeReader
                        path={file.path}
                        text={file.text}
                        count={lines.length}
                        threads={threads}
                        selection={selection}
                        composing={composing !== null}
                        reveal={reveal}
                        onSelection={setSelection}
                        onComment={compose}
                    />
                )}
            </section>
        </div>
    );
}

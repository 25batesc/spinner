// The Library's `Code` root (a trial; the operator, 2026-12-07: "it makes me want to peak
// into the code and see the repo structure and view the models"): a repo worktree of the
// session, read-only, as it is on disk now. A tree that reads one directory per request and
// a reader; a comment thread stands in the code, under the last line of its range (asked
// whether a thread should be pinned at its lines and scroll with the code, he said: "yes").
// Spinner shows the code and takes comments on its lines; `Open in VS Code` is the way out
// for everything else. The tree and the changed list are read on open, on Refresh, and when
// the session's own events say a worktree changed (`worktreeState`); there is no timer. The
// same view shows a project's main checkout on the project's page (`ProjectCode.tsx`):
// there it has no session, so it takes no comment and marks nothing as changed. The pure
// rules are in `code-view.ts`.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Comment } from "@spinner/protocol";

import { CodeDiff } from "./CodeDiff.tsx";
import { CodeReader, FLASH_MS } from "./CodeReader.tsx";
import { CodeThreads } from "./CodeThreads.tsx";
import { draftComments, reviewSentNote, sendDraftsLabel } from "./comment-review.ts";
import { ReviewSendDialog } from "./ReviewSendDialog.tsx";
import {
    changedRows,
    changedSummary,
    changeMarks,
    changeTitle,
    codeBlocks,
    codeRows,
    commentCount,
    commentsOnCode,
    diffNote,
    dirsAbove,
    fileFacts,
    fileNote,
    lineInView,
    markedLines,
    openCodeCounts,
    placeThreads,
    rangeOf,
    sourceLines,
    stepThread,
    threadOrder,
    type CodeBlock,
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
    fetchCodeDiff,
    fetchCodeDir,
    fetchCodeFile,
    openInEditor,
    postComment,
    useLoaded,
} from "./remote.ts";
import { StateMark } from "./StateMark.tsx";

import "./code-view.css";

/** The session whose worktrees show: its comments stand in the code, and its changes are marked. */
export interface CodeSession {
    dir: string;
    /** Every comment of the session. */
    comments: readonly Comment[];
    agents: string[];
}

export interface SessionCodeProps {
    /** The root of the code routes that are read: `sessionCodeBase` or `projectCodeBase`. */
    base: string;
    /** Null for a project's main checkout: no comment is made there and nothing is marked. */
    session: CodeSession | null;
    /** The keys of the repos that can be shown. */
    repos: readonly string[];
    /** True when the daemon's machine can open VS Code; the control is not drawn otherwise. */
    vscode: boolean;
    /** The place to show. `seq` moves with each ask, so the same place can be asked twice. */
    target: CodeTarget & { seq: number };
    /** What moves when the code on disk may have changed: `worktreeState` of a session. */
    state: string;
    /** What the back control says: `Back to the Library`. */
    backLabel: string;
    /** What the line under the head says first of a repo; `""` in a session. */
    lead?: ((repo: string) => string) | undefined;
    /** One more line under the head for the place that shows; nothing in a session. */
    foot?: ((target: CodeTarget) => ReactNode) | undefined;
    /** Back to where the code was opened from. */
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
/** A run of removed lines of a diff is searched this far for the line that follows it. */
const DIFF_ROWS_AHEAD = 200;
/** The comments of a view that has no session: none. One list, so nothing reads it as new. */
const NO_COMMENTS: readonly Comment[] = [];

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
function useCodeDirs(base: string, repo: string, open: Record<string, boolean>, readKey: string) {
    const [dirs, setDirs] = useState<Record<string, LoadedDir>>({});
    const asked = useRef<{ key: string; paths: Set<string> }>({ key: "", paths: new Set() });
    useEffect(() => setDirs({}), [base, repo]);
    useEffect(() => {
        const key = `${base}#${repo}#${readKey}`;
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
            fetchCodeDir(base, repo, path).then(
                (body) => put({ entries: body.entries, more: body.more }),
                (failure: unknown) => put({ error: reason(failure) }),
            );
        }
    }, [base, repo, open, readKey]);
    return dirs;
}

export function SessionCode(props: SessionCodeProps) {
    const { base, session, repos, vscode, target, state } = props;
    const comments = session?.comments ?? NO_COMMENTS;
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
    const [opened, setOpened] = useState<Record<string, boolean>>({});
    const [stepped, setStepped] = useState<string | null>(null);
    const [mode, setMode] = useState<"file" | "diff">("file");
    const [sendingReview, setSendingReview] = useState(false);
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

    const dirs = useCodeDirs(base, repo, open, liveKey);
    const changed = useLoaded(`${base}#code-changed#${repo}#${liveKey}`, (signal) =>
        (session === null
            ? Promise.resolve(undefined)
            : fetchCodeChanged(session.dir, repo, signal)));
    const loaded = useLoaded(`${base}#code-file#${repo}#${picked ?? ""}#${fileKey}`, (signal) =>
        picked === null ? Promise.resolve(undefined) : fetchCodeFile(base, repo, picked, signal));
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
    const fileDrafts = useMemo(
        () => draftComments(threads.map((thread) => thread.comment)),
        [threads],
    );
    const blocks = useMemo(
        () => codeBlocks(threads, composing, lines.length),
        [threads, composing, lines.length],
    );
    const order = useMemo(() => threadOrder(blocks), [blocks]);
    // The diff is of a text file the session changed; any other file shows as itself.
    const diffable = session !== null && file?.kind === "text"
        && marks.files.get(file.path) !== undefined;
    const diffing = diffable && mode === "diff";
    const diffed = useLoaded(
        `${base}#code-diff#${repo}#${picked ?? ""}#${fileKey}#${diffing}`,
        (signal) => (session === null || picked === null || !diffing
            ? Promise.resolve(undefined)
            : fetchCodeDiff(session.dir, repo, picked, signal)),
    );
    const diff = diffed.value?.repo === repo && diffed.value.path === picked
        ? diffed.value
        : undefined;
    const lineMarks = useMemo(() => markedLines(threads), [threads]);

    const show = (next: CodeTarget, seq: number) => {
        const sameRepo = next.repo === repo;
        setRepo(next.repo);
        setNote(null);
        setComposing(null);
        setStepped(null);
        setMode("file");
        setSendingReview(false);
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
        // The pane scrolls under the head, so what shows starts where the head ends.
        const top = root.current?.querySelector(".sf-top")?.getBoundingClientRect().bottom ?? 0;
        const drawn = [...(scroller.current?.querySelectorAll(".cv-row") ?? [])];
        const bottomOf = (at: number) => drawn[at - 1]?.getBoundingClientRect().bottom ?? 0;
        // A row says its line: in the diff a removed line has none, and the next that has
        // one is taken.
        const from = lineInView(drawn.length, top, bottomOf) - 1;
        const numbered = drawn.slice(from, from + DIFF_ROWS_AHEAD)
            .find((row) => row.hasAttribute("data-line"));
        const line = selection === null
            ? Number(numbered?.getAttribute("data-line") ?? 1)
            : rangeOf(selection).first;
        const request = path === "" ? { repo, path } : { repo, path, line };
        act(openInEditor(base, request), "opened in VS Code");
    };
    const compose = () => {
        if (session !== null && selection !== null && file?.kind === "text") {
            setComposing(rangeOf(selection));
        }
    };
    const sendComment = async (agent: string, text: string, draft: boolean) => {
        if (composing === null || picked === null || session === null) {
            return;
        }
        // The daemon reads the quote, the commit and the flag from the worktree itself.
        const anchor = {
            kind: "code" as const, repo, path: picked, first: composing.first,
            last: composing.last, quote: "", commit: null, dirty: false,
        };
        const body = draft ? { agent, text, anchor, draft: true } : { agent, text, anchor };
        await postComment(session.dir, body);
        setComposing(null);
        setSelection(null);
        window.getSelection()?.removeAllRanges();
    };
    const step = (by: -1 | 1) => {
        const id = stepThread(order, stepped, by);
        const thread = id === null
            ? null
            : scroller.current?.querySelector(`.cv-block [data-comment="${CSS.escape(id)}"]`);
        setStepped(id);
        if (thread == null) {
            return;
        }
        thread.scrollIntoView({ block: "center" });
        thread.classList.add("cv-flash");
        window.setTimeout(() => thread.classList.remove("cv-flash"), FLASH_MS);
    };
    const showLine = (line: number) => {
        setMode("file");
        setSelection({ anchor: line, focus: line });
        setReveal({ first: line, last: line, seq: Date.now() });
    };
    const drawBlock = (block: CodeBlock) => (session === null || picked === null ? null : (
        <CodeThreads
            dir={session.dir}
            path={picked}
            block={block}
            agents={session.agents}
            opened={opened}
            onFold={(id, isOpen) => setOpened((old) => ({ ...old, [id]: isOpen }))}
            onSend={sendComment}
            onCancel={() => setComposing(null)}
        />
    ));

    const counted = commentCount(threads);
    const lead = props.lead?.(repo) ?? "";
    const shownTarget: CodeTarget = picked === null
        ? { repo, path: "", kind: "dir", first: null, last: null }
        : {
            repo, path: picked, kind: "file",
            first: selection === null ? null : rangeOf(selection).first,
            last: selection === null ? null : rangeOf(selection).last,
        };
    const crumbs = picked === null ? [] : dirsAbove(picked);
    const facts = [
        lead,
        file === undefined ? "" : fileFacts(file, lines.length, marks.files.get(file.path) ?? null),
    ].filter((part) => part !== "").join(" · ");
    const cut = file === undefined ? "" : fileNote(file, lines.length);
    const summary = changed.value === undefined
        ? ""
        : changedSummary(files, changed.value.truncated);
    return (
        <div className="cv" ref={root} data-file={picked !== null}>
            <div className="sf-top">
                <header className="sf-head ui-toolbar">
                    <IconButton icon="back" label={props.backLabel} onClick={back} />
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
                        <span
                            className={note.bad
                                ? "ui-notice ui-notice-fail sf-note"
                                : "sf-note"}
                            title={note.text}
                        >
                            {note.text}
                        </span>
                    )}
                    {diffable && (
                        <span className="cv-mode" role="group" aria-label="The file, or its diff">
                            <button
                                type="button"
                                className="ui-btn"
                                aria-pressed={!diffing}
                                title="The file as it is now"
                                onClick={() => setMode("file")}
                            >
                                file
                            </button>
                            <button
                                type="button"
                                className="ui-btn"
                                aria-pressed={diffing}
                                title="What this session changed in the file, against its base"
                                onClick={() => {
                                    setSelection(null);
                                    setComposing(null);
                                    setMode("diff");
                                }}
                            >
                                diff
                            </button>
                        </span>
                    )}
                    {counted !== "" && !diffing && (
                        <span className="cv-count">
                            <span>{counted}</span>
                            <IconButton
                                icon="chevron"
                                className="cv-previous"
                                label="The previous comment"
                                onClick={() => step(-1)}
                            />
                            <IconButton
                                icon="chevron"
                                label="The next comment"
                                onClick={() => step(1)}
                            />
                        </span>
                    )}
                    <span className="sf-actions">
                        {picked !== null && session !== null && !diffing
                            && fileDrafts.length > 0 && (
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary sf-send-review"
                                onClick={() => setSendingReview(true)}
                            >
                                {sendDraftsLabel(fileDrafts.length, "file")}
                            </button>
                        )}
                        {session !== null && file?.kind === "text" && !diffing && (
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
                {props.foot?.(shownTarget)}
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
                            {repos.map((key) => <option key={key}>{key}</option>)}
                        </select>
                    ) : (
                        <span className="cv-repo ui-label">{repo}</span>
                    )}
                    {session !== null && (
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
                    )}
                    <IconButton
                        icon="reload"
                        label={session === null
                            ? "Refresh: read the tree again"
                            : "Refresh: read the tree and the changes again"}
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
            <section className="sf-scroll cv-scroll" ref={scroller} aria-label={picked ?? repo}>
                {picked === null && (
                    <p className="muted sf-empty">Pick a file to read it.</p>
                )}
                {picked !== null && file === undefined && (
                    <p className={`${loaded.error === null ? "muted" : "needs-human"} sf-empty`}>
                        {loaded.error ?? `Loading ${picked}…`}
                    </p>
                )}
                {cut !== "" && !diffing && <p className="cv-cut">{cut}</p>}
                {file?.kind === "image" && (
                    <img
                        className="sf-image"
                        src={codeImageUrl(base, repo, file.path)}
                        alt={file.path}
                    />
                )}
                {diffing && diff === undefined && (
                    <p className={`${diffed.error === null ? "muted" : "needs-human"} sf-empty`}>
                        {diffed.error ?? "Loading the diff…"}
                    </p>
                )}
                {diffing && diff !== undefined && diffNote(diff) !== "" && (
                    <p className="cv-cut">{diffNote(diff)}</p>
                )}
                {diffing && diff !== undefined && file?.kind === "text" && (
                    <CodeDiff
                        path={file.path}
                        text={file.text}
                        diff={diff}
                        marks={lineMarks}
                        onLine={showLine}
                    />
                )}
                {file?.kind === "text" && !diffing && (
                    <CodeReader
                        path={file.path}
                        text={file.text}
                        count={lines.length}
                        threads={threads}
                        blocks={blocks}
                        block={drawBlock}
                        selection={selection}
                        composing={composing !== null}
                        reveal={reveal}
                        onSelection={setSelection}
                        onComment={session === null ? null : compose}
                    />
                )}
            </section>
            {sendingReview && session !== null && fileDrafts.length > 0 && (
                <ReviewSendDialog
                    dir={session.dir}
                    drafts={fileDrafts}
                    onClose={() => setSendingReview(false)}
                    onSent={(response) => {
                        setSendingReview(false);
                        setNote({ text: reviewSentNote(response.deliveries), bad: false });
                    }}
                />
            )}
        </div>
    );
}

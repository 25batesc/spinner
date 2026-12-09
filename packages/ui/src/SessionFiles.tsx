// The Files view: a library of what the agents wrote, and a reader that gives the text the
// pane. He finds a document, reads it at a comfortable measure, and comments on a passage.
// The session's code is a second root of the library, with a view of its own
// (`SessionCode.tsx`), which takes the pane while it shows.
// The tree is read again every few seconds while the view shows, so a file an agent writes
// appears and an open document follows its file. The pure rules are in `session-files.ts`.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import {
    library_inside,
    type Comment,
    type SessionFileEntry,
    type SessionView,
} from "@spinner/protocol";

import { codeReposOf, worktreeState, type CodeTarget } from "./code-view.ts";
import { draftComments, reviewSentNote } from "./comment-review.ts";
import { ProjectLibrary } from "./ProjectLibrary.tsx";
import { RepoBehindBar } from "./RepoBehindBar.tsx";
import { sessionLibraryBase } from "./project-library.ts";
import { FileBrowser } from "./FileBrowser.tsx";
import {
    defaultPlace, defaultSort, placeId,
    type BrowserPlace, type Sort,
} from "./file-browser.ts";
import { FileViewerPane } from "./FileViewer.tsx";
import { imageUrl, readsAsText } from "./file-viewers.ts";
import { Icon } from "./PaneHead.tsx";
import {
    downloadSessionFile,
    fetchCodeRepos,
    fetchComments,
    fetchSessionFile,
    fetchSessionFiles,
    postComment,
    revealSessionFile,
    saveSessionFile,
    sessionCodeBase,
    useLoaded,
} from "./remote.ts";
import { ReviewSendDialog } from "./ReviewSendDialog.tsx";
import { SessionCode } from "./SessionCode.tsx";
import { AllComments, FileAside, FileDrawer } from "./SessionFileAside.tsx";
import { useSessionFileOps } from "./session-file-ops.ts";
import {
    Composer,
    Document,
    HEADINGS,
    selectedPassage,
    type CommentFocus,
    type OutlineItem,
    type Passage,
} from "./SessionFileDoc.tsx";
import { OutlineColumn, ReaderHead } from "./SessionFilesHead.tsx";
import { ALL_COMMENTS } from "./SessionFileTree.tsx";
import { forgetCodeLinks } from "./useCodeLinks.ts";

import {
    ageLabel,
    breadcrumbs,
    commentsOn,
    docStats,
    fileTitle,
    folderOf,
    FILES_POLL_MS,
    LIVE_RELOAD_BYTES_MAX,
    openCommentCounts,
    sizeLabel,
    viewerOf,
} from "./session-files.ts";

import "./markdown.css";
import "./session-files.css";

export interface SessionFilesProps {
    view: SessionView;
    /** False while another view of the pane shows: the tree is not read then. */
    active: boolean;
    /** Moves on `comment.updated` for the session. */
    commentsRevision: number;
    /**
     * A file to show, asked for from outside the view (a link in the chat). `seq` moves with
     * each ask, so the same file can be asked for twice.
     */
    request?: { path: string; seq: number } | undefined;
    /**
     * A place in the session's code to show, asked for from outside the view (a link, the
     * address). A null `target` leaves the code: Back returned from its address.
     */
    codeRequest?: { dir: string; target: CodeTarget | null; seq: number } | undefined;
    /** He moved in the session's code, or left it (null): the app's address follows. */
    onCode?: ((target: CodeTarget | null) => void) | undefined;
    /** A document (or `""` for the list) of the project library to show; null leaves it. */
    libraryRequest?: { dir: string; path: string | null; seq: number } | undefined;
    /** He moved in the project library, or left it (null): the app's address follows. */
    onLibrary?: ((path: string | null) => void) | undefined;
    /** Repo keys of the session's project, for publishing a private project library. */
    projectRepos?: readonly string[] | undefined;
}

/** Room kept for the `Comment` button at the right edge of the view. */
const OFFER_WIDTH_PX = 110;
/** How long `path copied` and `saved to …` stay in the header. A trash undo is longer. */
const NOTE_SHOWN_MS = 4000;
/** Under this width the file list closes once a file is picked, and comments sit under the head. */
const NARROW_PX = 900;

/** What the header says about the last action; `bad` stays until the next one. */
interface Note {
    text: string;
    bad: boolean;
    /** How long a quiet note stays. Absent uses `NOTE_SHOWN_MS`. */
    shownMs?: number;
}

/** The operator's unsaved text and the modification time of the version he started from. */
interface Edit {
    text: string;
    mtime: string;
}

function reason(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

/**
 * The pace of the view: a number that moves once per `FILES_POLL_MS` while the view shows
 * and the window is visible. Every read of the tree hangs on it; nothing reacts to a file
 * event. `bump` moves it at once, after a save.
 */
function useFilesTick(active: boolean, dir: string): [number, () => void] {
    const [tick, setTick] = useState(0);
    const bump = useCallback(() => setTick((old) => old + 1), []);
    useEffect(() => {
        if (!active) {
            return;
        }
        bump();
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") {
                bump();
            }
        }, FILES_POLL_MS);
        return () => window.clearInterval(timer);
    }, [active, dir, bump]);
    return [tick, bump];
}

/**
 * The version of the file the reader holds: the modification time it is read at. It follows
 * the tree, except while `frozen` (the operator edits, writes a comment or holds a
 * selection, and the text must not shift under him) and for a large file (a render of it on
 * every change would stall the page). Then `stale` is true and `reload` takes the new one.
 */
function useFileVersion(
    shown: string | null,
    entry: SessionFileEntry | undefined,
    frozen: boolean,
) {
    const [version, setVersion] = useState({ path: "", mtime: "" });
    const onDisk = entry?.mtime ?? "";
    const large = (entry?.bytes ?? 0) > LIVE_RELOAD_BYTES_MAX;
    const held = version.path === shown && version.mtime !== "";
    const reload = useCallback(() => {
        if (shown !== null && onDisk !== "") {
            setVersion((old) =>
                old.path === shown && old.mtime === onDisk ? old : { path: shown, mtime: onDisk });
        }
    }, [shown, onDisk]);
    useEffect(() => {
        if (!held || !(frozen || large)) {
            reload();
        }
    }, [reload, held, frozen, large]);
    return {
        mtime: held ? version.mtime : "",
        stale: held && onDisk !== "" && version.mtime !== onDisk,
        reload,
    };
}

/** `/` focuses the filter; `\\` hides the file list while a file is open, as in mdview. */
function useFilesKeys(
    active: boolean,
    reading: boolean,
    filter: RefObject<HTMLInputElement | null>,
    setTreeShown: (next: (old: boolean) => boolean) => void,
): void {
    useEffect(() => {
        if (!active) {
            return;
        }
        const keys = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            const typing = target !== null &&
                (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
            if (typing || event.metaKey || event.ctrlKey || event.altKey) {
                return;
            }
            if (event.key === "/") {
                event.preventDefault();
                if (reading) {
                    setTreeShown(() => true);
                }
                window.setTimeout(() => filter.current?.focus(), 0);
            } else if (event.key === "\\" && reading) {
                event.preventDefault();
                setTreeShown((old) => !old);
            }
        };
        window.addEventListener("keydown", keys);
        return () => window.removeEventListener("keydown", keys);
    }, [active, reading, filter, setTreeShown]);
}

export function SessionFiles(props: SessionFilesProps) {
    const {
        view, active, commentsRevision, request, codeRequest, onCode, libraryRequest, onLibrary,
    } = props;
    const dir = view.summary.dir;
    const siteToken = view.files_site_token ?? "";
    const agents = useMemo(() => Object.keys(view.summary.session.agents ?? {}), [view]);
    const [tick, bump] = useFilesTick(active, dir);
    const [picked, setPicked] = useState<string | null>(null);
    const [toggled, setToggled] = useState<Record<string, boolean>>({});
    const [query, setQuery] = useState("");
    const [place, setPlace] = useState<BrowserPlace | null>(null);
    const [sorts, setSorts] = useState<Record<string, Sort>>({});
    const [selected, setSelected] = useState<string[]>([]);
    const [anchor, setAnchor] = useState<string | null>(null);
    const [noteReveal, setNoteReveal] = useState<string | null>(null);
    const [scrollToken, setScrollToken] = useState(0);
    const [treeShown, setTreeShown] = useState(false);
    const [raw, setRaw] = useState(false);
    const [wrap, setWrap] = useState(false);
    const [editing, setEditing] = useState<Edit | null>(null);
    const [passage, setPassage] = useState<Passage | null>(null);
    const [offer, setOffer] = useState<{ passage: Passage; x: number; y: number } | null>(null);
    const [note, setNote] = useState<Note | null>(null);
    const [outline, setOutline] = useState<OutlineItem[]>([]);
    const [focus, setFocus] = useState<CommentFocus | null>(null);
    const [sendingReview, setSendingReview] = useState(false);
    const [code, setCode] = useState<(CodeTarget & { seq: number }) | null>(null);
    const [projectLib, setProjectLib] = useState<
        { path: string; seq: number; focusComment?: string | undefined } | null
    >(null);
    const root = useRef<HTMLDivElement | null>(null);
    const filter = useRef<HTMLInputElement | null>(null);
    const body = useRef<HTMLDivElement | null>(null);
    const scroller = useRef<HTMLElement | null>(null);
    const reading = picked !== null;
    useFilesKeys(active && code === null && projectLib === null, reading, filter, setTreeShown);
    const repoKeys = Object.entries(view.summary.session.repos ?? {})
        .map(([key, repo]) => `${key}=${repo.worktree ?? ""}`).join("|");
    const repos = useMemo(() => codeReposOf(view), [repoKeys]);
    const codeState = worktreeState(view);
    // Whether this machine can open VS Code is asked once per session.
    const codeRoot = useLoaded(`${dir}#code-root#${repos.length > 0}`, (signal) =>
        repos.length === 0 ? Promise.resolve(undefined) : fetchCodeRepos(dir, signal));
    const codeLinks = useMemo(
        () => (repos.length === 0
            ? null
            : { dir, sessionPath: view.summary.path, state: codeState, library: view.library }),
        [repos, dir, view.summary.path, codeState, view.library?.repo, view.library?.path],
    );

    const listing = useLoaded(`${dir}#files#${tick}`, (signal) => fetchSessionFiles(dir, signal));
    const entries = listing.value?.entries;
    const threads = useLoaded(`${dir}#${commentsRevision}#comments`, (signal) =>
        fetchComments(dir, signal));
    const comments = useMemo(() => threads.value?.comments ?? [], [threads.value]);
    const codeSession = useMemo(() => ({ dir, comments, agents }), [dir, comments, agents]);
    const repoNames = useMemo(() => repos.map((repo) => repo.key), [repos]);
    const counts = useMemo(() => openCommentCounts(comments), [comments]);
    const now = useMemo(() => new Date(), [tick]);

    const shown = picked;
    const entry = entries?.find((item) => item.path === shown && item.kind === "file");
    const isFile = shown !== null && shown !== ALL_COMMENTS;
    const viewer = isFile ? viewerOf(shown) : "text";
    const readsText = isFile && readsAsText(viewer, raw);
    // A link in a document can name a file the session does not have.
    const missing = isFile && entries !== undefined && entry === undefined;
    const frozen = editing !== null || passage !== null || offer !== null;
    const version = useFileVersion(shown, entry, frozen);
    const loaded = useLoaded(`${dir}#file#${shown ?? ""}@${version.mtime}`, (signal) =>
        version.mtime !== "" && readsText
            ? fetchSessionFile(dir, shown, signal)
            : Promise.resolve(undefined));
    const file = loaded.value?.path === shown ? loaded.value : undefined;
    const fileComments = useMemo(
        () => (isFile ? commentsOn(comments, shown) : []),
        [comments, shown, isFile],
    );
    const fileDrafts = useMemo(() => draftComments(fileComments), [fileComments]);

    useEffect(() => {
        setPlace(null);
        setSelected([]);
        setAnchor(null);
        setQuery("");
        setSorts({});
        setPicked(null);
    }, [dir]);
    useEffect(() => {
        if (note === null || note.bad) {
            return;
        }
        const timer = window.setTimeout(() => setNote(null), note.shownMs ?? NOTE_SHOWN_MS);
        return () => window.clearTimeout(timer);
    }, [note]);
    // A selection that ends anywhere (a click in the tree, a key) takes the offer with it.
    useEffect(() => {
        const changed = () => {
            if (window.getSelection()?.isCollapsed !== false) {
                setOffer(null);
            }
        };
        document.addEventListener("selectionchange", changed);
        return () => document.removeEventListener("selectionchange", changed);
    }, []);

    const leave = () => {
        setEditing(null);
        setPassage(null);
        setOffer(null);
        setSendingReview(false);
    };
    const open = (path: string) => {
        leave();
        setPicked(path);
        setNote(null);
        setRaw(false);
        setWrap(false);
        scroller.current?.scrollTo({ top: 0 });
        // The directories above the file open, so the list shows where it is.
        setToggled((old) => {
            const next = { ...old };
            const parts = path.split("/");
            for (let depth = 1; depth < parts.length; depth += 1) {
                next[parts.slice(0, depth).join("/")] = true;
            }
            return next;
        });
    };
    const pick = (path: string) => {
        open(path);
        if ((root.current?.clientWidth ?? NARROW_PX) < NARROW_PX) {
            setTreeShown(false);
        }
    };
    const openCode = (target: CodeTarget) => {
        leave();
        setTreeShown(false);
        setProjectLib(null);
        setCode((old) => ({ ...target, seq: (old?.seq ?? 0) + 1 }));
    };
    const openProjectLib = (path: string, focusComment?: string) => {
        leave();
        setTreeShown(false);
        setCode(null);
        setProjectLib((old) => ({ path, seq: (old?.seq ?? 0) + 1, focusComment }));
    };
    const codeAsked = codeRequest?.seq;
    useEffect(() => {
        if (codeRequest === undefined || codeRequest.dir !== dir) {
            return;
        }
        if (codeRequest.target === null) {
            setCode(null);
        } else {
            openCode(codeRequest.target);
        }
    }, [codeAsked]);
    const libAsked = libraryRequest?.seq;
    useEffect(() => {
        if (libraryRequest === undefined || libraryRequest.dir !== dir) {
            return;
        }
        if (libraryRequest.path === null || view.library === undefined) {
            setProjectLib(null);
        } else {
            openProjectLib(libraryRequest.path);
        }
    }, [libAsked]);
    // A link in the chat names a file the agent may have written a moment ago: read the tree
    // again, so the file is found.
    const asked = request?.seq;
    useEffect(() => {
        if (request !== undefined) {
            open(request.path);
            bump();
        }
    }, [asked]);
    /** Runs an action of the header and says how it ended. */
    const act = <Value,>(work: Promise<Value>, done: (value: Value) => string) => {
        work.then(
            (value) => setNote({ text: done(value), bad: false }),
            (failure: unknown) => setNote({ text: reason(failure), bad: true }),
        );
    };
    const save = () => {
        if (editing !== null && isFile) {
            const edit = { path: shown, text: editing.text, mtime: editing.mtime };
            act(saveSessionFile(dir, edit), () => {
                setEditing(null);
                bump();
                return "saved";
            });
        }
    };
    const sendComment = async (agent: string, text: string, draft: boolean) => {
        if (passage === null || !isFile) {
            return;
        }
        const anchor = { kind: "doc" as const, path: shown, ...passage, line: null };
        const body = draft ? { agent, text, anchor, draft: true } : { agent, text, anchor };
        const sent = await postComment(dir, body);
        setPassage(null);
        setFocus({ id: sent.comment.id, tick: Date.now() });
        window.getSelection()?.removeAllRanges();
    };
    const show = (comment: Comment) => {
        const place = comment.anchor;
        if (place.kind === "code") {
            const target: CodeTarget = {
                repo: place.repo, path: place.path, kind: "file",
                first: place.first, last: place.last,
            };
            openCode(target);
            onCode?.(target);
        }
        if (place.kind === "library" && view.library !== undefined) {
            const inside = library_inside(view.library, place.path);
            if (inside !== null && inside !== "") {
                openProjectLib(inside, comment.id);
                onLibrary?.(inside);
            }
        }
        if (comment.anchor.kind === "doc") {
            if (comment.anchor.path !== shown) {
                pick(comment.anchor.path);
            }
            setFocus({ id: comment.id, tick: Date.now() });
        }
    };
    const select = (next: Passage | null, at: { x: number; y: number } | null) => {
        const box = root.current?.getBoundingClientRect();
        if (next === null || at === null || box === undefined) {
            setOffer(null);
            return;
        }
        // The view is a size container, so it is the containing block of the button: the
        // place is relative to the view, and kept inside its right edge.
        const x = Math.min(at.x - box.left, box.width - OFFER_WIDTH_PX);
        setOffer({ passage: next, x: Math.max(0, x), y: at.y - box.top });
    };
    const closeReader = (next?: { place: BrowserPlace; selected: string | null }) => {
        leave();
        setPicked(null);
        setNote(null);
        setRaw(false);
        setTreeShown(false);
        if (next !== undefined) {
            setPlace(next.place);
            setSelected(next.selected === null ? [] : [next.selected]);
            setAnchor(next.selected);
            setQuery("");
            setScrollToken((token) => token + 1);
        }
    };
    const showFolder = (folder: string) => {
        closeReader({ place: { kind: "folder", path: folder }, selected: null });
    };
    const jump = (item: OutlineItem) => {
        body.current?.querySelectorAll(HEADINGS)[item.index]
            ?.scrollIntoView({ block: "start" });
    };

    const facts = isFile && entry !== undefined
        ? [
            file !== undefined && viewer === "markdown" ? docStats(file.text) : "",
            sizeLabel(entry.bytes),
            `changed ${ageLabel(entry.mtime, now)}`,
            file?.editable === false ? "Spinner writes this file" : "",
        ].filter((part) => part !== "").join(" · ")
        : "";
    const commentsOpen = isFile && (passage !== null || fileComments.length > 0);
    const outlineOn = isFile && editing === null && outline.length > 1;
    const browserPlace = place ?? (entries === undefined
        ? { kind: "recent" as const, path: "" }
        : defaultPlace(entries));
    const sort = sorts[placeId(browserPlace)] ?? defaultSort(browserPlace);
    const ops = useSessionFileOps({
        dir,
        root: listing.value?.root,
        entries,
        picked,
        setPicked,
        bump,
        setSelected,
        setAnchor,
        setNote,
        setNoteReveal,
        bumpScroll: () => setScrollToken((token) => token + 1),
    });
    const { forgetUndo, onUndo, ...fileOps } = ops;
    const home = (
        <FileBrowser
            entries={entries}
            repos={repos}
            library={view.library}
            siteToken={siteToken}
            error={listing.error}
            truncated={listing.value?.truncated === true}
            query={query}
            onQuery={setQuery}
            filterRef={filter}
            place={browserPlace}
            onPlace={(next) => {
                if (next.kind === "code") {
                    // The session's code has its own view; the browser's place stays.
                    const target: CodeTarget = {
                        repo: next.path, path: "", kind: "dir", first: null, last: null,
                    };
                    openCode(target);
                    onCode?.(target);
                    return;
                }
                if (next.kind === "project" && view.library !== undefined) {
                    openProjectLib("");
                    onLibrary?.("");
                    return;
                }
                setPlace(next);
                setSelected([]);
                setAnchor(null);
                setQuery("");
                forgetUndo();
                setNote(null);
                setNoteReveal(null);
            }}
            sort={sort}
            onSort={(next) => setSorts((old) => ({ ...old, [placeId(browserPlace)]: next }))}
            selected={selected}
            anchor={anchor}
            onSelection={(next, nextAnchor) => {
                setSelected(next);
                setAnchor(nextAnchor);
            }}
            onOpenFile={pick}
            {...fileOps}
            counts={counts}
            openComments={comments.filter((item) => item.state !== "resolved").length}
            now={now}
            scrollToken={scrollToken}
            note={reading ? "" : (note?.text ?? "")}
            noteBad={note?.bad === true}
            dir={dir}
            onNoteReveal={noteReveal === null ? undefined : () => {
                act(revealSessionFile(dir, noteReveal), () => "shown");
            }}
            onUndo={onUndo}
            comments={
                <AllComments dir={dir} comments={comments} onShow={show} />
            }
        />
    );
    return (
        <div
            className="sf"
            ref={root}
            hidden={!active}
            data-wrap={wrap}
            aria-label="Session files"
        >
            {code !== null && (
                <SessionCode
                    base={sessionCodeBase(dir)}
                    session={codeSession}
                    repos={repoNames}
                    vscode={codeRoot.value?.vscode === true}
                    target={code}
                    state={codeState}
                    backLabel="Back to the Library"
                    foot={(shownTarget) => (
                        <RepoBehindBar
                            view={view}
                            repo={shownTarget.repo}
                            mode="code"
                            onUpdated={() => forgetCodeLinks(dir)}
                        />
                    )}
                    onClose={() => {
                        setCode(null);
                        onCode?.(null);
                    }}
                    onTarget={(target) => onCode?.(target)}
                    onRefresh={() => forgetCodeLinks(dir)}
                />
            )}
            {code === null && projectLib !== null && view.library !== undefined && (
                <ProjectLibrary
                    base={sessionLibraryBase(dir)}
                    place={view.library}
                    source={view.library.source}
                    session={{ dir, comments, agents, codeLinks }}
                    request={projectLib}
                    state={codeState}
                    behind={view.library.source === "worktree" && view.library.repo !== null
                        ? <RepoBehindBar view={view} repo={view.library.repo} mode="library" />
                        : undefined}
                    publish={view.library.source === "private"
                        && view.summary.session.project !== undefined
                        && (props.projectRepos?.length ?? 0) > 0
                        ? {
                            project: view.summary.session.project,
                            repos: props.projectRepos ?? [],
                        }
                        : undefined}
                    backLabel="Back to the Library"
                    onClose={() => {
                        setProjectLib(null);
                        onLibrary?.(null);
                    }}
                    onNavigate={(path) => onLibrary?.(path)}
                />
            )}
            {code === null && projectLib === null && !reading && home}
            {code === null && projectLib === null && reading && (
                <div
                    className="sf-grid"
                    data-comments={commentsOpen}
                    data-outline={outlineOn}
                >
                    <ReaderHead
                        title={isFile ? fileTitle(shown) : "Comments"}
                        crumbs={isFile ? breadcrumbs(shown) : []}
                        facts={facts}
                        note={note?.text ?? ""}
                        noteBad={note?.bad === true}
                        treeShown={treeShown}
                        editing={editing !== null}
                        markdown={viewer === "markdown"}
                        raw={raw}
                        wrap={wrap}
                        showWrap={readsText && file !== undefined && (viewer !== "markdown" || raw)}
                        stale={version.stale}
                        canAct={file !== undefined}
                        canEdit={file?.editable === true}
                        draftCount={fileDrafts.length}
                        onSendDrafts={() => setSendingReview(true)}
                        outline={editing === null ? outline : []}
                        onBack={() => {
                            if (isFile) {
                                closeReader({
                                    place: { kind: "folder", path: folderOf(shown) },
                                    selected: shown,
                                });
                            } else {
                                closeReader();
                            }
                        }}
                        onTree={() => setTreeShown((old) => !old)}
                        onCrumb={showFolder}
                        onRaw={() => setRaw(!raw)}
                        onWrap={() => setWrap((old) => !old)}
                        onReload={() => {
                            leave();
                            version.reload();
                        }}
                        onComment={() => {
                            const whole = { quote: "", heading: null };
                            setPassage(selectedPassage(body.current) ?? whole);
                            setOffer(null);
                        }}
                        onEdit={() => {
                            if (file !== undefined) {
                                leave();
                                setEditing({ text: file.text, mtime: file.mtime });
                            }
                        }}
                        onCancel={() => setEditing(null)}
                        onSave={save}
                        onCopy={() => act(
                            navigator.clipboard.writeText(file?.text ?? ""),
                            () => "text copied",
                        )}
                        onReveal={() => act(revealSessionFile(dir, shown ?? ""), () => "shown")}
                        onDownload={() => act(
                            downloadSessionFile(dir, shown ?? ""),
                            (saved) => `saved to ${saved}`,
                        )}
                        onJump={jump}
                    />
                    {(commentsOpen || outlineOn) && (
                        <div className="sf-rail">
                            {commentsOpen && (
                                <FileAside dir={dir} comments={fileComments} onShow={show}>
                                    {passage !== null && (
                                        <Composer
                                            passage={passage}
                                            agents={agents}
                                            onSend={sendComment}
                                            onCancel={() => setPassage(null)}
                                        />
                                    )}
                                </FileAside>
                            )}
                            {outlineOn && (
                                <OutlineColumn items={outline} onJump={jump} />
                            )}
                        </div>
                    )}
                    <section
                        className="sf-scroll"
                        ref={scroller}
                        aria-label={isFile ? shown : "Comments"}
                    >
                    {shown === null && (
                        <p className="muted sf-empty">
                            {entries === undefined ? "Loading…" : "Pick a file to read it."}
                        </p>
                    )}
                    {shown === ALL_COMMENTS && (
                        <AllComments dir={dir} comments={comments} onShow={show} />
                    )}
                    {isFile && viewer === "image" && (
                        <img
                            className="sf-image"
                            src={imageUrl(dir, shown, siteToken)}
                            alt={shown}
                        />
                    )}
                    {isFile && entry !== undefined && (
                        <FileViewerPane
                            viewer={viewer}
                            dir={dir}
                            siteToken={siteToken}
                            path={shown}
                            bytes={entry.bytes}
                            source={raw}
                            onSource={() => setRaw(!raw)}
                            onReveal={() => act(revealSessionFile(dir, shown), () => "shown")}
                            onDownload={() => act(
                                downloadSessionFile(dir, shown),
                                (saved) => `saved to ${saved}`,
                            )}
                        />
                    )}
                    {isFile && missing && (
                        <p className="needs-human sf-empty">
                            {`${shown} is not a file of this session.`}
                        </p>
                    )}
                    {isFile && readsText && !missing && file === undefined && (
                        <p className={loaded.error !== null
                            ? "needs-human sf-empty"
                            : "muted sf-empty"}
                        >
                            {loaded.error ?? `Loading ${shown}…`}
                        </p>
                    )}
                    {file !== undefined && editing !== null && (
                        <textarea
                            className="sf-editor"
                            aria-label={`Edit ${file.path}`}
                            autoFocus
                            spellCheck={false}
                            value={editing.text}
                            onChange={(event) =>
                                setEditing({ ...editing, text: event.target.value })}
                            onKeyDown={(event) => {
                                if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
                                    event.preventDefault();
                                    save();
                                }
                            }}
                        />
                    )}
                    {file !== undefined && editing === null && (
                        <Document
                            dir={dir}
                            siteToken={siteToken}
                            file={file}
                            codeLinks={codeLinks}
                            raw={raw}
                            comments={fileComments}
                            focus={focus}
                            bodyRef={body}
                            onOutline={setOutline}
                            onOpen={pick}
                            onSelect={select}
                        />
                    )}
                    </section>
                </div>
            )}
            {code === null && projectLib === null && reading && sendingReview
                && fileDrafts.length > 0 && (
                <ReviewSendDialog
                    dir={dir}
                    drafts={fileDrafts}
                    onClose={() => setSendingReview(false)}
                    onSent={(response) => {
                        setSendingReview(false);
                        setNote({ text: reviewSentNote(response.deliveries), bad: false });
                    }}
                />
            )}
            {code === null && projectLib === null && reading && treeShown && (
                <>
                    <div className="sf-backdrop" onClick={() => setTreeShown(false)} />
                    <FileDrawer
                        entries={entries}
                        query={query}
                        onQuery={setQuery}
                        filterRef={filter}
                        shown={shown}
                        toggled={toggled}
                        counts={counts}
                        now={now}
                        onPick={(path) => {
                            pick(path);
                            setTreeShown(false);
                        }}
                        onToggle={(path, value) => setToggled((old) => ({ ...old, [path]: value }))}
                        onClose={() => setTreeShown(false)}
                    />
                </>
            )}
            {code === null && projectLib === null
                && offer !== null && passage === null && editing === null && (
                <button
                    type="button"
                    className="ui-btn sf-offer"
                    style={{ left: offer.x, top: offer.y }}
                    title="Comment on the selected text, for an agent"
                    // The selection must outlive the press, so the press does not take focus.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                        setPassage(offer.passage);
                        setOffer(null);
                    }}
                >
                    <Icon name="comment" /> Comment
                </button>
            )}
        </div>
    );
}


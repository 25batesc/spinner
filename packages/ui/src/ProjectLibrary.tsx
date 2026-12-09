// The project library browser and reader: used as the `Project` root inside a session's
// Library (`SessionFiles.tsx`) and on a project's page (`ProjectsProject.tsx`). It is always
// read-only (agents edit in their worktree or in the private folder) and reuses the session
// files reader (`Document`, `FileViewerPane`, `ReaderHead`, `FileAside`, `Composer`, `Tree`)
// so Markdown documents, relative images, sandboxed HTML files and passage comments behave
// the same way.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
    library_repo_path,
    library_where,
    type Comment,
    type LibraryPlace,
} from "@spinner/protocol";

import { draftComments, reviewSentNote } from "./comment-review.ts";
import { FileViewerPane } from "./FileViewer.tsx";
import { readsAsText } from "./file-viewers.ts";
import { Icon, IconButton } from "./PaneHead.tsx";
import { ProjectLibraryPublish } from "./ProjectLibraryPublish.tsx";
import {
    libraryCommentsOn,
    libraryImageUrl,
    librarySiteUrl,
    librarySourceNotice,
    openLibraryCommentCounts,
} from "./project-library.ts";
import {
    downloadLibraryFile,
    fetchLibrary,
    fetchLibraryFile,
    postComment,
    revealLibraryFile,
    useLoaded,
} from "./remote.ts";
import {
    ageLabel,
    breadcrumbs,
    docStats,
    fileTitle,
    fileTree,
    filterEntries,
    sizeLabel,
    viewerOf,
} from "./session-files.ts";
import { ReviewSendDialog } from "./ReviewSendDialog.tsx";
import { FileAside, FileDrawer } from "./SessionFileAside.tsx";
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
import { Tree } from "./SessionFileTree.tsx";
import type { CodeLinkSource } from "./useCodeLinks.ts";

/** Room kept for the `Comment` button at the right edge of the view. */
const OFFER_WIDTH_PX = 110;
/** How long header action notes (`text copied`, `saved to …`) stay visible. */
const NOTE_SHOWN_MS = 4000;

export interface LibrarySessionContext {
    dir: string;
    comments: readonly Comment[];
    agents: string[];
    codeLinks: CodeLinkSource | null;
}

export interface ProjectLibraryProps {
    /** Daemon route prefix: `sessionLibraryBase(dir)` or `projectLibraryBase(name)`. */
    base: string;
    place: LibraryPlace;
    source: "worktree" | "main" | "private";
    /** Present inside a session's Library; null on a project's page (no comments). */
    session: LibrarySessionContext | null;
    /** Document to open, or `""` for the folder listing. `seq` moves on every external ask. */
    request: { path: string; seq: number; focusComment?: string | undefined };
    /** Moves when the worktree on disk changed (`worktreeState`), refreshing the listing. */
    state?: string | undefined;
    /** Quiet behind-base line shown at the head of the `Project` root when behind. */
    behind?: ReactNode | undefined;
    /** Private library publish target: present only when the project has repos to publish to. */
    publish?: { project: string; repos: readonly string[] } | undefined;
    backLabel: string;
    onClose: () => void;
    onNavigate?: ((path: string) => void) | undefined;
}

function reason(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

export function ProjectLibrary(props: ProjectLibraryProps) {
    const {
        base, place, source, session, request, state = "", behind, publish, backLabel,
        onClose, onNavigate,
    } = props;
    const [shown, setShown] = useState(request.path);
    const [publishing, setPublishing] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const [query, setQuery] = useState("");
    const [toggled, setToggled] = useState<Record<string, boolean>>({});
    const [treeShown, setTreeShown] = useState(false);
    const [raw, setRaw] = useState(false);
    const [wrap, setWrap] = useState(false);
    const [passage, setPassage] = useState<Passage | null>(null);
    const [offer, setOffer] = useState<{ passage: Passage; x: number; y: number } | null>(null);
    const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
    const [outline, setOutline] = useState<OutlineItem[]>([]);
    const [focus, setFocus] = useState<CommentFocus | null>(null);
    const [sendingReview, setSendingReview] = useState(false);
    const root = useRef<HTMLDivElement | null>(null);
    const filter = useRef<HTMLInputElement | null>(null);
    const body = useRef<HTMLDivElement | null>(null);
    const scroller = useRef<HTMLElement | null>(null);

    const listing = useLoaded(
        `${base}#list#${state}#${refresh}`,
        (signal) => fetchLibrary(base, signal),
    );
    const entries = listing.value?.entries;
    const siteToken = listing.value?.site_token ?? "";
    const now = useMemo(() => new Date(), [refresh, entries]);
    const canComment = session !== null && source !== "main";
    const sourceNotice = librarySourceNotice({ repo: place.repo, source });

    const counts = useMemo(
        () => (session === null ? {} : openLibraryCommentCounts(session.comments, place)),
        [session?.comments, place.repo, place.path],
    );

    const isFile = shown !== "";
    const entry = isFile
        ? entries?.find((item) => item.path === shown && item.kind === "file")
        : undefined;
    const viewer = isFile ? viewerOf(shown) : "text";
    const readsText = isFile && readsAsText(viewer, raw);
    const missing = isFile && entries !== undefined && entry === undefined;
    const loaded = useLoaded(
        `${base}#file#${shown}@${entry?.mtime ?? ""}#${refresh}`,
        (signal) => (isFile && readsText && !missing
            ? fetchLibraryFile(base, shown, signal)
            : Promise.resolve(undefined)),
    );
    const file = loaded.value?.path === shown ? loaded.value : undefined;
    const fileComments = useMemo(
        () => (isFile && session !== null
            ? libraryCommentsOn(session.comments, place, shown)
            : []),
        [isFile, session?.comments, place.repo, place.path, shown],
    );
    const fileDrafts = useMemo(() => draftComments(fileComments), [fileComments]);

    useEffect(() => {
        setShown(request.path);
        setPassage(null);
        setOffer(null);
        setNote(null);
        setRaw(false);
        setTreeShown(false);
        setSendingReview(false);
        if (request.focusComment !== undefined) {
            setFocus({ id: request.focusComment, tick: Date.now() });
        }
    }, [request.seq]);

    useEffect(() => {
        if (note === null || note.bad) {
            return;
        }
        const timer = window.setTimeout(() => setNote(null), NOTE_SHOWN_MS);
        return () => window.clearTimeout(timer);
    }, [note]);

    useEffect(() => {
        const changed = () => {
            if (window.getSelection()?.isCollapsed !== false) {
                setOffer(null);
            }
        };
        document.addEventListener("selectionchange", changed);
        return () => document.removeEventListener("selectionchange", changed);
    }, []);

    const openFile = (path: string) => {
        setShown(path);
        setPassage(null);
        setOffer(null);
        setNote(null);
        setRaw(false);
        setWrap(false);
        setTreeShown(false);
        setSendingReview(false);
        scroller.current?.scrollTo({ top: 0 });
        onNavigate?.(path);
    };

    const act = <Value,>(work: Promise<Value>, done: (value: Value) => string) => {
        work.then(
            (value) => setNote({ text: done(value), bad: false }),
            (failure: unknown) => setNote({ text: reason(failure), bad: true }),
        );
    };

    const sendComment = async (agent: string, text: string, draft: boolean) => {
        if (passage === null || !isFile || session === null || !canComment) {
            return;
        }
        const anchor = {
            kind: "library" as const,
            repo: place.repo,
            path: library_repo_path(place, shown),
            quote: passage.quote,
            heading: passage.heading,
            line: null,
        };
        const body = draft ? { agent, text, anchor, draft: true } : { agent, text, anchor };
        const sent = await postComment(session.dir, body);
        setPassage(null);
        setFocus({ id: sent.comment.id, tick: Date.now() });
        window.getSelection()?.removeAllRanges();
    };

    const select = (next: Passage | null, at: { x: number; y: number } | null) => {
        if (!canComment) {
            setOffer(null);
            return;
        }
        const box = root.current?.getBoundingClientRect();
        if (next === null || at === null || box === undefined) {
            setOffer(null);
            return;
        }
        const x = Math.min(at.x - box.left, box.width - OFFER_WIDTH_PX);
        setOffer({ passage: next, x: Math.max(0, x), y: at.y - box.top });
    };

    const jump = (item: OutlineItem) => {
        body.current?.querySelectorAll(HEADINGS)[item.index]
            ?.scrollIntoView({ block: "start" });
    };

    const facts = isFile && entry !== undefined
        ? [
            library_where(place),
            file !== undefined && viewer === "markdown" ? docStats(file.text) : "",
            sizeLabel(entry.bytes),
            `changed ${ageLabel(entry.mtime, now)}`,
            sourceNotice,
        ].filter((part) => part !== "").join(" · ")
        : sourceNotice;

    const commentsOpen = isFile && session !== null
        && (passage !== null || fileComments.length > 0);
    const outlineOn = isFile && outline.length > 1;
    const nodes = useMemo(
        () => fileTree(filterEntries(entries ?? [], query)),
        [entries, query],
    );

    const canPublish = source === "private" && publish !== undefined && publish.repos.length > 0;

    if (!isFile) {
        return (
            <div className="sf-grid" ref={root} aria-label="Project library">
                <div className="sf-top">
                    <header className="sf-head ui-toolbar">
                        <IconButton icon="back" label={backLabel} onClick={onClose} />
                        <span className="sf-identity">
                            <span className="sf-title">
                                Project library · {library_where(place)}
                            </span>
                        </span>
                        <span className="sf-actions">
                            {canPublish && (
                                <button
                                    type="button"
                                    className="ui-btn"
                                    aria-haspopup="dialog"
                                    onClick={() => setPublishing(true)}
                                >
                                    Publish to repo
                                </button>
                            )}
                            <IconButton
                                icon="reload"
                                label="Refresh the project library"
                                onClick={() => setRefresh((old) => old + 1)}
                            />
                        </span>
                    </header>
                    {sourceNotice !== "" && <p className="sf-facts">{sourceNotice}</p>}
                    {behind}
                </div>
                {publishing && canPublish && (
                    <ProjectLibraryPublish
                        project={publish.project}
                        repos={publish.repos}
                        onClose={() => setPublishing(false)}
                    />
                )}
                <div className="sf-scroll">
                <div className="sf-library">
                    <div className="sf-filter">
                        <input
                            ref={filter}
                            className="ui-input"
                            type="search"
                            aria-label="Filter project library"
                            placeholder="Find a document"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                    </div>
                    {listing.error !== null && (
                        <p className="needs-human sf-empty">{listing.error}</p>
                    )}
                    {listing.value?.truncated === true && (
                        <p className="sf-facts">
                            The list stopped at its limit. Some files are not shown.
                        </p>
                    )}
                    {entries !== undefined && entries.length === 0 && listing.error === null && (
                        <p className="muted sf-empty">
                            No documents in this project library yet.
                        </p>
                    )}
                    {nodes.length > 0 && (
                        <Tree
                            nodes={nodes}
                            depth={0}
                            shown={null}
                            allOpen
                            toggled={toggled}
                            counts={counts}
                            now={now}
                            onPick={openFile}
                            onToggle={(path, open) =>
                                setToggled((old) => ({ ...old, [path]: open }))}
                        />
                    )}
                </div>
                </div>
            </div>
        );
    }

    return (
        <div
            className="sf-grid"
            ref={root}
            data-comments={commentsOpen}
            data-outline={outlineOn}
            data-wrap={wrap}
            aria-label="Project library"
        >
                <ReaderHead
                    title={fileTitle(shown)}
                    crumbs={breadcrumbs(shown)}
                    facts={facts}
                    note={note?.text ?? ""}
                    noteBad={note?.bad === true}
                    treeShown={treeShown}
                    editing={false}
                    markdown={viewer === "markdown"}
                    raw={raw}
                    wrap={wrap}
                    showWrap={readsText && file !== undefined && (viewer !== "markdown" || raw)}
                    stale={false}
                    canAct={file !== undefined}
                    canComment={file !== undefined && canComment}
                    canEdit={false}
                    draftCount={canComment ? fileDrafts.length : 0}
                    onSendDrafts={() => setSendingReview(true)}
                    outline={outline}
                    extra={behind}
                    onBack={() => openFile("")}
                    onTree={() => setTreeShown((old) => !old)}
                    onCrumb={() => openFile("")}
                    onRaw={() => setRaw(!raw)}
                    onWrap={() => setWrap((old) => !old)}
                    onReload={() => setRefresh((old) => old + 1)}
                    onComment={() => {
                        if (!canComment) {
                            return;
                        }
                        const whole = { quote: "", heading: null };
                        setPassage(selectedPassage(body.current) ?? whole);
                        setOffer(null);
                    }}
                    onEdit={() => undefined}
                    onCancel={() => undefined}
                    onSave={() => undefined}
                    onCopy={() => act(
                        navigator.clipboard.writeText(file?.text ?? ""),
                        () => "text copied",
                    )}
                    onReveal={() => act(revealLibraryFile(base, shown), () => "shown")}
                    onDownload={() => act(
                        downloadLibraryFile(base, shown),
                        (saved) => `saved to ${saved}`,
                    )}
                    onJump={jump}
                />
                {(commentsOpen || outlineOn) && (
                    <div className="sf-rail">
                        {commentsOpen && session !== null && (
                            <FileAside
                                dir={session.dir}
                                comments={fileComments}
                                onShow={(comment) =>
                                    setFocus({ id: comment.id, tick: Date.now() })}
                            >
                                {passage !== null && canComment && (
                                    <Composer
                                        passage={passage}
                                        agents={session.agents}
                                        onSend={sendComment}
                                        onCancel={() => setPassage(null)}
                                    />
                                )}
                            </FileAside>
                        )}
                        {outlineOn && <OutlineColumn items={outline} onJump={jump} />}
                    </div>
                )}
                <section className="sf-scroll" ref={scroller} aria-label={shown}>
                    {viewer === "image" && !missing && (
                        <img
                            className="sf-image"
                            src={libraryImageUrl(base, shown, siteToken)}
                            alt={shown}
                        />
                    )}
                    {entry !== undefined && (
                        <FileViewerPane
                            viewer={viewer}
                            dir={session?.dir ?? ""}
                            siteToken={siteToken}
                            path={shown}
                            bytes={entry.bytes}
                            source={raw}
                            siteUrlOf={(path) => librarySiteUrl(base, path, siteToken)}
                            onSource={() => setRaw(!raw)}
                            onReveal={() => act(revealLibraryFile(base, shown), () => "shown")}
                            onDownload={() => act(
                                downloadLibraryFile(base, shown),
                                (saved) => `saved to ${saved}`,
                            )}
                        />
                    )}
                    {missing && (
                        <p className="needs-human sf-empty">
                            {`${shown} is not in this project library.`}
                        </p>
                    )}
                    {readsText && !missing && file === undefined && (
                        <p className={loaded.error !== null
                            ? "needs-human sf-empty"
                            : "muted sf-empty"}
                        >
                            {loaded.error ?? `Loading ${shown}…`}
                        </p>
                    )}
                    {file !== undefined && (
                        <Document
                            dir={session?.dir ?? ""}
                            siteToken={siteToken}
                            file={file}
                            codeLinks={session?.codeLinks ?? null}
                            raw={raw}
                            comments={fileComments}
                            focus={focus}
                            bodyRef={body}
                            imageUrlOf={(target) => libraryImageUrl(base, target, siteToken)}
                            onOutline={setOutline}
                            onOpen={openFile}
                            onSelect={select}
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
            {treeShown && (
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
                        onPick={openFile}
                        onToggle={(path, open) => setToggled((old) => ({ ...old, [path]: open }))}
                        onClose={() => setTreeShown(false)}
                    />
                </>
            )}
            {offer !== null && passage === null && canComment && (
                <button
                    type="button"
                    className="ui-btn sf-offer"
                    style={{ left: offer.x, top: offer.y }}
                    title="Comment on the selected text, for an agent"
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

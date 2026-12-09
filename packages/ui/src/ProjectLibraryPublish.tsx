// Dialog for one-way publishing of a private project library into a folder of one of the
// project's repos. Opens with a live preview against `origin/<base>`, warns on Spinner
// mentions without blocking, disables `Publish` on blockers or zero changes, and shows the
// opened pull request link on completion.
import { useEffect, useState } from "react";

import {
    library_publish_path_problem,
    normalize_library_publish_path,
    type LibraryPublishPreviewResponse,
    type LibraryPublishResponse,
} from "@spinner/protocol";

import {
    canSubmitPublish,
    publishCountsLabel,
    publishMentionsSummary,
    readSavedPublishChoice,
    writeSavedPublishChoice,
} from "./project-library-publish.ts";
import { previewLibraryPublish, publishProjectLibrary } from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";
import "./library-publish.css";

const PATH_DEBOUNCE_MS = 250;

export interface ProjectLibraryPublishProps {
    project: string;
    repos: readonly string[];
    onClose: () => void;
}

export function ProjectLibraryPublish(props: ProjectLibraryPublishProps) {
    const { project, repos, onClose } = props;
    const [initial] = useState(() => readSavedPublishChoice(project, repos));
    const [repo, setRepo] = useState(initial.repo);
    const [pathInput, setPathInput] = useState(initial.path);
    const [activePath, setActivePath] = useState(initial.path);
    const [savedPath, setSavedPath] = useState(initial.path);
    const [refreshSeq, setRefreshSeq] = useState(0);
    const [preview, setPreview] = useState<LibraryPublishPreviewResponse | null>(null);
    const [loadingPreview, setLoadingPreview] = useState(false);
    const [previewError, setPreviewError] = useState<string | null>(null);
    const [publishing, setPublishing] = useState(false);
    const [publishError, setPublishError] = useState<string | null>(null);
    const [result, setResult] = useState<LibraryPublishResponse | null>(null);

    const pathProblem = library_publish_path_problem(pathInput);
    const normalized = pathProblem === null ? normalize_library_publish_path(pathInput) : "";

    useEffect(() => {
        if (pathProblem !== null || normalized === activePath) {
            return;
        }
        const timer = window.setTimeout(() => setActivePath(normalized), PATH_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [pathProblem, normalized, activePath]);

    useEffect(() => {
        if (result !== null || repo === "" || library_publish_path_problem(activePath) !== null) {
            return;
        }
        const clean = normalize_library_publish_path(activePath);
        writeSavedPublishChoice(project, { repo, path: clean });
        setSavedPath(clean);
        const controller = new AbortController();
        setLoadingPreview(true);
        setPreviewError(null);
        previewLibraryPublish(project, { repo, path: clean }, controller.signal).then(
            (data) => {
                if (controller.signal.aborted) {
                    return;
                }
                setPreview(data);
                setLoadingPreview(false);
            },
            (failure: unknown) => {
                if (controller.signal.aborted) {
                    return;
                }
                setPreview(null);
                setPreviewError(daemonSentence(failure));
                setLoadingPreview(false);
            },
        );
        return () => controller.abort();
    }, [project, repo, activePath, refreshSeq, result]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !publishing) {
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose, publishing]);

    const triggerPreviewNow = () => {
        if (pathProblem !== null) {
            return;
        }
        setPublishError(null);
        if (normalized !== activePath) {
            setActivePath(normalized);
        } else {
            setRefreshSeq((old) => old + 1);
        }
    };

    const previewMatches = preview !== null && preview.repo === repo
        && preview.path === normalized;
    const currentPreview = previewMatches ? preview : null;
    const ready = canSubmitPublish(currentPreview, pathProblem, loadingPreview, publishing);

    const submit = () => {
        if (!ready || currentPreview === null) {
            return;
        }
        setPublishing(true);
        setPublishError(null);
        writeSavedPublishChoice(project, { repo, path: normalized });
        setSavedPath(normalized);
        publishProjectLibrary(project, { repo, path: normalized }).then(
            (response) => {
                setPublishing(false);
                setResult(response);
            },
            (failure: unknown) => {
                setPublishing(false);
                setPublishError(daemonSentence(failure));
            },
        );
    };

    return (
        <div
            className="confirm ui-dialog lp-dialog"
            role="dialog"
            aria-label="Publish library to repo"
        >
            <h3>Publish library to repo</h3>
            {result === null ? (
                <>
                    <div className="lp-fields">
                        <span className="lp-field-label">Repository</span>
                        {repos.length > 1 ? (
                            <select
                                className="ui-select lp-repo-select"
                                aria-label="Repository"
                                value={repo}
                                disabled={publishing}
                                onChange={(event) => {
                                    setRepo(event.target.value);
                                    setPublishError(null);
                                }}
                            >
                                {repos.map((key) => (
                                    <option key={key} value={key}>{key}</option>
                                ))}
                            </select>
                        ) : (
                            <span className="lp-repo-readonly">{repo}</span>
                        )}
                        <label className="lp-field-label" htmlFor="lp-path-field">Folder</label>
                        <div className="lp-path-row">
                            <input
                                id="lp-path-field"
                                className="ui-input lp-path-input"
                                aria-label="Folder path"
                                value={pathInput}
                                data-as-saved={pathInput === savedPath ? "" : undefined}
                                placeholder="docs"
                                spellCheck={false}
                                disabled={publishing}
                                onChange={(event) => {
                                    setPathInput(event.target.value);
                                    setPublishError(null);
                                }}
                                onBlur={triggerPreviewNow}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                        event.preventDefault();
                                        triggerPreviewNow();
                                    }
                                }}
                            />
                            <button
                                type="button"
                                className="ui-btn"
                                disabled={loadingPreview || publishing || pathProblem !== null}
                                onClick={triggerPreviewNow}
                            >
                                Refresh
                            </button>
                        </div>
                    </div>
                    <PublishPreviewBody
                        pathProblem={pathProblem}
                        loading={loadingPreview}
                        error={previewError}
                        preview={currentPreview}
                    />
                    {publishError !== null && (
                        <p className="needs-human" role="alert">{publishError}</p>
                    )}
                    <div className="ui-dialog-actions">
                        <button
                            type="button"
                            className="ui-btn"
                            disabled={publishing}
                            onClick={onClose}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary"
                            disabled={!ready}
                            onClick={submit}
                        >
                            {publishing ? "Publishing…" : "Publish"}
                        </button>
                    </div>
                </>
            ) : (
                <PublishResultBody result={result} onClose={onClose} />
            )}
        </div>
    );
}

function PublishPreviewBody(props: {
    pathProblem: string | null;
    loading: boolean;
    error: string | null;
    preview: LibraryPublishPreviewResponse | null;
}) {
    const { pathProblem, loading, error, preview } = props;
    if (pathProblem !== null) {
        return <p className="needs-human">Folder path {pathProblem}.</p>;
    }
    if (error !== null) {
        return <p className="needs-human" role="alert">{error}</p>;
    }
    if (preview === null) {
        return <p className="muted">{loading ? "Checking changes…" : "Enter a folder path."}</p>;
    }
    const mentions = preview.spinner_mentions.length > 0
        ? publishMentionsSummary(preview.spinner_mentions)
        : null;
    const hiddenCount = preview.skipped_hidden.length;
    return (
        <div className="lp-preview">
            <p className="lp-target">
                {preview.full_name ?? preview.repo} · {preview.base} · {preview.path}/
                {loading ? " · refreshing…" : ""}
            </p>
            {preview.unchanged ? (
                <p className="muted lp-unchanged">Already up to date with {preview.base}.</p>
            ) : (
                <>
                    <p className="lp-counts">
                        {publishCountsLabel(
                            preview.add_count,
                            preview.update_count,
                            preview.remove_count,
                        )}
                    </p>
                    <div className="lp-files" aria-label="Files to publish">
                        <FileGroup
                            label="Added"
                            prefix="+"
                            kindClass="lp-file-add"
                            files={preview.add}
                            total={preview.add_count}
                        />
                        <FileGroup
                            label="Updated"
                            prefix="~"
                            kindClass="lp-file-update"
                            files={preview.update}
                            total={preview.update_count}
                        />
                        <FileGroup
                            label="Removed"
                            prefix="-"
                            kindClass="lp-file-remove"
                            files={preview.remove}
                            total={preview.remove_count}
                        />
                    </div>
                </>
            )}
            {hiddenCount > 0 && (
                <p className="muted lp-hidden">
                    {hiddenCount} hidden {hiddenCount === 1 ? "file is" : "files are"} skipped.
                </p>
            )}
            {mentions !== null && (
                <div className="ui-notice ui-notice-warn lp-notice" role="status">
                    <span>{mentions.heading}</span>
                    <ul className="lp-mention-list">
                        {mentions.shown.map((file) => (
                            <li key={file}><code>{file}</code></li>
                        ))}
                        {mentions.more > 0 && <li>and {mentions.more} more</li>}
                    </ul>
                </div>
            )}
            {preview.blockers.length > 0 && (
                <ul
                    className="ui-notice ui-notice-warn lp-blockers"
                    aria-label="What blocks publishing"
                >
                    {preview.blockers.map((sentence) => <li key={sentence}>{sentence}</li>)}
                </ul>
            )}
        </div>
    );
}

function FileGroup(props: {
    label: string;
    prefix: string;
    kindClass: string;
    files: readonly string[];
    total: number;
}) {
    const { label, prefix, kindClass, files, total } = props;
    if (total === 0) {
        return null;
    }
    const extra = Math.max(0, total - files.length);
    return (
        <div>
            <p className="lp-group-head">{label} ({total})</p>
            <ul className="lp-group-list">
                {files.map((file) => (
                    <li key={file} className={kindClass}>{prefix} {file}</li>
                ))}
                {extra > 0 && <li className="muted">and {extra} more</li>}
            </ul>
        </div>
    );
}

function PublishResultBody(props: { result: LibraryPublishResponse; onClose: () => void }) {
    const { result, onClose } = props;
    return (
        <div className="lp-preview">
            {result.unchanged ? (
                <p className="muted lp-unchanged">Already up to date with {result.base}.</p>
            ) : (
                <>
                    <div className="ui-notice ui-notice-ok lp-done">
                        <span>
                            Pull request opened:{" "}
                            <a href={result.url} target="_blank" rel="noreferrer">
                                {result.url}
                            </a>
                        </span>
                    </div>
                    <p className="lp-counts">
                        {publishCountsLabel(result.added, result.updated, result.removed)}
                    </p>
                    <p className="muted lp-branch">
                        {result.repo} · {result.branch} → {result.base}
                    </p>
                </>
            )}
            <div className="ui-dialog-actions">
                <button type="button" className="ui-btn ui-btn-primary" onClick={onClose}>
                    Close
                </button>
            </div>
        </div>
    );
}

// Reads and writes the routes that return data rather than a job: mission, threads, the post
// and approve previews and the context files. The UI keeps what these
// return in component state only until the next event for the session moves a revision counter.
import { useEffect, useState } from "react";

import type {
    ApprovalAnswerRequest,
    ApprovalView,
    ApprovalsResponse,
    ArchiveListResponse,
    ArchiveSizeResponse,
    AttachmentResponse,
    CodeChangedResponse,
    CodeDiffResponse,
    CodeFileResponse,
    CodeOpenRequest,
    CodeReposResponse,
    CodeResolveResponse,
    CodeTreeResponse,
    CommentResponse,
    CommentsResponse,
    DeleteCommentResponse,
    EditCommentDraftRequest,
    LibraryPublishPreviewResponse,
    LibraryPublishRequest,
    LibraryPublishResponse,
    LibraryResponse,
    NewCommentRequest,
    SendCommentDraftsRequest,
    SendCommentDraftsResponse,
    SessionFileDownloadResponse,
    SessionFileFolderResponse,
    SessionFileMoveResponse,
    SessionFilePutResponse,
    SessionFileRenameResponse,
    SessionFileResponse,
    SessionFileSaveRequest,
    SessionFilesResponse,
    SessionFileTrashResponse,
    SessionFileUntrashResponse,
    AgentEventsResponse,
    ContextFileResponse,
    ContextResponse,
    CostGroup,
    CostsResponse,
    DefaultBriefResponse,
    ExtractRequest,
    ExtractResponse,
    HealthResponse,
    JobResponse,
    IntegrationsResponse,
    InboxMessageRequest,
    InboxMessageResponse,
    SessionResponse,
    SessionView,
    ShortNameRequest,
    MissionView,
    MissionViewResponse,
    PiEvent,
    ApproveResponse,
    ApproveView,
    PostResponse,
    PostView,
    PluginBlock,
    PluginJson,
    ProjectCreateRequest,
    ProjectCreateResponse,
    PreviewLoginRequest,
    PreviewLoginResponse,
    ProjectAccountRequest,
    ProjectAccountsResponse,
    ProjectAccountView,
    ProjectCheckLine,
    ProjectCodeResponse,
    ProjectCheckResponse,
    ProjectDetailResponse,
    ProjectExportResponse,
    ProjectHelpResponse,
    ProjectInspectRequest,
    ProjectInspectResponse,
    ProjectRenameBlockersResponse,
    ProjectRenameRequest,
    ProjectSpecRequest,
    RepoUpdateConflict,
    RepoUpdateResponse,
    ThreadsView,
} from "@spinner/protocol";

import { accountRoute, loginRoute } from "./preview-login.ts";
import { postFailure } from "./events-client.ts";
import { isRepoUpdateConflict } from "./repo-behind.ts";
import { reportWrite, untilAnswered } from "./session-writes.ts";

async function failure(method: string, path: string, response: Response): Promise<Error> {
    return new Error(`${method} ${path} failed (${response.status}): ${await response.text()}`);
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(path, signal === undefined ? {} : { signal });
    if (!response.ok) {
        throw await failure("GET", path, response);
    }
    return (await response.json()) as T;
}

async function send<T>(method: "PUT" | "POST", path: string, body: unknown): Promise<T> {
    const response = await untilAnswered(fetch(path, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw await failure(method, path, response);
    }
    reportWrite(method, path);
    return (await response.json()) as T;
}

/** `PUT /sessions/:dir/short-name`; rejects with the daemon's sentence when refused. */
export async function putShortName(dir: string, shortName: string): Promise<SessionView> {
    const path = `/sessions/${encodeURIComponent(dir)}/short-name`;
    const body: ShortNameRequest = { short_name: shortName };
    return (await send<SessionResponse>("PUT", path, body)).session;
}

/**
 * A call to a plugin's project route, `/projects/:name/<id>/<rest>`: the plugin's own JSON.
 * It rejects with the daemon's sentence, as a refused action does.
 */
export async function pluginProjectCall(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: PluginBlock,
    signal?: AbortSignal,
): Promise<PluginJson> {
    const asked = fetch(path, {
        method,
        ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
    });
    const response = await (method === "GET" ? asked : untilAnswered(asked));
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
    // SAFETY: a plugin's project route answers JSON.
    return (await response.json()) as PluginJson;
}

/** `GET /approvals`: the approvals that wait, and the last answered ones. */
export async function fetchApprovals(signal: AbortSignal): Promise<ApprovalView[]> {
    const response = await fetch("/approvals", { signal });
    if (!response.ok) {
        throw new Error(`GET /approvals failed with status ${response.status}`);
    }
    // SAFETY: the route answers an `ApprovalsResponse`.
    return ((await response.json()) as ApprovalsResponse).approvals;
}

/**
 * The operator's one answer to an approval. It rejects with the daemon's sentence: a
 * phrase that is not the one asked, or an approval that has its answer already.
 */
export async function answerApproval(
    id: string,
    verb: "approve" | "refuse",
    phrase: string | undefined,
): Promise<void> {
    const path = `/approvals/${encodeURIComponent(id)}/${verb}`;
    const body: ApprovalAnswerRequest = phrase === undefined ? {} : { phrase };
    const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
}

/**
 * The PRs of a paste, resolved against a project. Synchronous on the daemon. The compose box
 * calls it after a pause in the typing and aborts it when the text moves again.
 */
/** Runs the failed and skipped setup steps again. 409 when one already runs. */
export function retrySetup(dir: string): Promise<JobResponse> {
    return send("POST", `/sessions/${dir}/setup/retry`, {});
}

export async function extractPrs(
    body: ExtractRequest,
    signal: AbortSignal,
): Promise<ExtractResponse> {
    const path = "/sessions/extract";
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
    }));
    if (!response.ok) {
        throw await failure("POST", path, response);
    }
    return (await response.json()) as ExtractResponse;
}

export async function fetchMission(dir: string, signal: AbortSignal): Promise<string> {
    const path = `/sessions/${dir}/mission`;
    const response = await fetch(path, { signal });
    if (!response.ok) {
        throw await failure("GET", path, response);
    }
    return response.text();
}

/** The structured mission (s014); `mission.changed` carries the same shape after a write. */
export async function fetchMissionView(dir: string, signal: AbortSignal): Promise<MissionView> {
    const response = await getJson<MissionViewResponse>(`/sessions/${dir}/mission/view`, signal);
    return response.view;
}

/** `POST /sessions/:dir/spend-limit`. Null removes the limit and lifts a pause. */
export async function setSpendLimit(
    dir: string,
    limitUsd: number | null,
): Promise<SessionResponse> {
    return send("POST", `/sessions/${dir}/spend-limit`, { limit_usd: limitUsd });
}

/** Writes an `inbox/` message; the daemon delivers it and sends `inbox.message`. */
export async function postInbox(
    dir: string,
    body: InboxMessageRequest,
): Promise<InboxMessageResponse> {
    return send("POST", `/sessions/${dir}/inbox`, body);
}

export async function fetchThreads(dir: string, signal: AbortSignal): Promise<ThreadsView> {
    return (await getJson<{ threads: ThreadsView }>(`/sessions/${dir}/threads`, signal)).threads;
}

export async function refreshThreads(dir: string): Promise<ThreadsView> {
    const path = `/sessions/${dir}/threads/refresh`;
    const body = await send<{ threads: ThreadsView }>("POST", path, {});
    return body.threads;
}

export type ThreadVerb = "reply" | "resolve" | "flag";

export async function threadAction(
    dir: string,
    verb: ThreadVerb,
    thread: string,
    repo: string,
    body: Record<string, string>,
): Promise<void> {
    const id = encodeURIComponent(thread);
    const query = `?pr=${encodeURIComponent(repo)}`;
    await send("POST", `/sessions/${dir}/threads/${id}/${verb}${query}`, body);
}

/** The tree of the session directory, for the Files view. */
export async function fetchSessionFiles(
    dir: string,
    signal: AbortSignal,
): Promise<SessionFilesResponse> {
    return getJson<SessionFilesResponse>(`/sessions/${dir}/files`, signal);
}

/** A text file of the session. A binary or an oversized file is refused with the reason. */
export async function fetchSessionFile(
    dir: string,
    path: string,
    signal: AbortSignal,
): Promise<SessionFileResponse> {
    const query = `?path=${encodeURIComponent(path)}`;
    return getJson<SessionFileResponse>(`/sessions/${dir}/files/text${query}`, signal);
}

/** Saves the operator's edit; refused when the file changed since `mtime`. */
export async function saveSessionFile(
    dir: string,
    body: SessionFileSaveRequest,
): Promise<SessionFileResponse> {
    return send("PUT", `/sessions/${dir}/files/text`, body);
}

/** Archived sessions, read from disk. Nothing is started. Sizes are a separate read. */
export function fetchArchive(signal?: AbortSignal): Promise<ArchiveListResponse> {
    return getJson<ArchiveListResponse>("/archive", signal);
}

/** The size of one archived session, walked only when its page or delete dialog is open. */
export function fetchArchiveSize(dir: string, signal?: AbortSignal): Promise<ArchiveSizeResponse> {
    return getJson<ArchiveSizeResponse>(`/archive/${dir}/size`, signal);
}

/** Moves an archived session back. The watcher then sends `session.created`. */
export async function restoreArchive(dir: string): Promise<void> {
    await send("POST", `/archive/${dir}/restore`, {});
}

/** Shows the archived directory in Finder. */
export async function revealArchive(dir: string): Promise<void> {
    await send("POST", `/archive/${dir}/reveal`, {});
}

/** Deletes one archived session. The pull requests on GitHub stay. */
export async function deleteArchive(dir: string): Promise<void> {
    const path = `/archive/${dir}`;
    const response = await untilAnswered(fetch(path, { method: "DELETE" }));
    if (!response.ok) {
        throw await failure("DELETE", path, response);
    }
}

/** Shows a file, or the session directory for `""`, in the file manager. */
export async function revealSessionFile(dir: string, path: string): Promise<void> {
    await send("POST", `/sessions/${dir}/files/reveal`, { path });
}

/** Copies a file to the Downloads folder; answers the copy's path. */
export async function downloadSessionFile(dir: string, path: string): Promise<string> {
    const body = await send<SessionFileDownloadResponse>(
        "POST", `/sessions/${dir}/files/download`, { path },
    );
    return body.saved;
}

/** The daemon's sentence, when the body is `{ error }`; otherwise the raw text. */
async function fileError(method: string, path: string, response: Response): Promise<Error> {
    const text = await response.text();
    let sentence = text;
    try {
        const body = JSON.parse(text) as { error?: string };
        if (typeof body.error === "string" && body.error !== "") {
            sentence = body.error;
        }
    } catch {
        sentence = text;
    }
    return new Error(sentence === "" ? `${method} ${path} failed (${response.status})` : sentence);
}

async function postFile<T>(dir: string, route: string, body: unknown): Promise<T> {
    const path = `/sessions/${dir}/files/${route}`;
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw await fileError("POST", path, response);
    }
    reportWrite("POST", path);
    return (await response.json()) as T;
}

/** Moves each path into `folder` (`""` is the session root). */
export function moveSessionFiles(
    dir: string, from: readonly string[], folder: string,
): Promise<SessionFileMoveResponse> {
    return postFile(dir, "move", { from, to: folder });
}

/** The same folder, a new name. */
export function renameSessionFile(
    dir: string, path: string, name: string,
): Promise<SessionFileRenameResponse> {
    return postFile(dir, "rename", { path, name });
}

/** Makes one folder. `path` includes the parent. */
export function createSessionFolder(
    dir: string, path: string,
): Promise<SessionFileFolderResponse> {
    return postFile(dir, "folder", { path });
}

/** Moves each path into the session trash. Nothing is deleted. */
export function trashSessionFiles(
    dir: string, paths: readonly string[],
): Promise<SessionFileTrashResponse> {
    return postFile(dir, "trash", { paths });
}

/** Moves a trash's pairs back. `items` are those pairs, reversed. Never overwrites. */
export function untrashSessionFiles(
    dir: string, items: readonly { from: string; to: string }[],
): Promise<SessionFileUntrashResponse> {
    return postFile(dir, "untrash", { items });
}

/** Writes a new file the operator dropped in. `data` is base64. Never overwrites. */
export function putSessionFile(
    dir: string, folder: string, name: string, data: string,
): Promise<SessionFilePutResponse> {
    return postFile(dir, "put", { folder, name, data });
}

/** A read of the Library's `Code` root; rejects with the daemon's sentence. */
async function getCode<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(path, signal === undefined ? {} : { signal });
    if (!response.ok) {
        throw await fileError("GET", path, response);
    }
    return (await response.json()) as T;
}

/** The root of the code routes of a session: its worktrees. */
export function sessionCodeBase(dir: string): string {
    return `/sessions/${dir}/code`;
}

/** The root of the code routes of a project: the main checkout of each of its repos. */
export function projectCodeBase(name: string): string {
    return `/projects/${encodeURIComponent(name)}/code`;
}

function codePath(base: string, repo: string, route: string, path?: string): string {
    const query = path === undefined ? "" : `?path=${encodeURIComponent(path)}`;
    return `${base}/${encodeURIComponent(repo)}/${route}${query}`;
}

/** The session's repos that have a worktree, and whether VS Code can be opened. */
export function fetchCodeRepos(dir: string, signal: AbortSignal): Promise<CodeReposResponse> {
    return getCode(sessionCodeBase(dir), signal);
}

/** A project's repos with what is checked out in each, and whether VS Code can be opened. */
export function fetchProjectCode(
    name: string, signal: AbortSignal,
): Promise<ProjectCodeResponse> {
    return getCode(projectCodeBase(name), signal);
}

/** The entries of one directory under a code root (`sessionCodeBase`, `projectCodeBase`). */
export function fetchCodeDir(base: string, repo: string, path: string): Promise<CodeTreeResponse> {
    return getCode(codePath(base, repo, "tree", path));
}

/** A file under a code root, as its source. */
export function fetchCodeFile(
    base: string, repo: string, path: string, signal: AbortSignal,
): Promise<CodeFileResponse> {
    return getCode(codePath(base, repo, "file", path), signal);
}

/** What the session changed in a worktree, against its base. */
export function fetchCodeChanged(
    dir: string, repo: string, signal: AbortSignal,
): Promise<CodeChangedResponse> {
    return getCode(codePath(sessionCodeBase(dir), repo, "changed"), signal);
}

/** The diff of one file a session changed, against the session's base. */
export function fetchCodeDiff(
    dir: string, repo: string, path: string, signal: AbortSignal,
): Promise<CodeDiffResponse> {
    return getCode(codePath(sessionCodeBase(dir), repo, "diff", path), signal);
}

/** The daemon's URL of an image under a code root. */
export function codeImageUrl(base: string, repo: string, path: string): string {
    return codePath(base, repo, "image", path);
}

/** A post to a code route. Both are quiet writes (`QUIET_WRITES`): looking is not a change. */
async function postCode<T>(base: string, route: "resolve" | "open", body: unknown): Promise<T> {
    const path = `${base}/${route}`;
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw await fileError("POST", path, response);
    }
    reportWrite("POST", path);
    return (await response.json()) as T;
}

/** Which of `candidates` name a place in a session repo. */
export function resolveCode(dir: string, candidates: string[]): Promise<CodeResolveResponse> {
    return postCode(sessionCodeBase(dir), "resolve", { candidates });
}

/** Opens a file, or a repo's root for `""`, in VS Code on the daemon's machine. */
export async function openInEditor(base: string, request: CodeOpenRequest): Promise<void> {
    await postCode(base, "open", request);
}

/**
 * The project library's flat file listing (`GET /sessions/:dir/library` or
 * `/projects/:name/library`).
 */
export function fetchLibrary(base: string, signal: AbortSignal): Promise<LibraryResponse> {
    return getCode(base, signal);
}

/** A text document of the project library (`editable: false`). */
export function fetchLibraryFile(
    base: string,
    path: string,
    signal: AbortSignal,
): Promise<SessionFileResponse> {
    return getCode(`${base}/text?path=${encodeURIComponent(path)}`, signal);
}

/** Shows a project library file (or its folder for `""`) in the file manager. */
export async function revealLibraryFile(base: string, path: string): Promise<void> {
    await send("POST", `${base}/reveal`, { path });
}

/** Copies a project library file to the Downloads folder; answers the copy's path. */
export async function downloadLibraryFile(base: string, path: string): Promise<string> {
    const body = await send<SessionFileDownloadResponse>("POST", `${base}/download`, { path });
    return body.saved;
}

/** `POST /projects/:name/library/publish/preview`: diff a private library vs `origin/<base>`. */
export async function previewLibraryPublish(
    project: string,
    body: LibraryPublishRequest,
    signal?: AbortSignal,
): Promise<LibraryPublishPreviewResponse> {
    const path = `/projects/${encodeURIComponent(project)}/library/publish/preview`;
    const init: RequestInit = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    };
    if (signal !== undefined) {
        init.signal = signal;
    }
    const response = await fetch(path, init);
    if (!response.ok) {
        throw await failure("POST", path, response);
    }
    return (await response.json()) as LibraryPublishPreviewResponse;
}

/** `POST /projects/:name/library/publish`: push a fresh branch and open one pull request. */
export async function publishProjectLibrary(
    project: string,
    body: LibraryPublishRequest,
): Promise<LibraryPublishResponse> {
    const path = `/projects/${encodeURIComponent(project)}/library/publish`;
    return send<LibraryPublishResponse>("POST", path, body);
}

/** The comments on previews (s054) and on session files, newest first. */
export async function fetchComments(dir: string, signal: AbortSignal): Promise<CommentsResponse> {
    return getJson<CommentsResponse>(`/sessions/${dir}/comments`, signal);
}

/** Saves a PNG (base64, no `data:` prefix) under the session; answers its path. */
export async function postAttachment(dir: string, png: string): Promise<AttachmentResponse> {
    return send("POST", `/sessions/${dir}/attachments`, { mime: "image/png", data: png });
}

/**
 * Saves a file of any kind under the session (`POST /sessions/:dir/uploads`); answers its
 * name and its path relative to the session directory.
 */
export async function postUpload(
    dir: string,
    name: string,
    data: string,
): Promise<{ name: string; path: string }> {
    return send("POST", `/sessions/${dir}/uploads`, { name, data });
}

export async function postComment(dir: string, body: NewCommentRequest): Promise<CommentResponse> {
    return send("POST", `/sessions/${dir}/comments`, body);
}

/** The operator's reply or resolve on a preview comment. */
export async function commentAction(
    dir: string,
    id: string,
    verb: "reply" | "resolve",
    text?: string,
): Promise<CommentResponse> {
    const body = text === undefined ? {} : { text };
    return send("POST", `/sessions/${dir}/comments/${encodeURIComponent(id)}/${verb}`, body);
}

/** Replaces the text of a stored draft comment (`PUT /sessions/:dir/comments/:id`). */
export async function editCommentDraft(
    dir: string,
    id: string,
    text: string,
): Promise<CommentResponse> {
    const path = `/sessions/${dir}/comments/${encodeURIComponent(id)}`;
    const body: EditCommentDraftRequest = { text };
    const response = await untilAnswered(fetch(path, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw await fileError("PUT", path, response);
    }
    reportWrite("PUT", path);
    // SAFETY: the route answers a `CommentResponse`.
    return (await response.json()) as CommentResponse;
}

/** Discards a stored draft comment (`DELETE /sessions/:dir/comments/:id`). */
export async function deleteCommentDraft(
    dir: string,
    id: string,
): Promise<DeleteCommentResponse> {
    const path = `/sessions/${dir}/comments/${encodeURIComponent(id)}`;
    const response = await untilAnswered(fetch(path, { method: "DELETE" }));
    if (!response.ok) {
        throw await fileError("DELETE", path, response);
    }
    reportWrite("DELETE", path);
    // SAFETY: the route answers a `DeleteCommentResponse`.
    return (await response.json()) as DeleteCommentResponse;
}

/** Sends stored draft comments as one compact review message per agent. */
export async function sendCommentDrafts(
    dir: string,
    body: SendCommentDraftsRequest,
): Promise<SendCommentDraftsResponse> {
    const path = `/sessions/${dir}/comments/send`;
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    }));
    if (!response.ok) {
        throw await fileError("POST", path, response);
    }
    reportWrite("POST", path);
    // SAFETY: the route answers a `SendCommentDraftsResponse`.
    return (await response.json()) as SendCommentDraftsResponse;
}

/** The Slack post of the session's current change, or of change `change`. */
export async function fetchPost(
    dir: string,
    signal: AbortSignal,
    change?: string,
): Promise<PostView> {
    const query = change === undefined ? "" : `?change=${encodeURIComponent(change)}`;
    return (await getJson<PostResponse>(`/sessions/${dir}/post${query}`, signal)).post;
}

/** What `approve` would submit for the current change, or for change `change`. */
export async function fetchApprove(
    dir: string,
    signal: AbortSignal,
    change?: string,
): Promise<ApproveView> {
    const query = change === undefined ? "" : `?change=${encodeURIComponent(change)}`;
    return (await getJson<ApproveResponse>(`/sessions/${dir}/approve${query}`, signal)).approve;
}

export async function fetchContext(path: string, signal: AbortSignal): Promise<ContextResponse> {
    return getJson<ContextResponse>(`${path}/context`, signal);
}

export async function putContext(
    path: string,
    file: string,
    content: string,
): Promise<ContextFileResponse> {
    return send<ContextFileResponse>("PUT", `${path}/context`, { path: file, content });
}

/** The brief `POST /sessions/:dir/agents` would write for `name` in `repo`, to prefill the form. */
export async function fetchDefaultBrief(
    dir: string,
    name: string,
    repo: string,
    signal: AbortSignal,
): Promise<string> {
    const query = new URLSearchParams();
    if (name !== "") {
        query.set("name", name);
    }
    if (repo !== "") {
        query.set("repo", repo);
    }
    const path = `/sessions/${dir}/agents/default-brief?${query.toString()}`;
    return (await getJson<DefaultBriefResponse>(path, signal)).brief;
}

export interface Loaded<T> {
    value: T | undefined;
    error: string | null;
}

/**
 * Loads `read` again whenever `key` changes, which includes a revision counter. Keeps the last
 * value while a reload runs, so a panel does not blink on every event.
 */
export function useLoaded<T>(
    key: string,
    read: (signal: AbortSignal) => Promise<T>,
): Loaded<T> {
    const [state, setState] = useState<{ key: string; loaded: Loaded<T> }>({
        key,
        loaded: { value: undefined, error: null },
    });
    useEffect(() => {
        const abort = new AbortController();
        read(abort.signal).then(
            (value) => setState({ key, loaded: { value, error: null } }),
            (error: unknown) => {
                if (!abort.signal.aborted) {
                    setState((old) => ({
                        key,
                        loaded: { value: old.loaded.value, error: String(error) },
                    }));
                }
            },
        );
        return () => abort.abort();
        // `read` is a fresh closure on every render; `key` names what it reads.
    }, [key]);
    const sameSession = state.key.split("#")[0] === key.split("#")[0];
    return sameSession ? state.loaded : { value: undefined, error: null };
}

/**
 * `GET /sessions/:dir/subagents/:run/:step/events`: one subagent step's
 * transcript events. Null on a 404, which the daemon answers while the step has no transcript
 * file yet or after its run left the newest runs.
 */
export async function fetchGoldfishEvents(
    dir: string,
    run: string,
    step: number,
    signal: AbortSignal,
): Promise<PiEvent[] | null> {
    const path = `/sessions/${dir}/subagents/${encodeURIComponent(run)}/${step}/events`;
    const response = await fetch(path, { signal });
    if (response.status === 404) {
        return null;
    }
    if (!response.ok) {
        throw await failure("GET", path, response);
    }
    return ((await response.json()) as AgentEventsResponse).events;
}

/** `GET /health`: version, commit and home. The port is not on this route. */
export async function fetchHealth(signal: AbortSignal): Promise<HealthResponse> {
    return getJson("/health", signal);
}

/** `GET /integrations`: the rows Settings shows, one per plugin the daemon found. */
export async function fetchIntegrations(
    signal: AbortSignal,
): Promise<IntegrationsResponse["integrations"]> {
    const body = await getJson<IntegrationsResponse>("/integrations", signal);
    return body.integrations;
}

/** `GET /projects/:name`: the project's file, what it sets, and the sessions that use it. */
export async function fetchProjectDetail(
    name: string,
    signal: AbortSignal,
): Promise<ProjectDetailResponse> {
    return getJson(`/projects/${encodeURIComponent(name)}`, signal);
}

/** `GET /projects/help`: the example a new project's spec starts from. */
export async function fetchProjectHelp(signal: AbortSignal): Promise<ProjectHelpResponse> {
    return getJson("/projects/help", signal);
}

/** `PUT /projects/:name/spec`: the operator's edit; a refusal throws with the reason. */
export async function putProjectSpec(name: string, spec: string): Promise<ProjectDetailResponse> {
    const body: ProjectSpecRequest = { spec };
    return send("PUT", `/projects/${encodeURIComponent(name)}/spec`, body);
}

/** `GET /projects/:name/rename`: what blocks a rename now, one sentence each. */
export async function fetchRenameBlockers(name: string, signal: AbortSignal): Promise<string[]> {
    const path = `/projects/${encodeURIComponent(name)}/rename`;
    return (await getJson<ProjectRenameBlockersResponse>(path, signal)).blockers;
}

/** `POST /projects/:name/rename`; rejects with the daemon's sentence when refused. */
export async function postProjectRename(name: string, to: string): Promise<ProjectDetailResponse> {
    const body: ProjectRenameRequest = { to };
    return send("POST", `/projects/${encodeURIComponent(name)}/rename`, body);
}

/** `POST /projects`: a new project from the page's spec. */
export async function createProject(spec: string): Promise<ProjectCreateResponse> {
    const body: ProjectCreateRequest = { spec };
    return send("POST", "/projects", body);
}

/** `DELETE /projects/:name`: removes the project's directory or its link. */
export async function deleteProject(name: string): Promise<void> {
    const path = `/projects/${encodeURIComponent(name)}`;
    const response = await untilAnswered(fetch(path, { method: "DELETE" }));
    if (!response.ok) {
        throw await failure("DELETE", path, response);
    }
}

/** `GET /projects/:name/export`: the project as one file to send. Writes nothing. */
export function fetchProjectExport(
    name: string,
    signal: AbortSignal,
): Promise<ProjectExportResponse> {
    return getJson(`/projects/${encodeURIComponent(name)}/export`, signal);
}

/** `POST /projects/import/inspect`: what a project file holds. Runs nothing. */
export async function inspectProjectFile(
    text: string,
    signal: AbortSignal,
): Promise<ProjectInspectResponse> {
    const path = "/projects/import/inspect";
    const body: ProjectInspectRequest = { text };
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
    }));
    if (!response.ok) {
        throw await failure("POST", path, response);
    }
    return (await response.json()) as ProjectInspectResponse;
}

/** `GET /projects/:name/check`: what this machine lacks. It runs the project's checks. */
export async function fetchProjectCheck(
    name: string,
    signal: AbortSignal,
): Promise<ProjectCheckLine[]> {
    const path = `/projects/${encodeURIComponent(name)}/check`;
    return (await getJson<ProjectCheckResponse>(path, signal)).lines;
}

/** `GET /projects/:name/accounts`: what the spec asks for and whether it is entered. */
export async function fetchProjectAccounts(
    name: string,
    signal: AbortSignal,
): Promise<ProjectAccountView[]> {
    const path = `/projects/${encodeURIComponent(name)}/accounts`;
    return (await getJson<ProjectAccountsResponse>(path, signal)).accounts;
}

/** `PUT /projects/:name/accounts/:account`: the values go to this machine's file only. */
export async function putProjectAccount(
    name: string,
    account: string,
    body: ProjectAccountRequest,
): Promise<ProjectAccountView[]> {
    const answer = await send<ProjectAccountsResponse>("PUT", accountRoute(name, account), body);
    return answer.accounts;
}

/** `DELETE /projects/:name/accounts/:account`. */
export async function deleteProjectAccount(
    name: string,
    account: string,
): Promise<ProjectAccountView[]> {
    const path = accountRoute(name, account);
    const response = await untilAnswered(fetch(path, { method: "DELETE" }));
    if (!response.ok) {
        throw await failure("DELETE", path, response);
    }
    return ((await response.json()) as ProjectAccountsResponse).accounts;
}

/** `POST /sessions/:dir/services/:service/login`: a one-use address that signs in. */
export async function postPreviewLogin(
    dir: string,
    service: string,
    next: string,
): Promise<string> {
    const body: PreviewLoginRequest = { next };
    return (await send<PreviewLoginResponse>("POST", loginRoute(dir, service), body)).url;
}

/** Refusal from `POST /sessions/:dir/repos/:repo/update`, carrying conflicts when aborted. */
export class RepoUpdateError extends Error {
    constructor(message: string, readonly conflict?: RepoUpdateConflict) {
        super(message);
    }
}

function parseUpdateError(path: string, status: number, text: string): RepoUpdateError {
    try {
        const parsed: unknown = JSON.parse(text);
        if (isRepoUpdateConflict(parsed)) {
            return new RepoUpdateError(parsed.error, parsed);
        }
        if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
            const msg = (parsed as { error?: unknown }).error;
            if (typeof msg === "string" && msg !== "") {
                return new RepoUpdateError(msg);
            }
        }
    } catch {
        // Non-JSON body falls through to raw text below.
    }
    return new RepoUpdateError(text === "" ? `POST ${path} failed (${status})` : text);
}

/** Fetches the repo's base and merges or rebases it into the session's worktree. */
export async function updateSessionRepo(dir: string, repo: string): Promise<RepoUpdateResponse> {
    const path = `/sessions/${encodeURIComponent(dir)}/repos/${encodeURIComponent(repo)}/update`;
    const response = await untilAnswered(fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
    }));
    if (!response.ok) {
        throw parseUpdateError(path, response.status, await response.text());
    }
    reportWrite("POST", path);
    return (await response.json()) as RepoUpdateResponse;
}

/** `GET /costs` over a span of local-zone days, grouped. The Usage section's report. */
export async function fetchCosts(
    from: string,
    to: string,
    group: CostGroup,
    signal: AbortSignal,
): Promise<CostsResponse> {
    const query = new URLSearchParams({ from, to, group });
    return getJson(`/costs?${query.toString()}`, signal);
}

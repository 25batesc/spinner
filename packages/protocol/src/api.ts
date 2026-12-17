// The daemon's HTTP and WebSocket surface, API v1. The daemon binds to loopback only; there is
// no authentication in v1. Request and response bodies are JSON. Reads return a `SessionView`,
// the one shape the UI renders; writes return `202 { job }` at once and report progress as
// `job.log` and `job.finished` events (MISSION.md s003, Contracts: "actions are jobs").

import type { SpinnerEvent } from "./events.js";
import type { PipelineConfig, PrFacts, StageResult } from "./pipeline.js";
import type { AgentPrompt, PiEvent } from "./agent-event.js";
import type {
    AgentProcessState,
    ApprovalCheckState,
    CheckState,
    HostProcess,
    PrApprovals,
    PrDiff,
    ChangeGroup,
    SessionSetup,
    PrState,
    PrThreads,
    QueueState,
    ReviewDecision,
    SessionSummary,
    Stage,
    StackLastJob,
    StackStateName,
    ThinkingLevel,
} from "./session.js";
import type { GoldfishView } from "./subagents.js";
import type { LibraryPlace, SessionLibrary } from "./library.js";
import type { SessionCost } from "./costs.js";
import type { DatabaseMode, DatabaseServer, PreviewMode } from "./stack-spec.js";
import type { AgentSeamView, PluginJson } from "./plugin.js";
import type { SpecCommand } from "./stack-share.js";
import type { SpecAccount } from "./stack-login.js";
import type { ThreadView, ThreadsView } from "./threads.js";

export const DAEMON_HOST = "127.0.0.1";
export const DAEMON_PORT = 7777;
export const DAEMON_URL = `http://localhost:${DAEMON_PORT}`;
export const EVENTS_WS_URL = `ws://localhost:${DAEMON_PORT}/events`;

/** REST routes. The key is `METHOD path`; the value documents the response body. */
export const ROUTES = {
    /** Liveness probe. */
    "GET /health": "HealthResponse",
    /** The projects a session can be created from: every `spinner.yaml` the daemon can find. */
    "GET /projects": "ProjectsResponse",
    /**
     * Make a project: the body's `spinner.yaml` text is checked and saved as
     * `<home>/projects/<name>/spinner.yaml`. Body: ProjectCreateRequest. 400 for a spec that
     * does not load or names a repo path that is not a git checkout; 409 when a project of
     * that name exists (a home project is replaced with `replace: true`).
     */
    "POST /projects": "ProjectCreateResponse",
    /** Where the spec's reference is, and a small spec to start from. */
    "GET /projects/help": "ProjectHelpResponse",
    /**
     * Register an existing `spinner.yaml` (or a directory holding one): the link
     * `<home>/projects/<spec name>` to its directory. Body: ProjectLinkRequest. 201; 400 when
     * the spec does not load, 409 when the name is taken.
     */
    "POST /projects/link": "ProjectDetailResponse",
    /** One project as `GET /projects` lists it, with its file and settings. 404 unknown. */
    "GET /projects/:name": "ProjectDetailResponse",
    /**
     * The operator saves the project's `spinner.yaml`. Body: ProjectSpecRequest. Checked as
     * `POST /projects` checks it, and its `name` must be `:name`. 400 with the reason for a
     * bad spec, 404 unknown, 409 for a project of `examples/`.
     */
    "PUT /projects/:name/spec": "ProjectDetailResponse",
    /**
     * Remove a project under `<home>/projects`: the link alone, or the directory when it holds
     * only `spinner.yaml`. 409 while a live session uses it, for a directory with other
     * files, and for a project only under `local/` or `examples/`.
     */
    "DELETE /projects/:name": "OkResponse",
    /**
     * What blocks a rename of the project now, one sentence each: an agent of one of its
     * sessions is mid turn, a job runs for one, a stack of one is up or starting, or a
     * plugin says no. An empty list: a rename can run. 404 unknown.
     */
    "GET /projects/:name/rename": "ProjectRenameBlockersResponse",
    /**
     * Rename the project. Body: ProjectRenameRequest. Its folder, the `name:` of its file,
     * every session of it (live and archived), its accounts, the default project and each
     * plugin's state follow, all or nothing. 409 with `blockers` while something blocks; 400
     * for a name that cannot be one; 409 for a name that is taken, the project's own name
     * and a project of `examples/`; 404 unknown.
     */
    "POST /projects/:name/rename": "ProjectDetailResponse",
    /**
     * The project as ONE file a person can send: its `spinner.yaml` with each repo's `url`,
     * `${REPO_<KEY>}` and `$HOME` in place of this machine's paths, and the files it names
     * beside itself under `files:`. Writes nothing. 404 unknown.
     */
    "GET /projects/:name/export": "ProjectExportResponse",
    /**
     * Read a project file before importing it. Body: ProjectInspectRequest. Runs nothing
     * and writes nothing: the answer lists the repos with the clones found on this machine
     * and every command the file can run. A file that does not load is answered 200 with
     * `problems`; 400 for a body without `text` or a text over `SPEC_TEXT_BYTES_MAX`.
     */
    "POST /projects/import/inspect": "ProjectInspectResponse",
    /**
     * Import a project file as `<home>/projects/<name>/`. Body: ProjectImportRequest. The
     * job (`import`) finds or clones each repo, writes the file with this machine's paths
     * and ends with the check. 400 for a file that does not load or a repo without a
     * choice, 409 when the name exists (a home project is replaced with `replace: true`;
     * never a linked one or one of `examples/`).
     */
    "POST /projects/import": "JobResponse",
    /** What this machine lacks for the project, one line per fact, in a fixed order. */
    "GET /projects/:name/check": "ProjectCheckResponse",
    /**
     * Run the fix of one check line (`ProjectCheckLine.id`) as a job (`fix`); the next
     * check shows the result. 404 for an unknown project or line, 409 for a line without
     * a fix.
     */
    "POST /projects/:name/check/:id/fix": "JobResponse",
    /**
     * The accounts of the project's spec: label, field names and whether this machine has
     * the values. Never a value. 404 for an unknown project.
     */
    "GET /projects/:name/accounts": "ProjectAccountsResponse",
    /**
     * Enter an account on this machine. Body: ProjectAccountRequest, every field of the
     * account, each at most `ACCOUNT_VALUE_CHARS_MAX` characters. The values go to
     * `<home>/accounts/<project>.json` (mode 600) and nowhere else. 400 with the reason.
     */
    "PUT /projects/:name/accounts/:account": "ProjectAccountsResponse",
    /** Remove an account's values from this machine. */
    "DELETE /projects/:name/accounts/:account": "ProjectAccountsResponse",
    /**
     * Preview publishing a project's private library into a folder of one of its repos.
     * Body: LibraryPublishRequest. Fetches `origin/<base>` without touching any working tree.
     * 400 for an unknown repo or invalid folder path, 404 for an unknown project, 409 when
     * the project has no private library, no repos, missing clone, or failed fetch.
     */
    "POST /projects/:name/library/publish/preview": "LibraryPublishPreviewResponse",
    /**
     * One-way publish of a project's private library into a folder of one of its repos via a
     * temporary worktree, pushing a fresh branch and opening one tool-neutral pull request.
     * Body: LibraryPublishRequest. 409 when blocked by mid-turn agents, write_repos, or a
     * concurrent publish for the same project.
     */
    "POST /projects/:name/library/publish": "LibraryPublishResponse",
    /**
     * A one-use address that signs a preview in: `http://<service host>/__spinner/login/
     * <token>?next=<path>`. Body: PreviewLoginRequest. 409 with a sentence when the service
     * has no `login`, the account is not entered or the stack is not up; 400 when `next` is
     * not a path.
     */
    "POST /sessions/:dir/services/:service/login": "PreviewLoginResponse",
    /** Every session under `~/.spinner/sessions`, as the daemon currently sees it. */
    "GET /sessions": "SessionsResponse",
    /** One session by directory name. 404 when it does not exist. */
    "GET /sessions/:dir": "SessionResponse",
    /** The raw MISSION.md of a session. Content-Type text/markdown. */
    "GET /sessions/:dir/mission": "text/markdown",
    /**
     * Create a session. Body: NewSessionRequest. With `title`, the job attaches the project.
     * With `text` (s014, chat first), the job attaches the project, adopts the `adopt` PRs,
     * starts the agent `lead` and prompts it with the text.
     */
    "POST /sessions": "JobResponse",
    /** The PR references in a paste, looked up on GitHub. Body: ExtractRequest. Synchronous. */
    "POST /sessions/extract": "ExtractResponse",
    /** Adopt PR references into an existing session. Body: SessionAdoptRequest. */
    "POST /sessions/:dir/adopt": "JobResponse",
    /**
     * Set the title in `session.yaml` and the mission heading, or pin and unpin it. Body:
     * SessionTitleRequest; `?author=<agent>` for an agent's write, the operator otherwise.
     * 409 for an agent's write while the title is pinned (dogfood #27).
     */
    "PUT /sessions/:dir/title": "SessionResponse",
    /**
     * The operator changes the session's short name, the session's name in its addresses.
     * Body: ShortNameRequest. 400 with the rule's sentence for a name that is not one; 409
     * with a sentence while the stack is up or spinning up, and for a name another live
     * session of the same project has.
     */
    "PUT /sessions/:dir/short-name": "SessionResponse",
    /** The structured mission (s014): the sections of MISSION.md parsed, derived on each read. */
    "GET /sessions/:dir/mission/view": "MissionViewResponse",
    /** Adopt PRs opened outside Spinner. Body: AdoptRequest. The job creates the session. */
    "POST /sessions/adopt": "JobResponse",
    /** Attach a project to an adopted session: worktrees on the PR branches. Body: AttachRequest */
    "POST /sessions/:dir/attach": "JobResponse",
    /**
     * Run the failed and skipped setup steps again. 409 when a setup job already runs, or
     * when nothing failed. One setup job per session.
     */
    "POST /sessions/:dir/setup/retry": "JobResponse",
    /** Bring the stack up. Body: UpRequest (optional). */
    "POST /sessions/:dir/up": "JobResponse",
    /** Stop the stack; volumes and the database stay. */
    "POST /sessions/:dir/down": "JobResponse",
    /** Remove containers, database and worktrees; archive the session. */
    "POST /sessions/:dir/close": "JobResponse",
    /** Who owns the stack spec the session's stack runs from, and the session's own as text. */
    "GET /sessions/:dir/stack-spec": "SessionStackSpecResponse",
    /**
     * Write the session's own stack spec. Body: SessionStackSpecRequest. 400 with one sentence
     * per problem for a refused spec; 409 for a session that has a project, and while the
     * stack is up or starting.
     */
    "PUT /sessions/:dir/stack-spec": "SessionStackSpecResponse",
    /**
     * The operator's shells in this session, and the places a new one can start
     * (the session directory and each worktree). The shells live in the terminal host
     * process, so a daemon restart keeps them. Not for agents.
     */
    "GET /sessions/:dir/terminals": "TerminalsResponse",
    /**
     * Start a shell in a place of this session. Body: TerminalCreateRequest.
     * 400 for a place outside the session or an unknown slot, 409 at the terminal limits
     * or while an older host holds the terminals, 503 when node-pty did not load.
     */
    "POST /sessions/:dir/terminals": "TerminalResponse",
    /** End that shell and forget it. 404 when the session or the terminal is gone. */
    "DELETE /sessions/:dir/terminals/:id": "OkResponse",
    /** Show that shell in another Terminal panel. Body: TerminalSlotRequest. */
    "POST /sessions/:dir/terminals/:id/slot": "TerminalResponse",
    /** End every shell of every session and stop the terminal host. */
    "DELETE /terminals": "TerminalsEndedResponse",
    /** Archived sessions, read from disk. Nothing is started. */
    "GET /archive": "ArchiveListResponse",
    /** Move an archived session back. 409 when that name is live. Agents stay stopped. */
    "POST /archive/:dir/restore": "OkResponse",
    /** Show the archived directory in the file manager. */
    "POST /archive/:dir/reveal": "OkResponse",
    /** Delete one archived session. A live session has no delete route. */
    "DELETE /archive/:dir": "OkResponse",
    /**
     * Size of one archived session. The list does not walk. `truncated` means the walk
     * stopped at `ARCHIVE_WALK_MAX` entries.
     */
    "GET /archive/:dir/size": "ArchiveSizeResponse",
    /** Push every changed repo and open one PR per repo as the operator. Body: PrRequest. */
    "POST /sessions/:dir/pr": "JobResponse",
    /** The review threads of every PR, from the last render. 404 without a session. */
    "GET /sessions/:dir/threads": "ThreadsResponse",
    /** Re-render `threads/` from GitHub now and return it. */
    "POST /sessions/:dir/threads/refresh": "ThreadsResponse",
    /** Reply in a thread as the operator. Body: ThreadReplyRequest. */
    "POST /sessions/:dir/threads/:id/reply": "ThreadResponse",
    /** Resolve a thread. 409 without a reply, or for a human thread when `resolve_human` is off. */
    "POST /sessions/:dir/threads/:id/resolve": "ThreadResponse",
    /** Flag a thread for the operator. Body: ThreadFlagRequest. */
    "POST /sessions/:dir/threads/:id/flag": "ThreadResponse",
    /**
     * Body: AttachmentRequest, a PNG as base64. Saves it as `artifacts/comments/<name>`. 400
     * for a bad body, 413 past `ATTACHMENT_BYTES_MAX`.
     */
    "POST /sessions/:dir/attachments": "AttachmentResponse",
    /** One saved attachment, `image/png`. 400 for a bad name, 404 when absent. */
    "GET /sessions/:dir/attachments/:name": "image/png",
    /**
     * Body: UploadRequest, any file as base64. Saves it as
     * `artifacts/uploads/<stamp>-<safe name>`. 201. 400 for a bad body, 413 past
     * `UPLOAD_BYTES_MAX`.
     */
    "POST /sessions/:dir/uploads": "UploadResponse",
    /**
     * Body: ShotRequest; `?author=<agent>` says who asks. The daemon opens the target in
     * its headless browser, saves the picture as `artifacts/shots/<day>/<name>.png`, appends
     * a line to `artifacts/shots/index.jsonl` and answers the file and the PNG. 201. 400 for
     * a bad body, 409 for a target that cannot be shown (the sentence says what to do), 413
     * past `SHOT_BYTES_MAX`, 429 past `SHOT_WAITING_MAX`, 503 without a browser, 504 for a
     * page that did not load in `SHOT_PAGE_MS`.
     */
    "POST /sessions/:dir/shots": "ShotResponse",
    /** Every preview comment of the session, newest first (s054). */
    "GET /sessions/:dir/comments": "CommentsResponse",
    /**
     * Body: NewCommentRequest. Writes `artifacts/comments/<id>.json` with secrets redacted and
     * sends the agent the text, the place and the screenshot as an image. 201. 404 for an
     * agent the session does not list; 409 past `COMMENTS_MAX`.
     */
    "POST /sessions/:dir/comments": "CommentResponse",
    /**
     * Body: CommentReplyRequest. The operator's reply goes to the agent and makes the comment
     * wait on it; the agent's reply makes it wait on the operator. 409 on a resolved comment.
     */
    "POST /sessions/:dir/comments/:id/reply": "CommentResponse",
    /** Body: CommentReplyRequest from the agent. State `suggested`, waiting on the operator. */
    "POST /sessions/:dir/comments/:id/suggest-resolve": "CommentResponse",
    /** The operator resolves; nothing waits on the comment any more. */
    "POST /sessions/:dir/comments/:id/resolve": "CommentResponse",
    /** The composed Slack message, before anything is sent. */
    "GET /sessions/:dir/post": "PostResponse",
    /** Post the composed message. Body: PostRequest with `confirm: true`; 400 otherwise. */
    "POST /sessions/:dir/post": "JobResponse",
    /** What `approve` would submit: head, diff stat and open threads per PR. */
    "GET /sessions/:dir/approve": "ApproveResponse",
    /** Submit the operator's approving review. Body: ApproveRequest with `confirm: true`. */
    "POST /sessions/:dir/approve": "JobResponse",
    /** Enqueue every PR with its head, watch, rebase and re-enqueue on a pop-out. */
    "POST /sessions/:dir/land": "JobResponse",
    /**
     * Start a change: a new branch in every worktree, the current change put aside. Body:
     * ChangeStartRequest. The job refuses on uncommitted work.
     */
    "POST /sessions/:dir/changes": "JobResponse",
    /** Make change `:id` the current one: its branch checked out in every worktree. */
    "POST /sessions/:dir/changes/:id/switch": "JobResponse",
    /**
     * Put a change in a group, or take it out. Body: ChangeGroupRequest. The group is found
     * by its name (letter case aside) or made; a `purpose` given replaces the group's. A
     * group left without a change is dropped. 404 for an unknown change.
     */
    "PUT /sessions/:dir/changes/:id/group": "SessionResponse",
    /**
     * Rename a group or reword its purpose. `:group` is the group's id or its name. Body:
     * GroupEditRequest. 404 for an unknown group; 409 when another group has the name.
     */
    "PUT /sessions/:dir/groups/:group": "SessionResponse",
    /**
     * Put a group on hold. Body: GroupHoldRequest. While it holds, the autopilot sends the
     * lead nothing about the group's pull requests. 404 for an unknown group.
     */
    "PUT /sessions/:dir/groups/:group/hold": "SessionResponse",
    /** Take a group off hold. 404 for an unknown group; a group not on hold is unchanged. */
    "DELETE /sessions/:dir/groups/:group/hold": "SessionResponse",
    /** Write one section of MISSION.md. Body: MissionSectionRequest. The daemon serializes. */
    "PUT /sessions/:dir/mission/section": "MissionSectionResponse",
    /** Write an `inbox/` message and deliver it. Body: InboxMessageRequest. */
    "POST /sessions/:dir/inbox": "InboxMessageResponse",
    /** The agent's context-file chain and loaded commands. */
    "GET /sessions/:dir/agents/:name/context": "ContextResponse",
    /** Write one context file of the chain. Body: ContextFileRequest. */
    "PUT /sessions/:dir/agents/:name/context": "ContextFileResponse",
    /** The brief the daemon writes for an agent without one. Query: `name=`, `repo=`, optional. */
    "GET /sessions/:dir/agents/default-brief": "DefaultBriefResponse",
    /**
     * Add an agent, start it and send its first turn. Body: AddAgentRequest. 201 once a brief
     * exists or is written. A resume (the agent is listed in `session.yaml`) gets no first
     * turn unless the body carries `message`.
     */
    "POST /sessions/:dir/agents": "AgentResponse",
    /**
     * Send a prompt to a running agent. Body: AgentMessageRequest. 400 when an `images` entry
     * is not a PNG under `artifacts/`.
     */
    "POST /sessions/:dir/agents/:name/prompt": "AgentCommandResponse",
    /** Queue a steer message; it enters after the current turn and tool calls. */
    "POST /sessions/:dir/agents/:name/steer": "AgentCommandResponse",
    /** Abort the agent's current run. */
    "POST /sessions/:dir/agents/:name/abort": "AgentCommandResponse",
    /**
     * Set, list or cancel a `wake`: the agent ends its turn and Spinner starts the next
     * when a file exists, a command exits 0, or a time comes. Body: WakeRequest.
     */
    "POST /sessions/:dir/agents/:name/wake": "WakeResponse",
    /**
     * Start the turn again now after it ended on a model error (`now`), or end the daemon's
     * own tries (`stop`). Body: ModelRetryRequest. 409 with an AgentNotRunningResponse when
     * the daemon does not host the agent; 409 for `now` while a turn runs or the session is
     * paused at its spending limit.
     */
    "POST /sessions/:dir/agents/:name/model-retry": "AgentCommandResponse",
    /**
     * Answer the prompt pi waits on (`ui_prompt_start` without its end). Body:
     * AgentAnswerRequest. 409 when no prompt with that id waits; 400 when the answer does not
     * fit the prompt's kind.
     */
    "POST /sessions/:dir/agents/:name/answer": "AgentCommandResponse",
    /** Stop the agent's process. Its transcript stays and `resume` picks it up. */
    "POST /sessions/:dir/agents/:name/stop": "AgentCommandResponse",
    /**
     * Compact the agent's context (dogfood #45): pi's rpc `compact` command. Writes the
     * `spinner` Log line `compacted <agent> at NN %` (`at ? %` while the window is
     * unknown). 409 with an
     * AgentNotRunningResponse when the daemon does not host the agent.
     */
    "POST /sessions/:dir/agents/:name/compact": "AgentCommandResponse",
    /**
     * Switch a running agent's model. Body: AgentModelRequest. Records `agents.<name>.model`.
     * 400 with pi's error when pi does not take the model; 409 with an AgentNotRunningResponse
     * when the daemon does not host the agent.
     */
    "POST /sessions/:dir/agents/:name/model": "OkResponse",
    /**
     * Set a running agent's thinking level. Body: AgentThinkingRequest. Records
     * `agents.<name>.thinking`. 400 for a level outside `THINKING_LEVELS`; 409 as `model`.
     */
    "POST /sessions/:dir/agents/:name/thinking": "OkResponse",
    /**
     * The agent's chat transcript as the daemon holds it. Query: `since` (the `next` of the
     * page the client folded last; 0 or absent for the whole transcript). The chat's only
     * source besides the live `agent.event`s. 404 for an agent the session does not list.
     */
    "GET /sessions/:dir/agents/:name/transcript": "AgentTranscriptResponse",
    /** The agent's past turns, the whole of its pi transcript file. The chat does not use it. */
    "GET /sessions/:dir/agents/:name/events": "AgentEventsResponse",
    /** A service's last log lines: a host service's file or `docker logs`. Query: `lines` */
    "GET /sessions/:dir/stack/logs/:service": "StackLogsResponse",
    /**
     * The database viewer: the state of the session's own database and its tables and views
     * with the planner's row estimates. At most `DATABASE_TABLES_MAX`. Reads only.
     */
    "GET /sessions/:dir/database": "DatabaseResponse",
    /**
     * A table's columns and one page of its rows (`DATABASE_PAGE_ROWS`). Query: `offset`,
     * `sort`, `dir`, `filter_column`, `filter_op`, `filter_value`. 400 with Postgres's
     * sentence for a read it refuses, 404 for an unknown table, 409 without a database.
     */
    "GET /sessions/:dir/database/tables/:schema/:table/rows": "DatabaseRowsResponse",
    /** One row, whole, by pairs of `column` and `value` in the query. */
    "GET /sessions/:dir/database/tables/:schema/:table/row": "DatabaseRowResponse",
    /** The exact count of a table's rows, bounded by the statement timeout. */
    "GET /sessions/:dir/database/tables/:schema/:table/count": "DatabaseCountResponse",
    /**
     * One statement of the query box, in a read-only transaction. Body:
     * DatabaseQueryRequest. A statement Postgres refuses is answered 200 with its sentence.
     */
    "POST /sessions/:dir/database/query": "DatabaseQueryResponse",
    /** The machine's memory, cpu and load, and each up stack's share. */
    "GET /usage": "UsageResponse",
    /** Costs over a span of days by period, session, model and agent. Query: from, to, group. */
    "GET /costs": "CostsResponse",
    /**
     * Set this session's spending limit. Body: SpendLimitRequest. Null removes the limit.
     * A number at or below the current cost is 400. Above the cost, or null, also lifts a
     * pause at the limit. 409 is not used: the pause ends only by changing the limit.
     */
    "POST /sessions/:dir/spend-limit": "SessionResponse",
    /** The operator's settings from `~/.spinner/settings.yaml`, defaults when absent. */
    "GET /settings": "SettingsResponse",
    /**
     * Integrations the Settings page shows: one row per plugin the daemon found
     * (`plugin.ts`). `enabled` is the switch; `detail` is the state line.
     */
    "GET /integrations": "IntegrationsResponse",
    /** Replace the settings. Body: the whole `Settings` document; 400 names the first problem. */
    "PUT /settings": "SettingsResponse",
    /** The built-in themes and every valid `~/.spinner/themes/<name>.json`; invalid ones named. */
    "GET /themes": "ThemesResponse",
    /** Overwrite `agents/:name/BRIEF.md`. Body: AgentBriefRequest. Creates the directory. */
    "PUT /sessions/:dir/agents/:name/brief": "AgentBriefResponse",
    /**
     * The models pi can run, for the model picker, and when the list was read. A list older
     * than six hours is answered at once and read again behind the answer.
     */
    "GET /models": "ModelsResponse",
    /**
     * Has pi refresh its own catalog (`pi update --models`), reads the list again and
     * answers it. `refreshed` is false with a `note` when pi could not; the list is then
     * the one pi has. A call while one runs joins it. 503 only when there is no list at all.
     */
    "POST /models/refresh": "ModelsRefreshResponse",
    /** Running jobs plus the last finished ones, oldest first, for a page that loads mid-job. */
    "GET /jobs": "JobsResponse",
    /** One job by id. 404 when the daemon never ran it (jobs live in memory only). */
    "GET /jobs/:id": "JobResponse",
    /**
     * Read every session's pull requests from GitHub now, without waiting for the next round
     * of the poller (every 60 s). Answers when the round ended; a second call during a round
     * waits for the same round. 503 when the daemon has no poller wired.
     */
    "POST /poll": "PollResponse",
    /**
     * The transcript events of one subagent step of the lead, from the step's `sessionFile`.
     * 404 for an unknown run or step, or a file outside `<session>/agents/`.
     */
    "GET /sessions/:dir/subagents/:run/:step/events": "AgentEventsResponse",
    /**
     * Fetch the repo's base branch and merge (when the branch has a remote) or rebase (when
     * never pushed) it into the session's worktree. 409 when an agent is mid turn, a job runs,
     * tracked files are dirty, or a conflict is aborted (`RepoUpdateConflict`).
     */
    "POST /sessions/:dir/repos/:repo/update": "RepoUpdateResponse",
} as const;

export type Route = keyof typeof ROUTES;

/** WebSocket path. Each message is one `SpinnerEvent` as JSON. */
export const EVENTS_PATH = "/events";

export interface HealthResponse {
    ok: true;
    /** Absolute path of the Spinner home the daemon reads, normally `~/.spinner`. */
    home: string;
    /**
     * False when `home` is not `~/.spinner` (a `SPINNER_HOME` in the daemon's environment).
     * The UI then says so: an empty session list in a scratch home looks like lost work.
     * Absent from a daemon older than v0.24.1.
     */
    home_default?: boolean;
    /** Process start time, ISO 8601. */
    started: string;
    /** What runs: for `spinner daemon status` and for telling a stale build from a fresh one. */
    build: BuildInfo;
    /**
     * The UI snapshot the daemon serves, named by the checkout's commit at start, or
     * `unversioned` outside a git checkout. Null when the daemon serves no UI.
     */
    ui_commit: string | null;
    /**
     * The newest build that has used this home, from `<home>/build.json`. Null when that
     * file is missing or unreadable. Absent from a daemon that does not record it.
     */
    home_build?: HomeBuildRecord | null;
}

/** `<home>/build.json`: the newest build that has run on this home. */
export interface HomeBuildRecord {
    /** Full 40-character commit, or null when that build had no git commit. */
    commit: string | null;
    /** `@spinner/daemon`'s package version. */
    version: string;
    /** Committer time of `commit`, ISO 8601, or null. */
    commit_time: string | null;
    /** When this record was written, ISO 8601. */
    written: string;
}

export interface BuildInfo {
    /** `@spinner/daemon`'s package version. */
    version: string;
    /** Short commit of the checkout the daemon runs from, or null outside a git checkout. */
    commit: string | null;
    /** Modification time of the daemon's `dist/main.js`, ISO 8601, or null when not built. */
    built: string | null;
    /** Full 40-character commit. Absent from a daemon that only reported the short one. */
    commit_full?: string | null;
    /** Committer time, ISO 8601. Absent from a daemon that did not record it. */
    commit_time?: string | null;
}

/** A `spinner.yaml` the daemon found: in `<home>/projects`, `local/` or `examples/`. */
/** A repo as the projects hub's card shows it: its key and default branch. */
export interface ProjectRepoChip {
    key: string;
    /** `repos.<key>.base`, else the spec's `base`. */
    base: string;
}

export interface ProjectView {
    /** `name:` of the spec. */
    name: string;
    /** Absolute path of the spec file. `NewSessionRequest.project` accepts it. */
    path: string;
    /** Where the spec was found. `home` is `<home>/projects/<name>`. */
    source: "home" | "local" | "examples";
    repos: string[];
    services: string[];
    /**
     * Default branch of each repo, in spec order. Absent from a daemon older than the
     * projects hub.
     */
    repo_bases?: ProjectRepoChip[];
    /** Service names that publish a preview (`host` set). Absent from an older daemon. */
    preview_services?: string[];
    /** What each plugin says of the spec's `pipeline.<id>`, by plugin id. Absent for none. */
    plugins?: Record<string, PluginJson>;
    /**
     * What the plugins that are on found wrong with their own blocks of the file. The
     * project loads all the same: these are warnings, and the plugin refuses its own work
     * until its block is right. Absent when no block has a problem.
     */
    block_problems?: ProjectBlockProblem[];
}

/** One problem of a plugin's block of a project's `spinner.yaml`. */
export interface ProjectBlockProblem {
    /** The id of the plugin whose block it is, and so the block's key. */
    plugin: string;
    /** A sentence that names the key, with its line when the file has it: `line 8: …`. */
    message: string;
}

export interface ProjectsResponse {
    projects: ProjectView[];
}

/** `POST /projects`: a project made from inside a session (the lead's `project` tool). */
export interface ProjectCreateRequest {
    /** The whole `spinner.yaml` as text. Its `name:` names the project. */
    spec: string;
    /** Write over a project of that name under `<home>/projects`. Never over a linked one. */
    replace?: boolean;
}

export interface ProjectCreateResponse {
    project: ProjectView;
}

/** `PUT /sessions/:dir/stack-spec`. */
export interface SessionStackSpecRequest {
    /** A session's own stack spec as YAML text (`SessionStackSpec`). */
    spec: string;
}

/** `GET` and `PUT /sessions/:dir/stack-spec`. */
export interface SessionStackSpecResponse {
    /** Who owns the stack spec the session's stack runs from; null when it has none. */
    owner: "session" | "project" | null;
    /** The session's own stack spec as `PUT` takes it; null unless `owner` is `session`. */
    spec: string | null;
}

/** `PUT /projects/:name/spec`: the operator's edit of the file. */
export interface ProjectSpecRequest {
    /** The whole `spinner.yaml` as text. Its `name:` must be the project's. */
    spec: string;
}

/** `POST /projects/:name/rename`. */
export interface ProjectRenameRequest {
    /** The new name: lower-case letters, digits and dashes, one DNS label. */
    to: string;
}

/** `GET /projects/:name/rename`: why a rename cannot run now; empty when it can. */
export interface ProjectRenameBlockersResponse {
    /** One sentence each. A blocker of a session names the session by its title. */
    blockers: string[];
}

/** The 409 of `POST /projects/:name/rename` while something blocks the rename. */
export interface ProjectRenameRefusal extends ErrorResponse {
    /** The sentences `GET /projects/:name/rename` answers. */
    blockers: string[];
}

/** `POST /projects/link`. */
export interface ProjectLinkRequest {
    /** Absolute (or `~`) path of a `spinner.yaml`, or of the directory that holds one. */
    path: string;
}

/** A repo of a project's spec. */
export interface ProjectRepoSummary {
    key: string;
    /** The path as the spec writes it. */
    path: string;
    /** The path made absolute against the spec's directory and `~`. */
    absolute: string;
    /** The repo's `base`, else the spec's. */
    base: string;
    /** True when `absolute` holds a `.git`: a worktree can come from it. */
    git: boolean;
}

/** A service of a project's spec. Absent keys are null. */
export interface ProjectServiceSummary {
    name: string;
    runtime: ServiceWhere;
    repo: string | null;
    command: string | null;
    image: string | null;
    host: string | null;
    port: number | null;
    healthcheck: string | null;
    preview: PreviewMode;
    depends_on: string[];
}

/** The `database:` block with the runner's defaults. */
export interface ProjectDatabaseSummary {
    mode: DatabaseMode;
    server: DatabaseServer;
    template: string;
}

/** The `pipeline:` block with the defaults the daemon applies. */
export interface ProjectPipelineSummary {
    write_repos: string[];
    bot_logins: string[];
    merge_queue: PipelineConfig["github"]["merge_queue"];
    approval_check: string | null;
    slack_channel: string | null;
    slack_post: PipelineConfig["slack"]["post"];
}

export interface ProjectSummary {
    base: string;
    repos: ProjectRepoSummary[];
    services: ProjectServiceSummary[];
    database: ProjectDatabaseSummary | null;
    pipeline: ProjectPipelineSummary;
    /** What each plugin says of the spec's `pipeline.<id>`, by plugin id. Absent for none. */
    plugins?: Record<string, PluginJson>;
    /** Where the project library is; absent for a spec without the `library` key. */
    library?: LibraryPlace;
}

/** One integration on `GET /integrations`. */
export interface IntegrationView {
    id: string;
    name: string;
    /** The switch, as the base read it. False for a plugin that did not load. */
    enabled: boolean;
    /**
     * `off` for a plugin that is switched off and `failed` for one that did not load or
     * could not say its state (`PLUGIN_STATE_OFF`, `PLUGIN_STATE_FAILED`); else a short code
     * of the plugin's own.
     */
    state: string;
    /** The line the settings row shows: the plugin's, or the failure. Empty while off. */
    detail: string;
    /**
     * What the plugin added to an agent since the daemon started. Present for a plugin
     * that is on and has a hook for it, so the row shows what an agent gets from it.
     */
    agents?: IntegrationAgents;
}

/** What one plugin last added to an agent: names and prompt text, never a value. */
export interface IntegrationAgents {
    /** The session and the agent of the last start the plugin changed variables of. */
    env?: { session: string; agent: string; set: string[]; unset: string[] };
    /** The prompt lines of the last session asked, and their size in characters. */
    prompt?: { session: string; lines: string[]; chars: number };
    /** True when the plugin checks `bash` commands of agents. */
    bash_guard?: boolean;
    /** Why the base took nothing of the plugin's last answer; absent when it took it. */
    problem?: string;
    /** The plugin's tools for agents and their size as prompt text, in characters. */
    tools?: { names: string[]; chars: number };
}

export interface IntegrationsResponse {
    integrations: IntegrationView[];
}

/** A live session whose `session.project` is the project. */
export interface ProjectSessionRef {
    dir: string;
    id: string;
    title: string;
    stack: StackStateName;
}

/** `GET /projects/:name`, and the answer of the routes that change a project. */
export interface ProjectDetailResponse {
    project: ProjectView;
    /** The spec file's text as it is on disk. */
    spec: string;
    /** False for a project of `examples/`, which the repository tracks. */
    writable: boolean;
    /** True for a link under `<home>/projects`, or a project found only under `local/`. */
    linked: boolean;
    summary: ProjectSummary;
    sessions: ProjectSessionRef[];
}

/** `GET /projects/:name/export`: the project as one file to send. Nothing is written. */
export interface ProjectExportResponse {
    /** A name for the file: `<project>.spinner.yaml`. */
    file_name: string;
    /** The whole file. It never holds a secret: the spec names what is needed, not values. */
    text: string;
    /**
     * What the author should know before sending: a repo without an `origin`, a file left
     * out, and one sentence per absolute path still in the text, with its line.
     */
    warnings: string[];
}

/** `POST /projects/import/inspect`. */
export interface ProjectInspectRequest {
    /** The project file as text, at most `SPEC_TEXT_BYTES_MAX` bytes. */
    text: string;
}

/** A project of the file's name that this machine already has. */
export interface ProjectInspectExisting {
    /** Absolute path of its spec file. */
    path: string;
    source: ProjectView["source"];
    /** True for a link under `<home>/projects`, or a project found only under `local/`. */
    linked: boolean;
    /** True when `replace: true` may write over it: a plain directory under the home. */
    replaceable: boolean;
}

/** One repo of a project file, and where it is on this machine. */
export interface ProjectInspectRepo {
    key: string;
    /** `repos.<key>.url`; null for a file written before export filled it. */
    url: string | null;
    /** `repos.<key>.path` as the file writes it: where the author keeps the repo. */
    hint: string;
    /**
     * Absolute paths of the clones of `url` found here: the hinted path first, then the
     * ones a bounded search of the home directory found.
     */
    clones: string[];
    /** Where "clone it for me" puts it by default: `~/spinner-projects/<name>/<key>`. */
    clone_into: string;
}

/** `POST /projects/import/inspect`: what the file holds. Nothing ran, nothing was written. */
export interface ProjectInspectResponse {
    /**
     * Why the file cannot be imported, one sentence each, with the line where the file has
     * one. Empty for a file that loads; otherwise the other fields say only what could be
     * read (`name` may be null and the lists empty).
     */
    problems: string[];
    name: string | null;
    /** The project of that name on this machine, or null. */
    existing: ProjectInspectExisting | null;
    repos: ProjectInspectRepo[];
    /** One line per service: where it runs, what it runs, its preview host. */
    services: { name: string; line: string }[];
    /** The `files:` entries import writes beside the spec, with their sizes in bytes. */
    files: { path: string; bytes: number }[];
    /** Every command the file can run on this machine, with the key it comes from. */
    commands: SpecCommand[];
    /** The accounts the project will ask the person to enter. The file holds no value. */
    accounts: SpecAccount[];
}

/** Where one repo of an imported project is: a clone to use, or a folder to clone into. */
export type ProjectImportRepo = { path: string } | { clone_into: string };

/** `POST /projects/import`. */
export interface ProjectImportRequest {
    text: string;
    /** One choice per repo key of the file. Paths are absolute or start with `~`. */
    repos: Record<string, ProjectImportRepo>;
    /**
     * Write over a project of that name under `<home>/projects`. Its directory is kept as
     * `<name>.replaced-<time>` beside it.
     */
    replace?: boolean;
}

export type ProjectCheckState = "ok" | "missing" | "unknown";

/** One fact about this machine and a project. */
export interface ProjectCheckLine {
    /** Stable within one spec and safe in a URL: `repo.app`, `docker`, `requires.2`. */
    id: string;
    name: string;
    /** `unknown`: the check could not run; `detail` says why. */
    state: ProjectCheckState;
    /** What was found. For a failed `requires` check, the end of its output. */
    detail: string;
    /**
     * One sentence on what to do, for a line that is not `ok`. On an `ok` line it says what
     * the line's `fix` would change: the line is then a note with an offer, not a lack.
     */
    help?: string;
    /** Present when `POST /projects/:name/check/:id/fix` can run a fix for this line. */
    fix?: { label: string };
}

/** `GET /projects/:name/check`: the built-in lines, then the `requires` lines. */
export interface ProjectCheckResponse {
    lines: ProjectCheckLine[];
}

/** One account of a project's spec on this machine. It never carries a value. */
export interface ProjectAccountView {
    name: string;
    label: string;
    fields: string[];
    /** The services whose `login` names the account. */
    services: string[];
    /** True when this machine has a value for every field. */
    entered: boolean;
}

/** `GET /projects/:name/accounts`, and the answer of the routes that change one. */
export interface ProjectAccountsResponse {
    accounts: ProjectAccountView[];
}

/** `PUT /projects/:name/accounts/:account`. */
export interface ProjectAccountRequest {
    /** One value per field of the account. */
    values: Record<string, string>;
}

/** `POST /sessions/:dir/services/:service/login`. */
export interface PreviewLoginRequest {
    /** The path on the service's host to show after the sign-in. `/` when absent. */
    next?: string;
}

export interface PreviewLoginResponse {
    /** Good for one load within a minute. It holds a token and no value of the account. */
    url: string;
}

/** `GET /projects/help`: what an agent needs to write a spec. */
export interface ProjectHelpResponse {
    /** Absolute path of `docs/STACK_SPEC.md`, the spec's reference. */
    doc: string;
    /** A small `spinner.yaml`: one repo, one host service with a preview. */
    example: string;
}

/** Where a service runs. */
export type ServiceWhere = "container" | "host";

/**
 * A service's health as the daemon last observed it. `unknown` is a service with no
 * healthcheck that is running; `stopped` covers a stack that is down or a missing container.
 */
export type ServiceStatus = "starting" | "healthy" | "unhealthy" | "stopped" | "unknown";

export interface ServiceView {
    name: string;
    where: ServiceWhere;
    status: ServiceStatus;
    /**
     * The hostname Spinner shows: `<host>.<short name>.<project>.localhost`, or
     * `<host>.<id>.localhost` (`StackView.shown_address`). Null for an internal service.
     */
    host: string | null;
    /** The other hostnames that reach the service; none for an internal service. */
    other_hosts?: string[];
    /** Full URL of the service through the proxy, or null for an internal service. */
    url: string | null;
    /** For `where: host`: the process `spinner up` started, while the stack is up. */
    process: HostProcess | null;
    /** `services.<name>.preview` of the spec, `frame` when the spec leaves it out. */
    preview: PreviewMode;
    /** Present for a service whose spec has a `login`: the account a preview signs in with. */
    login?: ServiceLoginView;
    /** The last usage sample for this service, or null when the stack is down or unsampled. */
    usage?: ServiceUsage | null;
}

/** The account of a service's `login`, and whether this machine has its values. */
export interface ServiceLoginView {
    account: string;
    label: string;
    entered: boolean;
}

/**
 * What one service takes of the machine, from `docker stats` for a container and from `ps`
 * (the process and its descendants) for a host service. Bytes for memory and I/O, and cpu as
 * a percentage of one core, as docker and ps report it (200 means two cores busy).
 */
export interface ServiceUsage {
    cpu_pct: number;
    mem_bytes: number;
    /**
     * The limit `docker stats` prints: the container's own, or the engine's memory (Docker
     * Desktop's VM) for a container without one. Absent for a host service.
     */
    mem_limit_bytes?: number;
    /** Network and block I/O totals since the container started; containers only. */
    net_rx_bytes?: number;
    net_tx_bytes?: number;
    block_read_bytes?: number;
    block_write_bytes?: number;
    /** The host service's root pid. */
    pid?: number;
    /** The container's id. */
    container?: string;
}

/** The sum over a stack's services, from one sample. */
export interface StackUsage {
    cpu_pct: number;
    mem_bytes: number;
    /** ISO 8601 time of the sample. */
    sampled: string;
}

/** One session's sample: the stack total and each service, by service name. */
export interface SessionUsage {
    stack: StackUsage;
    services: Record<string, ServiceUsage>;
}

/** The machine around the stacks, from `os`: `GET /usage` and the `usage` event. */
export interface MachineUsage {
    mem_total_bytes: number;
    /**
     * Memory available to new work, not only "free" pages: on macOS free + inactive +
     * speculative pages from `vm_stat`, on linux `MemAvailable`, else `os.freemem()`.
     */
    mem_free_bytes: number;
    cpu_count: number;
    /** The 1-minute load average. */
    load_1m: number;
    /** Sessions whose stack is up and sampled. */
    stacks_up: number;
    /** The sum of every sampled stack's `mem_bytes`. */
    mem_sessions_bytes: number;
}

/** `GET /usage`: the last sample, or `machine` alone with no stack up. */
export interface UsageResponse {
    machine: MachineUsage;
    /** By session directory: the stack total and every service, so a table needs no view. */
    sessions: Record<string, SessionUsage>;
    /** ISO 8601 time of the last sample, or null before the first one. */
    sampled: string | null;
}

/** How often the sampler runs while at least one stack is up. */
export const USAGE_INTERVAL_MS = 5_000;

/** Stack state assembled from `session.yaml` and the daemon's last docker observation. */
export interface StackView {
    state: StackStateName;
    /** Docker compose project name, or null when the session has no stack. */
    project: string | null;
    /** Per-session database name, or null when the session has no stack. */
    database: string | null;
    /** Every service of the spec, in spec order. Empty when the session has no stack. */
    services: ServiceView[];
    /**
     * Which address the services' `host` and `url` are: `name`, with the session's short
     * name, or `id`, with its id. `id` for a session with no short name yet and for a stack
     * spec that writes `${SESSION_ID}.localhost`. Absent when the session has no stack.
     */
    shown_address?: "name" | "id";
    /** ISO 8601 time of the last docker observation, or null before the first one. */
    observed: string | null;
    /**
     * The last `up` or `down` job, or null before the first one. The daemon always
     * sets it; optional so a fixture written before s011 still type-checks.
     */
    last_job?: StackLastJob | null;
    /** The last usage sample over the stack's services, or null when down or unsampled. */
    usage?: StackUsage | null;
}

/** `GET /sessions/:dir/stack/logs/:service`. */
export interface StackLogsResponse {
    service: string;
    where: ServiceWhere;
    /** The last `lines` lines, oldest first. */
    lines: string[];
}

/** Upper bound on `?lines=` of the stack logs route; the default is 100. */
export const STACK_LOGS_LINES_MAX = 2000;
export const STACK_LOGS_LINES_DEFAULT = 100;

/** The pipeline tracker's view of a session: the derived stage and the PR facts behind it. */
export interface BoardView extends StageResult {
    /** One entry per repo with a PR, in `session.yaml` order. */
    prs: PrFacts[];
}

/**
 * Everything the UI renders for one session. `GET /sessions` returns one per session and
 * `session.updated` carries a fresh one on every change, so the UI never polls.
 */
export interface SessionView {
    summary: SessionSummary;
    /** Null when the session has no PR yet; the stage is then in `summary.session.stage`. */
    board: BoardView | null;
    stack: StackView;
    /** Names of agents whose pi process the daemon currently hosts. */
    agents_running: string[];
    /**
     * What the session's agents have spent (s013), from their transcripts. The daemon always
     * sets it; optional so a fixture written before s013 still type-checks.
     */
    cost?: SessionCost;
    /**
     * The spending limit in force for this session, in USD. Null when the session has
     * none. Absent on a fixture written before the limit existed.
     */
    spend_limit_usd?: number | null;
    /**
     * The subagents the lead started with pi-subagents (the Goldfish of an EGM skill, or any
     * other), newest run first. The daemon always sets it; optional for older fixtures.
     */
    subagents?: GoldfishView[];
    /**
     * What each agent is doing, so a card or a row can say it without a transcript fetch.
     * Absent on a fixture written before the field existed.
     */
    activity?: Record<string, AgentActivity>;
    /**
     * Set when the lead's last message asks the operator and nothing else will start a
     * turn. Cleared when the operator sends the session any message. Null when it does not.
     */
    waiting_on_operator?: WaitingOnOperator | null;
    /**
     * Every change of the session, oldest first: the changes put aside, then the current
     * one. The daemon always sets it; optional so a fixture written
     * before step 2 still type-checks.
     */
    changes?: ChangeView[];
    /** The groups of the changes (`ChangeView.group`), oldest first; absent means none. */
    groups?: ChangeGroup[];
    /**
     * Installs beside the lead. The daemon always sets it; absent on an older fixture means
     * the setup is done.
     */
    setup?: SessionSetup;
    /**
     * What each enabled plugin says of the session, by plugin id (`plugin.ts`). The base
     * carries a slice and reads nothing inside. Absent when no plugin has one.
     */
    plugins?: Record<string, PluginJson>;
    /**
     * What the plugins that are on add to this session's agents: prompt lines and `bash`
     * guards. The pi extension reads it. Absent when no plugin adds any.
     */
    agent_seam?: AgentSeamView;
    /**
     * The approvals an agent of this session asked for that its chat shows: the ones that
     * wait for the operator, and one the plugin withdrew a moment ago (`state`
     * `withdrawn`), whose place says why it left. Absent when there is none.
     */
    approvals?: ApprovalView[];
    /**
     * 32 hex characters for `/files/site/<token>/`. The daemon always sets it. Absent on
     * a fixture written before the token existed. It is not a secret from the session's
     * own page: that page is who the token is for.
     */
    files_site_token?: string;
    /**
     * The project library as this session sees it (`library.ts`). Absent for a session
     * without a project and for a project whose spec has no `library` key: the Library
     * then has no `Project` root and the agents' prompt has no line about it.
     */
    library?: SessionLibrary;
}

/**
 * What an in-turn agent is waiting on, that the watchdog gave up, or (`refused`) that the
 * agent's last turn ended on a failed model call and it is not in a turn.
 */
export type AgentActivityKind = "model" | "tool" | "waiting" | "stalled" | "refused";

/** First characters of a tool command kept on the card. */
export const ACTIVITY_SUMMARY_MAX = 80;

/**
 * A running tool call that did nothing for this long is told to the operator, once. The
 * daemon notifies and the UI warns at the same bound, so it lives here. He decided that
 * Spinner tells him and stops nothing (2026-12-06: "1.yes 2. yes. 3. yes.").
 */
export const STEP_IDLE_NOTICE_MS = 15 * 60_000;

/**
 * What a long tool call does, by the daemon's sample of the processes below the agent.
 * `idle`: since `since` (ISO) it wrote nothing, used no CPU and started no process.
 * `sleeping`: it is idle and only plain `sleep` commands run; `until` (ISO) is when the
 * last one ends.
 */
export type StepState = { kind: "idle"; since: string } | { kind: "sleeping"; until: string };

/** The first characters of a failed model call's error that the activity keeps. */
export const MODEL_ERROR_MAX = 300;

/**
 * For how long after the first failure the daemon starts a turn again that ended on a
 * model error. The daemon stops and notifies at this bound and the UI says it in words,
 * so it lives here.
 */
export const MODEL_RETRY_SPAN_MS = 2 * 60 * 60_000;

/**
 * Why nothing starts a turn again that ended on a model error. `not_retried`: pi did not
 * find the error worth a retry (a bad request, a refused key). `stopped`: the operator
 * said so. `paused`: the session is paused at its spending limit. `gave_up`:
 * `MODEL_RETRY_SPAN_MS` passed since the first failure.
 */
export type ModelErrorEnd = "not_retried" | "stopped" | "paused" | "gave_up";

/**
 * A failed model call. `error` is pi's text for it, cut to `MODEL_ERROR_MAX` and redacted;
 * every time is ISO 8601. `retrying`, with `kind: "model"`: pi waits and tries by itself,
 * and try `attempt` of `attempts` starts at `at`. `scheduled`, with `kind: "refused"`: pi
 * gave up, the turn ended, and the daemon starts it again at `at`. `ended`, with
 * `kind: "refused"`: the turn ended on the error and nothing starts it again.
 */
export type ModelError =
    | { state: "retrying"; error: string; attempt: number; attempts: number; at: string }
    | { state: "scheduled"; error: string; at: string }
    | { state: "ended"; error: string; why: ModelErrorEnd };

/**
 * Live facts for one agent. `since` is ISO 8601: the time of the agent's last event of any
 * kind, so a message queued for the turn or a line of output moves it. `summary` is the
 * command or arguments, cut and redacted. A pending wake sets `wake_note` and `wake_at`
 * (ISO, the latest fire). With `kind: "tool"`, `step_since` is when the running call
 * started, which no later event moves, and `step` is what the call does when the daemon
 * knows it; absent means not known. Both are absent from a daemon before they existed.
 * `model_error` is a failed model call that pi or the daemon tries again, or that ended
 * the turn; with `kind: "refused"`, `since` is the time of the first failure. A daemon
 * before the field sends neither it nor that kind.
 */
export interface AgentActivity {
    kind: AgentActivityKind;
    since: string;
    tool?: string;
    summary?: string;
    wake_note?: string;
    wake_at?: string;
    step_since?: string;
    step?: StepState;
    model_error?: ModelError;
}

/** The lead asked the operator, and nothing will start the next turn. */
export interface WaitingOnOperator {
    since: string;
    agent: string;
    /** The first 120 characters of the asking paragraph. */
    excerpt: string;
}

/** The state of a change in plain words, for its card (talk-change-ship.md, 2.8). */
export type ChangeStateName =
    | "empty"
    | "building"
    | "PR open"
    | "fixing CI"
    | "answering review"
    | "in review"
    | "ready to merge"
    | "in merge queue"
    | "merged"
    | "closed";

/** One pull request on a change's card. */
export interface ChangePr {
    repo: string;
    number: number;
    url: string | null;
    state: PrState;
    title?: string;
    author?: string;
    head?: string;
    checks?: CheckState;
    checks_failing?: string[];
    approvals?: PrApprovals;
    approval_check?: ApprovalCheckState;
    threads?: PrThreads;
    review?: ReviewDecision;
    /** Head SHA of the latest bot review, or null before the first one. */
    bot_reviewed_head?: string | null;
    queue?: QueueState;
    /** Why the merge queue removed the pull request. */
    queue_reason?: string | null;
    /** ISO 8601. */
    last_activity?: string;
    diff?: PrDiff;
}

/** One change of a session, as its card shows it. */
export interface ChangeView {
    /** `c<n>`. */
    id: string;
    title: string;
    branch: string;
    /** True for the change checked out in the session's worktrees. */
    current: boolean;
    state: ChangeStateName;
    stage: Stage;
    needs_human: string | null;
    prs: ChangePr[];
    /** Id of the change this one was started on, or null. */
    on: string | null;
    /** Id of the change's group (`SessionView.groups`); null or absent in no group. */
    group?: string | null;
    /** The Slack permalink of the change's review request, or null before `post`. */
    posted?: string | null;
    /** True when the operator approved the head of every open pull request of the change. */
    approved?: boolean;
    started: string | null;
    /** When every pull request was merged or closed; null while the change is open. */
    ended: string | null;
}

/** The agent that leads a session (s014). */
export const LEAD_NAME = "lead";

/**
 * The name the operator calls a session's lead by (2026-11-13). It is what the app shows
 * and what the lead answers to. The agent's name in `session.yaml`, in MISSION.md and in
 * every route stays `LEAD_NAME`.
 */
export const ASSISTANT_NAME = "Spinner";

/** The answer of a route that has nothing else to say. */
export interface OkResponse {
    ok: true;
}

export interface SessionsResponse {
    sessions: SessionView[];
}

/** Entries one archive size walk counts before it stops and reports `truncated`. */
export const ARCHIVE_WALK_MAX = 100_000;

/** One archived session. Sizes are absent on the list; the size route fills them. */
export interface ArchiveEntry {
    view: SessionView;
    bytes?: number;
    files?: number;
    truncated?: boolean;
}

/** `GET /archive/:dir/size`. `truncated` means the walk stopped at `ARCHIVE_WALK_MAX`. */
export interface ArchiveSizeResponse {
    bytes: number;
    files: number;
    truncated: boolean;
}

export interface ArchiveListResponse {
    sessions: ArchiveEntry[];
}

export interface SessionResponse {
    session: SessionView;
}

/** `POST /poll`: the round ended at `at` (ISO 8601). The changes arrive as `session.updated`. */
export interface PollResponse {
    ok: true;
    at: string;
}

/** The actions the daemon runs as jobs. */
export type JobAction =
    | "new"
    | "adopt"
    | "attach"
    | "up"
    | "down"
    | "close"
    | "pr"
    | "post"
    | "approve"
    | "land"
    | "change"
    | "setup"
    | "import"
    | "fix"
    | "skills"
    | "plugin";

export const JOB_ACTIONS: readonly JobAction[] = [
    "new",
    "adopt",
    "attach",
    "up",
    "down",
    "close",
    "pr",
    "post",
    "approve",
    "land",
    "change",
    "setup",
    "import",
    "fix",
    "skills",
    "plugin",
];

export type JobState = "running" | "ok" | "failed";

export interface Job {
    /** Unique within one daemon process, for example `j-17`. */
    id: string;
    action: JobAction;
    /**
     * Session directory name. Null for `adopt` until the job created the session; the
     * `job.finished` event then names it. Always null for `import` and `fix`, which work
     * on a project.
     */
    session: string | null;
    state: JobState;
    /** ISO 8601 timestamps. */
    started: string;
    finished: string | null;
    /** The log lines so far, bounded; the same lines the CLI prints. */
    log: string[];
    /** The failure message when `state` is `failed`. */
    error: string | null;
    /** Of a `plugin` job: whose it is, what the plugin called it, and its project. */
    plugin?: JobPlugin;
}

/** What a plugin's job says of itself, for where the base shows it. */
export interface JobPlugin {
    /** The plugin's id. */
    id: string;
    /** The job's title, as the operator reads it. */
    title: string;
    /** The project the job works on. */
    project: string;
    /** True when the plugin's section of the project's page draws the job itself. */
    in_section?: boolean;
}

/** The kind of one line of an approval: what happens to the thing the line names. */
export type ApprovalItemKind = "add" | "change" | "replace" | "remove" | "note";

export interface ApprovalItem {
    kind: ApprovalItemKind;
    /** One line. */
    text: string;
}

/**
 * Where an approval stands. `withdrawn`: the plugin that asked took it back before an
 * answer (`PluginApprovals.withdraw`); the base takes no answer for it any more.
 */
export type ApprovalState = "waiting" | "approved" | "refused" | "expired" | "withdrawn";

/**
 * One approval a plugin asked of the operator (`plugin.ts`, `PluginApprovalRequest`). The
 * base draws it, keeps it across a daemon restart and takes one answer.
 */
export interface ApprovalView {
    /** Unique within the home, for example `a-12`. */
    id: string;
    /** The id and the label of the plugin that asked. */
    plugin: string;
    plugin_label: string;
    project: string;
    /** The session directory whose agent asked; absent when the operator did. */
    session?: string;
    /** The plugin's own name for what waits. */
    key: string;
    title: string;
    summary: string;
    items: ApprovalItem[];
    /** The exact commands that run after `approved`. */
    commands: string[];
    /** The word on the primary button. */
    act: string;
    /** When set, the operator types exactly this to approve. */
    phrase?: string;
    /** ISO 8601. */
    asked: string;
    expires: string;
    state: ApprovalState;
    /**
     * When and by whom it was answered: the operator's request, the timer at expiry, or
     * the plugin that withdrew it.
     */
    answered?: string;
    answered_by?: "operator" | "timer" | "plugin";
    /** Why the plugin withdrew it, in the plugin's words; of a `withdrawn` approval only. */
    reason?: string;
}

/** `GET /approvals`: the waiting approvals, then the last answered ones, oldest first. */
export interface ApprovalsResponse {
    approvals: ApprovalView[];
}

/** `POST /approvals/:id/approve`. `phrase` is what the operator typed, when one is asked. */
export interface ApprovalAnswerRequest {
    phrase?: string;
}

/** The answer of the two routes that answer an approval. */
export interface ApprovalResponse {
    approval: ApprovalView;
}

export interface JobResponse {
    job: Job;
}

/** Every running job, plus the last `JOBS_RECENT_MAX` finished ones, oldest first. */
export interface JobsResponse {
    jobs: Job[];
}

export const JOBS_RECENT_MAX = 10;

/**
 * `POST /sessions`. One of `title` and `text` is required. With `text` (s014, chat first)
 * the title is provisional: the first non-empty line of the text without its PR references,
 * else the first adopted PR's title, else `New session`. The lead agent sets the real one.
 */
export interface NewSessionRequest {
    title?: string;
    /** What the session is about, as pasted. Becomes the lead agent's first message. */
    text?: string;
    /** Optional slug. Derived from the title when absent. */
    slug?: string;
    /** Project name or spec path (`ProjectView.path`). Without it, the session has no stack. */
    project?: string;
    /** PR URLs from `ExtractResponse.prs` to adopt: a worktree on each PR's head branch. */
    adopt?: string[];
}

/** `POST /sessions/extract`: the PR references in `text`, resolved against `project`'s repos. */
export interface ExtractRequest {
    text: string;
    /** Project name or spec path; without it only full URLs resolve and none is adoptable. */
    project?: string;
}

/** Upper bound on references one extract resolves; the rest are ignored. */
export const EXTRACT_REFS_MAX = 20;

/**
 * One PR reference found in a paste. `ref` is the text as written (`owner/repo#12`, a URL,
 * `#12`). The GitHub fields are null when the reference did not resolve to a repo (an
 * ambiguous bare `#N`) or the lookup failed; `reason` then says why.
 */
export interface ExtractedPr {
    ref: string;
    url: string | null;
    /** GitHub `owner/name`. */
    repo: string | null;
    /** The project's repo key when the repo is one of the project's; null otherwise. */
    key: string | null;
    number: number;
    title: string | null;
    /** The PR's head branch. */
    branch: string | null;
    base: string | null;
    /** True when `POST /sessions` can make a worktree for it: the repo is in the project. */
    adoptable: boolean;
    reason?: string;
}

export interface ExtractResponse {
    prs: ExtractedPr[];
    /** The text with every reference removed, lines trimmed, blank runs collapsed to one. */
    rest: string;
}

/** `POST /sessions/:dir/adopt`: PR references, in any form `POST /sessions/extract` takes. */
export interface SessionAdoptRequest {
    refs: string[];
}

/**
 * `PUT /sessions/:dir/title` (dogfood #27). At least one field. The operator's `title` renames
 * and pins (`pinned` defaults to true); `{ pinned: false }` alone unpins and keeps the title.
 * An agent sends `title` only; a changed title writes the Log line `title: <new> (was <old>)`.
 */
/**
 * `POST /sessions/:dir/spend-limit`. `null` means no limit for this session. A number must
 * be above the session's current cost; the pause ends in the same request when it is, or
 * when the limit is removed. There is no resume that leaves the limit where it was.
 */
export interface SpendLimitRequest {
    limit_usd: number | null;
}

/** `PUT /sessions/:dir/short-name`: the operator's new short name (`short_name_problem`). */
export interface ShortNameRequest {
    short_name: string;
}

export interface SessionTitleRequest {
    title?: string;
    pinned?: boolean;
}

/** Upper bound on a session title; the provisional one from a paste is cut to this. */
export const SESSION_TITLE_MAX = 80;

export interface AdoptRequest {
    /** GitHub pull request URLs, at least one. */
    urls: string[];
    project?: string;
    title?: string;
}

export interface AttachRequest {
    /** Project name or spec path (`ProjectView.path`). */
    project: string;
}

export interface UpRequest {
    /** Stop the session's managed services first. Keep its database and volumes. */
    restart?: boolean;
    /** Rebuild dev images even when they exist. */
    build?: boolean;
    /**
     * `test locally` (docs/designs/talk-change-ship.md, 3.1): the id of the change to run.
     * When it is not the current one, the job switches the worktrees to it first and
     * restarts a stack that was up. The current change when absent.
     */
    change?: string;
}

export interface PrRequest {
    /** Repo keys to open PRs for. Every repo with commits ahead of its base when absent. */
    repos?: string[];
    /** Open as draft PRs; the stage then stays `building`. */
    draft?: boolean;
    /**
     * The description of the change, as the pull request's body. Without it the body comes
     * from the approved design doc or from the mission's Goal and Log.
     */
    body?: string;
}

export interface ThreadsResponse {
    threads: ThreadsView;
}

export interface ThreadReplyRequest {
    text: string;
}

export interface ThreadFlagRequest {
    reason: string;
}

/** The thread after a reply, resolve or flag, re-read from GitHub. */
export interface ThreadResponse {
    repo: string;
    number: number;
    thread: ThreadView;
}

/** One PR as the Slack post and the approval dialog list it. */
export interface PrLink {
    repo: string;
    number: number;
    url: string;
    title: string;
    state: PrState;
}

/** `GET /sessions/:dir/post`: the message `post` would send, and whether it may. */
export interface PostView {
    /** Slack channel id from `pipeline.slack.channel`, or null when none is configured. */
    channel: string | null;
    /** The composed message, Slack mrkdwn. */
    text: string;
    /** The reviewer the message tags, from `PostRequest.to` or `pipeline.reviewer`. */
    reviewer: string | null;
    prs: PrLink[];
    /** `slack` with `SLACK_USER_TOKEN` in the daemon's environment; `fixture` without it. */
    transport: "slack" | "fixture";
    /** Why `post` would refuse (no channel, no PR), or null when it may post. */
    blocked: string | null;
    /** The post already made this round, from `pipeline.slack_post`; null before `post`. */
    posted: string | null;
}

export interface PostResponse {
    post: PostView;
}

export interface PostRequest {
    /** The operator saw the composed message and said yes. The route refuses `false`. */
    confirm: true;
    /** Reviewer to tag, as a Slack user id or `@name`. */
    to?: string;
}

/** Lines changed by one PR, from `gh pr view --json`. */
export interface DiffStat {
    files: number;
    additions: number;
    deletions: number;
}

/** What the operator approves for one PR; `blocked` says why not, or null. */
export interface ApprovePrView extends PrLink {
    head: string;
    diff: DiffStat;
    open_threads: number;
    /** True when the operator already approved this head, so a second review is refused. */
    approved: boolean;
    /** Null when `approve` may submit; else why not (open threads, author is you, done). */
    blocked: string | null;
}

export interface ApproveView {
    /** The GitHub login the review is submitted as. */
    as: string;
    prs: ApprovePrView[];
}

export interface ApproveResponse {
    approve: ApproveView;
}

export interface ApproveRequest {
    /** The operator saw head, diff stat and open-thread count and said yes. */
    confirm: true;
    /** Repo key of one PR. Every approvable PR when absent. */
    pr?: string;
}

export interface LandRequest {
    /** Repo key of one PR. Every PR when absent. */
    pr?: string;
}

/** `PUT /sessions/:dir/changes/:id/group`. `group` is a name; null takes the change out. */
export interface ChangeGroupRequest {
    group: string | null;
    /** One line: what the group's pull requests are for. Absent keeps the group's. */
    purpose?: string;
}

/** `PUT /sessions/:dir/groups/:group`: at least one of the two. */
export interface GroupEditRequest {
    name?: string;
    purpose?: string;
}

/** `PUT /sessions/:dir/groups/:group/hold`. */
export interface GroupHoldRequest {
    /** Why: not sure yet, other work first, waiting on a merge. One line. */
    reason: string;
    /** `operator`, or the agent that sets it. */
    by: string;
}

/** `POST /sessions/:dir/changes`: start a change (docs/designs/talk-change-ship.md, 2.3). */
export interface ChangeStartRequest {
    /** The title of the change and of its pull requests; its slug names the branch. */
    title: string;
    /** Id of the change to start on top of. From the base when absent. */
    on?: string;
}

/** Where a context file sits in the chain, from least to most specific. */
export type ContextScope = "user" | "session" | "repo" | "directory";

export interface ContextFileView {
    /** Absolute path. */
    path: string;
    scope: ContextScope;
    /** False for a position in the chain where no file exists yet. */
    exists: boolean;
    /** True when a git repository tracks the file: an edit changes the branch. */
    tracked: boolean;
    content: string;
}

/** A command the agent loaded: a skill, a prompt template or an extension command. */
export interface AgentCommandView {
    name: string;
    kind: "skill" | "template" | "extension";
    /** Source file, when pi reports one. */
    path: string | null;
    description: string;
}

/** `GET /sessions/:dir/agents/:name/context`. */
export interface ContextResponse {
    files: ContextFileView[];
    /** Empty while the agent is not running: pi reports commands only through RPC. */
    commands: AgentCommandView[];
    /** The names of the skills this agent used in this session, in the order of first use. */
    skills_read: string[];
}

export interface ContextFileRequest {
    /** One of `ContextFileView.path`. */
    path: string;
    content: string;
}

export interface ContextFileResponse {
    file: ContextFileView;
    /** True when the daemon restarted the agent so the edit reaches its next turn. */
    reloaded: boolean;
}

export interface AddAgentRequest {
    /** Agent name; the brief is `agents/<name>/BRIEF.md` in the session. */
    name: string;
    /**
     * Brief text to write when the session has none for the agent. Without it, the daemon
     * writes its default brief. An existing brief is kept either way.
     */
    brief?: string;
    /** pi model id as `provider/model`. The harness default when absent. */
    model?: string;
    /** Repo key of `session.repos`; the agent runs in its worktree. The session dir when absent. */
    repo?: string;
    /**
     * The agent's first prompt. Without it a new agent gets the daemon's go signal: read the
     * mission and the brief, take the Plan items it owns, start. A resumed agent gets no
     * prompt unless this is given.
     */
    message?: string;
}

export interface AgentMessageRequest {
    text: string;
    /** Set only by the Spinner UI's message box, for the outcome counter. */
    source?: "operator";
    /**
     * PNG files that go with the text as images, at most `MESSAGE_IMAGES_MAX`: paths relative
     * to the session directory, each under `artifacts/` (an upload's or an attachment's
     * `path`).
     */
    images?: string[];
}

/** Upper bound on `AgentMessageRequest.images`. */
export const MESSAGE_IMAGES_MAX = 8;

/** `POST /sessions/:dir/agents/:name/model`. */
export interface AgentModelRequest {
    /** `provider/id`, as `GET /models` lists it. */
    model: string;
}

/** `POST /sessions/:dir/agents/:name/thinking`. */
export interface AgentThinkingRequest {
    level: ThinkingLevel;
}

/** `POST /sessions/:dir/uploads`: a file the operator attaches to a message. */
export interface UploadRequest {
    /** The file's name; the daemon keeps its extension and drops path parts and odd characters. */
    name: string;
    /** The file as base64, at most `UPLOAD_BYTES_MAX` decoded. */
    data: string;
}

export interface UploadResponse {
    /** The saved file name: `<stamp>-<safe name>`. */
    name: string;
    /** Relative to the session directory: `artifacts/uploads/<name>`. */
    path: string;
}

/** Upper bound on one upload, decoded. */
export const UPLOAD_BYTES_MAX = 10 * 1024 * 1024;

/** `GET /sessions/:dir/agents/default-brief`. */
export interface DefaultBriefResponse {
    brief: string;
}

/** `PUT /sessions/:dir/agents/:name/brief`: the whole file. */
export interface AgentBriefRequest {
    brief: string;
}

export interface AgentBriefResponse {
    ok: true;
    /** Absolute path of the brief written. */
    path: string;
}

export interface AgentResponse {
    name: string;
    /** pi's session id for the agent's transcript, for resume. */
    pi_session_id: string | null;
    /**
     * What became of the first turn: pi's disposition (`started`), `queued` when pi refused
     * it and it waits for the next prompt, or `none` on a resume without a `message`.
     */
    first_turn: string;
}

/** The 409 body of `prompt` or `steer` on an agent the daemon does not host. */
export interface AgentNotRunningResponse extends ErrorResponse {
    process: AgentProcessState;
}

/**
 * What the daemon puts between the texts it queued for an agent's next prompt (a notice
 * that could not be steered in) and the prompt itself, in one user message. The chat splits
 * the message on it, so the queued notices show as Spinner's and the rest as the operator's.
 */
export const PENDING_PROMPT_SEPARATOR = "\n\n---\n\n";

/**
 * How every message that Spinner itself writes to an agent starts. pi records such a
 * message as the user's. The chat tells it from the operator's words by its start, and the
 * agent's brief names the same starts. A new message of the daemon takes
 * `SPINNER_TEXT_PREFIX`; a message with another start shows as the operator's (the wake
 * messages did, 2026-12-01).
 */
export const SPINNER_TEXT_PREFIX = "Spinner: ";

/**
 * The message that starts a turn again after it ended on a model error. pi's RPC has no
 * command that continues a turn without a message (pi 1.5.2, `docs/rpc-commands.md`), so
 * this short one is what a new try costs. The chat does not read it as the start of a new
 * turn: what the agent answers is the answer to the message before it.
 */
export const MODEL_RETRY_PROMPT =
    `${SPINNER_TEXT_PREFIX}the model call failed; continue where you stopped.`;
export const SPINNER_TEXT_STARTS: readonly string[] = [
    "MISSION.md changed by",
    "Spinner autopilot:",
    "Spinner:",
];

/** Upper bound on the events the daemon holds of one agent's transcript. */
export const TRANSCRIPT_EVENTS_MAX = 2000;
/** Upper bound on the bytes of those events as JSON; the oldest go first. */
export const TRANSCRIPT_BYTES_MAX = 4 * 1024 * 1024;
/** Upper bound on one text in a held event (a tool result, a file written); the rest is cut. */
export const TRANSCRIPT_TEXT_CHARS_MAX = 100_000;

/**
 * `GET …/agents/:name/transcript`. The daemon numbers every event it sends to the chat
 * (`agent.event.seq`, from 1 at each start of the agent's pi) and holds the ones that make
 * up the transcript, bounded by the three limits above.
 */
export interface AgentTranscriptResponse {
    /**
     * True when `events` is the whole transcript the daemon holds: the client replaces what
     * it has. False when `events` continues the client's transcript after `since`.
     */
    reset: boolean;
    /** The `seq` of the newest event the page accounts for; the next live event is `next + 1`. */
    next: number;
    /** Events to fold in order. A finished message is one `message_end`. */
    events: PiEvent[];
    /** True while a run is open (`agent_start` without `agent_settled`). */
    running: boolean;
    /** The question pi waits on, else null. */
    prompt: AgentPrompt | null;
    /**
     * True while pi compacts the agent's context (`compaction_start` without its end). pi
     * takes no prompt meanwhile; the daemon holds a message and sends it when this ends.
     */
    compacting: boolean;
    /**
     * ISO 8601 time of the last event from the agent's pi; null when the daemon does not
     * host the agent, or no event came since it started.
     */
    active: string | null;
}

/** The agent's past turns, as the `message_end` events the UI folds, oldest first. */
export interface AgentEventsResponse {
    events: PiEvent[];
}

/** pi's `SlashCommandInfo`, the fields the Context tab shows. */
export interface PiCommandInfo {
    name: string;
    description?: string;
    source: "extension" | "prompt" | "skill";
    sourceInfo?: { path?: string };
}

/**
 * `POST …/agents/:name/answer`. `id` is the prompt's, so a late answer cannot land on the
 * next prompt. `confirm` answers a confirm; `value` answers a select (one of its options), an
 * input or an editor; `cancel` dismisses any prompt (pi reads it as "no" or as nothing).
 */
export type AgentAnswerRequest = { id: string } & AgentAnswer;

export type AgentAnswer =
    | { kind: "confirm"; confirmed: boolean }
    | { kind: "value"; value: string }
    | { kind: "cancel" };

export interface AgentCommandResponse {
    ok: true;
    /** pi's answer to a `prompt` or `steer`, for example `started` or `queued`. */
    disposition?: string;
}

/** `POST …/agents/:name/model-retry`: start the turn again now, or end the daemon's tries. */
export interface ModelRetryRequest {
    command: "now" | "stop";
}

/** `POST …/agents/:name/wake`. `command` is `when`, `list` or `cancel`. */
export interface WakeRequest {
    command: "when" | "list" | "cancel";
    /** `file`, `command` or `at`. Required for `when`. */
    when?: "file" | "command" | "at";
    path?: string;
    contains?: string;
    /** The shell command, for `when: command`. */
    run?: string;
    interval_s?: number;
    at?: string;
    in_minutes?: number;
    note?: string;
    timeout_minutes?: number;
    id?: string;
}

export interface WakeResponse {
    ok: true;
    text: string;
}

export interface ModelView {
    provider: string;
    id: string;
    /** pi's display name, for example `Claude Fable 5.1`; absent when pi gives none. */
    name?: string;
    contextWindow: number;
    reasoning: boolean;
}

export interface ModelsResponse {
    models: ModelView[];
    /** ISO time of the list's last successful read; null before the first. */
    read_at: string | null;
}

export interface ModelsRefreshResponse extends ModelsResponse {
    /** True when pi refreshed its catalog and the list was read again. */
    refreshed: boolean;
    /** One sentence that says why pi's catalog was not refreshed. */
    note?: string;
}

/**
 * A Plan item, from `- [ ] 3. text (owner)`, `- [x] 3. text (owner, 14:02)` or, linked to a
 * doc entry, `- [ ] 3. [1.5] text (owner)`.
 */
export interface PlanItem {
    id: number;
    /** The text without the entry token. */
    text: string;
    owner: string | null;
    /**
     * The doc entry the item came from: the `[1.5]` token at the start of the line, or the
     * legacy `plan 1.5: ` prefix. Null for a free item.
     */
    entry: string | null;
    /**
     * `done` when ticked. `doing` when unticked and the owner's Roster `Doing` names `#id` or
     * `item id`, or is active (not `—`, empty or `done`) and this is that owner's lowest
     * unticked id. `next` otherwise.
     */
    state: "next" | "doing" | "done";
    /** `HH:MM` from the tick, or null. */
    ticked_at: string | null;
}

/** A Done when item, from `- [ ] text` or `- [x] text (owner, 14:02)`. `id` is its position. */
export interface DoneWhenItem {
    id: number;
    text: string;
    owner: string | null;
    state: "open" | "done";
    ticked_at: string | null;
}

/** One Roster row; the cells as written. */
export interface RosterRow {
    agent: string;
    owns: string;
    doing: string;
    blocked: string;
    updated: string;
}

/** A Contracts line, `- HH:MM author: text` or `- YYYY-MM-DD author: text`; `id`: position. */
export interface MissionLine {
    id: number;
    ts: string | null;
    author: string | null;
    text: string;
}

/** A Log line `- HH:MM author: text`. */
export interface LogLine {
    ts: string;
    author: string;
    text: string;
}

/**
 * The structured mission (s014): MISSION.md parsed, derived on every read and never stored.
 * `log` is in file order, oldest first. The markdown file stays the source of truth; the
 * workspace writes through `PUT /sessions/:dir/mission/section`.
 */
export interface MissionView {
    title: string;
    goal: string;
    done_when: DoneWhenItem[];
    plan: PlanItem[];
    roster: RosterRow[];
    contracts: MissionLine[];
    log: LogLine[];
}

export interface MissionViewResponse {
    view: MissionView;
}

export interface ErrorResponse {
    error: string;
}

/** The first Terminal panel. The others are `terminal-2` … `terminal-<TERMINAL_SLOTS_MAX>`. */
export const TERMINAL_SLOT = "terminal";

/**
 * How many Terminal panels the dock can hold. Sixteen is more groups than a screen shows
 * side by side; the bound keeps the dock's panel list and a stored layout finite.
 */
export const TERMINAL_SLOTS_MAX = 16;

/** `terminal`, `terminal-2`, … in order. A terminal belongs to exactly one of them. */
export function terminal_slots(): string[] {
    const slots = [TERMINAL_SLOT];
    for (let number = 2; number <= TERMINAL_SLOTS_MAX; number += 1) {
        slots.push(`${TERMINAL_SLOT}-${number}`);
    }
    return slots;
}

/** 1 for `terminal`, 2 for `terminal-2`, …; null for anything that is not a slot. */
export function terminal_slot_number(slot: string): number | null {
    const index = terminal_slots().indexOf(slot);
    return index === -1 ? null : index + 1;
}

/** A shell the operator opened in one session. It survives a daemon restart. */
export interface TerminalInfo {
    id: string;
    /** The place label until the shell's title is known to the page that has it open. */
    title: string;
    /** `session`, or the repo name of a worktree. */
    where: string;
    /** The Terminal panel that shows it: `terminal`, `terminal-2`, … */
    slot: string;
    cwd: string;
    /** ISO 8601. */
    created: string;
    state: "running" | "exited";
    exit_code?: number;
    cols: number;
    rows: number;
    /**
     * True when the shell has a foreground program. node-pty on Unix does not
     * report that, so the daemon sends false and the page closes without asking.
     */
    busy: boolean;
}

/** A directory a new terminal may use: the session, or one worktree. */
export interface TerminalPlace {
    where: string;
    label: string;
}

export interface TerminalsResponse {
    terminals: TerminalInfo[];
    places: TerminalPlace[];
    /** Terminals of every session, so `End all terminals` can name the count. */
    total: number;
    /**
     * Set when the terminals run in a host of another terminal protocol (the daemon was
     * upgraded and that host kept running). The daemon cannot list or attach them; it
     * can end them (`DELETE /terminals`). `count` is over every session.
     */
    older_host?: { count: number };
}

export interface TerminalResponse {
    terminal: TerminalInfo;
}

/** `where` omitted starts in the first worktree, or the session directory. */
export interface TerminalCreateRequest {
    where?: string;
    /** The Terminal panel that shows the shell. `terminal` when omitted. */
    slot?: string;
    cols?: number;
    rows?: number;
}

export interface TerminalSlotRequest {
    slot: string;
}

/** `ended` counts the shells that were running or kept, over every session. */
export interface TerminalsEndedResponse {
    ok: true;
    ended: number;
}

/** A text frame from the page: the last resize wins. */
export interface TerminalResizeFrame {
    type: "resize";
    cols: number;
    rows: number;
}

/** A text frame from the daemon when the shell has ended. */
export interface TerminalExitFrame {
    type: "exit";
    code: number;
}

/** A text frame from the daemon after the scrollback, before live output. */
export interface TerminalReplayDoneFrame {
    type: "replay_done";
}

/** What the client receives on the `/events` socket, in case the message shape grows. */
export type EventsMessage = SpinnerEvent;

/** How `POST /sessions/:dir/repos/:repo/update` brought the worktree up to its base. */
export type RepoUpdateKind = "merge" | "rebase" | "up_to_date";

/** `POST /sessions/:dir/repos/:repo/update`: the updated session view and what ran. */
export interface RepoUpdateResponse {
    session: SessionView;
    repo: string;
    base: string;
    kind: RepoUpdateKind;
    /** Commits of `origin/<base>` brought into the worktree (0 when already up to date). */
    commits: number;
    /** Library documents that changed on the base since the merge base (0 when none). */
    library_changed: number;
}

/** Upper bound on conflicting file paths named in a `RepoUpdateConflict` answer. */
export const UPDATE_CONFLICTS_MAX = 10;

/** The 409 of `POST /sessions/:dir/repos/:repo/update` when the merge or rebase conflicted. */
export interface RepoUpdateConflict extends ErrorResponse {
    /** Conflicting paths, at most `UPDATE_CONFLICTS_MAX` named. */
    conflicts: string[];
    /** Total number of conflicting paths (may exceed `conflicts.length`). */
    conflicts_total: number;
    /** The base branch that conflicted. */
    base: string;
    /** Whether a merge or a rebase was attempted and aborted. */
    kind: "merge" | "rebase";
}

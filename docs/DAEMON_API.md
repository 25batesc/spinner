# spinnerd API

The daemon listens on `http://localhost:7777`. The REST routes are the keys of `ROUTES` in
`packages/protocol/src/api.ts`; each value names the response type next to it. The table
below lists every route with its body and response type from `@spinner/protocol`. The later
sections document the WebSockets and the routes the Spinner pi extension calls, because
those are not plain request and response pairs.

## Who may call the daemon

The daemon binds to `127.0.0.1` only. That is not the gate. A page in the browser can still call that address. Every HTTP route, including `GET /health`, and both WebSockets pass one function before a handler runs (`packages/daemon/src/gate.ts`).

A request is accepted only when all of these hold:

- `Host` is `127.0.0.1:<port>` or `localhost:<port>`, the port the daemon is listening on.
- `Origin` is absent, and the browser has not marked the request `cross-site` or `same-site`; or `Origin` is exactly `http://127.0.0.1:<port>` or `http://localhost:<port>`; or `Origin` is an exact entry of `SPINNER_UI_ORIGINS`.
- `Sec-Fetch-Site` is absent, `same-origin`, or `none`. `cross-site` is refused even with no `Origin` (an image, a script, a form GET, or a navigation from another site). `same-site` is refused unless the `Origin` rule passes. `web.s17.localhost` and `localhost` can count as one site, so `same-site` is not enough.

`SPINNER_UI_ORIGINS` is comma-separated, trimmed, exact, and at most 8 entries. The daemon reads it once at start.

A refusal is 403 and this sentence, with the caller's origin and the daemon's port: `This page (https://evil.example) is not Spinner's. The daemon answers its own page at http://127.0.0.1:7777 only; a dev server is named in SPINNER_UI_ORIGINS.` A bad `Host` gets its own sentence and names the two loopback names. The daemon logs one line per refused origin per minute. It does not log the body.

An `OPTIONS` preflight from an allowed origin gets `Access-Control-Allow-Origin` set to that origin, never `*`, plus `Vary: Origin` and the methods and the `content-type` header the UI uses. There is no `Access-Control-Allow-Credentials`. Any other origin gets 403. A form POST of `text/plain` from another origin is refused before a handler runs, so no session is created.

A refused WebSocket upgrade (`/events` and `/sessions/:dir/terminals/:id/socket`) is `HTTP/1.1 403` and the sentence, then the socket closes. Terminal `POST` and `DELETE` still require `content-type: application/json`, or the answer is 415.

One read is exempt from the Origin and `Sec-Fetch-Site` checks: `GET` or `HEAD` of `/sessions/:dir/files/site/<token>/<path>`. The token is the proof, because a sandboxed page's stylesheet, image and script send no `Origin` and no `Referer`, and the browser marks them `cross-site`, which is also what an attacker's `<img>` sends. The `Host` check still applies. Any other method on that path is refused. `Origin: null` on any other path is refused, so the artifact still cannot call the API. No other route sends `Access-Control-Allow-Origin: *`. The site route does, so the artifact's own `fetch` of a sibling can read the body. The token and the key file are under Session files.

Callers, and how each passes:

- The built UI is served by the daemon on its own port. `fetch` uses relative URLs. The events socket is `ws://${location.host}/events`. The terminal socket uses that host too. The browser sends the daemon's origin, or no `Origin` on some GETs, and `Sec-Fetch-Site` `same-origin` or `none`. The gate accepts it.
- The Vite dev server (`packages/ui/vite.config.ts`, port 5173) is what the browser talks to. Vite proxies REST and both WebSockets to the daemon. `changeOrigin` sets `Host` to `127.0.0.1:<daemon port>`. When the incoming `Origin` is `http://localhost:5173` or `http://127.0.0.1:5173`, the proxy rewrites `Origin` to the daemon's own page. A foreign `Origin` is forwarded unchanged and refused. `Sec-Fetch-Site` is forwarded, so a cross-site or same-site request that reached Vite is still refused. `pnpm --filter @spinner/ui dev` needs no `SPINNER_UI_ORIGINS`. Set `SPINNER_PORT` to the real daemon; unset, Vite talks to the UI fixture, which is a separate fake server and is not this gate. The rewrite is safe because the proxy is a local process the developer started, and it does not launder a page it did not serve.
- A page that calls the daemon directly, not through that proxy, is named in `SPINNER_UI_ORIGINS`. The daemon echoes that origin. It does not echo `*`.
- The desktop app's main process calls `GET /health` and `GET /sessions` with Node `fetch`, and opens `/events?client=desktop` with Node's `WebSocket`. Neither sends `Origin`. The windows load `http://127.0.0.1:<port>`, including pop-out windows. Preview views load the preview host, not the daemon. Devtools is Electron, not an API call.
- The CLI (`spinner daemon`, `spinner doctor`) calls `GET /health` from Node, with no `Origin` and no extra headers.
- The pi extension calls the daemon from Node with `content-type: application/json` and no `Origin`.
- The sign-in page of a preview is served on a service's own host and passes by its token alone; see [Signing in to a session's previews](#signing-in-to-a-sessions-previews).
- Session previews go through Traefik on their own port (`web.s17.localhost`) to the session's services, not to the daemon. Preview comments use `postMessage` to the Spinner page. No injected script calls the daemon. A preview page that fetched the daemon would be refused.
- Plugin UI in the Spinner page uses the same relative `fetch` as the built UI. Plugin code in the daemon is in-process, not an HTTP caller.
- Tests and curl send no `Origin`. The gate is not a login. A process on this machine can still call the API. The closed door is a browser page that is not Spinner's.

## Home build guard

`<home>/build.json` records the newest build that has run on that home. The fields are the full commit, the package version, the commit time, and when the record was written.

The daemon reads that file once, before it writes anything else and before it adopts a session.

No file, or a file it cannot read: it starts and writes the record. It logs the unreadable file.

The same commit: it starts. The record stays.

Both commits known: it starts only when the recorded commit is an ancestor of its own. That is `git merge-base --is-ancestor`. An older build exits 78. A side branch exits 78 with `is not a later version of` in the sentence. The process writes nothing but one log line.

Git cannot answer (no git, an unknown commit, or a 5 s timeout): a lower version refuses, then an earlier commit time refuses. If those cannot be compared, it starts and logs that the order could not be checked. It does not move the record backwards.

`SPINNER_ALLOW_OLDER_BUILD=1`, or `spinner daemon start --allow-older`, starts anyway and leaves the record. `spinner daemon restart` runs the same check before it stops a running daemon.

`GET /health` reports `home_build`. `build` also carries `commit_full` and `commit_time`. `spinner daemon status` adds a line when the record differs from the running build.

## Routes

A request body is JSON. A route without a body takes none. A `JobResponse` names a job; its
progress arrives as `job.*` events and `GET /jobs/:id`. An error is `{ "error": string }`
with a 4xx or 5xx status. The daemon also serves the web UI at `GET /` and the two
WebSockets below.

| Route | Body | Response | Notes |
|---|---|---|---|
| `GET /health` | | `HealthResponse` | The home, the start time, the build, `ui_commit`, and `home_build` (the newest build that used this home). |
| `GET /projects` | | `ProjectsResponse` | Every `spinner.yaml` the daemon can find. A project whose plugin block has a problem is listed, with `block_problems` (each `{ plugin, message }`); a file with a problem in a key of the base is left out, and the log says why. |
| `GET /sessions` | | `SessionsResponse` | Every live session as the daemon sees it. |
| `GET /archive` | | `ArchiveListResponse` | Archived sessions from `session.yaml` and the cost ledger. Nothing is started. The list does not walk the directories, so it carries no size. |
| `GET /archive/:dir/size` | | `ArchiveSizeResponse` | Bytes and file count of one archived session. The walk stops at 100,000 entries and then sets `truncated`; the figures are a lower bound. |
| `POST /archive/:dir/restore` | | `OkResponse` | Moves the directory back to `sessions`. 409 when that name is live. Agents are not started. |
| `POST /archive/:dir/reveal` | | `OkResponse` | Shows the archived directory in the file manager. |
| `DELETE /archive/:dir` | | `OkResponse` | Deletes one archived session. The name must match `s<digits>-<slug>`, the path must stay under `archive`, and a symlink is refused. Registered worktrees are removed first. There is no delete route for a live session. |
| `GET /sessions/:dir` | | `SessionResponse` | 404 without the session. |
| `GET /sessions/:dir/mission` | | `text/markdown` | The raw `MISSION.md`. |
| `POST /sessions` | `NewSessionRequest` | `JobResponse` | With `title`: the job attaches the project. With `text` (chat first, below): the job creates the worktrees, starts the lead and sends it the text. Installs, when a lockfile differs, run in a `setup` job beside the lead, not before it. |
| `POST /sessions/extract` | `ExtractRequest` | `ExtractResponse` | The PR references in a paste, resolved against the project and looked up. Synchronous; below. |
| `POST /sessions/adopt` | `AdoptRequest` | `JobResponse` | PRs opened outside Spinner. |
| `POST /sessions/:dir/adopt` | `SessionAdoptRequest` | `JobResponse` | PR references into an existing session; the lead's `adopt` tool. 409 without a project. |
| `PUT /sessions/:dir/title` | `SessionTitleRequest` | `SessionResponse` | `session.yaml` and the mission heading. Query `author`, default `operator`. The operator's `title` pins it (`title_pinned`), `{ pinned: false }` unpins; an agent's write is a 409 while pinned and a 400 with `pinned`. A changed title writes the Log line `title: <new> (was <old>)` by its author. |
| `GET /sessions/:dir/mission/view` | | `MissionViewResponse` | The structured mission; below. |
| `POST /sessions/:dir/attach` | `AttachRequest` | `JobResponse` | Worktrees on the PR branches. Installs, when needed, start a `setup` job and do not hold the attach job. 409 while a session with no project runs a stack from its own stack spec; once it is spun down, the project's copy replaces that spec. |
| `POST /sessions/:dir/setup/retry` | | `JobResponse` | Runs the failed and skipped setup steps again. 409 when a setup job already runs, or when setup did not fail. One setup job per session. |
| `POST /sessions/:dir/up` | `UpRequest`, optional | `JobResponse` | `build: true` rebuilds the dev images. `restart: true` stops the session's managed services first, keeping its database and volumes. Do not combine `restart` with `change`. |
| `GET /sessions/:dir/stack-spec` | | `SessionStackSpecResponse` | Who owns the stack spec the session's stack runs from: `owner` is `session`, `project` or null. `spec` is the session's own stack spec as YAML text, null unless `owner` is `session`. 404 for an unknown session. |
| `PUT /sessions/:dir/short-name` | `ShortNameRequest` | `SessionResponse` | The operator changes the session's short name, its name in its addresses ([STACK_SPEC.md](STACK_SPEC.md#addresses)). 400 with the rule's sentence for a text that is not a short name. 409 with a sentence while the stack is up or spinning up, and for a name another live session of the same project has. No agent tool calls it. |
| `PUT /sessions/:dir/stack-spec` | `SessionStackSpecRequest` | `SessionStackSpecResponse` | Writes the session's own stack spec ([STACK_SPEC.md](STACK_SPEC.md#a-sessions-own-stack-spec)): `spec` is the YAML text. The lead's `stack` `define`. 400 with one sentence per problem, one per line, for a text that is not the subset; 409 for a session that has a project and while the stack is up or starting; 404 for an unknown session. The stack is then `down`, and `up` spins it up. |
| `POST /sessions/:dir/down` | | `JobResponse` | Volumes and the database stay. |
| `POST /sessions/:dir/close` | | `JobResponse` | Containers, database, worktrees; the session is archived. Terminals of the session are ended first. It does not refuse on a running agent, an open pull request, or uncommitted work. |
| `GET /sessions/:dir/terminals` | | `TerminalsResponse` | The operator's shells in this session, and the places a new one can start. Below. |
| `POST /sessions/:dir/terminals` | `TerminalCreateRequest` | `TerminalResponse` | Starts a shell in a Terminal panel (`slot`). 400 outside the session or for an unknown slot, 409 at the limits or while an older host holds the terminals, 503 when node-pty did not load or the host did not start. |
| `DELETE /sessions/:dir/terminals/:id` | | `OkResponse` | Ends that shell and forgets it. |
| `POST /sessions/:dir/terminals/:id/slot` | `TerminalSlotRequest` | `TerminalResponse` | Shows that shell in another Terminal panel. The shell keeps running. |
| `DELETE /terminals` | | `TerminalsEndedResponse` | Ends every shell of every session and stops the terminal host. `{ ok, ended }`. The UI's `End all terminals`. |
| `POST /sessions/:dir/pr` | `PrRequest` | `JobResponse` | One PR per changed repo, as the operator. |
| `GET /sessions/:dir/threads` | | `ThreadsResponse` | From the last render. |
| `POST /sessions/:dir/threads/refresh` | | `ThreadsResponse` | Re-renders from GitHub now. |
| `POST /sessions/:dir/threads/:id/reply` | `ThreadReplyRequest` | `ThreadResponse` | As the operator. |
| `POST /sessions/:dir/threads/:id/resolve` | | `ThreadResponse` | 409 without a reply, or for a human thread when `resolve_human` is off. |
| `POST /sessions/:dir/threads/:id/flag` | `ThreadFlagRequest` | `ThreadResponse` | Flags the thread for the operator. |
| `POST /sessions/:dir/attachments` | `AttachmentRequest` | `AttachmentResponse` | 201. Saves a PNG as `artifacts/comments/<name>`. 400 for a bad body, 413 past `ATTACHMENT_BYTES_MAX` (8 MiB decoded). Preview comments, below. |
| `POST /sessions/:dir/uploads` | `UploadRequest` | `UploadResponse` | 201. `{ "name", "data": <base64> }`, any file up to `UPLOAD_BYTES_MAX` (10 MiB decoded). Saves it as `artifacts/uploads/<YYYYMMDD-HHMMSS>-<6 hex>-<safe name>`: the last path part of `name`, each run of characters outside `A-Za-z0-9_-` turned into `-`, the extension kept. Answers `name` and `path` relative to the session directory. 400 for a bad body, 413 past the bound. |
| `POST /sessions/:dir/shots` | `ShotRequest` | `ShotResponse` | 201. The `screenshot` tool: the daemon takes a picture with its headless browser. `?author=<agent>` says who asks; `operator` when absent. The body names exactly one of `service` (with `path`, default `/`), `file` (an HTML file of the session directory or of one of its worktrees, checked with `realpath`) and `url` (`http:` or `https:` only). Optional: `size` (`1440x900`; width 320 to 2560, height 320 to 1600), `theme` (`dark` or `light`, as `prefers-color-scheme`), `scale` (1 or 2, default 2), `selector` (the picture is that element's box, cut at the window), `wait` (a selector that must match first), `pair` (`before` or `after`) and `label`. The picture is saved as `artifacts/shots/<YYYYMMDD>/<HHMMSS>-<agent>-<service, "file" or host>-<label or view>-<width>-<theme>[-before or -after].png`, and one line goes to `artifacts/shots/index.jsonl`. The answer has the file, the address after redirects, the title, at most 10 console errors and failed requests of 200 characters each, `notes`, and the PNG as base64. Every refusal is one sentence that says what to do: 400 for a bad body or a file outside the session, 404 for an unknown session, service or file, 409 for a stack that is not up, a service without a host, a page that fails to load or a selector that matches nothing, 413 for one picture past 32 MiB, 429 when 4 pictures run and 16 wait, 503 without a browser, 504 for a page that did not load in 20 s. |
| `GET /sessions/:dir/attachments/:name` | | `image/png` | One saved attachment. 404 for a bad or unknown name. |
| `GET /sessions/:dir/comments` | | `CommentsResponse` | Every comment (drafts and sent), newest first. |
| `POST /sessions/:dir/comments` | `NewCommentRequest` | `CommentResponse` | 201. Writes the comment and delivers it unless `draft: true` (stored with `state: "draft"`, `waiting_on: "none"`, nothing delivered; refused on `preview` anchors); below. 400 for a bad body, 404 for an agent the session does not list, 409 past `COMMENTS_MAX` (500). |
| `PUT /sessions/:dir/comments/:id` | `EditCommentDraftRequest` | `CommentResponse` | Replaces the text of a draft comment (redacted). 409 when already sent. |
| `DELETE /sessions/:dir/comments/:id` | | `DeleteCommentResponse` | Removes a draft comment's record from disk; only drafts may be discarded because nothing has read them. 409 when already sent. |
| `POST /sessions/:dir/comments/send` | `SendCommentDraftsRequest` | `SendCommentDraftsResponse` | Sends stored drafts (all, or `ids`) in document order as one compact message per agent (chunked at 30) with an optional note (at most 500 characters). 409 when no draft matches. |
| `POST /sessions/:dir/comments/:id/reply` | `CommentReplyRequest` | `CommentResponse` | The operator's reply goes to the agent; an agent's reply (`author`) waits on the operator. 409 on a draft, a resolved comment, or past `COMMENT_MESSAGES_MAX` (100). |
| `POST /sessions/:dir/comments/:id/suggest-resolve` | `CommentReplyRequest` | `CommentResponse` | The agent's suggestion; state `suggested`. 400 with `author: operator`, 409 on a draft or resolved comment. |
| `POST /sessions/:dir/comments/:id/resolve` | | `CommentResponse` | The operator resolves. A resolved comment answers unchanged; 409 on a draft. |
| `GET /sessions/:dir/files` | | `SessionFilesResponse` | The tree of the session directory; below. |
| `GET /sessions/:dir/files/text?path=` | | `SessionFileResponse` | A text file. 400 for a path the tree does not list, 404 when absent, 413 past 2 MiB, 415 for a binary file. |
| `PUT /sessions/:dir/files/text` | `SessionFileSaveRequest` | `SessionFileResponse` | The operator's edit. 409 when the file changed since `mtime`, and for `session.yaml` and `MISSION.md`. |
| `GET /sessions/:dir/files/raw?path=` | | bytes | An image inline; any other file as a download. |
| `POST /sessions/:dir/files/reveal` | `SessionFileActionRequest` | `OkResponse` | Shows the file, or the session directory for `""`, in the file manager. |
| `POST /sessions/:dir/files/download` | `SessionFileActionRequest` | `SessionFileDownloadResponse` | 201. Copies the file to the operator's Downloads folder; never overwrites. |
| `POST /sessions/:dir/files/move` | `{ from, to }` | `{ ok, moved }` | Moves each path in `from` into the folder `to`. 409 if the destination exists or a path is protected. Below. |
| `POST /sessions/:dir/files/rename` | `{ path, name }` | `{ ok, path }` | The same folder, a new name. 409 if the name is taken or the path is protected. |
| `POST /sessions/:dir/files/folder` | `{ path }` | `{ ok, path }` | 201. One new folder. 409 if it exists. |
| `POST /sessions/:dir/files/trash` | `{ paths }` | `{ ok, trashed }` | Moves each path into `.trash/<stamp>/`. Never deletes. |
| `POST /sessions/:dir/files/untrash` | `{ items }` | `{ ok, restored }` | Moves each pair back. `from` is under `.trash`; `to` must be the path that stamp recorded. Never overwrites. |
| `POST /sessions/:dir/files/put` | `{ folder, name, data }` | `{ ok, path }` | 201. A new file, base64, at most 10 MB. 409 if the name exists. |
| `GET /sessions/:dir/files/site/<token>/<path>` | | bytes | A listed file, so an HTML page can load the files beside it. `token` is 32 hex characters. Sandboxed. Below. |
| `GET /sessions/:dir/post` | | `PostResponse` | The composed Slack message. |
| `POST /sessions/:dir/post` | `PostRequest` | `JobResponse` | `confirm: true` or 400. |
| `GET /sessions/:dir/approve` | | `ApproveResponse` | Head, diff stat and open threads per PR. |
| `POST /sessions/:dir/approve` | `ApproveRequest` | `JobResponse` | `confirm: true` or 400. |
| `POST /sessions/:dir/land` | `LandRequest`, optional | `JobResponse` | Enqueue, watch, rebase and re-enqueue on a pop-out. |
| `POST /sessions/:dir/changes` | `ChangeStartRequest` | `JobResponse` | Start a change: a new branch in every worktree. |
| `POST /sessions/:dir/changes/:id/switch` | none | `JobResponse` | Check out the branch of change `:id` in every worktree. |
| `PUT /sessions/:dir/mission/section` | `MissionSectionRequest` | `MissionSectionResponse` | The daemon serializes writes. The `item` mode is below. |
| `POST /sessions/:dir/inbox` | `InboxMessageRequest` | `InboxMessageResponse` | Writes the message and delivers it. |
| `GET /sessions/:dir/agents/default-brief` | | `DefaultBriefResponse` | Query `name`, `repo`, both optional. |
| `POST /sessions/:dir/agents` | `AddAgentRequest` | `AgentResponse` | 201. Model: the request, else the agent's last run, else `settings.subagent_model` for an agent other than the lead, else `settings.default_model`, else `config.yaml`. Harness: `settings.agents.harness`, else `config.yaml`. First turn: a new agent gets `message`, else the go signal (read the mission and the brief, take your Plan items, start); a listed agent (a resume) gets `message` or nothing. `first_turn` answers pi's disposition, `queued` when pi refused it (it goes with the next prompt), or `none`. |
| `POST /sessions/:dir/spend-limit` | `SpendLimitRequest` | `SessionResponse` | Sets this session's own limit. `limit_usd: null` means no limit for this session. A number at or below the current cost is 400. Above the cost, or null, also lifts a pause at the limit. |
| `POST /sessions/:dir/agents/:name/prompt` | `AgentMessageRequest` | `AgentCommandResponse` | 409 with the state for a stopped agent, and 409 when the session is paused at its spending limit (the sentence says how to lift it). An operator prompt is not queued. `images`, at most `MESSAGE_IMAGES_MAX` (8): paths relative to the session directory, each an existing PNG under `artifacts/` (links resolved), sent to pi as images; 400 for any other. The same for `steer`, except a steer that is not from the operator is held and delivered on resume. |
| `POST /sessions/:dir/agents/:name/steer` | `AgentMessageRequest` | `AgentCommandResponse` | Enters after the current turn. A steer to `lead` with `source: "operator"` adds 1 to `outcomes.operator_steers`; below. |
| `POST /sessions/:dir/agents/:name/abort` | | `AgentCommandResponse` | |
| `POST /sessions/:dir/agents/:name/stop` | | `AgentCommandResponse` | The transcript stays. |
| `POST /sessions/:dir/agents/:name/model-retry` | `ModelRetryRequest` | `AgentCommandResponse` | `{ "command": "now" }` starts the turn again at once after it ended on a model error, with pi's disposition in the answer. `{ "command": "stop" }` ends the daemon's own tries. 409 with the process state for a listed agent that is not running. 409 for `now` while a turn runs or the session is paused at its spending limit. Neither stops anything. |
| `POST /sessions/:dir/agents/:name/compact` | | `AgentCommandResponse` | Starts pi's compaction and answers `started` at once; writes the `spinner` Log line `compacted <agent> at NN %`. 409 with the process state for a listed agent that is not running. |
| `POST /sessions/:dir/agents/:name/model` | `AgentModelRequest` | `OkResponse` | `{ "model": "provider/id" }`. 200 once pi took the model; then `agents.<name>.model` holds it and `session.updated` follows. 400 with pi's error when pi does not know the model or has no key for it, or when `model` is not `provider/id`; 404 for an unknown session or agent; 409 with `AgentNotRunningResponse` when it is not running. A tty agent gets `set_model` through its extension, an rpc agent pi's `set_model`. |
| `POST /sessions/:dir/agents/:name/thinking` | `AgentThinkingRequest` | `OkResponse` | `{ "level": ThinkingLevel }`, one of `THINKING_LEVELS` (`off minimal low medium high xhigh max`), else 400. Records `agents.<name>.thinking`; the other answers as `model`. pi clamps the level to the model; a tty agent's extension then reports the clamped one. |
| `GET /sessions/:dir/agents/:name/events` | | `AgentEventsResponse` | The past turns, for a tab that loads late. |
| `GET /sessions/:dir/agents/:name/context` | | `ContextResponse` | The context chain and the loaded commands. |
| `PUT /sessions/:dir/agents/:name/context` | `ContextFileRequest` | `ContextFileResponse` | Writes one file of the chain. |
| `PUT /sessions/:dir/agents/:name/brief` | `AgentBriefRequest` | `AgentBriefResponse` | Writes `agents/:name/BRIEF.md`, whole file, over an existing one. |
| `GET /sessions/:dir/stack/logs/:service` | | `StackLogsResponse` | Query `lines`, 1 to 2000. |
| `GET /sessions/:dir/database` | | `DatabaseResponse` | The database viewer: the state of the session's own database, and its tables and views with the planner's row estimates. At most 500. See [The database viewer](#the-database-viewer). |
| `GET /sessions/:dir/database/tables/:schema/:table/rows` | | `DatabaseRowsResponse` | A table's columns (at most 200) and one page of 100 rows. Query: `offset`, `sort`, `dir`, `filter_column`, `filter_op`, `filter_value`. |
| `GET /sessions/:dir/database/tables/:schema/:table/row` | | `DatabaseRowResponse` | One row with each value whole. Query: 1 to 32 pairs of `column` and `value`. |
| `GET /sessions/:dir/database/tables/:schema/:table/count` | | `DatabaseCountResponse` | The exact count of the table's rows. |
| `POST /sessions/:dir/database/query` | `DatabaseQueryRequest` | `DatabaseQueryResponse` | One statement of the query box, in a read-only transaction. At most 200 rows. A statement Postgres refuses is answered 200 with its sentence in `error`. |
| `GET /usage` | | `UsageResponse` | The machine and every up stack. |
| `GET /costs` | | `CostsResponse` | Spend by period, session, model and agent over a span of days. Query: `from`, `to`, `group`. |
| `GET /settings` | | `SettingsResponse` | Defaults when the file is absent. |
| `PUT /settings` | `Settings` | `SettingsResponse` | The whole document; 400 names the first problem. |
| `GET /integrations` | | `IntegrationsResponse` | One row per plugin the daemon found. None without a plugin. |
| `GET /themes` | | `ThemesResponse` | Built-ins and user palettes. |
| `GET /models` | | `ModelsResponse` | The models pi can run: `{ models, read_at }`. Each model has `provider`, `id`, `contextWindow`, `reasoning` and, when pi gives one, `name`. `read_at` is the time of the last read that succeeded. The daemon reads a list older than six hours again: it answers the old list at once and starts one read behind the answer. A read that fails keeps the list and its `read_at`; the daemon tries again after five minutes. 503 when there is no list yet and pi does not answer. |
| `POST /models/refresh` | | `ModelsRefreshResponse` | Runs `pi update --models`, so pi fetches its newest catalog, then reads the list again and answers `{ models, read_at, refreshed, note? }`. pi gets 60 seconds. The route does not fail when pi fails, runs out of time or has no `--models` flag (the daemon looks in `pi update --help` first): it answers `refreshed: false`, one sentence in `note`, and the list pi has now. A call while a refresh runs joins that refresh. 503 only when there is no list at all. |
| `GET /jobs` | | `JobsResponse` | Running jobs and the last finished ones. |
| `GET /jobs/:id` | | `JobResponse` | 404 when the daemon never ran it. |
| `POST /poll` | | `PollResponse` | Reads every session's pull requests from GitHub now; the poller does it every 60 s (`SPINNER_POLL_SECONDS`). Answers `{ ok, at }` when the round ended; a call during a round waits for that round. 503 without a poller. The PR view's `refresh` calls it. |
| `GET /sessions/:dir/subagents/:run/:step/events` | | `AgentEventsResponse` | The transcript events of one subagent step of the lead; below. 404 for an unknown run or step, or a transcript outside `<session>/agents/`. |
| `POST /sessions/:dir/repos/:repo/update` | | `RepoUpdateResponse` | Fetches `origin/<base>` and merges (pushed branch) or rebases (never-pushed branch) it into the session's worktree. 409 when an agent is mid turn, a job runs, tracked files are uncommitted, fetch fails, or a conflict is aborted (`RepoUpdateConflict`). See [Worktree sync](#worktree-sync). |

## Terminals

A terminal is the operator's login shell (`SHELL`, or `/bin/zsh`, with `-l`) in one
session. `where` is `session` (the session directory) or a repo name (that worktree).
Omitted, it is the first worktree, or the session directory when there is none. The
working directory is resolved and must stay inside the session: a symlink that leaves
it is a 400. The routes are for the UI. No agent tool, prompt or brief mentions them.

`GET` returns `{ terminals, places, total, older_host? }`. A terminal is `{ id, title,
where, slot, cwd, created, state, exit_code?, cols, rows, busy }`. `state` is `running`
or `exited`. `places` is the session directory and each worktree, so the `+` menu needs
no second call. `total` counts the terminals of every session, so `End all terminals`
can name the number. `busy` is false: node-pty on Unix reports the shell name, not the
foreground program. `GET` starts nothing: it is answered from the daemon's copy of the
list.

### Terminal panels

The dock has up to 16 Terminal panels (`TERMINAL_SLOTS_MAX` in the protocol package):
`terminal`, `terminal-2`, … `terminal-16`. Each is a slot, and a terminal belongs to one
slot. `POST` takes `slot` (default `terminal`). `POST …/:id/slot` moves a terminal. The
host stores the slot, so it is the same after a reload, after a restart and in every
window. A panel shows the terminals of its slot for the selected session. The daemon ends
no terminal when a panel closes; the UI sends a `DELETE` for each terminal the open
session has in the panel it closes.

### The terminal host

The shells do not live in the daemon. One terminal host process per home owns node-pty,
every shell, each shell's scrollback and its metadata. The daemon is its only client.
The browser talks only to the daemon. The daemon starts the host on the first `POST`,
not at daemon start: most homes never open a terminal. The host is detached: it has its
own session and process group, and its output goes to `<home>/log/pty-host.log`, which
the host empties past 1 MiB.

The host and the daemon talk over a Unix socket, `<home>/run/pty-host.sock` (mode 0600,
in a directory of mode 0700). A socket path holds at most 103 bytes on macOS. For a
longer home path the socket is `host.sock` in a new private directory under the system
temp directory. `<home>/run/pty-host.json` (mode 0600) is the record: `{ home, pid,
started, socket, protocol, build }`. `started` is the process start time, as in an
agent's pid record. A record is used only when `home` is this home and the pid AND the
start time match a live process. A record that came with a copied home names another
home, so it is never used and that process is never signalled. A stale record is
replaced by the next host. `<home>/run/pty-shells.json` lists the pids of the running
shells.

A daemon restart leaves the host and every shell running. The new daemon reads the
record, connects, and lists the terminals before it answers a request. A page that
reconnects gets the scrollback again, then live output. A machine restart ends the host
and every shell: nothing is restored. When the connection to the host drops, the daemon
closes the page sockets with `terminal host disconnected`, and the page says
`Disconnected. Reconnecting…`. The daemon then looks for the host 5 times, 300 ms apart.

The lifetime rules, each a named constant in `bounds.ts`:

| Rule | Value | Reason |
| --- | --- | --- |
| The host exits with no terminal and no client | 10 minutes (`HOST_IDLE_EXIT_MS`) | Covers an upgrade and restart of the daemon; frees the process on a home that does not use terminals. |
| An exited shell is kept | 30 minutes (`EXITED_KEEP_MS`) | The page can still show its last screen. |
| `close` of a session | at once | The daemon asks the host to end that session's shells. |
| `DELETE /terminals` | at once | Ends every shell and the host. The next terminal starts a host of the current build. |
| A host that its home's record no longer names, with no client | at once | No daemon can find it, so it ends its shells and exits. |

The limits: 64 terminals per session and 256 in total. Each keeps 256 KiB of
scrollback, so the host holds 64 MiB at most, and 256 ptys stay under the macOS default
of 511. At a limit `POST` answers 409: `This session already has 64 terminals. End one
first.` or `Spinner already has 256 terminals. End one first.` The other bounds: 64 KiB
for one input frame (a larger frame closes the socket), columns 2..500 and rows 1..200
(clamped), 1 MiB of unread output per page socket and 16 MiB for the daemon's
connection (a slower reader is dropped, the pty is not blocked). The id is 128 random
bits (`crypto.randomBytes`), not a counter. A shell is its own process group. `DELETE`,
session close and `DELETE /terminals` send SIGHUP to the group and SIGKILL after 2
seconds.

### The host protocol

A frame is two 32-bit big-endian lengths (header, body), a JSON header, then an optional
binary body. A frame is at most 2 MiB (`FRAME_BYTES_MAX`); a larger one closes the
connection. The header has a type `t`. A request has a number `n` and gets one `reply`
with that `n`: `{ t: "reply", n, ok, … }`, or `{ ok: false, code, error }`. `wire.ts`
has the types. Protocol version 1:

| Frame | From | Fields | Meaning |
| --- | --- | --- | --- |
| `hello` | daemon | `protocol`, `build` | First frame. The reply has `protocol`, `build`, `pid` and `count` (terminals held). |
| `list` | daemon | | The reply has every terminal. |
| `create` | daemon | `terminal`, `shell`, `args`, `env` | Starts a shell. Refused with `limit`, `pty` or `spawn`. |
| `attach` | daemon | `id` | The reply's body is the scrollback; `output` for that terminal follows. This is the replay. |
| `detach` | daemon | `id` | No page watches the terminal: `output` stops. No reply. |
| `input` | daemon | `id`, body | Bytes for the shell. No reply. |
| `resize` | daemon | `id`, `cols`, `rows` | No reply. |
| `slot` | daemon | `id`, `slot` | Moves the terminal to another panel. |
| `end` | daemon | `id` or `dir` | Ends one shell, or every shell of one session, and forgets them. |
| `shutdown` | daemon | | Ends every shell; the host removes its record and exits. |
| `ping` | daemon | | Every 20 s. No answer in 10 s drops the connection. |
| `output` | host | `id`, body | Bytes the shell wrote. |
| `exit` | host | `id`, `code` | The shell ended. It stays listed for 30 minutes. |
| `forget` | host | `id` | The terminal left the list. |
| `bye` | host | `reason` | `replaced` (a newer client took over) or `shutdown`. |

The newest connection that says `hello` owns the host, and the earlier one gets `bye`
and is closed. So a restarted daemon gets in even when the old socket is still open.
Only one daemon runs on a home. A connection that sends another frame first is closed.

The host can be from another build than the daemon: the daemon was upgraded and
restarted, and the host kept running. With the same protocol they work together. The
frame envelope, `hello` and `shutdown` never change. With another protocol the daemon
ends nothing by itself. `GET` answers no terminals and `older_host: { count }`, `POST`
answers 409, and the panel says `These terminals run in an older Spinner terminal host.
End them to use new terminals.` with `End all terminals`. `DELETE /terminals` sends
`shutdown`; the next `POST` starts a new host. A newer host under an older daemon does
not happen: an older build refuses to start over the home (`build.json`).

The shell's environment is the daemon's, without every name in `<home>/env` and without
every `PI_*` and `SPINNER_*` variable. The daemon then sets `SPINNER_SESSION` to the
session directory, `SPINNER_TERMINAL` to the id, `TERM=xterm-256color` and
`COLORTERM=truecolor`. The daemon computes it and sends it with `create`. The host
process itself starts without the names in `<home>/env`. Secrets the launcher sourced
from the env file do not reach the shell. Typed input and output are not logged.

A stack stop (`down`) does not end a terminal. The stray sweep reads the host's pid and
the shells' pids from `<home>/run/`, so a daemon that started after the shells keeps
them too. It keeps each as a root, the same way it keeps an agent, and also every
process whose process group is a shell. A child that called `setsid` has left the shell
and can be swept. `close` ends the session's shells before it archives the directory.

node-pty is loaded in the host, on the first `create`. The daemon never needs it. If it
does not load, `POST` answers 503: `The terminal needs node-pty, which did not load:
<reason>. Run pnpm install in the Spinner checkout.` If the host does not start, `POST`
answers 503 with the path of its log.

These routes use the same gate as the rest of the API (above). `POST` and `DELETE`
also require `content-type: application/json`. A refused upgrade is 403 before a pty
is touched. `DELETE /terminals` and `…/slot` pass the same gate.

`GET /sessions/:dir/terminals/:id/socket` upgrades to a WebSocket. On open the daemon
sends the scrollback as binary frames, then a text frame `{ "type": "replay_done" }`.
Live output is binary, the bytes node-pty delivered (UTF-8). The client sends input as
binary frames and resize as a text frame `{ "type": "resize", "cols": n, "rows": n }`.
The last resize wins. When the shell ends the daemon sends `{ "type": "exit", "code": n }`.
Several sockets may attach to one terminal: all receive output, any may type.

## Events WebSocket

`GET /events` upgrades to a WebSocket. Each message is one `SpinnerEvent` as JSON
(`packages/protocol/src/events.ts`). The upgrade uses the same gate as the HTTP routes.

**A new build reaches an open window through `/health`.** The page reads `build.commit`
once when it loads. It reads it again each time its events socket opens after a close, and
once a minute while the window shows. A commit that differs means the daemon runs a new
build, and the page loads itself again with `location.reload()`, so the address stays. It
waits while a field holds text he typed, a dialog is open, or a write is not answered; the
status strip then shows `New build · reload`. The page reloads once the text is gone and
no write has been out for 2 seconds, or when he presses the control. It reloads by itself
at most once for a commit: `sessionStorage` keeps the commits it reloaded for, and a page
that still sees another commit after its reload only shows the control. A page from the
Vite dev server never reloads by itself. A daemon outside a git checkout names no commit,
and the page then does nothing. The rule is `packages/ui/src/new-build.ts`; the write
helpers report a write in flight through `session-writes.ts`.

`project.renamed` is `{ type, ts, session: null, from, to, from_path, to_path }`: a project has a new name and its file a new path ([A project's rename](#a-projects-rename)). A window moves by it: the page of `from` becomes the page of `to` in place of the old address, the group of the project in the sessions list keeps its fold, and a start box that had the project chosen names its file where it is now.

The desktop app's main process opens its socket as `GET /events?client=desktop`. The daemon
counts the open sockets that carry this query; the UI's socket does not carry it. Every local
notification is a `notify` event: `{ type: "notify", ts, session, title, message }`.
`session` is the session directory, or null when the notification names no session. `title`
is the session's title. `message` is at most 200 characters, in plain words.

A notification is raised when a session needs the operator: a pipeline transition, a PR
merged by `land`, an agent question (`ui_prompt_start`), a `needs_human` line that did not
arrive with a stage change, a failed job, or a lead turn that ran at least 2 minutes.
At most one banner per session per 60 seconds; a newer one replaces one still waiting.
The app drops a banner for a session the focused window is already showing.

While the desktop count is 0, the daemon also shows the banner through `osascript`. That
banner is always attributed to Script Editor. Its title is `Spinner: <session title>`, or
`Spinner` when the notification names no session. While the count is 1 or more, the daemon
sends the event only, and the app posts it: title is the session title, body is the message,
and a click opens that session. With `SPINNER_NOTIFY=off`, the daemon sends no `notify`
event and shows no banner.

## Setup job and `session.setup`

A new session's `new` job creates the worktrees and starts the lead. Seed links and seed
file copies stay in that job: they do not spawn a process. Each `install:` that must run
(the lockfile next to a `seed_links` directory differs from the primary checkout) is a step
of a `setup` job, action `setup`, which starts as soon as the worktrees exist and does not
hold the session's other jobs. `attach` and `adopt` use the same split. `change` does not
install.

`session.yaml` and `SessionView` carry `setup`: `state` is `running`, `done` or `failed`;
`started` and optional `finished` are ISO 8601; `steps` lists `{ repo, what, command?, dir?,
state, started?, seconds?, error? }`. `what` is `seed` or `install`. A step's `state` is
`waiting`, `running`, `done`, `failed` or `skipped`. A file without `setup` loads as done.
A failed step skips later steps of that repo; other repos continue. One step may run 30
minutes (`SETUP_STEP_TIMEOUT_MIN`), then its process group is killed.

While setup runs, the prompt section has one line naming the repos whose install is still
waiting or running, and `log/setup.done`. That file is written when setup ends well and
removed when a setup starts. `log/setup.failed` is written when it ends badly. A failure
tells an idle lead one line with the repo and the last error line, through the spend-pause
gate. A success sends no message. A daemon start that finds `setup.state: running` marks
the running step failed with `interrupted by a daemon restart` and does not re-run it.

## A service's addresses in the views

`ServiceView.host` and `ServiceView.url` are the address Spinner shows ([STACK_SPEC.md](STACK_SPEC.md#addresses)): `web.pricing-evals.atlas.localhost` for a session that has a short name, `web.s039.localhost` for one that has none yet and for a stack spec that writes `${SESSION_ID}.localhost`. `ServiceView.other_hosts` lists the other hostname that reaches the service, and is empty for a session with one address. `StackView.shown_address` is `name` or `id`, and says which of the two `host` is. `session.yaml` keeps the shown hostnames in `stack.hosts` and the short name in `short_name`; a file without `short_name` loads as before. The pi extension's prompt, `stack` `show`, the session's `AGENTS.md`, the `screenshot` tool and the CLI's `show` read these, so each gives the shown address.

`PUT /sessions/:dir/short-name` answers these sentences: `The stack of s039 is up, and its addresses carry the short name; spin it down, then change the short name.` (409), `the session s041 has the short name evals; pick another.` (409), and for a text that is not a short name (400) `A short name is lower-case letters, digits and dashes; it starts with a letter and does not end with a dash.`, `A short name has 1 to 30 characters.` or `s7 reads as a session's id; pick another short name.`

## Stack jobs: `stack.last_job` and the notice to the agent

When an `up` or `down` job ends, the daemon writes `stack.last_job` into
`session.yaml`. The record holds `action`, `state` (`ok` or `failed`), `error` (the job's
error message, or null), `finished` (ISO 8601) and `tail` (the last 40 log lines). `GET /sessions/:dir`
carries it as `stack.last_job`, null before the first job. The extension's `stack show` prints
the error and the tail under the service list when the state is `failed`.

When the job failed, the daemon also sends one notice to every running agent of the
session. The text holds the first error line, the tail in a code fence, and a pointer to the
`stack` tool. It starts a turn of an idle agent and enters the turn of a busy one. One notice
per failed job.

## The lead's subagents

A lead whose pi has pi-subagents (`packages` of the pi settings) starts child agents inside
its own pi. The daemon gives the lead a run directory, `PI_SUBAGENTS_TEMP_ROOT=
<session>/egm-runs`, reads the status files pi-subagents writes there, and lists the steps
in `SessionView.subagents`: one `GoldfishView` per step with `run`, `step`, `agent`,
`persona` (set for an `egm-*` agent), `state`, `model`, `tokens`, `usd`, `started`,
`ended` (ISO 8601 when finished from `status.json`'s `endedAt`, or null while running or
absent on older runs), `last_activity` and `transcript`. The Agents view shows them in the
lead's head while running, inline in the lead's chat, and as rows under `Subagents`, and
the cost ledger prices each step's transcript. `GET /sessions/:dir/subagents/:run/:step/events`
answers the transcript events of one step, or 404 for an unknown run or step, or a file
outside `<session>/agents/`. The directory keeps the name it had while Spinner ran EGM,
because sessions on disk have it.

Spinner no longer fetches or hands out Google's Elephant-Goldfish Model. Until 2026-11-23
the daemon ran EGM as a lifecycle (a design track, stages, gates, a plans library); until
2026-11-30 it fetched EGM at a pin into `<home>/egm/` and gave its skills to each lead. Both
are removed, with `GET /egm`, `POST /egm/fetch` and the `design_doc` and `ask_question`
tools. `<home>/egm/` stays on disk. A `session.yaml` from before keeps its `design` and
`outcomes` blocks; nothing reads them. `kind: plan` reads as an ordinary session.

## Stack logs

`GET /sessions/:dir/stack/logs/:service?lines=N` answers `StackLogsResponse`:
`{ "service", "where": "host" | "container", "lines": string[] }`, oldest first. `lines` is 1
to 2000, default 100. A host service's lines come from its file under the session's `log/`. A
container's lines come from `docker compose logs --tail N`. The route answers 404 when the
session has no such service and no log file for it. It answers 400 for a bad `lines` or
service name, and 502 when docker fails.
The extension's `stack logs` calls this route; `spinner logs` keeps its attached `tail -f`.

## The database viewer

The `Database` panel of a session reads the session's own Postgres database (the operator, 2026-12-07: "a very lightweight DB viewer that can connect to a spinner project to quickly read the projects db"). That is `spinner_<session id>` on the server the `database` block of the session's stack spec names ([STACK_SPEC.md](STACK_SPEC.md#semantics)). The routes work while that database exists, also while the stack is down. The shapes and the bounds are in `packages/protocol/src/database.ts`.

**Read-only is Postgres's rule.** Each request opens a connection of its own. Its startup options are `default_transaction_read_only=on`, `statement_timeout=5000` and `lock_timeout=2000`. The request runs inside `BEGIN READ ONLY`, after a first `SELECT` that takes the transaction's snapshot. The connection is closed when the request ends, which ends the transaction. Postgres then refuses every change to the database's data and schema, for every role, a superuser too. It also refuses to make the transaction read-write ("transaction read-write mode must be set before any query"). Nothing is pooled and no connection stays open, so the viewer never holds a database against a drop or a clone. The daemon has no SQL parser and no list of words it refuses.

**The state.** `GET /sessions/:dir/database` answers `state`, `name`, `server` (`host:port`), `error`, `tables` and `tables_cut`:

- `ready`: the database is there. `tables` lists its tables and views by schema, then name, each with `rows_estimate`. That is the planner's estimate, `pg_class.reltuples`; it is null for a view and for a table Postgres has not analyzed yet.
- `none`: the session has no project, or its stack spec has no `database` block. `name` and `server` are null.
- `absent`: the block is there and the database is not made yet. `spin up` makes it.
- `unreachable`: the server did not answer. `error` is one sentence. It names the host and the port, and never the user or the password.

The list holds tables, partitioned tables, views and materialized views that the user can read. It leaves out Postgres's own schemas (`pg_*`, `information_schema`), a relation an extension made, every relation in a schema an extension made, and the partitions of a table.

**A table.** `GET …/tables/:schema/:table/rows` answers the columns and one page. A column has `name`, `type` (as Postgres writes it), `kind` (`text`, `number`, `boolean`, `json`, `bytes`), `primary`, `references` (the column its foreign key points at) and `secret`. A cell is null for NULL, a string as Postgres prints the value, `{ "cut": "…" }` for a value longer than 300 characters, or `{ "bytes": n }` for a `bytea`, whose bytes are never read. `key` names the columns that name one row, and `row_keys` holds each row's values of them. `more` is true when a row follows the page.

- `sort` is a column and `dir` is `asc` or `desc`; NULL sorts last. The key follows the sort, so a page's rows do not move between two reads.
- The key is the primary key. A table without one pages by `ctid`, the row's place in the table's file, and `key` is `["ctid"]`. A view has no key: it pages in the order Postgres returns it, unless `sort` names a column.
- `offset` is 0 to 100000. Past that, the filter or the query box narrows the rows.
- `filter_column` with `filter_op` `contains` or `equals` and `filter_value` (at most 500 characters) keeps the rows whose value, as text, contains the text in any case or equals it. The value is a bound parameter, and `%`, `_` and `\` in it are plain characters.

`GET …/row` takes pairs of `column` and `value` and answers the first row that has them, with each value read up to 1,000,000 characters. The UI sends a row's key, or the column a foreign key points at. `GET …/count` answers `{ "count": n }`.

Every identifier in these statements is a name the catalog returned for the table in the same transaction, quoted by one function (`quote_identifier` in `database/sql.ts`). A name from a request is only looked up in that list: an unknown table is a 404, and an unknown column is a 400. Every value from a request is a bound parameter.

**The query box.** `POST …/query` takes `{ "sql": "…" }`, one statement of at most 10,000 characters, and answers `error`, `ms`, `columns`, `rows` and `rows_cut`. The statement goes through Postgres's extended protocol with a row limit of 201 on the portal. So Postgres takes one statement and refuses a string with two ("cannot insert multiple commands into a prepared statement"), and it stops sending rows at the limit. A statement Postgres refuses, or ends at the 5 second timeout, is answered 200 with Postgres's own sentence in `error`. `secret` is true for a result column whose name looks like a secret's.

**What read-only does not cover.** Read-only means the database's data and schema. The grid's reads are the daemon's own statements. The query box sends his text, and a superuser's server-side commands are Postgres's to allow: `COPY … TO PROGRAM`, `COPY … TO` a server file, `lo_export`, `pg_terminate_backend`. Spinner's own `spinner-postgres` connects as a superuser. A role that is no superuser gets Postgres's refusal for these. The route gives nobody a power he lacks: a caller of it can already read the same user and password in the stack spec.

**Bounds.**

| What | Bound |
|---|---|
| Tables and views in the list | 500 |
| Columns of a table, and of a query's result | 200 |
| Rows of a page | 100 |
| Rows of a query's result | 200 |
| The rows of one answer, as JSON | 2 MiB; cells are cut first (down to 32 characters), then rows are left out and `rows_cut` is true |
| A cell of a page | 300 characters |
| A value of an opened row | 1,000,000 characters |
| A statement of the viewer | 5 s (`statement_timeout`), and 2 s for a lock |
| A connection | 3 s |
| Statements at one time on one session's database | 2, and 8 more wait; the next is answered 429 |

Two statements at a time, so a slow count or query does not hold the grid's next page. Not more, because the database belongs to the session's services and the viewer is a guest on it.

**Refusals.** 400 with a sentence for a bad query parameter, and with Postgres's own sentence for a read it refuses. 404 for an unknown session or table. 409 while the session has no database, or it is not made yet. 502 when the server does not answer.

**A secret-looking column.** `secret` is true when the words of a column's name hold `password`, `passwd`, `secret`, `token`, `hash`, `salt` or `apikey`, or `key` after `api`, `private` or `access` (`is_secret_column`). The daemon sends the values; the panel draws `hidden` until he presses the column's eye, and does not keep that choice.

**Not built.** The viewer does not edit data. It reads Postgres only, and only the session's database: not the template database, not a project's hosted database in a cloud, and not a database that lives inside a service's own process. Agents get no tool and no prompt line for it. The query route is a POST that changes nothing, and the UI does not count it as a change he made to the session.

## Resource usage

A sampler runs every 5 s (`USAGE_INTERVAL_MS`) while at least one stack is up or starting,
one sample in flight at a time. It stops when no stack is up and starts again after a job or
a stack change. Each sample runs three commands. `docker ps` with the compose labels maps containers
to a session and a service. `docker stats --no-stream` reads every container. `ps -axo
pid,ppid,rss,%cpu` lists every process. A host service's numbers are the sum over its
process tree: the pid in `stack/pids/<name>.pid` and every descendant. The sample lives in the
daemon's memory; nothing is written to `session.yaml`.

`ServiceUsage` fields:

| Field | Meaning |
|---|---|
| `cpu_pct` | A percentage of one core, as docker and ps report it; 200 means two cores busy. |
| `mem_bytes` | A container's memory usage, or the sum of RSS over a host service's tree. |
| `mem_limit_bytes` | Containers only. The limit docker prints: the container's own, or the engine's memory for a container without one. |
| `net_rx_bytes`, `net_tx_bytes` | Containers only. Network totals since the container started. |
| `block_read_bytes`, `block_write_bytes` | Containers only. Block I/O totals since the container started. |
| `container` | Containers only. The container id. |
| `pid` | Host services only. The root of the process tree. |
 Host services carry `pid` (the root of the tree). A service without a
sample (a container not yet started, a host process that is gone) has no entry.

`StackUsage { cpu_pct, mem_bytes, sampled }` is the sum over a stack's services and the ISO
8601 time of the sample. `SessionUsage { stack, services }` is one session's sample.

Where the numbers appear:

| Surface | Shape |
|---|---|
| `GET /sessions/:dir`, `GET /sessions` | `stack.usage: StackUsage \| null`, `stack.services[].usage: ServiceUsage \| null`; null when the stack is down or not sampled yet. |
| `GET /usage` | `UsageResponse { machine, sessions: { [dir]: SessionUsage }, sampled }`; `sampled` is null before the first sample. |
| Bus event `usage` | `{ type: "usage", ts, session: null, machine, sessions: { [dir]: SessionUsage } }`, once per sample; none while no stack is up. |

`MachineUsage { mem_total_bytes, mem_free_bytes, cpu_count, load_1m, stacks_up, mem_sessions_bytes }`
comes from `os`, with one exception. `mem_free_bytes` is the memory *available* to new work,
not only the "free" pages. On macOS it is free + inactive + speculative pages from `vm_stat`,
at the page size its header prints. On linux it is `MemAvailable` from `/proc/meminfo`.
Where neither is readable it is `os.freemem()`. `os.freemem()` alone reported 1.4 GB of 52 GB on a
Mac with 17 GB reclaimable. The other fields are total memory, the cpu count, and the 1-minute
load average. `stacks_up` counts the sampled stacks and `mem_sessions_bytes` sums their
`mem_bytes`.

## Costs

pi writes the cost and the tokens of every turn into each agent's transcript
(`usage.cost.total` on an assistant message). The daemon adds them up and prices nothing
itself. The ledger folds `<home>/sessions/*/agents/*/pi/*.jsonl`, the same under
`<home>/archive/`, and `<home>/operator/pi/*.jsonl`. Each assistant message is one row. The
row holds `ts`, `session` (null for the removed operator agent's old spend), `agent`, `model` as
`provider/model`, `usd`, `tokens_in`, `tokens_out`, `cache_read` and `cache_write`. The rows are cached per file by size
and mtime, so a refold reads only the files that changed. The ledger refolds at start, on
every `agent.settled`, and every 60 s. The daemon writes no cost file; a closed session's
transcripts in the archive stay the record.

`SessionView.cost` is `SessionCost { usd, tokens_in, tokens_out, agents }`, where `agents`
maps each agent to `{ usd, tokens_in, tokens_out, model, context }` and `model` is that of its latest
message. `OperatorView.cost` is the same without `agents`. Token counts leave the cache
counts out.

`context` (dogfood #45) is `{ tokens, window, pct }` or null. `tokens` is `input + cacheRead + cacheWrite` of the agent's latest assistant message: the size of the prompt that message answered.
`window` is that model's `contextWindow` from the daemon's model list, and `pct` is the whole percent, rounded down.
`context` is null before the agent's first message and while the window is unknown.
The model list loads in the background the first time a view asks for a window; the sessions then republish.
After a failed load the daemon asks pi again after 5 minutes, not on every view.

The ledger also folds the transcripts of the lead's Goldfish. Each run's `status.json`
under `<session>/egm-runs/` names a transcript per step (`steps[].sessionFile`). A
foreground run names it through its files under `subagent-artifacts/`. The ledger takes
only a path inside `<session>/agents/`. Each row of such a file carries
`child: "<runId>/<step index>"`. Those rows sum into `SessionCost.children[child]`, not into
`agents.lead`. The session totals include them. `children` is absent when the session has
no Goldfish row. At most 20,000 child transcripts are folded across the home. Past that
bound, the newest by mtime are kept, and the ledger logs one line per refold.

`GET /costs?from=YYYY-MM-DD&to=YYYY-MM-DD&group=day|week|month` answers `CostsResponse`.
`from` and `to` are days in the daemon's local zone, both inclusive. `to` defaults to today
and `from` to 29 days before `to`; `group` defaults to `day`. A span over 366 days, `from`
after `to`, or a bad date or group is a 400. The response holds `total`, `by_period`, `by_session`, `by_model` and
`by_agent`. `by_period` lists `period`, `usd` and `tokens` for the periods with a row, oldest
first. `by_session` lists `dir`, `title`, `usd`, `tokens` and `last_active`, by cost,
highest first.
`period` is `YYYY-MM-DD` for a day, the Monday's `YYYY-MM-DD` for a week, `YYYY-MM` for a
month. `tokens` is `tokens_in + tokens_out`. What the removed operator agent spent stays in
the totals as `dir: "operator"`.

A refold that changed a total publishes the bus event `costs { type, ts, session: null,
today, week, month, changed }`. The three totals are local-zone: today, the week from Monday,
and the calendar month, each up to now. `changed` holds the new `SessionCost` of each session
whose total moved. Each changed session also gets a `session.updated`.

## Settings

`~/.spinner/settings.yaml` holds the operator's preferences, which the UI and the desktop app
edit. The daemon's own configuration (`pi_bin`, `port`, `default_model`, `agents.harness`,
Slack) stays in `config.yaml`. The document is `Settings`:

| Key | Meaning |
|---|---|
| `theme` | `system`, `light`, `dark`, `rainbow`, or the name of a valid `~/.spinner/themes/<name>.json`. `system` follows the OS. |
| `default_model` | Optional. `provider/model` for an agent that names none. Absent: pi decides. |
| `default_thinking` | Optional. A thinking level (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) for an agent that names none. Absent: pi decides. |
| `subagent_model` | Optional. `provider/model` for the agents a lead starts that name none: a worker it adds (`POST /sessions/:dir/agents` without a model), and a pi-subagents child it launches without a model. Absent: a worker takes `default_model`, and a child takes what the operator's pi settings give it. The daemon writes it into each agent's pi settings (`agents/<name>/pi/idle-config/settings.json`) as `subagents.defaultModel`, onto each `subagents.agentOverrides` entry, and as `spinnerSubagents.model`, at each spawn and again after each `PUT /settings`, so a running lead's next child takes a change. |
| `subagent_thinking` | Optional. A thinking level for the same agents, written the same way (`defaultThinking`, each override's `thinking`, `spinnerSubagents.thinking`). Absent: a worker takes `default_thinking`, and a child what the pi settings give it. |
| `default_project` | Optional. A project path or name for `POST /sessions` when the body names none. A named project wins. |
| `manual_preview_projects` | Optional. Up to 1000 project names. Their previews open the service directly instead of requesting automatic sign-in. The Accounts switch changes this list, not the project spec or stored accounts. The operator can still choose **Sign in again**. |
| `agents.github` | Optional. `guarded` (the default) or `full`. With `full` a session's lead acts on GitHub as the operator. Its shell may run `git push`, `gh pr create`, `comment`, `review`, `merge` and a writing `gh api`. Its tools `pr` `open`, `thread_reply` and `thread_resolve` work. The autopilot runs (below). The extension reads the setting at each spawn as `SPINNER_GITHUB`. Slack posts, `approve`, `land`, `reset` and `close` stay the operator's. The operator agent stays guarded. |
| `integrations.<id>` | Optional. One block per plugin, by plugin id. `enabled` is the plugin's switch, which the daemon reads; absent, the plugin's manifest decides. The plugin checks the other keys and says what they mean. The block of a plugin that is not loaded is not answered and not accepted; it stays in the file ([PLUGINS.md](PLUGINS.md), "The data rule"). |
| `motion` | Optional boolean. `false`: the machine marks of the UI stand still, as under the system's reduced motion. Absent or `true`: they move. |
| `layouts` | Optional. Up to 20 named dock layouts, `{ name, tree }`. `name` is at most 40 characters and unique case-insensitively. `tree` is the dock state (`version: 4`, the tree, `maximized`, `minimized`, `lastPlaces`; versions 2 and 3 also carry `sideHidden`, which is not read) or, from revision 1, a serialized tree `{ root }`. The daemon checks only that it is a JSON object of bounded depth and size. A malformed entry is dropped and the rest are kept. Absent is fine. The UI's `parseState` upgrades an old tree and is the real check when a layout is applied. |
| `skill_sources` | Optional. Up to 20 repository URLs that the Skills page browses. Absent: the two collections pi's documentation names. The Skills routes write it. |
| `agents.harness`, `operator`, `review` | Accepted and ignored: the terminal harness, the operator agent and the review swarm are gone, and an old file must load. A key this build does not know is left out of the answer, so an old file still loads, and a write carries it. `PUT` still refuses an unknown key. |

`GET /settings` answers `SettingsResponse { settings, path }`; without a file, `settings` is
`{ theme: "system" }`. `PUT /settings` takes the whole document as the body, validates it, and
writes the file. A problem is a 400 with the first reason. The reasons are an unknown key, a wrong
type, or a theme that is not built-in and not a valid user file. On success the daemon answers
`SettingsResponse` and publishes the bus event `settings { type, ts, session: null, settings }`.
A hand edit of the file shows on the next `GET`; the daemon does not watch it. A file that names
a key this build does not know still loads: the key is not answered, and a `PUT` writes it back
as the file held it.

`GET /integrations` answers `IntegrationsResponse { integrations }`. Each row is
`{ id, name, enabled, state, detail }`: one per plugin the daemon found, and none without a
plugin. `enabled` is the plugin's switch as the daemon read it. `state` is a short code of
the plugin's own and `detail` the line Settings shows. A plugin that is off has
`state: off` and an empty `detail`. A plugin that did not load has `state: failed` and the
reason. No hook of a plugin that is off is called: the poller skips it, it adds nothing to
a session's or a project's view, and its routes answer 409. Its data stays in the files.

## Skills

The Skills page (`#/skills`) reads and changes pi's own configuration: the config directory
(`PI_CODING_AGENT_DIR`, else `~/.pi/agent`) and `~/.agents/skills`. The types and every bound
are in `packages/protocol/src/skills.ts`. The reading of pi's rules is one module,
`packages/daemon/src/skills/pi-rules.ts`, which names the pi source file of each rule. A
refusal is a 4xx with one sentence. Project-scope skills (`.pi/skills` of a worktree) are not
read.

| Route | Body | Answer | What it does |
|---|---|---|---|
| `GET /skills` | none | `SkillsResponse` | Every skill pi finds for the operator, in pi's order: the entries of `settings.skills`, `<config>/skills`, `~/.agents/skills`, each package. Each has a state (`on`, `off`, `shadowed`, `not_loaded` with the reason), a `cost` with its parts, and `update` when its source has other files now. `cost_frame` is the text around the list. Each skill has `usage` (its uses in Spinner's sessions in 7, 30 and 90 days and in all, and the last one) and `added`; `usage.others` lists the used skills that are not installed now. At most 500 skills. |
| `GET /skills/usage?dir=` | none | `SkillUsageDetailResponse` | One skill's uses, by the directory the ledger recorded (an installed skill's `path`): the counts, the last 10 uses (`ts`, `session`, `title`, `where`: `live`, `archived` or `gone`, `agent`, `how`) and the 5 sessions with the most uses. |
| `GET /skills/installed/:id` | none | `SkillDetailResponse` | The skill, its `SKILL.md` body (256 KiB at most), license, files with sizes (400 files, 4 levels), and `origin_differs`. A link is listed and not followed. |
| `GET /skills/installed/:id/file?path=` | none | `SkillFileTextResponse` | One file of the skill as text, 256 KiB at most (`truncated` and a `note` when longer). `text` is null and `note` says the size and kind for a file that is not text. The path must be one of the skill's listed files: 404 otherwise, 400 for a link. |
| `POST /skills/installed/:id/switch` | `{on}` | `SkillsChangedResponse` | Writes pi's own rule: `-<path>` in `skills`, or the object form of the package's entry. On removes the rule, and adds `+<path>` only against a glob. 409 when `settings.json` does not parse or changed during the write. |
| `POST /skills/installed/:id/remove` | none | `SkillRemoveResponse` | A direct move, not a job: the directory goes to `<home>/removed-skills/<name>-<UTC stamp>`. A linked skill moves as a link. 409 for a skill of a package, of a listed directory or of `~/.agents/skills`. |
| `POST /skills/installed/:id/reveal` | none | `{ok}` | Shows the skill's file in the file manager. |
| `GET /skills/sources` | none | `SkillSourcesResponse` | The sources of `settings.yaml` `skill_sources`, each with its cache (`commit`, `fetched`, `skills`) or null. |
| `POST /skills/sources` | `{url}` | `SkillSourcesResponse` | Adds `owner/repo`, an `https`, `ssh` or `file` URL, or an absolute path. 400 for `http`, `git://`, a leading `-` or a transport helper. At most 20. |
| `DELETE /skills/sources/:id` | none | `SkillSourcesResponse` | Removes the source and its clone. |
| `POST /skills/sources/:id/refresh` | none | 202 `JobResponse` | A `skills` job: one shallow `git clone` into `<home>/skill-sources/<id>/`, at most 120 s and 200 MiB, without a token. A failed clone keeps the cache before it. |
| `GET /skills/sources/:id/skills` | none | `SourceSkillsResponse` | The clone's skills, each `new`, `installed` or `different` against the machine. 409 before the first refresh. |
| `GET /skills/sources/:id/review?path=` | none | `SkillReviewResponse` | What he reads before an add: the whole `SKILL.md`, every file with its size and kind (`script`, `link`, `link_outside`), the commit, the target, `blockers[]`, `conflicts[]` (each with `effect`, `replaceable` and the reason) and `copies[]` (the installed skills added from this one, each with a `diff` of files added, removed and changed). |
| `GET /skills/sources/:id/file?skill=&path=` | none | `SkillFileTextResponse` | One file of a source's skill as text, with the same rules as an installed skill's file. `skill` must be a path of the listing. |
| `POST /skills/sources/:id/add` | `{path, commit, read, replace?, name?}` | `SkillAddResponse` | Copies the one directory to `<config>/skills/<dir>` and writes `.spinner-origin.json` (`source`, `path`, `commit`, `added`, `name`, `tree`). Runs nothing. `replace` lists installed skills of `<config>/skills` that move to `removed-skills` first. `name` adds the copy as `<config>/skills/<name>` and sets `name` in its `SKILL.md`. 400 without `read: true` or for a name against the rules; 409 for a blocker, an open conflict, a taken name or a commit that is not the cache's. |
| `GET /skills/packages` | none | `PiPackagesResponse` | The entries of `settings.packages` with the skills, extensions, prompts and themes each carries, and the gallery's address. |
| `POST /skills/packages/install` | `{source, understood}` | 202 `JobResponse` | A `skills` job that runs `pi install <source>`, at most 10 minutes. 400 without `understood: true`. |
| `POST /skills/packages/remove` | `{source}` | 202 `JobResponse` | A `skills` job that runs `pi remove <source>`. 404 for a source that is not in pi's settings. |

**The settings write.** The daemon changes only the text of the key it sets, so every other
key of `settings.json` keeps its bytes and its place. It writes a temporary file and renames
it, holds pi's own lock (`settings.json.lock`), and keeps the file as it was before its
first write as `settings.json.spinner-backup`. A file that is a symlink keeps its link.

**The prompt cost.** `cost` is the number of characters pi adds to its system prompt for
one skill: five lines with the name, the description and the path of the skill's file
between their tags, as `formatSkillsForPrompt` of pi's `core/skills.js` writes them.
`cost_parts` has the four parts. `cost_frame` is the text around the list, which counts
once while one skill is in the prompt. A skill with `disable-model-invocation` costs 0. The
path is the one pi in a terminal writes. A Spinner agent reads its own copy of pi's config
directory, so `agent_config` says how much longer the path is there.

**An add that conflicts.** pi keeps the first skill of a name. A skill of `<config>/skills`
with the same name or the same directory has the effect `replace`. A skill that is on in a
listed directory has `shadowed`: pi reads it first and the added skill would not load. A
skill that is on in `~/.agents/skills` or in a package has `shadows`: the added skill would
load and that one would not. An add with an open conflict is refused. `replace` resolves
the first kind and moves nothing but skills of `<config>/skills`. A switch off resolves the
other two. `name` resolves each kind when the name is free. An update of an installed
skill is an add with `replace` set to that skill.

**Skill usage.** A use is the load of a skill in a Spinner session: one `read` of its
`SKILL.md` by an agent, or one `/skill:<name>` of the operator, which pi writes as a user
message that starts with a `skill` tag. A read of another file of the skill is not a use.
The ledger is `<home>/skill-usage.jsonl`, one JSON line per use: `ts`, `session`, `agent`,
`child` for a subagent, `call`, `how`, and the skill's `name`, `dir`, `place` and `source`
as they were then. It holds no prompt text and no file content, and nothing leaves the
machine. A use is written when pi's `tool_execution_start` passes. The daemon also reads
the pi transcripts of the live and the archived sessions: once after its start, then on
each `agent.settled` and each minute. The key of a use is session, agent, subagent and call
id, so both ways count it once. Past 50,000 lines the oldest half becomes one total per
skill and month. pi in a terminal is not counted. The session files of the subagents of
an archived session are not found, so their uses count only when they were read before.
`GET …/agents/:name/context` answers `skills_read`, the names of the skills that agent
used. The event `skill.used { session, agent, skill }` tells a page about a new use.

**When a change counts.** pi reads skills at its start and on `/reload`. A Spinner agent
gets a new copy of `settings.json` at each start (`pi_idle_overlay`), so a change reaches
the agents that start after it. A running agent keeps the skills it started with.

## Chat first: a session from a paste

Since s014 a session starts from one paste and one click. The compose box sends the paste to
`POST /sessions/extract { text, project? }`. The daemon finds every PR reference in the text.
The forms are a full GitHub PR URL in any form, `owner/repo#N`, `repo#N` and a bare `#N`.
In `repo#N`, `repo` is a project repo key or a GitHub repo name. A bare `#N` resolves
against the project's one repo. Each reference becomes
one `ExtractedPr`:

| Field | Meaning |
|---|---|
| `ref` | The reference as written. |
| `url`, `repo`, `number` | The canonical URL and the GitHub `owner/name`; null when the reference did not resolve. |
| `key` | The project's repo key, when the repo is one of the project's. |
| `title`, `branch`, `base` | From GitHub; null when the lookup failed. |
| `adoptable` | True when `POST /sessions` can make a worktree for it: the repo is in the project. |
| `reason` | Why it did not resolve, or is not adoptable: an ambiguous `#N`, a repo the project does not list, a failed lookup. |

Duplicates fold on `owner/name#number`. The lookups run in parallel under a 10 s bound; a
late one carries a reason. `rest` is the text with every reference removed. The project's
repo names and owners come from each clone's `origin`, else `pipeline.github.org`.

`POST /sessions { text, project?, adopt?: [url] }` creates the session at once, with a
provisional title (the first line of `rest`, else the first adopted PR's title). The job
`new` then attaches the project and adopts each `adopt` URL: a worktree on the PR's head
branch. It starts the agent `lead` in the lead role with the lead brief, in the one repo's
worktree when the project has one repo. It prompts the lead with the text, one `Adopted:`
line per worktree and one `Mentioned:` line per other reference. The lead owns the mission
from there: it sets the title, writes Goal, Done when and the Plan, ticks, logs, and
adds agents. It never posts to Slack, approves, lands or closes. The old body with
`title` alone still works for the CLI and the templates.

## The mission view

`GET /sessions/:dir/mission/view` answers `MissionViewResponse { view: MissionView }`, derived
from `MISSION.md` on every read; nothing is stored. The markdown file stays the source of
truth. `mission.changed` carries the same `view` after a tool write and after a hand edit.

| Field | Shape |
|---|---|
| `title` | From the `# id · title` line. |
| `goal` | The Goal body; the template's placeholder reads as empty. |
| `done_when[]` | `{ id, text, owner, state: open \| done, ticked_at }`; `id` is the position. |
| `plan[]` | `{ id, text, owner, entry, state: next \| doing \| done, ticked_at }`; `id` is the number in the file; `entry` is the doc entry of the `[1.5]` token (or the older `plan 1.5:` prefix) at the start of the line, null for a free item; `text` is the text without the token. |
| `roster[]` | `{ agent, owns, doing, blocked, updated }`, the cells as written. |
| `contracts[]` | `{ id, ts, author, text }`; nested lines join the text. |
| `log[]` | `{ ts, author, text }`, file order, oldest first. |

A Plan item is `doing` when it is unticked and its owner's Roster `Doing` names `#id` or
`item id`. An owner whose `Doing` is active (not `—`, empty or `done`) and names no item is
`doing` on its lowest unticked item.

The `item` mode of `PUT /sessions/:dir/mission/section` edits one item of `plan` or
`done_when`: `item: { command, id?, text?, owner?, entry?, order? }`. `add` appends `- [ ] N.
text (owner)` to the Plan (N is `max + 1`; the owner defaults to the author) or `- [ ] text`
to Done when; with `entry` (`add` only; an entry id such as `2.3`) the Plan line starts its
text with the `[2.3]` token. `tick` writes `[x]` and `(owner, HH:MM)` with the daemon's
clock. `untick` drops the time. `edit` replaces the text and keeps the token, unless the new
text starts with a token, which then replaces the entry. `assign` sets the owner. `reorder`
takes the ids in their new order; unlisted items follow in their old order. Ids never
change. A Plan line written before s014 without a number gets one on the first write to the
section. A 400 names the first problem. An unknown id is one.

A file from before 2026-11-30 may still have an `## Open questions` section. The view
does not parse it. `PUT /sessions/:dir/mission/section` does not take `open_questions`.
A write to another section leaves that text byte for byte. A new session has no such
heading.

## Themes

A theme is one `ThemePalette`. The UI colours are `bg`, `surface`, `border`, `text`, `muted`,
`accent`, `ok`, `warn`, `fail` and `link`. The `terminal` block has `foreground`,
`background`, `cursor` and the 16 ANSI colours (`black` … `white`, `bright_black` …
`bright_white`). Every value is a CSS colour string. The built-ins `light`, `dark` and `rainbow`
are the JSON files under `packages/protocol/src/themes/`, exported as `BUILTIN_THEMES`. The web UI
and the desktop app share that one definition. The operator adds `~/.spinner/themes/<name>.json`;
the name must match `[a-z0-9][a-z0-9_-]{0,63}`. A file may also set a design-language layer
itself (`bg_chrome`, `bg_pane`, `bg_group`, `bg_raised`, `bg_hover`, `bg_well`, `line`,
`line_soft`, `text_strong`, `text_2`, `text_3`, `accent_fill`, `on_accent`, `accent_select`,
`focus`, `info`, `merged`); `derive_layers` fills each one it leaves out
([DESIGN.md](DESIGN.md#the-ladder-of-surfaces)).

`GET /themes` answers `ThemesResponse { themes, invalid }`. `themes` lists the built-ins first,
then every valid user file by name, each as `{ name, source: "builtin" | "user", palette }`.
`invalid` names each user file that did not validate: `{ name, path, missing, reason }`, where
`missing` lists the absent keys (as `terminal.red` for the terminal block). A file that shadows
a built-in name, does not parse, or has a bad name is `invalid` too, with `missing` empty. An
invalid theme is not under `themes` and `PUT /settings` refuses it. `validate_palette` in the
protocol package is the same check, for a UI preview.

## Preview comments

In the desktop app, the operator freezes a preview, marks an element, an area or the whole
page, writes a comment and sends it to an agent (s054). Each comment is a thread under the
session: `artifacts/comments/<id>.json`, with its screenshot beside it as
`shot-<date>-<time>-<hex>.png`. Nothing goes into a repo worktree. The types are in
`packages/protocol/src/comments.ts`.

The UI sends a comment in two calls:

1. `POST /sessions/:dir/attachments` with `{ "mime": "image/png", "data": <base64> }`. The
   answer is `{ name, path }`; `path` is relative to the session directory.
2. `POST /sessions/:dir/comments` with `{ agent, text, anchor }`. The `preview` anchor holds
   `service`, `url`, `selector`, `text`, `component`, `source`, `rect`, `screenshot` (the
   `path` of step 1, or null) and `console_errors`. A `doc` anchor is reserved for the docs
   tab; the daemon refuses it with 400 for now.

The daemon numbers the comment `c<n>` per session. Before it writes the record, it redacts
secrets: the values of secret-looking query parameters in `url` (`redact_url`), and every
secret value of its environment in the text, the URL, the element text, the selector and
the console errors (`redact`, the job-log redaction). Then it delivers the comment to the
agent through `deliver_message`:

- The text is `comment_prompt_text`: the operator's sentence, a `Where:` list (service,
  URL, selector, element text, component, source, area, the screenshot's absolute path,
  the console errors), and the instruction to answer with `comment_reply` and
  `comment_suggest_resolve`.
- The screenshot goes with the text as an image ("Extension routes" above, or the rpc
  `images` field).
- An idle agent gets a prompt, a busy one a steer. A stopped agent gets the text with its
  next prompt, without the image; `delivered` is then `stopped`.

`CommentResponse.delivered` is pi's disposition (`started`, `queued`) or `stopped`. It is
absent when nothing went to the agent: an agent's own reply, a suggestion, a resolve.

The states of a comment:

| Call | Author | `state` | `waiting_on` | Goes to the agent |
|---|---|---|---|---|
| create (`draft: true`) | operator | `draft` | `none` | nothing |
| create | operator | `open` | `agent` | the comment and the image |
| edit draft (`PUT`) | operator | `draft` | `none` | nothing |
| discard draft (`DELETE`) | operator | removed | — | nothing |
| send drafts (`POST .../send`) | operator | `open` | `agent` | one compact review message per agent (chunked at 30) |
| reply | operator | `open` | `agent` | `comment_reply_text` |
| reply | the agent | unchanged | `operator` | nothing |
| suggest-resolve | the agent | `suggested` | `operator` | nothing |
| resolve | operator | `resolved` | unchanged | nothing |

**Draft comments and review send.** Passing `draft: true` to `POST /sessions/:dir/comments`
on a `doc`, `library` or `code` anchor writes the record with `state: "draft"` and
`waiting_on: "none"` (old comment files without `draft` load as sent comments). Preview
anchors refuse `draft: true` with 400 so screenshots are never held detached from a message.
A draft delivers nothing, queues nothing, never appears in `comments.waiting` or
`needs_human`, and is omitted by the agent's `comments_list` tool even with `all: yes`.
`PUT /sessions/:dir/comments/:id` updates a draft's text (redacting secrets), and
`DELETE /sessions/:dir/comments/:id` removes the file from disk — the one comment record
that may be deleted, because nothing has ever read it. Both return 409 on any sent comment,
and `reply`, `suggest-resolve` and `resolve` return 409 on a draft. Drafts count toward
`COMMENTS_MAX`.

`POST /sessions/:dir/comments/send` takes optional `ids` (for example one file's drafts;
absent sends every draft of the session) and an optional `note` of at most
`COMMENT_SEND_NOTE_MAX` (500) characters. With no matching draft it answers 409. Matching
drafts are sorted in document order (`sort_draft_comments`: by file, then by line or
heading), grouped by agent, and chunked at `COMMENT_SEND_BATCH_MAX` (30). Each batch is
written as `state: "open"`, `waiting_on: "agent"` with its original ids before
`deliver_message` sends `comments_review_prompt_text`, so a stopped agent or failed delivery
follows the single-comment rule (queued for the next prompt, returning `stopped` or
`queued`), no draft is lost, and a second send delivers nothing twice.

`author` in `CommentReplyRequest` is `operator` by default. Any other author must be an
agent the session lists, else 400. The extension's tools send the agent's name.

After each change, the daemon mirrors the comments that wait on the operator (state not
`resolved`, `waiting_on: operator`) into `session.yaml` as `comments.waiting`, oldest
first. The stage derivation reads it: while nothing in the pipeline needs the operator, the
oldest one becomes `needs_human`, `answer preview comment c1 on web /refunds · RefundRow`,
with `and N more` for the rest. The daemon then publishes the session view and one
`comment.updated` event: `{ id, state, waiting_on, author }`. The UI reloads
`GET /sessions/:dir/comments` on that event.

The agent tools ("What the pi extension provides" in SESSION_PROTOCOL.md) call these
routes. `comments_list` prints the open comments, or every comment with `all: yes`, with
the screenshot's absolute path for the `read` tool. `comment_reply` and
`comment_suggest_resolve` post with the agent's name as `author`.

## Session files

The Files view of a session shows its directory as a tree, the way mdview shows a folder
(`packages/protocol/src/files.ts`). The operator reads a file, comments on a passage for an
agent, edits it, shows it in the file manager and copies it to his Downloads folder.

`GET /sessions/:dir/files` answers `SessionFilesResponse { root, entries, truncated }`. Each
entry is `{ path, kind: file | dir, bytes, mtime }`, sorted by `path`, with `/` between the
parts and relative to the session directory. The walk lists at most 3,000 entries, 8 levels
deep, and does not follow a symbolic link. Never listed and never served: `worktrees/`,
`egm-runs/`, `log/`, `diff/`, an agent's `agents/<name>/pi/`, a name that starts with a dot,
`node_modules` and `__pycache__`.

Every route takes a path the tree lists. A path that is absolute, climbs with `..`, is not
listed, or leaves the session directory through a link is a 400; a path with nothing there
is a 404. A move, a rename, a trash and a put check every path first and then act, so a
refused request changes nothing. A destination that already exists is a 409 and is never
overwritten. A folder cannot be moved into itself or into its own child. A name with `/`,
`\` or NUL, a leading dot, or more than 255 bytes is a 400. One request moves at most 200
paths. Spinner's own files cannot be moved, renamed or trashed, and nothing can be moved
or put into the directories it owns: `MISSION.md`, `AGENTS.md`, `session.yaml`, and
everything at or under `agents`, `inbox`, `threads`, `skills`, `stack`,
`artifacts/comments` and `artifacts/uploads`, plus the machine directories `worktrees`,
`egm-runs`, `log` and `diff`. The folders `artifacts` and `design` themselves are kept;
their contents can be filed. A doc comment's path is rewritten in the same request. An
agent is not told.

| Route | Answer |
|---|---|
| `GET …/files/text?path=` | `SessionFileResponse { path, absolute, text, bytes, mtime, editable }`. 413 past 2 MiB, 415 for a file with a NUL byte in its first 8 KiB. |
| `PUT …/files/text` | Body `{ path, text, mtime }`; `mtime` is the one the read gave. 409 and nothing written when the file changed since, so an agent's edit is not lost. 409 for `session.yaml` and `MISSION.md`, which Spinner writes. The write is a temporary file and a rename. |
| `GET …/files/raw?path=` | The bytes. `png`, `jpg`, `gif` and `webp` answer inline; any other file is `application/octet-stream` with `content-disposition: attachment`, so a file an agent wrote never runs as a page of the daemon's origin. HTML does not run here. |
| `GET …/files/site/<token>/<path>` | The bytes of a listed file. `<token>` is 32 hex characters. A relative link in an HTML page resolves to a sibling under the same token. |
| `POST …/files/reveal` | Body `{ path }`; `""` is the session directory. `open -R` on macOS; elsewhere the file's directory opens. |
| `POST …/files/download` | Body `{ path }`. 201 with `{ saved }`, the copy's path in `~/Downloads`. A taken name gets ` (1)`, ` (2)`, …; nothing is overwritten. |
| `POST …/files/move` | Body `{ from: string[], to: string }`. Moves each listed file or folder into `to` (`""` is the session root). 200 `{ ok: true, moved: [{ from, to }] }`. |
| `POST …/files/rename` | Body `{ path, name }`. The same folder, a new name. 200 `{ ok: true, path }`. |
| `POST …/files/folder` | Body `{ path }`. 201 `{ ok: true, path }`. The parent must exist and be listed. |
| `POST …/files/trash` | Body `{ paths: string[] }`. 200 `{ ok: true, trashed: [{ from, to }] }`. Each path moves to `.trash/<UTC stamp>/<path>`. Nothing is deleted. |
| `POST …/files/untrash` | Body `{ items: [{ from, to }] }`. `from` is `.trash/<stamp>/<path>` and `to` is `<path>`, the pair a trash returned, reversed. 200 `{ ok: true, restored: [{ from, to }] }`. Every check runs before the first rename. A `to` that is not the path `from` encodes, a `from` outside this session's `.trash`, a symlink, or a `..` is refused. A missing parent is refused (the trash moved the item only, so a missing parent was removed since). A name that exists is 409 and nothing is overwritten. An empty stamp folder is removed with `rmdir`; a folder that still holds a file stays. A doc comment follows the file back. Nothing is deleted. |
| `POST …/files/put` | Body `{ folder, name, data }` with `data` base64. 201 `{ ok: true, path }`. A new file, bounded like an upload (10 MB). |

The site route answers a type from one table. HTML, JS, CSS, JSON, SVG and the image types, including AVIF, are in it. Audio, video, PDF, wasm, woff2 and plain text for txt and md are in it. The model types are glb, gltf, obj and fbx. Any other extension is `application/octet-stream`. Each response sets `nosniff` and `cache-control: no-store`.

A non-range read past 64 MB is 413 and reads nothing. A `Range` request answers 206 and streams only that slice. Audio and video need the 206: WebKit will not play media without it.

Every site response except a PDF sets `Content-Security-Policy` to `sandbox allow-scripts allow-pointer-lock allow-downloads` plus a source list. There is no `allow-same-origin` and no `allow-top-navigation`. The document has an opaque origin, also when the URL is opened in a tab. `'self'` does not match that origin, so scripts, styles, images, media, fonts and fetch name the request origin and this session's `/files/site/` prefix. Inline script and style are allowed. `form-action` is `'none'`. `base-uri` is `'none'`. `frame-ancestors` is `'self'`.

A PDF omits `sandbox`. Chrome's viewer is blank under it. The type is `application/pdf`, with `nosniff` and `script-src 'none'`, so the bytes do not run as HTML of the daemon's origin.

The daemon refuses an API request whose `Origin` is `null`, and a WebSocket upgrade with that origin. A GET or HEAD of the site route with the session's token is the exception, including when the browser marks that read `cross-site`. A wrong token, a missing token and the old URL without a token are 404, the same answer as an unknown file, and the token is not logged. `POST`, `PUT` and `DELETE` on the site path are refused. The desktop app and the CLI send no `Origin`. The Vite proxy rewrites the dev page's `Origin` to the daemon's page before the daemon sees it.

The token is `HMAC-SHA256` of the session directory under a 32-byte key, cut to 128 bits and written as hex. The daemon makes the key once, at start, in `<home>/run/site-key` (the directory is mode 0700, the file is mode 0600). A missing or short file is replaced. The next start of the same home reuses the key, so the token does not change. `GET /sessions/:dir` carries it as `files_site_token`. The UI is the only caller that needs it. An artifact's own script can read `location.href` and therefore knows its session's token. That gives it nothing new: an artifact can already read its own session's listed files. The token stops a page that is not Spinner's from loading those files by URL. It is not a wall around a page's own data. The site route serves a live session. An archived session is not on this route.

What the rule does not stop: a page can read the listed files of its own session, and it can navigate its own frame to another address (a sandbox has no flag for that), so it could carry what it read out in a URL. The rule protects the daemon's API from a page; it is not a wall around a page's data. The agent that wrote the page has a shell and the network already.

A comment on a file is a comment thread as a preview's (`POST /sessions/:dir/comments`), with
the anchor `{ kind: "doc", path, quote, heading }`: the text the operator selected (`""` for
the whole file) and the nearest heading above it. The daemon checks `path` as above and
fills `line`, the 1-based line of the file where the quote starts, when it finds the quote's
first words in the source. The agent gets `Doc comment c<n> from operator on <path> ·
<heading>:` with the file's absolute path, the line, the heading and the selected text, and
answers with `comment_reply` and `comment_suggest_resolve`. A doc comment that waits on the
operator reads `answer doc comment c<n> on <path> · <heading>` in `needs_human`.

The UI reads the tree again every 3 s while the Files view shows. An open file follows its
file, except while the operator edits it, writes a comment or holds a selection, and for a
file over 200 KB; a chip then offers the reload.

## Session code

A trial, since 2026-12-07. The Library has a second root, `Code`: one entry for each repo
of the session that has a worktree. It shows the worktree as it is on disk now, with the
agents' uncommitted work. It is read-only. Spinner shows the code and takes comments on
its lines; an editor edits. No route here writes into a worktree, and no file is served
as a page. The types and the bounds are in `packages/protocol/src/code.ts`. The project's
page reads the main checkout of a repo through the same functions
([Project code](#project-code)).

| Route | Body | Answer | Notes |
|---|---|---|---|
| `GET /sessions/:dir/code` | | `CodeReposResponse` | The repos that have a worktree, and `vscode`: true when `POST …/code/open` can work. |
| `GET /sessions/:dir/code/:repo/tree?path=` | | `CodeTreeResponse` | One directory: directories first, then by name. `""` is the root. 404 for a directory in which git lists no file. |
| `GET /sessions/:dir/code/:repo/file?path=` | | `CodeFileResponse` | A file as its source, with the commit of HEAD and `dirty`. `kind` is `text`, `binary` or `image`; only `text` has text. |
| `GET /sessions/:dir/code/:repo/image?path=` | | bytes | A PNG, JPEG, GIF or WebP, inline, with `nosniff`. 415 for any other name, 413 past 8 MiB. |
| `GET /sessions/:dir/code/:repo/changed` | | `CodeChangedResponse` | What the session changed against its base. |
| `GET /sessions/:dir/code/:repo/diff?path=` | | `CodeDiffResponse` | The diff of one file against that base: `lines`, `binary`, `truncated`. A file that does not differ has no lines. |
| `POST /sessions/:dir/code/resolve` | `CodeResolveRequest` | `CodeResolveResponse` | Which strings name a file or a directory of a repo. 400 past 200 candidates. |
| `POST /sessions/:dir/code/open` | `CodeOpenRequest` | `OkResponse` | Opens the file at `line`, or the repo's root for `""`, in VS Code. 409 when the machine has no VS Code. |

**What is listed.** Git decides: the files it tracks and the untracked files it does not
ignore (`git ls-files --cached --others --exclude-standard`, run in the worktree). So a
file an agent just made shows, and `node_modules`, build output and ignored files do not.
A tracked file that was deleted is not listed. A symbolic link is not listed.

**What is never listed and never served**, tracked or not (`code_path_hidden`):

- A name that can hold a secret: `.env` and `.env.*` except `.env.example` and
  `.env.sample`, `.npmrc`, `.netrc`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `id_ed25519*`
  and `credentials*.json`. The rule holds for every part of a path.
- The files the project's spec copies in as `seed_files`, and what is under them.
- Anything under `.git`.

**The refusals.** Each answers `{ error }` with one sentence and no content.

| The path | Status |
|---|---|
| has `..`, or is absolute | 400 |
| is a link whose real path is outside the worktree | 400 |
| is never shown (the list above), or is a link to such a file | 403 |
| is ignored by git, or is not there | 404 |
| names a repo with no worktree | 404 |

**The bounds.**

| What | Bound |
|---|---|
| Entries of one directory | 2 000; `more` counts the rest |
| A file's shown text | 512 KiB and 20 000 lines; `cut` is true past either |
| One git command | 5 s; the route answers 504 past it |
| Candidates of one resolve request | 200 |
| Files of the changed list | 5 000; `truncated` is true past it |
| Lines of the diff of one file | 5 000; `truncated` is true past it |

A file with a NUL byte in its first 8 KiB is `binary`. HTML and SVG are text, shown as
their source.

**The changed list.** The daemon compares the worktree with the commit where its branch
left the base (`git merge-base HEAD origin/<base>`, else the local base). Uncommitted work
counts, and so does an untracked file that git does not ignore. A rename is its old path
`deleted` and its new path `added`. When the base is not known in the repository, `base`
is null and the comparison is with HEAD.

**The diff of a file.** The base is the changed list's. The daemon runs `git diff
--unified=3 <base> -- <path>` in the worktree, so uncommitted work counts. A file that git
does not track yet is compared with nothing: every line of it is added. `parse_code_diff`
reads git's output. Each line has a `kind` (`hunk`, `context`, `added`, `removed`, `note`),
its `text` without the sign, and `line`, its number in the file as it is now. A removed
line, a hunk header and the note `No newline at end of file` have no number. A binary file
answers `binary: true` and no lines. The path goes through the same check as a read. A
deleted file is not in the tree, so it has no diff here.

**The resolve request.** `repo:path` and `worktrees/<repo>/path` name the repo. So does an
absolute path under the session directory. A bare path is the first repo that has it.
`path:12`, `path:12-20`, `path#L12` and `path#L12-L20` name lines. A name that is never
shown answers as a path that is not there. One git command for each repo answers for all
the candidates. The UI sends one request for a rendered document or message, and keeps the
answers for a session until its worktrees change.

**When the UI reads again.** The tree and the changed list are read when the root opens,
on `Refresh`, and when `session.updated` carries another branch, change, or count of
uncommitted files or commits of a repo (`worktreeState` in `packages/ui/src/code-view.ts`).
There is no timer. An open file is not read again while lines are selected or a comment is
written.

**Open in VS Code.** The daemon starts `code --goto <file>:<line>` when `code` is on its
PATH. Else, on macOS, it runs `open -a "Visual Studio Code" <file>`, which loses the line.
The path goes through the same check as a read, so the editor is never started on a file
the reader refuses. `resolve` and `open` are quiet writes in the UI (`QUIET_WRITES`): a
look is not a change to the session.

**A comment on lines.** `POST /sessions/:dir/comments` takes a `code` anchor:
`{ kind: "code", repo, path, first, last }`, with 1-based lines. The daemon checks the
file as a read does and refuses lines past its end with a 400. It fills the rest itself:
`quote` (the lines, cut at 600 characters), `commit` (HEAD of the worktree) and `dirty`
(the file had uncommitted changes). A line number is only true for a version, so the
anchor names that version. The record, the states, the routes and the agent tools are
those of every comment ("Preview comments", above). The agent gets `Code comment c<n> from
operator on <repo> <path>:<first>-<last>:` with the repo, the file's absolute path, the
lines with their version, and the quoted lines. `needs_human` reads `answer code comment
c<n> on <repo> <path>:<lines>`, and `comments.waiting` holds it with `kind: code`.

**A thread after the file changed** (`code_anchor_place`). The first line of the quote that
is not blank is looked for without its indentation, at most 40 lines above or below where
it was. The nearest match wins, and the thread keeps its number of lines. When no line
matches, the UI shows the thread at the top of the file as `the code has changed since`,
with its quote. The stored anchor is not rewritten.

**Where the UI shows a thread.** A thread stands in the code, under the last line of its
range, and scrolls with it. There is no rail beside a code file. A resolved thread is one
line where it stood, and a click opens it. No route changed for this.

**Not in this step:** search in file contents, blame and history, and editing.

## Project code

Since 2026-12-07. The project's page has a `Code` section: one row for each repo of the
spec, with the path of its primary checkout and the branch and commit that are checked out
there. A row opens that checkout in the tree and the reader of the Library's `Code` root.
It is the checkout as it is on disk on this machine, with its uncommitted work. It is not
a session's work: there is no comment, no changed list and no diff.

| Route | Body | Answer | Notes |
|---|---|---|---|
| `GET /projects/:name/code` | | `ProjectCodeResponse` | `repos[]`: `key`, `path`, `cloned`, `branch`, `commit`; and `vscode`. At most 100 repos. 404 for an unknown project. |
| `GET /projects/:name/code/:repo/tree?path=` | | `CodeTreeResponse` | As the session's route. |
| `GET /projects/:name/code/:repo/file?path=` | | `CodeFileResponse` | As the session's route. |
| `GET /projects/:name/code/:repo/image?path=` | | bytes | As the session's route. |
| `POST /projects/:name/code/open` | `CodeOpenRequest` | `OkResponse` | As the session's route. |

`branch` is null for a detached HEAD. `commit` is null in a repository with no commit. A
repo with no git checkout at its path has `cloned: false`, and both are null.

The four routes of a repo run the functions of the session's routes on another root
(`mount_checkout_routes` in `packages/daemon/src/code/routes.ts`). So everything in
[Session code](#session-code) holds: what is listed, what is never listed and never
served, the refusals and the bounds. The `seed_files` of the spec matter more here. In a
session's worktree they are copies. In the primary checkout they are the operator's real
files, and they are never listed and never served.

| The request names | Status |
|---|---|
| an unknown project | 404 |
| a repo the spec does not have | 404 |
| a repo that is not cloned on this machine | 404 |

The UI reads the repos, the tree and an open file when the page opens and on `Refresh`.
The address of a place is `#/projects/<name>/code/<repo>/<path>[:<first>[-<last>]]`.

## Project library

Since 2026-12-08. A project with `library: { repo, path }` or `library: private` in its
stack spec exposes its library folder read-only for each session and for the project's
page. A project without the key has no `library` field on `SessionView` or
`ProjectSummary`, and its library routes answer 404.

| Route | Body | Answer | Notes |
|---|---|---|---|
| `GET /sessions/:dir/library` | | `LibraryResponse` | Flat sorted list of files and parent folders relative to the library root, plus `site_token`. At most `LIBRARY_ENTRIES_MAX` (2000). Empty list when the folder does not exist yet. |
| `GET /sessions/:dir/library/text?path=` | | `SessionFileResponse` | Text file, `editable: false`. 413 past `SESSION_FILE_TEXT_BYTES_MAX`, 415 for binary. |
| `GET /sessions/:dir/library/raw?path=` | | bytes | Raster image inline; any other type as an attachment download. |
| `GET`, `HEAD /sessions/:dir/library/site/:token/*` | | bytes | Sandboxed viewer route for HTML, SVG, PDF and media, with the same CSP and opaque origin as session files and a domain-separated capability token. |
| `POST /sessions/:dir/library/reveal` | `{ path }` | `OkResponse` | Reveals the file (or folder root for `""`) in the file manager. |
| `POST /sessions/:dir/library/download` | `{ path }` | `SessionFileDownloadResponse` | Copies the file to Downloads without overwriting. |
| `GET /projects/:name/library` | | `LibraryResponse` | Main checkout (repo library) or `<home>/library/<name>/` (private library), plus `site_token`. |
| `GET /projects/:name/library/text?path=` | | `SessionFileResponse` | As the session route. |
| `GET /projects/:name/library/raw?path=` | | bytes | As the session route. |
| `GET`, `HEAD /projects/:name/library/site/:token/*` | | bytes | As the session route, with a project-scoped capability token. |
| `POST /projects/:name/library/reveal` | `{ path }` | `OkResponse` | As the session route. |
| `POST /projects/:name/library/download` | `{ path }` | `SessionFileDownloadResponse` | As the session route. |
| `POST /projects/:name/library/publish/preview` | `LibraryPublishRequest` | `LibraryPublishPreviewResponse` | Fetches `origin/<base>` and diffs `<home>/library/<name>/` against `<path>/` on `origin/<base>` without a worktree. Reports `add`, `update`, `remove` (capped at 200 with exact `*_count`), `skipped_hidden`, advisory `spinner_mentions`, `blockers`, and `unchanged`. |
| `POST /projects/:name/library/publish` | `LibraryPublishRequest` | `LibraryPublishResponse` | One-way publish via a temporary worktree on a fresh `docs/library-…` branch: commits with a tool-neutral message, pushes and opens one pull request through `github_write`, and always cleans up the temporary worktree and local branch. Returns `{ unchanged: true, … }` with no branch or PR when up to date. |

**Publishing guards.** Both publish routes require `library: private` and at least one repo in the project's spec (409 otherwise), a valid repo key and non-hidden relative folder path (400 otherwise), and a local clone on disk (409 otherwise). Dotfiles (such as `.gitkeep`) under `<path>/` on `origin/<base>` are never removed, and hidden, secret, or symlink entries in the private library are skipped. Publishing is blocked (409) when any agent of a live session of the project is mid turn, when the repo's `origin` is not in `pipeline.github.write_repos`, or while another publish for the same project is in flight.

**View facts.** `SessionView.library` (`SessionLibrary`) holds `repo` (`string | null`),
`path` (`""` for private), `source` (`"worktree" | "main" | "private"`), and `agent_path`
(`worktrees/<repo>/<path>` in a worktree, `<home>/library/<project>` when private, or null
for `main`). `ProjectSummary.library` (`LibraryPlace`) holds `repo` and `path`.

**Guards.** Every read uses the `Code` root's rules (`code_path_hidden`, `seed_files`,
`.git`, gitignored files, and dotfiles in a private library) and refuses `..`, absolute
paths, and symbolic links that leave the library folder.

**Comments.** `POST /sessions/:dir/comments` accepts a `library` anchor
(`{ kind: "library", repo, path, quote, heading, line }`) on a worktree or private
library document. The daemon fills `line` from the file and sends the repo, path, file
path and quote to the agent. Comments on a `main` checkout fallback are refused with 400.

## Agent records in `session.yaml`

`agents.<name>` holds `harness`, `model` and `process`, and `thinking` once pi reported a
thinking level or `POST .../thinking` set one. `harness` is `rpc`; the daemon rewrites a
record that names `tty` or `pi`. While the process runs the record also holds `pid`,
`started` (the start time as `ps -o lstart=` prints it) and `repo`. `skills` lists the
directories pi loads with `--skill` beyond the session's `skills/` (a reviewer's skill). On
daemon start the manager uses `pid` and `started` to stop a pi the previous daemon left, then
resumes each agent on its transcript.

## Configuration

`settings.default_model` wins over `config.yaml` `default_model`; the manager reads the
settings file on every `add`. For an agent other than the lead, `settings.subagent_model` and
`subagent_thinking` come before `default_model` and `default_thinking`. `agents.harness` in either file is accepted and ignored.

## The UI snapshot

At start the daemon copies `packages/ui/dist` (or `SPINNER_UI_DIR`) to `<home>/ui/<commit>/`
when that snapshot is absent, removes the snapshots of other commits, and serves `GET /` from
the copy. `<commit>` is the checkout's short commit, or `unversioned` outside git. A rebuild
of `dist` does not change a running daemon's UI; a restart takes the new build. `GET /health`
names the snapshot in `ui_commit`, null when no UI is served.

## Worktree sync

Every 15 seconds (`sync_seconds`; 0 is off, and off when `poll_seconds` is 0 unless `SPINNER_TEST_BASE_FETCH_MS` is set) the daemon reads each session worktree and writes `repos.<key>.sync` into `session.yaml`. `dirty` is the count of changed tracked files. `ahead` and `behind` compare the worktree with `origin/<its branch>`, the remote branch of the same name, not with the branch's configured upstream. `upstream` is true once that remote branch exists. `pushed` is the time of the daemon's last push. `error` is the first line of a refused push, else null. When `upstream` is true and `ahead` is above 0, the daemon runs `git push origin HEAD`, never a force. A refused push fetches the branch so `behind` is current. A worktree with a pull request whose remote branch is not fetched yet fetches it first. The card and the context bar show `push failed`, `↑n unpushed` or `n uncommitted` from these facts. With `agents.github: guarded` the agents never push themselves, and the daemon keeps the remote branch current; with `full` a lead may push too.

**Base fetch and behind facts.** At most once every 5 minutes (`BASE_FETCH_MINUTES`) per repo clone that a live session has a worktree of, bounded at 50 clones per round, the syncer runs `git fetch --quiet origin <base>` in the shared primary clone (60 s time limit). One fetch updates `refs/remotes/origin/<base>` for every worktree of that repo and touches no working tree and no local branch. A failed fetch (offline or no remote) writes one log line per repo until it succeeds again and never sets `error`. Once the base has been fetched at least once, each 15-second round writes optional fields on `RepoSync`: `base` (the repo's base branch name), `base_behind` (commits on `origin/<base>` that HEAD lacks), `library_behind` (files under the project library's folder that changed on `origin/<base>` since the merge base, 0 when the project has no library in that repo), and `base_fetched` (ISO 8601 time of the last successful base fetch). Old `session.yaml` files without these fields load unchanged. `SPINNER_TEST_BASE_FETCH_MS` shortens the base-fetch interval in proofs; it is a process variable and not a setting.

**Updating a worktree (`POST /sessions/:dir/repos/:repo/update`).** Refuses with 409 and one plain sentence when an agent of the session is mid turn (working or compacting, using the same wording as project rename), a job runs for the session, tracked files have uncommitted changes, HEAD is detached, or a merge or rebase is already in progress. Fetches `origin/<base>`, then runs `git merge --no-edit origin/<base>` for a branch that exists on `origin` or `git rebase origin/<base>` for a branch that was never pushed (git's own merge message, never a force push, `reset --hard`, `clean` or `stash`; every git command has a 60 s time limit). On a conflict it reads the unmerged paths, runs `merge --abort` or `rebase --abort`, checks that HEAD and `git status --porcelain=v2` match their pre-update snapshot, and answers 409 (`RepoUpdateConflict`) naming up to 10 conflicting files plus `conflicts_total`. On a clean update it refreshes `RepoSync` to 0 behind and queues one `Spinner:` line (at most 120 characters) for the lead's next prompt without starting a turn; the syncer pushes as always. Concurrency guarantee: the pre-check and per-session hold run before the first `await`, blocking any second update, any new daemon job (exclusive or not), any operator prompt or steer, any daemon wake or autopilot turn, and the syncer on that session until `update` returns. Processes outside the daemon (a terminal shell, an external editor, or a crash mid-git) are not serialized by this hold.

## The fast path and the autopilot

The design is `docs/designs/talk-change-ship.md`, step 1. A new session is on the `direct` track. Its lead builds the change, verifies it, opens the pull request and keeps it ready. No gate asks the operator for a plan.

The lead's tools for it:

- `stack` `up` runs the `up` job and waits up to 2 minutes. A longer start keeps running; `stack` `show` reads it.
- `stack` `define` (the lead) writes the session's own stack spec with `PUT /sessions/:dir/stack-spec`; a refusal is the daemon's sentence. `stack` `help` explains the subset in a few lines and names the reference. In a session with no project, `stack` `show` also prints the session's own stack spec.
- `pr` `open` runs the `pr` job: a push, one pull request per changed repo, with `body` as the description. It needs `agents.github: full`.
- `thread_list`, `thread_reply`, `thread_resolve` and `thread_flag` are the lead's. `thread_reply` and `thread_resolve` need `agents.github: full`.

The autopilot runs inside the GitHub poll, for each session with an open pull request, when `agents.github` is `full`. It sends one message to the session's lead per poll, with what is new:

- The checks are red at a head the lead was not told about. The message names the pull request, the head and the failing checks.
- Open review threads the lead was not told about, from bots and from people. Flagged threads are left out.

A stopped lead is resumed for the message. A lead that cannot be reached is told at the next poll. The daemon keeps what it told in `session.yaml` under `pipeline.autopilot`: `red` (per repo key, the head and the count of red heads in a row) and `threads` (the thread ids, at most 500). The `pr` job starts a pull request with an empty state. A pull request that the poller sees with no state gets the baseline: what stands is recorded as told and no message is sent, so an adopted pull request does not flood its lead with history. After 5 red heads in a row on one pull request the autopilot stops telling the lead about its checks and notifies the operator; a green head resets the count. `reset` clears the state with the rest of `pipeline`.

## Changes

The design is `docs/designs/talk-change-ship.md`, step 2. A change is one branch and its pull request in each repo it touches. A session holds any number of them.

The shape in `session.yaml`:

- The top-level `branch`, `repos.<key>.changed`, `repos.<key>.pr`, `pipeline`, `stage` and `needs_human` describe the current change. That is the change checked out in the worktrees.
- `change` names the current change: `id`, `title`, `started`, and `on` when it was started on another change. A file without it reads as change `c1` with the session's title.
- `changes` holds every other change, open or finished, at most 200. A record carries `id`, `title`, `branch`, `repos`, `pipeline`, `stage`, `needs_human`, `started`, and `ended` once every pull request is merged or closed.

A file written before step 2 is valid as it is. Nothing migrates.

`POST /sessions/:dir/changes` starts a change. The body is `{ title, on? }`. The job does these steps:

1. It refuses when a worktree has uncommitted or untracked files, and names the paths.
2. It pushes the current branch when its remote branch exists and lacks commits.
3. It makes the branch `feat/<slug of the title>` in every worktree. The branch starts at fresh `origin/<base>`, or at the branch of the change `on` names.
4. It puts the current change into `changes` and makes the new one the top level. A current change with no commit and no pull request is not kept.
5. It appends a Log line.

`POST /sessions/:dir/changes/:id/switch` does steps 1 and 2, checks out the branch of change `:id`, and swaps the two changes. Neither job touches the stack.
It refuses first when another worktree has the branch checked out, and names that worktree.

An agent can open a pull request outside a change: it makes a worktree of its own under the session directory and runs `gh pr create` there. The poll finds such a pull request:

1. Once per repository, at most every 2 minutes, it lists the operator's open pull requests with `gh pr list --author @me`.
2. It drops each one that a live session holds in a change or a round.
3. For each one left, it looks for the session whose worktrees had the head branch checked out. It reads the present branch and the HEAD reflog of each worktree under the session directory.
4. It records the pull request in that session. A change on that branch without a pull request for the repo takes it. Else it becomes a new record in `changes`, with the pull request's title and creation time.
5. It appends the Log line `pr: found <repo>#<n> on <branch>, opened outside a change: tracked as <id>`.

The poll of the same round then reads the pull request's facts. A pull request that no session's worktree had is left alone. A failed `gh` call is logged and does not stop the poll.

The `pr` job opens the pull requests of the current change. The title is the change's title. `PrRequest.body` is the description. Without it the first change takes the mission's Goal and Log, and a later change takes its title. A change started `on` another opens against that change's branch while that pull request is open.

`land`, `post` and `approve` take `?change=<id>`, on the `GET` previews too. Without it they act on the current change. The daemon runs them focused on the change: it writes only that change's fields, into the file as it is at that moment. A `land` that watches the merge queue therefore never writes a stale session over a change started meanwhile. `land` is not an exclusive job, so the lead can open the next pull request while one waits in the queue. After a pop-out, `land` rebases only when the worktree is on the change's branch; else it stops and says so.

The GitHub poll reads the open pull requests of every change. It derives each change's `stage` and `needs_human`. The autopilot keeps its state per change. For a change that is not checked out, its message tells the lead to commit, switch to it, fix, and switch back. A merged change has `needs_human: null`.

`SessionView.changes` lists every change, oldest first: the records, then the current one. Each entry has `id`, `title`, `branch`, `current`, `state`, `stage`, `needs_human`, `prs`, `on`, `started` and `ended`. `state` is one of `empty`, `building`, `PR open`, `fixing CI`, `answering review`, `in review`, `ready to merge`, `in merge queue`, `merged`, `closed`. A pull request carries `diff` (`files`, `additions`, `deletions`) from the poll. `repos.<key>.sync.commits` counts the commits on the branch that the base lacks.

The lead's `change` tool has `list`, `start` and `switch`. The extension guard refuses `git checkout -b`, `git switch` and `git branch <name>` for a session's agents and names the tool. A command with `git -C <dir>` is allowed, for a scratch repository.

In the UI, the right group has a `PRs` tab (its id is still `changes`): a table with one line per pull request, described under "The PR view and the Agents view". The group opens on it while the stack is down and a pull request exists. The sidebar has a `Pull requests` view: every pull request of every session, open ones first.

`UpRequest.change` is `test locally` on a change (step 3). For the current change, `up` runs as before. For another change the job does these steps:

1. It refuses while an agent of the session is in a turn.
2. It switches the worktrees to the change, with the refusal on uncommitted work.
3. It stops a stack that was up, so every service starts on the change's code.
4. It spins up the stack.

The database is kept across a switch. With more than one change, the lead's prompt section lists the open changes and marks the one that is checked out.

`change start` gives the branch a number when a repository already has the name, locally or on the remote. The stack jobs write only the `stack` field of `session.yaml`, into the file as it is at that moment.

### Groups of changes

A change can be in a group: `ChangeHead.group` names an entry of `session.groups`, each
`{ id: "g<n>", name, purpose, hold? }`. The lead groups the changes that belong together
with the `change` tool (`group`, with a name and a one-line purpose); the operator renames a
group and edits its purpose in the PR view. A change started `on` a grouped change joins its
group. A group left without a change is dropped. `:group` in a route is an id or a name.

| Route | Body | Does |
|---|---|---|
| `PUT /sessions/:dir/changes/:id/group` | `{ group: name \| null, purpose? }` | Puts the change in the group, made when new; `null` takes it out. |
| `PUT /sessions/:dir/groups/:group` | `{ name?, purpose? }` | Renames the group or changes its purpose. 409 for a name another group has. |
| `PUT /sessions/:dir/groups/:group/hold` | `{ reason, by }` | Puts the group on hold. |
| `DELETE /sessions/:dir/groups/:group/hold` | | Ends the hold. |

Each answers `SessionResponse`; 404 for an unknown change or group. While a group holds, the
autopilot sends the lead nothing about its pull requests, and the lead's prompt lists the
change with `ON HOLD: <reason>`. The PR view shows each group as a headline with its name,
purpose and one status: `on hold`, else the status of its most pressing change (`needs you`,
`CI failing`, `answering review`, `pending CI`, `draft`, `needs peer review`, `in merge
queue`, `ready to merge`).

## Plugins

An integration is a plugin: a package under `plugins/`, found at start, behind the seam in
[PLUGINS.md](PLUGINS.md). A plugin adds its routes under `/sessions/:dir/<id>/` and
`/projects/:name/<id>/`, its row to `GET /integrations`, and its slice to
`SessionView.plugins`. Each plugin's README says what it serves. A daemon without plugins
has none of these.

A row of `GET /integrations` has `agents` when the plugin adds to an agent. It holds the
names of the variables of the last start, the prompt lines with their size, `tools` (the
names of the plugin's tools and their size in characters), and `bash_guard: true` for a
plugin that checks commands. It never holds a value. `SessionView.agent_seam` is
`{ prompt_lines, bash_triggers, tools? }` of the plugins that are on. The pi extension
reads it when an agent loads, for the tools, and at the start of each run.

`POST /sessions/:dir/bash-guard { command }` answers `{ refuse? }`. The pi extension calls
it for a `bash` command that matches a trigger. `refuse` is the sentence the agent reads.
An absent `refuse` lets the command run. Without a plugin the route answers `{}`.

`POST /sessions/:dir/plugin-tool { tool, agent, args }` answers `{ text, error? }`. The pi
extension calls it for a tool that a plugin gave the session's agents. `text` is what the
agent reads, cut to 8 000 characters. `error: true` says that the tool refused or failed,
or that no plugin that is on has a tool of that name for the agent's role. 404 for an
unknown session, 400 without `tool` and `agent`.

**A plugin's job.** A job a plugin started has `action: "plugin"` and `plugin: { id,
title, project }`. `session` is the session that asked, or null. It is in `GET /jobs` and
on the `job.*` events like every job. It holds no session: it runs beside the session's
own jobs.

### Approvals

A plugin asks the operator to approve something through the base ([PLUGINS.md](PLUGINS.md),
"An approval"). The base keeps the approvals in `<home>/approvals.json`, mode 600, so a
waiting one is there after a restart.

| Route | Body | Response | Notes |
|---|---|---|---|
| `GET /approvals` | | `ApprovalsResponse` | The waiting approvals, then the answered ones that are kept (100), each oldest first. |
| `POST /approvals/:id/approve` | `{ phrase? }` | `ApprovalResponse` | The operator approves. 404 for an unknown id. 409 for an approval that has its answer or whose time passed: `Approval a-3 was refused at <time>. An approval takes one answer.` 400 when the approval asks for a phrase and `phrase` is not it: `Type prod to approve this.` |
| `POST /approvals/:id/refuse` | | `ApprovalResponse` | The operator refuses. 404 and 409 as above. No phrase is asked. |

Both routes answer 409 for an approval the plugin withdrew, with the plugin's label and its reason in the sentence: `Approval a-3 was withdrawn by <label> at <time> (<reason>), so it takes no answer and nothing ran.`

An `ApprovalView` has `id`, `plugin`, `plugin_label`, `project`, `session?`, `key`,
`title`, `summary`, `items` (each `{ kind, text }`, a kind of `add`, `change`, `replace`,
`remove`, `note`), `commands`, `act`, `phrase?`, `asked`, `expires`, `state` (`waiting`,
`approved`, `refused`, `expired`, `withdrawn`), and, once answered, `answered` and
`answered_by` (`operator`, `timer`, or `plugin` for a withdrawal), and `reason` for a
withdrawn one. The event `approval.changed` carries the approval when it is asked,
answered, expired or withdrawn; its `session` is the session whose agent asked, or null.
`SessionView.approvals` lists the waiting approvals an agent of the session asked for,
and one the plugin withdrew in the last 120 seconds, so that its place can say why.

The two `POST` routes pass the gate like every route. The gate is not a login, so a
process of the same user can call them. The pi extension refuses an agent's `bash` command
that names one of them. That is a guard, not a boundary.

## The chat

The chat is the surface of every agent; `context` is a tab beside it. Each session agent is
one `pi --mode rpc` process that the daemon hosts, and the daemon holds the transcript.
`GET /sessions/:dir/agents/:name/transcript?since=<seq>` answers
`AgentTranscriptResponse { reset, next, events, running, prompt, compacting, active }`: the
numbered events after `since`, or the newest 2,000 with `reset: true` when `since` is absent
or too old. The `/events` socket sends each new event with its `seq`; a page that sees a gap
reads the route again. A prompt pi waits on (a guard's confirm, a select, an input) is
`prompt`; `POST …/agents/:name/answer` with `AgentAnswerRequest` answers it, 409 for a wrong
id and 400 for a wrong kind.

`POST /sessions/:dir/agents/:name/prompt` and `.../steer` resume a listed agent that is stopped when the body has `source: "operator"`, then send the text as a prompt. Without that mark a stopped agent is still a 409.

An image pasted or dropped on the message box is saved with `POST /sessions/:dir/attachments` (a PNG; the browser converts another format). The message then ends with one `Attached image: <absolute path>` line per image, and the agent reads the file.

## The PR view and the Agents view

`ChangeView` carries what the session's PR view shows. A `ChangePr` has, besides the fields of the Changes section, `author`, `approvals` (`required`, `peer`, `owner`), `approval_check`, `bot_reviewed_head`, `queue_reason` and `last_activity`. A `ChangeView` has `posted` (the Slack permalink of the change's post, or null). `post` and `land` take `?change=<id>`.

The PR view is a table. Each pull request is one line at every width of the panel. The columns are `PR` (a link to GitHub), `Title`, `State`, `CI` (a link to the checks), `Review`, `Threads` (a link to the files), `Size` and `Updated`. As the panel narrows the columns drop from the right; `PR` and `Title` stay. A click on a line opens its detail: what the change needs, the facts of the dropped columns, the branch, the head, the author, the approval, and the actions. One detail is open at a time. A change without a pull request is one line with `no PR`.

## What is running, notes, and `wake`

`SessionView.activity` is one `AgentActivity` per agent the card or the row can show without a transcript fetch. `kind` is `model`, `tool`, `waiting`, `stalled` or `refused`. `since` is ISO 8601: the time of the agent's last event of any kind. A message queued for the turn moves it, and so does a line of output. `tool` and `summary` name a running tool. `summary` is at most 80 characters and secret values are redacted. An idle agent with a pending wake sets `wake_note` and `wake_at`.

With `kind: "tool"` the activity has two more fields, both optional. `step_since` (ISO 8601) is when the running tool call started, by pi's `tool_execution_start`. No later event moves it. `step` is what the call does, when the daemon knows:

| `step` | Meaning |
|---|---|
| absent | The call works, or it is younger than 2 minutes, or the daemon could not read the process table. |
| `{ "kind": "idle", "since": "<ISO>" }` | Since that time the call wrote nothing, the processes below the agent's pi used no CPU to speak of, and no process appeared. |
| `{ "kind": "sleeping", "until": "<ISO>" }` | The call is idle and only shells and plain `sleep` commands run. `until` is when the last `sleep` ends. |

The daemon reads one `ps` table a minute for the agents with a tool call older than 2 minutes, and for no other agent. It sends no signal to any process: a step that does nothing is told to the operator and never stopped ([the decision](SESSION_PROTOCOL.md#decisions), 2026-12-06). When a call has been `idle` for `STEP_IDLE_NOTICE_MS` (15 minutes), the daemon sends one `notify` event for that call: the session's title, and `a step has done nothing for 15 min`. A `sleeping` call sends none. A client shows the warning from the same bound. A reader that does not know the two fields loses nothing: `kind`, `since`, `tool` and `summary` are as before.

A failed model call is the optional `model_error`, with `error`: pi's text for the failure, 300 characters at most (`MODEL_ERROR_MAX`), with secret values redacted. Every time is ISO 8601.

| `model_error.state` | With `kind` | Meaning |
|---|---|---|
| `retrying` | `model` | pi waits and tries the call again by itself. Try `attempt` of `attempts` starts at `at`. The field goes when the try starts. |
| `scheduled` | `refused` | pi gave up and the turn ended. The agent is in no turn, and the daemon starts the turn again at `at`. |
| `ended` | `refused` | The turn ended on the error and nothing starts it again. `why` is `not_retried` (pi did not find the error worth a try), `stopped` (the operator said so), `paused` (the session is paused at its spending limit) or `gave_up` (2 hours passed, `MODEL_RETRY_SPAN_MS`). |

With `kind: "refused"`, `since` is the time of the first failure. The daemon waits 5, 10, 20 and 30 minutes and then 30 minutes before each try, for 2 hours from the first failure and 5 tries at most. A machine that slept through the 2 hours gets one last try when it wakes, and the end comes after that try fails. A try is the one message `MODEL_RETRY_PROMPT`, sent as a notice: it carries none of the texts that wait for the agent's next prompt. A model call that answers removes the field. So does a prompt or a steer with `source: "operator"`, and an operator's comment or reply to that agent. `POST …/abort` and `POST …/model-retry` with `stop` set `why: "stopped"`. At the 2 hours the daemon sends one `notify` event: the session's title, and `the model has refused for 2 h`. The record of one agent is `agents/<name>/model-retry.json` (`error`, `first_at`, `tries`, `notified`, and `next_at` or `why`), so a restart of the daemon keeps it. The daemon sends no signal for any of this. A reader that does not know `model_error` or the kind `refused` loses the lines about the error and nothing else. `SPINNER_TEST_RETRY_MINUTE_MS` in the daemon's environment sets how long a minute of the schedule lasts, in ms, for a proof.

`SessionView.waiting_on_operator` is `{ since, agent, excerpt }` when the lead's last message asks the operator and nothing else will start a turn. It is null otherwise. An operator prompt or steer clears it.

`POST /sessions/:dir/agents/:name/wake` is the `wake` tool. Body: `WakeRequest`. Answer: `WakeResponse` (`text`). `command` is `when`, `list` or `cancel`.

Inbox delivery is durable. `inbox/.delivery.json` holds a cursor and the delivered file names. A daemon restart delivers unmarked notes newer than the cursor. A session with no file gets a cursor at now. Older notes are not replayed. A note past the 6-per-10-minutes bound is retried by a timer. Notices waiting for the next prompt are `agents/<name>/pending.json`.

`AgentSpec.ended` records how an agent's process ended: `code` (null for a signal), `by` (`operator` for the stop route, `daemon` for a reviewer the swarm stops; absent when the process ended on its own) and `at`. A resume clears it. The Agents view reads it: stopped by someone is `stopped`, code 0 is `done`, any other end is `failed`. The chat reads the same field: a non-zero exit nobody asked for says the process stopped unexpectedly, with the code and `at`.

## A project from inside a session

A project is a `spinner.yaml`. `GET /projects` lists the ones the daemon finds. Two routes let a session's lead make one:

| Route | Body | Answer | What it does |
|---|---|---|---|
| `GET /projects/help` | none | `ProjectHelpResponse` | The path of `docs/STACK_SPEC.md` and a small spec to start from. |
| `POST /projects` | `ProjectCreateRequest` | 201 `ProjectCreateResponse` | Checks the spec text and saves it as `<home>/projects/<name>/spinner.yaml`. |

`POST /projects` answers 400 for text that is not YAML, for a spec that does not load, and for a repo path that is not absolute (or does not start with `~`) or is not a git checkout. It answers 409 when a project of that name exists. With `replace: true` it writes over a project under `<home>/projects`; it never writes over a linked directory or a project of another place.

`POST /sessions/:dir/attach` now attaches a project to any session. A session that tracks pull requests gets their head branches, as before. Any other session gets one worktree per repo on its own branch. It answers 409 for a review session and for a session that has another project.

The lead's `project` tool has `help`, `list`, `create`, `update` (a `create` with `replace`) and `attach` (on its own session, waited for).

## Projects and stacks

The UI's `Projects` view shows every project, its settings, and every session's stack. The operator edits a project as its `spinner.yaml` text. A project is named as `GET /projects` lists it: the first entry of that name, from `<home>/projects`, then `local/`, then `examples/`. A link under `<home>/projects` to a directory elsewhere is listed too.

| Route | Body | Answer | What it does |
|---|---|---|---|
| `GET /projects/:name` | none | `ProjectDetailResponse` | The project, the file's text, `writable`, `linked`, a `summary` of its repos, services, database and pipeline, and the live sessions whose `session.project` is the name. |
| `PUT /projects/:name/spec` | `ProjectSpecRequest` | `ProjectDetailResponse` | Checks the text as `POST /projects` does, requires `name:` to be `:name`, and writes the file, through a link too. |
| `DELETE /projects/:name` | none | `OkResponse` | Removes a link under `<home>/projects` (the target stays), or a directory there that holds only `spinner.yaml`. |
| `POST /projects/link` | `ProjectLinkRequest` | 201 `ProjectDetailResponse` | Makes the link `<home>/projects/<spec name>` to the directory of an existing `spinner.yaml`. |
| `GET /projects/:name/rename` | none | `ProjectRenameBlockersResponse` | `{blockers[]}`: what blocks a rename of the project now, one sentence each. An empty list: a rename can run. |
| `POST /projects/:name/rename` | `ProjectRenameRequest` `{to}` | `ProjectDetailResponse` | Renames the project. Everything that holds its name follows, or nothing changes. |

`writable` is false for a project of `examples/`, which the repository tracks. `linked` is true for a link under `<home>/projects` and for a project found only under `local/`. The summary fills in what the daemon fills in: a repo's `base` from the spec's, a service's `preview` as `frame`, the database's `server` as `spinner-postgres` and its `template` as `<name>_seed`, and the pipeline's defaults from `pipeline_config_from_spec`. A repo's `git` is false when its path holds no `.git`.

The answers: 404 for an unknown name. `PUT` answers 400 with the reason for a spec that does not load, names a repo path that is not a git checkout, or has another name (a rename is its own route, below), and 409 for a project of `examples/`. `DELETE` answers 409 while a live session uses the project, for a directory that holds other files, and for a project only under `local/` or `examples/`. It never removes anything through a link. `POST /projects/link` answers 400 when the path is not absolute or the spec does not load, and 409 when the name is taken.

### A project's rename

The operator renames a project from its page. No tool and no CLI command does. A rename of `webshop` to `storefront` is `POST /projects/webshop/rename` with `{"to": "storefront"}`.

**What blocks it.** `GET /projects/:name/rename` answers the sentences. `POST` checks again and answers 409 with `{error, blockers[]}` while one holds. A blocker of a session names the session by its title.

- An agent of a session of the project is in the middle of a turn: it works, it compacts its context, or it holds a message that came while it compacted. An agent at rest does not block. An agent that waits on a `wake` does not block. Texts that wait for an idle agent's next prompt do not block.
- A job runs for a session of the project, or a plugin's job runs for the project. A job that makes a session or a project (`new`, `adopt`, `attach`, `import`) and has not written its project yet blocks every rename until it ends: it writes the project's name last.
- The stack of a session of the project is up or is spinning up. Its addresses, its proxy routes and its services carry the name. The sentence says to spin it down first.
- A plugin says no (`rename_blocker`), or a plugin that keeps something by the project's name is switched off ([PLUGINS.md](PLUGINS.md#a-project-is-renamed)).

The check and the writes are one stretch with nothing awaited between them. No turn, job or stack can start in the gap.

**What is refused, without a blocker.** 400 for a name that is not lower-case letters, digits and dashes, or that cannot be a DNS label in an address: a dash first or last, more than 63 characters, or the form of a session id (`s12`). 409 for a name another project has, also a project of `examples/`; for the project's own name; and for a project of `examples/`. 409 when the target folder or `<home>/accounts/<new>.json` exists. 409 when a repo is inside the folder that would move, or a live session records a path through that folder: a rename does not move a repo. 409 for a `database` block that a line cannot be added to (below). 404 for an unknown project.

**What follows the name**, in the order it is written:

1. The project's file. Only the top-level `name:` line changes; comments and order stay. A file with a `database` block and no `template` also gets `template: <old>_seed`, as the first line of the block: the default of the template follows the name, and the template database keeps the name it has. The daemon parses the new text and requires that it differs from the old spec in these two keys alone. A `database` block that is not written as a block (`database: { … }`) is refused with the line to add by hand.
2. The folder: `<home>/projects/<old>` becomes `<home>/projects/<new>`. A directory is renamed. A link is renamed as a link: its target stays where it is, and the file was written through it. A project found only under `local/` has its folder there renamed.
3. Every session of the project, live and archived: `project` in `session.yaml`, and `stack.hosts`, the recorded addresses. The session store's writer writes them, so a key of an older build and a plugin's block stay.
4. The briefs of a live session's agents, where one lists an address of before, and the session's `AGENTS.md`.
5. `<home>/accounts/<old>.json`, the entered accounts.
6. `default_project` of the settings, when it is the project by its name or by its file's path.
7. What each plugin keeps (`project_renamed`).
8. The approvals that wait for the project. An answered approval is a record and keeps the name it was asked with.

**All or nothing.** Each write can be undone, and a write that fails undoes the ones before it. The answer is then 500 with one sentence: which write failed, why, and `Every change was undone.` A write that could not be undone is named in that sentence. Nothing is deleted.

**What a rename does not touch.** The repos' folders, GitHub, a session's directory and branch, the compose project, the proxy's route file, and everything in a cloud account. A session's own copy of the spec (`stack/spinner.yaml`) keeps the `name` it was taken with. Nothing reads that name but the default of the database template, which must stay.

**Afterwards.** The daemon publishes `project.renamed` `{from, to, from_path, to_path}`, then `settings` when the default project followed, then `session.updated` for each live session of the project. The answer is the project's page under its new name. An agent's next turn reads the new addresses: the extension builds the prompt's `Hosts` lines from the session's view at each turn.

### Signing in to a session's previews

The spec keys are in [STACK_SPEC.md](STACK_SPEC.md#signing-in-to-previews); the types are in `api.ts` and the bounds in `stack-login.ts`.

| Route | Body | Answer | What it does |
|---|---|---|---|
| `GET /projects/:name/accounts` | none | `ProjectAccountsResponse` | `{accounts: [{name, label, fields[], services[], entered}]}`: each account of the spec and whether this machine has a value for every field. Never a value. 404 unknown project. |
| `PUT /projects/:name/accounts/:account` | `{values: {<field>: text}}` | `ProjectAccountsResponse` | Enters the account: every field is required, each at most 512 characters; a field the account lacks is refused. 400 with a sentence that names the field and never its value; 404 for an unknown account. Writes `<home>/accounts/<project>.json` (700 directory, 600 file) through a temporary file and a rename. |
| `DELETE /projects/:name/accounts/:account` | none | `ProjectAccountsResponse` | Removes the account's values; the file goes with the last account. |
| `POST /sessions/:dir/services/:service/login` | `{next?}` | `{url}` | A sign-in address: `http://<service host>/__spinner/login/<token>?next=<path>`. `next` is a path on the service's host, `/` when absent; 400 when it is not a path. 409 with a sentence when the session's project is gone or its spec does not load, the service has no `login`, the account is not entered, the stack is not up, no proxy runs, or the proxy does not answer the sign-in path within 6 seconds. 404 for an unknown session or service. Before it answers, the route makes sure the proxy has the sign-in route (below). |
| `GET /__spinner/login/<token>` | none | HTML | The sign-in page, on the service's own host through the proxy. `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, and a `Content-Security-Policy` that allows the page's own script and style by nonce, frames and requests of its own origin, and nothing else. |
| `POST /__spinner/login/<token>/done` | `{result, reason?}` | 204 | The page's one report: `result` is `signed-in`, `already` or `by-hand`; `reason` is `no-form`, `stayed` or `unreadable`. The daemon logs one line and publishes `preview.login` `{session, service, result, reason?}`. |

`GET /projects/:name/check` has one line per account a service uses, `account.<name>`, after the `env.` lines: `ok`, or `missing` with the help `Enter it under Accounts on the project's page.` `POST /projects/import/inspect` answers `accounts`: the accounts the file will ask for. A service of a `SessionView` with a `login` carries `login: {account, label, entered}`.

**The live spec.** `accounts` and `login` are read from the project's spec as it is now (`preview-login/live.ts`), found by `session.project` as the plugins' `spec_block` finds it (`project_spec_path` in `stack/spec.ts`). This holds for `ServiceView.login`, the sign-in address, the page's fill rules (read again when the page is served) and the check line. There is no fallback to the session's copy: a project that is gone or does not load gives no `login` on the view and a 409 with one sentence. The service, its host and the proxy's port come from the session's own copy and record. A service of the live `login` that the session's stack does not have is ignored.

**The route of a stack that is already up.** `POST …/login` calls `write_session_routes` (`stack/runner.ts`), the one writer of `<proxy dir>/spinner-<id>.yaml`, which `up` calls too: the session's host routes and upstreams from its own copy and process record, plus one sign-in route per service of the live `login`. The file is written through a temporary file (a name the proxy does not read) and a rename, and is not written at all when it already holds the same bytes. The directory is the one the running proxy watches (`docker inspect spinner-proxy`, read only); without a running proxy the answer is 409 `The proxy of <id> was not found; run up again, then sign in.` The proxy runs with `--providers.file.watch=true` and takes the file by itself. The route then asks the proxy on loopback, with the service's `Host`, for a sign-in path without a token, every 250 ms for at most 6 seconds (`LOGIN_ROUTE_WAIT_MS`), until the answer is the daemon's own 403 sentence. After that bound the answer is 409 `The proxy does not send the sign-in path of <host> to Spinner yet; try again in a moment, or run up again.` So the address is answered only once the page request will reach the daemon.

**The one gate exception.** The two `/__spinner/login/` routes are the only ones that answer a `Host` that is not the daemon's. The rule, in `gate.ts` and `preview-login/tokens.ts`:

- The path is exactly `/__spinner/login/<64 hex>` with `GET`, or that path plus `/done` with `POST`.
- The token is one the daemon made: 32 random bytes, kept in memory only (at most 256; the oldest is dropped; a restart ends them all).
- `Host` is exactly one of the two hosts of that session's service, with the proxy's port unless it is 80 (`web.refunds.acme.localhost`, `web.s17.localhost`, `web.s17.localhost:8080`). The address the daemon answers is on the shown one. Any third host is refused, another session of the same project included.
- For the page: the token is less than 60 seconds old and the page was not served before. For the report: the page was served, less than 60 seconds ago, and no report came before.

Every other request under `/__spinner/`, from any `Host`, the daemon's own included, is 403 and one sentence that does not say which rule failed: `This sign-in address is not valid; open the preview from Spinner again.` `Origin` and `Sec-Fetch-Site` are not asked on these two routes: the token is the proof, as on the site route. Every other route still refuses a service's `Host`.

A value of an account leaves the daemon in one place: the body of the sign-in page, which is the app's own origin. It is in no address, log line, event, session file, job log, export or error sentence.

### A project as one file: export, import, check

The types are in `@spinner/protocol` (`packages/protocol/src/api.ts`); the bounds and `SpecCommand` are in `stack-share.ts`. The file format is in [STACK_SPEC.md](STACK_SPEC.md#sharing-a-project).

| Route | Body | Answer | What it does |
|---|---|---|---|
| `GET /projects/:name/export` | none | `ProjectExportResponse` | `{file_name, text, warnings[]}`: the project's spec as one file to send. Writes nothing. 404 unknown. |
| `POST /projects/import/inspect` | `ProjectInspectRequest` `{text}` | `ProjectInspectResponse` | What the file holds. Runs nothing and writes nothing. |
| `POST /projects/import` | `ProjectImportRequest` `{text, repos, replace?}` | 202 `JobResponse` | Starts the `import` job. |
| `GET /projects/:name/check` | none | `ProjectCheckResponse` `{lines[]}` | What this machine lacks for the project. A plugin's block of the file that has a problem is the line `<plugin>.block`, `missing`, with the problems as its detail. |
| `POST /projects/:name/check/:id/fix` | none | 202 `JobResponse` | Starts the `fix` job of one line. |

**Export.** `text` is the spec with its comments kept, `url` added to each repo from its primary checkout's `origin`, `path` written from `~`, `${REPO_<KEY>}` and `$HOME` in place of this machine's paths, and the files the spec names beside itself under `files:`. `warnings` has one sentence per repo without an `origin`, per file left out, and per absolute path that a command on the host would still read, as `line <n>: <key> names <path>, …`. Every project exports, also one of `examples/` and a linked one.

**Inspect.** The answer is 200 also for a file that does not load: `problems` then lists why, one sentence each, with the line where the file has one (`line 8: requires[1] needs a \`check\`.`), `name` is null and the lists are empty. Otherwise `problems` is empty and:

- `name`, and `existing`: null, or `{path, source, linked, replaceable}` of the project of that name here. `replaceable` is true only for a plain directory under `<home>/projects`.
- `repos[]`: `{key, url, hint, clones[], clone_into}`. `url` is null for a file without one. `hint` is the file's `path` as written. `clones` are absolute paths of the clones whose `origin` is `url`: the hinted path first, then those a search of the home directory found (three levels deep, at most 4000 directories and 2 seconds; only `.git/config` is read; `Library`, `node_modules` and dot directories are skipped). `git@host:org/repo(.git)`, `https://host/org/repo(.git)` and `ssh://` forms compare equal. `clone_into` is the default folder for a new clone, `~/spinner-projects/<name>/<key>` as an absolute path.
- `services[]`: `{name, line}`, one line each. `files[]`: `{path, bytes}`.
- `commands[]`: `{source, command}`, every command the file can run on this machine: `requires[2].check`, `requires[2].fix`, `database.seed.migrate`, `database.seed.fixtures`, and each service's `wrapper`, `install`, `preflight` and `command`. Show them before the person confirms.

400 for a body without `text` or one larger than the bound (`SPEC_TEXT_BYTES_MAX`, 512 KB of text).

**Import.** `repos` has one choice per repo key of the file: `{"path": "<clone>"}` or `{"clone_into": "<folder>"}`, absolute or from `~`. Refused at once, with nothing done: 400 for a file that does not load, a repo without a choice, a relative path, or `clone_into` for a repo without a `url`; 409 when a project of that name exists (`replace: true` replaces a plain directory under `<home>/projects`; the example and a linked project are never written over). The job has `action: "import"` and `session: null`, and its log says `step n of m: …` for each step, as the `setup` job does:

1. One step per repo. `path`: the folder must be a git clone whose `origin` is the file's `url`; a mismatch fails the job with both URLs. `clone_into`: a folder that already is a clone of the `url` is used as it is, so the same request sent again after a failure goes on; otherwise the folder must not exist or must be empty, and `git clone <url> <folder>` runs with the person's own credentials and no prompt; a failure keeps git's sentence.
2. Write. `<home>/projects/<name>/spinner.yaml` with this machine's paths in `repos.<key>.path` and the comments kept, and the `files:` entries beside it. It is written to a directory beside the project's and renamed into place, so a failed job leaves nothing under the project's name. A replaced project's directory is kept as `<name>.replaced-<time>` and is not listed as a project.
3. Check: the lines of `GET /projects/:name/check`, one log line each. A missing line does not fail the job.

**Check.** `lines[]` is `{id, name, state, detail, help?, fix?}` with `state` `ok`, `missing` or `unknown`. The built-in lines come first, in this order, then the `requires` lines:

| `id` | The fact | Fix |
|---|---|---|
| `repo.<key>` | The repo's path is a git clone whose `origin` is its `url` (any clone when the file has no `url`). | |
| `seed.<key>.<n>` | The n-th `seed_files` then `seed_links` path exists in the primary checkout. | |
| `env.<NAME>` | The daemon has a value for the `pass_env` name. The value is never shown. | |
| `docker` | Docker answers (`docker info`). | |
| `proxy-port` | `proxy.http_port` is free, or `spinner-proxy` runs. | |
| `database` | Only with `server: external`: the server answers. | |
| `template` | Only with `mode: template`: the template database exists. A server that does not answer is `missing`. | The seed rebuild, when the spec has `database.seed`. |
| `image.<service>` | An image Spinner builds (the spec's `dockerfile`, else the repo's `Dockerfile.dev`) is built; one line per image. `unknown` while Docker does not answer. | The build. |
| `addresses` | Only when the stack spec writes `${SESSION_ID}.localhost` in an `env`: a note, always `ok`, that the sessions' addresses use the session's id, with the number of places ([STACK_SPEC.md](STACK_SPEC.md#addresses)). | An offer, `use readable addresses`: it writes `${SESSION_HOST}` in place of that text in the project's file and keeps the file as it was in `<home>/projects/<name>.replaced-<time>/`. |
| `requires.<n>` | The n-th `requires` line: its `check` exits 0. | Its `fix`. |

`help` is present on a line that is not `ok` and has a sentence; `fix` (`{label}`) on a `missing` line that has a fix. The `addresses` line is the one `ok` line with both: its `help` says what its `fix` would change, and it never counts as a lack. A `requires` check runs through `sh -c` in the project directory or the named repo's primary checkout, with the daemon's environment without `PI_*` and `SPINNER_*`, for at most 20 seconds (then `unknown`, `timed out`); on a failure `detail` is the end of its output, at most 4 KB. The built-in lines only read. Checks run one at a time, in order. 404 for an unknown project.

**Fix.** 404 for an unknown project or line, 409 for a line without a fix. The job has `action: "fix"` and `session: null`; a `requires` fix's output is in the job's log, and a non-zero exit fails the job. Call the check again for the result.

The daemon's log has one line per export, import and fix, with the project's name, and never a command's output.

A session of a project holds its own copy of the project's stack spec, `<session>/stack/spinner.yaml`, written when the project is attached. A session with no project can hold a stack spec of its own in the same file (`PUT /sessions/:dir/stack-spec`). A save does not change it. `POST /sessions/:dir/attach` with the same project writes the copy again; the project page calls this `update its copy`. The Stacks section of the view lists every live session with a project, newest first, with `spin up` (`POST /sessions/:dir/up`) and `spin down` (`POST /sessions/:dir/down`).


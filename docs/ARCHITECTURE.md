# Architecture

Spinner is a local daemon with three clients: a CLI, a web UI, and a desktop app around that same UI. The daemon owns sessions, stacks, agent processes and the pipeline tracker that follows each PR to merge. Everything persistent is a plain file in the session directory ([SESSION_PROTOCOL.md](SESSION_PROTOCOL.md)); the daemon has no database of its own.

```
┌────────────┐   ┌──────────────┐   ┌───────────────────┐
│  spinner   │   │   web UI     │   │ desktop (Electron)│
│   (CLI)    │   │ React, Vite  │   │ wraps the web UI  │
└─────┬──────┘   └──────┬───────┘   └─────────┬─────────┘
      │  HTTP + WebSocket on localhost:7777 / unix socket
┌─────▼──────────────────▼──────────────────────▼─────────┐
│ spinnerd                                                 │
│  ├─ session store    (session.yaml, MISSION.md, watcher) │
│  ├─ pipeline tracker (GitHub PRs, checks, threads, queue;│
│  │                    Slack post; stage + needs_human) │
│  ├─ agent manager    (one pi in rpc mode per agent)      │
│  ├─ settings         (settings.yaml, themes/*.json)      │
│  ├─ usage sampler    (docker stats + ps every 5 s)       │
│  ├─ stack runner     (docker compose per session, Traefik)
│  ├─ git/gh           (worktrees, branches, PRs)          │
│  ├─ terminals        (client of the terminal host)       │
│  └─ event bus        (everything the UI renders)         │
└───┬──────────────┬───────────────┬──────────────┬────────┘
    │              │               │              │
 ~/.spinner/   GitHub API      pi (rpc mode)   docker compose -p spinner-s17
 sessions/s17/ Slack API       cwd=worktrees/…  backend · admin · web
               (poll/webhook)  (one per agent)  postgres(db) · temporal · traefik

 spinnerd ── unix socket ~/.spinner/run/pty-host.sock ──▶ terminal host
             (its own process and session; outlives spinnerd)   ├─ node-pty
                                                                └─ the operator's shells
```

## Project, stack spec, stack, session

Four nouns carry the domain, and each has one job ([WRITING.md](WRITING.md), "Glossary").

| Noun | What it is | Lives |
|---|---|---|
| **project** | A codebase the operator comes back to. | Long. Export and import share it. |
| **stack spec** | The text that says what must run: services, a database, addresses (`spinner.yaml`). | With its owner: a project, or one session. |
| **stack** | The running instance of one stack spec for one session. | Only while its session lives. |
| **session** | One unit of work: its agents, its files, its changes, and at most one stack. | Until it is archived. |

```
project  (0 or 1 per session)
  owns: repos, the project's stack spec, accounts, requires, pipeline, the cloud binding
  has many: sessions

session
  belongs to: 0 or 1 project
  owns: agents, files (artifacts), changes, worktrees, and 0 or 1 stack

stack
  belongs to: exactly 1 session
  runs from: a stack spec owned by a project or by one session
  has: services (each can be shown as a preview), a database copy
```

The division of labour:

- The project owns what outlives a session and what a coworker needs: the repos, the rules for pull requests and tickets, the accounts, `requires` and the cloud binding.
- The stack spec owns only the description of what runs.
- The stack owns the processes and their state. It never holds work.
- The session owns the work and the lifetime of its stack.

**The boundary.** A pull request needs a repo, and a repo belongs to a project. So a session with no project opens no pull request, and its dock has no PRs panel ([DESIGN.md](DESIGN.md), "The panels a session has"). Hosting, export and the accounts for sign-in stay with the project too.

## Components

### spinnerd (packages/daemon)

Long-running local process. Responsibilities:

- **Sessions**: create/open/close/reset; read and write `session.yaml`; watch `MISSION.md`, `agents/*/NOTES.md`, `inbox/` and turn changes into events and agent steer messages.
- **Pipeline**: collect PR facts from GitHub and the Slack post, derive each session's `stage` and `needs_human`, render `threads/`, tell the lead through the autopilot and run the re-queue loop. Detailed below.
- **Agents**: spawn, resume, stop pi processes; multiplex their event streams to the UI; route prompts, steers, aborts; serialize `MISSION.md` writes made through the Spinner pi extension.
- **Stacks**: render `spinner.yaml` + session into `stack/compose.yaml`; `up`/`down`/`logs`/`exec`; clone the seed DB; healthchecks; expose state.
- **Git**: worktree add/remove, branch create, commit trailers, `gh pr create/view`.
- **API**: REST for commands, WebSocket for events. Single-user, local only, no auth in v1 (bind to loopback).
- **Terminals**: the operator's shells run in a separate process, the terminal host (`packages/daemon/src/terminals/pty-host.ts`), one per home. It owns node-pty, the shells and their scrollback. The daemon is its only client, over a Unix socket in `<home>/run/`, and starts it on the first terminal. The host is detached, so a daemon restart leaves every shell running and the new daemon reconnects from the record `<home>/run/pty-host.json`. The reason for a second process: the daemon restarts on every upgrade, and a shell that dies with it is not a terminal the operator can rely on. A machine restart ends the host. [DAEMON_API.md](DAEMON_API.md#terminals) has the record, the frames, the limits and the version rule.
- **Home build**: `<home>/build.json` remembers the newest build that has run on that home. At start the daemon refuses when that commit is not an ancestor of its own, so an older checkout or a side branch cannot rewrite settings and sessions through an older schema. The mtime of `dist/main.js` is not an order: a stale checkout can be built later. Git ancestry is the order. Version, then commit time, is the fallback when git cannot answer. `SPINNER_ALLOW_OLDER_BUILD=1` starts anyway and leaves the record.

The daemon binds to `127.0.0.1`. Every HTTP route and both WebSockets pass one gate before a handler runs. The gate accepts Spinner's own page, an origin named in `SPINNER_UI_ORIGINS`, or a caller with no `Origin` that the browser has not marked cross-site. A page on another origin gets 403 and one sentence. The Vite dev server proxies to the daemon and rewrites only its own page's `Origin`, so a dev setup needs no extra variable. The rule, the callers, and the artifact exception are in [DAEMON_API.md](DAEMON_API.md).

### Pipeline tracker (packages/daemon/src/pipeline)

The part that answers "what does each session need from me right now". It is a fact collector plus a pure function from facts to `stage` and `needs_human` ([stage table](SESSION_PROTOCOL.md#lifecycle-and-pipeline-stages)), so it is testable without GitHub: feed it a facts fixture, assert the stage.

**Facts from GitHub**, per PR, via `gh api graphql` (uses the `gh` login you already have; no app to install):

- PR state, draft flag, author login, head SHA, mergeability, `reviewDecision`.
- Checks: status check rollup on the head commit → `pending | green | red`. The check named in `github.approval_check` is split out as `approval_check`, because it is the one check a human action flips. Unset means no approval check. Checks named in `github.checks_ignore` are left out. When the base branch's rules (`baseRef.rules`, a ruleset or branch protection) require checks, only those count: a red check GitHub does not require blocks nothing, so it must not make the rollup red or the autopilot would ask the lead to fix it at every push. A base branch without a required-checks rule (a stacked pull request on a feature branch) counts every check.
- Approvals: `reviews(states: APPROVED) { author { login } commit { oid } }` → `approvals.peer` (logins other than you, on the current head) and `approvals.owner` (yours), compared against `approvals.required`, which `github.approval_policy` derives from the PR author. Example policy: a human-authored PR needs one peer; a bot-authored PR needs the peer and the person who instructed the bot. This is what tells *approving* whether the next action is yours, a peer's, or nobody's.
- Review threads: `reviewThreads { id isResolved isOutdated path line comments { author { login } body } }`. The tracker buckets each thread by the login of its first comment: logins in `github.bot_logins` are **bot** threads, everything else **human**. Open counts drive *fixing* vs *addressing*. Top-level PR comments (not threads) are shown but never counted as blocking. With no bot logins configured there is no *bot-review* stage.
- Bot re-reviews: review bots post again after substantial pushes or after a while. The tracker records `bot_reviewed_head` (the head SHA of the latest bot review) so the UI can say "reviewed 2 pushes ago", but no stage waits for a re-review; new bot threads re-enter *fixing* whenever they appear.
- Merge queue (`github.merge_queue: github | none`): `mergeQueueEntry { state position estimatedTimeToMerge }` while queued; timeline `AddedToMergeQueueEvent` / `RemovedFromMergeQueueEvent { reason }` to detect a pop-out and why (`failed_checks`, conflicts, dequeued by someone). `enqueuePullRequest(pullRequestId, expectedHeadOid)` is how `spinner land` queues; `expectedHeadOid` guarantees we queue the commit you verified. With `none`, `spinner land` merges with `gh pr merge` once the gates pass.
- Polling every 60 s per open PR, backing off when idle; GitHub webhooks (`pull_request.dequeued`, `pull_request_review`, `check_suite`) are an optional upgrade via a tunnel for people who want sub-minute updates.

**Facts from Slack**, read-only: replies and mentions under the session's Slack post, so the board can say "reviewer replied 12 min ago" or "no response for 3 h". Posting happens only through `spinner post`, after you confirm the composed message. The daemon never writes to Slack on its own.

**Derived state**: `stage`, `needs_human`, `stale`, and per-PR summaries, written to `session.yaml` and pushed as `pipeline.updated` events. Notifications (macOS notification, and a line in the UI's activity feed) fire on transitions that matter: bot review posted, checks red, reviewer activity, approved, popped out of queue, merged.

**Actions**:

- *Threads*: the daemon renders `threads/<repo>-<pr>.md` from GitHub, and the autopilot tells the session's lead about a new review or a failed check. The lead answers with the `thread_*` tools, fixes, pushes and resolves; a thread it cannot decide it flags for the operator. There is no separate fixer agent (removed on 2026-11-30).
- *Re-queue loop*: on `queue: popped`, the daemon runs an agent (or plain `git rebase` when there is no conflict) to update the branch onto `base`, waits for green checks, re-enqueues with the new head, and logs it. Note that a rebase produces a new head, which invalidates your approval and the peer's; the loop re-requests approvals through `needs_human` rather than pretending the old ones carry over. If the rebase needs a decision, `needs_human` says so with the conflicting paths.
- *Landed*: when every PR is merged, stage *merged*, notification. A merged change needs nothing; the session goes on with the next change.

#### PR authorship

GitHub does not let a PR's author approve it. Spinner therefore opens PRs as **you** (`gh` login): agent attribution lives in commit trailers (`Spinner-Agent:`), not in the PR author, and your sign-off is the *verify* tick. Where a team's approval policy keys on the author (one peer for human-authored PRs; peer plus the instructing person for bot-authored PRs is one real example), Spinner-opened PRs fall under the human rule. `spinner approve` exists for the other case: bot-authored PRs you adopted onto the board, where the rule still wants your approval.

**Config.** The pipeline tracker is the most workflow-specific part of Spinner, so all of it is configuration. Defaults describe a plain GitHub repo: no bots, no approval check, no merge queue, no Slack. The example below is one team's setup; it lives in `~/.spinner/config.yaml` or in the project's `spinner.yaml` under `pipeline:`, never in the public repo.

```yaml
github:
  bot_logins: ["devin-ai-integration[bot]", "sonarqubecloud[bot]"]   # quoted: brackets are YAML syntax
  approval_check: "Independent Approval"   # name of the check that encodes the approval policy; unset = none
  checks_ignore: ["SonarCloud Code Analysis"]   # checks the rollup leaves out: red everywhere, required nowhere
  approval_policy:
    human_author: [peer]                   # PRs Spinner opens as you
    bot_author: [peer, owner]              # adopted bot PRs; owner = the person who instructed the bot
  owner_login: your-login
  merge_queue: github                      # github | none
  poll_seconds: 60
threads:
  autofix: all             # all | bots | off
  resolve_human: true
  stale_after_hours: 3
slack:
  channel: C0XXXXXXX       # unset = no `spinner post`
  post: confirm            # confirm | never  (never auto)
```

TypeScript on Node 24. One language across daemon, CLI, UI and pi extension keeps the contributor surface small and lets the daemon import pi's exported `RpcClient` and types directly.

### spinner (packages/cli)

Thin client of the daemon, and the scripting surface: sessions, stacks and the pipeline from a shell. The app does more than the CLI: the chat, the Library, terminals and layouts are in the UI only.

```
spinner new <title> [--project <name|path>]     spinner adopt <pr-url>... [--project <name|path>]
spinner up|down|show|logs <session>             spinner exec <session> <service> -- <cmd...>
spinner pr <session> [--repo <key>]             spinner board            # all sessions: stage, what needs you
spinner post <session> [--to <reviewer>]        spinner seed rebuild <session>
spinner land <session>                          spinner daemon start|stop|status|logs|install
spinner close <session>                         spinner doctor
spinner project export <name> [--out <file>]    spinner project import <file> [--repo <key>=<path>]...
spinner project check <name>                    spinner project fix <name> <id>
```

### Agent adapter (packages/daemon/src/agents)

```ts
interface AgentHarness {
  spawn(session: Session, agent: AgentSpec): Promise<AgentHandle>;
  resume(session: Session, agent: AgentSpec): Promise<AgentHandle>;
}
interface AgentHandle {
  prompt(text: string): Promise<void>;        // queued if busy
  steer(text: string): Promise<void>;         // enters after the current turn + tool calls
  abort(): Promise<void>;
  events: AsyncIterable<AgentEvent>;          // text deltas, tool calls, settled, errors, usage
  stop(): Promise<void>;
}
```

One implementation, `PiRpcHarness` (`harness.ts`, `pi-rpc.ts`). Its spawn builder (`pi_spawn_options`) sets: `cwd` = the agent's primary worktree, `--session-dir <session>/agents/<name>/pi`, `--session-id <name>`, `--extension <spinner-extension>`, `--skill <session>/skills` when that directory has content, and the model chosen for that tab (OpenRouter is just a provider setting in pi). `resume` is the same spawn: pi reopens the transcript with that id when it exists. `config.yaml` `agents.harness` names the one `POST /sessions/:dir/agents` uses; `session.yaml` records the choice per agent under `agents.<name>.harness`.

Each agent is a `pi --mode rpc` child in its own process session. The daemon does the JSONL framing and ID correlation itself rather than through pi's `RpcClient`, which would pull the pi package into the daemon. It keeps each agent's chat as a bounded transcript (`transcript-log.ts`: 2,000 events, 4 MiB) and serves it at `GET /sessions/:dir/agents/:name/transcript`; the chat folds that with the live `agent.event`s. A message goes in as one `prompt` with `streamingBehavior: "steer"`, so it starts a turn of an idle agent and enters the turn of a busy one. A dialog from pi or an extension blocks pi until `POST .../answer`. A message sent during a compaction is held and delivered after it.

A daemon restart ends the pis, because each hangs on the daemon's pipes. On start the manager (`adopt_all`) reads `agents.<name>.{pid,started}` for every agent that is not `exited`, stops a pi whose identity still matches, and resumes each agent on its transcript. A record that names the removed `tty` harness is rewritten to `rpc`.

The process runs with your normal pi agent directory (`~/.pi/agent`), so your skills, extensions, prompt templates, MCP servers, credentials and user-level `AGENTS.md` all apply, exactly as in your terminal. `PI_CODING_AGENT_DIR` can point a session at a different agent directory when you want isolation.

Why RPC subprocesses instead of pi's in-process SDK: a hung or crashed agent cannot take the daemon down, each agent has its own memory and lifetime, and the same adapter works unchanged when an agent later runs *inside* the session container (`docker exec -i <workspace> pi --mode rpc`). The SDK stays an option for a lighter-weight embedding.

**Other harnesses.** The adapter interface is deliberately small, and the parts of Spinner that touch the harness are three: spawn with a working directory and a resumable transcript, stream events, inject session context. Each candidate has a headless mode that streams JSON events, so each fits:

| Harness | Headless mode | Transcript resume | Context injection |
|---|---|---|---|
| pi (v1) | `pi --mode rpc`, bidirectional | `--session-id` | `AGENTS.md` chain + extension + `--append-system-prompt` |
| Claude Code CLI | `claude -p --output-format stream-json` | `--resume <id>` | `CLAUDE.md` chain + `--append-system-prompt` |
| Codex CLI | `codex exec --json` | `codex exec resume` | `AGENTS.md` chain |
| Cursor CLI | `agent -p --output-format stream-json` | `--resume` | `AGENTS.md` / rules |

Flags are from each tool's current docs and must be re-checked when the adapter is written; the headless modes are one-shot per prompt for some tools, so the adapter resumes the transcript per turn instead of holding a process open. The session-level `AGENTS.md` ([context chain](SESSION_PROTOCOL.md#context-chain)) is what makes the mission reach every harness without a plugin; the pi extension adds tools on top. Second adapter is an M5 item.

Why pi first: scriptable (SDK + RPC + JSON event stream), model-agnostic through OpenRouter, MIT, sessions are JSONL trees that can be forked and resumed, and extensions are plain TypeScript modules that can add tools, system-prompt sections and tool hooks, which is exactly what the session protocol needs. pi 1.0 shipped on 2026-10-01; the experimental **Pi Durable** package (many concurrent conversations in one harness, multiplayer clients, durable "documents" next to transcripts, remote execution environments) is the natural v2 runtime once its API settles: the mission doc would become a durable document and the UI would attach to conversations directly.

### Spinner pi extension (packages/pi-extension)

Loaded into every agent. Injects session context into the system prompt each turn, provides `mission_roster`, `mission_log`, `mission_contract`, `mission_plan`, and for the lead `mission_goal` and `mission_done_when`, plus `message`, `stack` and `pr`, and guards edits outside the agent's owned paths. Specified in [SESSION_PROTOCOL.md](SESSION_PROTOCOL.md#what-the-pi-extension-provides-m2). The role comes from `SPINNER_ROLE`: `worker`, `fixer` (adds the `thread_*` tools), `lead` (the mission tools, below) or `operator` (below).

### Chat first: the lead agent (packages/daemon/src/agents/lead.ts)

Since s014 a session is a conversation. The operator pastes what the session is about and
clicks `Start`. `POST /sessions/extract` finds the PR references in the paste
(`pipeline/extract.ts`, a pure extractor and one GitHub lookup per reference), and the UI
shows them as checkboxes. `POST /sessions { text, project, adopt }` creates the session at
once with a provisional title. One job then attaches the project and adopts the ticked PRs
(worktrees on their head branches, `adopt_into_session`). The job starts the agent `lead`
and sends it the paste as its first message. The lead runs in role `lead` with the lead brief
(`store/brief-template.ts`, kind `lead`). It owns the mission: `session_title`,
`mission_goal`, `mission_done_when` and `mission_plan` write the title, Goal, Done when and
the Plan through the section route; `agent_add` and `agent_steer` run the other agents;
`adopt` brings a PR in later. A bash guard keeps the lead from posting to Slack, landing,
resetting and closing; those stay the operator's.

The mission format carries ids and times since s014: `- [ ] 3. text (owner)` and
`- [x] 3. text (owner, 14:02)`. `pipeline/mission-sections.ts` reads and writes both forms
and the older ones. `GET /sessions/:dir/mission/view` derives the structured mission on each
read, and `mission.changed` carries it, so the UI's workspace renders the file without
parsing markdown. The file stays the source of truth; the workspace writes through the
section route's `item` mode.

### Skills and context files

Two things the operator asked for by name, and the daemon treats them as first-class:

- **Skills.** Your pi skills load unchanged (user skills from `~/.pi/agent/skills/`, project skills from the repo's `.pi/skills/` once the project is trusted, pi packages). A session can add its own under `<session>/skills/`. The daemon asks each agent for `get_commands` and shows the loaded skills, prompt templates and extension commands with their source paths.
- **Context files.** The daemon computes each agent's context chain (user file → session `AGENTS.md` → repo → subdirectory) from its working directory, watches the files, and exposes them read-write through the API. The UI's *Context* tab shows the chain, marks which files git tracks, and edits any of them in place. The daemon regenerates the session `AGENTS.md` whenever the mission, the brief or the stack hostnames change, and reloads the agent's context before its next turn.

### The Skills page (packages/daemon/src/skills)

The Skills page shows the pi skills of the machine and changes them. It acts on pi's own configuration, so a change holds for pi in a terminal and for Spinner's agents. `pi-rules.ts` is a copy of pi's discovery and exclusion rules, and each rule names its pi source file. A test compares the list with the real pi through `get_commands`, without a model call. A switch writes pi's own exclusion into `settings.json` and touches no other byte of the file. A remove moves the directory into `<home>/removed-skills`. A source is a git repository, read by one bounded shallow clone into `<home>/skill-sources`. An add copies one reviewed directory and runs nothing. An add that collides with an installed skill is refused until it names what it replaces or a new name. A skill's cost is the text pi writes for it in the system prompt. Packages are installed and removed by `pi install` and `pi remove`, as jobs. [DAEMON_API.md](DAEMON_API.md#skills) has the routes.

`usage.ts` keeps `<home>/skill-usage.jsonl`, one line per load of a skill by an agent of a session. The daemon writes a load as pi's event passes. It finds the same load in pi's session files, which it reads as the cost ledger does. The call's id is the same in both, so the two ways count a load once.

### Settings and themes (packages/daemon/src/settings.ts)

Two files hold configuration under `~/.spinner/`, for two readers. `config.yaml` is the daemon's: `pi_bin`, `port`, `default_model`, `agents.harness`, Slack. The daemon reads it once at start and nobody edits it from the app. `settings.yaml` is the operator's: `theme`, `default_model`, `agents.harness`. The UI and the desktop app edit it through `PUT /settings`, which validates the whole document, writes the file, and publishes the `settings` event. Every window follows the event, so a theme change applies at once. A hand edit shows on the next `GET /settings`.

A theme is one `ThemePalette`: ten UI colours and a `terminal` block with the foreground, background, cursor and the 16 ANSI colours. The built-ins (`light`, `dark`, `rainbow`) are JSON files in the protocol package, so the web UI and the desktop app share one definition. A user palette is `~/.spinner/themes/<name>.json`. `GET /themes` lists the built-ins and the valid user files, and names each invalid file with its missing keys. The UI maps the palette onto CSS variables and hands the `terminal` block to xterm.js. The reason for palette files over CSS: an operator writes one JSON file and both the page and the terminal follow it. [DAEMON_API.md](DAEMON_API.md#settings) has the shapes.

### Usage sampling (packages/daemon/src/stack/usage.ts)

The operator asked how much each session costs the machine. A sampler runs every 5 s while at least one stack is up or starting, one sample in flight at a time. It stops when no stack is up and wakes after a job or a stack change. One sample runs three commands. `docker ps` with the compose labels maps containers to a session and a service. `docker stats --no-stream` reads every container. `ps -axo pid,ppid,rss,%cpu` lists every process. A host service's numbers are the sum over its process tree, from the pid in `stack/pids/<name>.pid` down. The sample lives in the daemon's memory, never in `session.yaml`.

The view carries the last sample as `stack.usage` and `services[].usage`. `GET /usage` and the `usage` event carry the machine line (total and available memory, cpu count, load) and every up stack with its services. The UI shows the stack line on each session card, the machine line in the context bar, and six columns in the `services` view. The reason for one sampler over per-request probes: `docker stats` takes about a second, and every open window would otherwise run it. [DAEMON_API.md](DAEMON_API.md#resource-usage) has the fields.

### The lead's subagents (packages/daemon/src/agents/subagents.ts)

A lead whose pi has pi-subagents starts child agents inside its own pi. The daemon gives the lead a run directory under the session (`PI_SUBAGENTS_TEMP_ROOT=<session>/egm-runs`), reads the status files pi-subagents writes there, and shows each step as a row under `Subagents` in the Agents view. The cost ledger prices each step's transcript through the same files, so a subagent's spend is in the session's cost. The lead starts without the `subagents_enable` gate.

Spinner ran Google's Elephant-Goldfish Model (EGM) as a lifecycle until 2026-11-23 and handed its skills to every lead until 2026-11-30. Both are removed: the operator keeps the skills as plain pi skills, outside Spinner. `<home>/egm/` stays on disk; the run directory keeps its name because sessions on disk have it.

### Plugins (plugins/)

An integration is a plugin: a package under `plugins/` that the daemon, the UI build and the fixture find by themselves. The base names none. The seam, the data rule and a release without a plugin are in [PLUGINS.md](PLUGINS.md).

### Storage

Files, no database. Every session is a directory of YAML, Markdown and JSONL under `~/.spinner/sessions/` ([layout](SESSION_PROTOCOL.md#where-everything-lives)); the daemon's only state is process handles and an in-memory index it rebuilds from the tree at start. Reasons: an agent reads and writes the same files with its ordinary tools; a person can `cat`, `grep` and `git`-archive a session; the pi transcripts are already JSONL files; there is no migration tooling beyond the `version` field; and a crashed daemon loses nothing.

What a database would buy, and when to add it: queries across hundreds of sessions (history, cost per week, average time in *peer-review*), multiple operators sharing one daemon, or a remote daemon. The answer then is a SQLite file under `~/.spinner/` used as an **index** that can be deleted and rebuilt from the files, never as the source of truth. Pi Durable's own storage (SQLite or JSONL) fits the same rule if it becomes the runtime.

### Configuration layers

Spinner is generic; your workflow is configuration. Settings merge in this order, later wins:

1. Built-in defaults: a plain GitHub repo, no bots, no Slack, pi as the harness.
2. `~/.spinner/config.yaml`: your defaults for every project.
3. The project's `spinner.yaml` (`harness:` and `pipeline:` blocks), found in the repo, in `local/`, or in `~/.spinner/projects/`.
4. `spinner new --set key=value` for one session, recorded in `session.yaml`.

The public repo contains only layer 1 and the `examples/` stacks. Layers 2 to 4 are on your machine.

### Git hygiene

Nothing private can reach the public repo by accident:

- Live sessions are under `~/.spinner/`, outside every repository.
- Each worktree's `.spinner` symlink is listed in that repo's `.git/info/exclude`, which is per-clone and never committed.
- A Spinner checkout ignores `.spinner` and `local/` through `.gitignore`; `local/` is where private stack specs live.
- `examples/sessions/` holds templates. Running one copies it out to `~/.spinner/sessions/`; transcripts never exist inside the repo.
- `spinner doctor` (planned for M2; today `spinner new` does the first check) refuses a `~/.spinner` that sits inside a git repository and warns if a worktree contains session files.

### Stack runner (packages/daemon/src/stack)

A project's stack spec is one `spinner.yaml`, and the project can travel: `projects-export.ts` writes a project as one file with git URLs and `${REPO_<KEY>}` in place of this machine's paths, `projects-import.ts` makes such a file an ordinary project under `<home>/projects/` (it reads the file and lists its commands first, then finds or clones the repos, and writes the file with this machine's paths), and `projects-check.ts` says what the machine lacks for a project and runs the fix of a line. The loader expands `${REPO_<KEY>}`, so the sessions and the runner see a spec like any other. See [Sharing a project](STACK_SPEC.md#sharing-a-project).

One `docker compose` project per session, generated from the stack spec the session runs from ([STACK_SPEC.md](STACK_SPEC.md)): its copy of the project's `spinner.yaml`, or, for a session with no project, the session's own stack spec. Source code is bind-mounted from the session's worktrees so dev servers hot-reload; dependencies live in named volumes keyed by lockfile hash so sessions with the same lockfile share an install.

**Four nouns.** A project is a codebase the operator comes back to: it owns the repos, the project's stack spec, the accounts, `requires` and the pipeline, and has many sessions. A stack spec is the text that says what must run; a project owns one, or one session does. A stack is the running instance of one stack spec for one session. A session is one unit of work: agents, files, changes and at most one stack; it belongs to no project or to one. A pull request needs a repo, and a repo belongs to a project, so a session with no project has no worktree, no change and no pull request.

**A session's own stack spec** (`session-spec.ts`). A session with no project can hold a stack spec in `<session>/stack/spinner.yaml`, the file where a project's copy lives. It is written through `PUT /sessions/:dir/stack-spec` and checked against a subset of the format (`session-stack-spec.ts` in the protocol): services with no `repo`, and no key a project owns. The daemon adds `name`, `base` and an empty `repos`, so the file is a whole stack spec and the runner, the view, the observer, the logs and the usage sampler read it as they read a copy. The one rule in code is that the stack spec is the session's own when `session.project` is unset. Such a service runs from the session's `artifacts/` directory: a host service in `artifacts/<workdir>`, a container with `artifacts/` mounted at `/app`. It has no database, no built image and no dependency volume; those need a project.

**No host ports per service.** A single Traefik container (`spinner-proxy`) listens on `:80` and routes by hostname using Docker labels that the runner puts on every service:

```
admin.refunds.acme.localhost     admin.s17.localhost     → spinner-s17 / admin:5173
web.refunds.acme.localhost       web.s17.localhost       → spinner-s17 / web:5173
api.refunds.acme.localhost       api.s17.localhost       → spinner-s17 / backend:3000
temporal.refunds.acme.localhost  temporal.s17.localhost  → spinner-s17 / temporal:8233
```

Each service has two addresses and both are routed: the readable one, with the session's short name and its project, and the one with the session's id ([STACK_SPEC.md](STACK_SPEC.md#addresses)). The names of the routers, the compose project, the network and the route file keep the id.

This solves three things at once: port collisions vanish (only Traefik binds a host port); **cookies stop colliding** (browsers scope cookies by host, not port, so two branches on `localhost:3000` and `localhost:3001` share a cookie jar and log each other out; `admin.s17.localhost` and `admin.s18.localhost` do not, and neither do `admin.refunds.acme.localhost` and `admin.exports.acme.localhost` for a cookie with no `Domain`; checked on 2026-10-27 with two sessions of a stack whose auth service is shared: each origin keeps its own token); and URLs become predictable enough to put in agent briefs and PR descriptions. Traefik middleware also strips `X-Frame-Options` / `frame-ancestors` from any service we want to embed, so third-party UIs like Temporal's work in a preview without changes.

`*.localhost` resolves to loopback without configuration in Chromium and Firefox. Safari and `curl` use the system resolver, which on macOS does not resolve subdomains of `localhost`; `spinner doctor` offers to add `/etc/hosts` entries per session (or a `dnsmasq` resolver) for those.

**Signing in to previews.** A service with a `login` gets one more route in the session's file-provider config: `Host(<service host>) && PathPrefix(/__spinner/)` goes to the daemon at `host.docker.internal:<the daemon's port>`, with a priority above the service's own route. The port is the one the running daemon listens on (`spinner up` from the CLI reads it from `config.yaml` and `SPINNER_PORT`). The sign-in page is served there, not on the daemon's own address, because it must run in the app's origin: only a page of that origin can read the app's login form in a frame, fill it and press the button, and the cookie or token the app then stores is the app's own. So the same address works in a browser tab, in a frame of the UI and in the desktop app's native view, with no code in the desktop app and no knowledge of the app's tokens. The route is written by `write_session_routes`, at `up` and again, idempotently, by the first sign-in request of a stack that was up before: the proxy watches its directory and takes the file by itself, and the request waits, at most 6 seconds, until the proxy answers the sign-in path. `accounts` and `login` are the one part of a spec that a session reads from the project's file as it is now (`preview-login/live.ts`), not from its own copy: a sign-in rule changes how a page is filled, not what the stack is, so it must reach a session that has been up for weeks. The values live in `accounts.ts`, the one module that reads `<home>/accounts/<project>.json`; the page, its token and its routes are in `preview-login/`. See [STACK_SPEC.md](STACK_SPEC.md#signing-in-to-previews) and [DAEMON_API.md](DAEMON_API.md#signing-in-to-a-sessions-previews).

**Database.** Default: one shared `spinner-postgres` container holding a seed **template database** (`<project>_seed`, built from migrations + fixtures or a scrubbed dump by `spinner seed rebuild`). `spinner up` runs `CREATE DATABASE spinner_s17 TEMPLATE acme_seed`, which is a file copy and takes seconds. Each session's services get their own `DATABASE_URL`; branch migrations only touch that database. Fallback: a Postgres container per session from a prebuilt image whose data directory already contains the seed, for branches that need a different Postgres version or extension.

**Temporal.** One dev server per session (`temporal server start-dev`) as a compose service, UI exposed at `temporal.<id>.localhost`. Not shared across sessions: workers from one branch must never pick up tasks queued by another.

**Targets.** `spinner up` warm in under 15 s, `down` in under 5 s; `close` removes containers, volumes and the session DB. Compose healthchecks drive the UI: a preview stays grey until its service is healthy.

Where agent tools run: on the host, in the worktree, in v1. v2 adds an optional `workspace` service in the compose project (pi publishes a Dockerfile recipe) so an agent's shell runs inside the session's network with no host access, with provider keys injected per container or substituted by a proxy such as Docker Sandboxes.

### Web UI (packages/ui)

React + Vite, served by the daemon at `http://localhost:7777`. The window is one level
(`route.ts`; [DESIGN.md](DESIGN.md#the-window)): the list of sessions at its edge, and
beside it one work area that shows Home, a session or a page. The address is the hash.
`#/new` is Home, the start box of a new session. An address without a place (no hash, `#`
or `#/`) is a launch: it shows the session the operator opened last, and Home when there is
none. `#/projects`,
`#/settings`, `#/archive/<dir>` and `#/<plugin page>` are pages. `#/s/<dir>` is a session,
and `#/s/<dir>/prs/<change>` and `#/s/<dir>/file/<path>` open its PRs panel or its Library.

A session's work area is a dock tree (`packages/ui/src/dock.ts`): splits of rows or
columns, and tab groups. Six panels each exist at most once: `agents`, `library`,
`services`, `prs`, `previews`, `terminal`; the further Terminal panels and the panels of
the plugins join them. The tree holds the open ones only. A closed panel is opened from
the Layout menu's Panels list, in the group where it last was or as a tab of the largest
group, or from the New tab that a group's `+` opens, in that group (`new-tab.ts`). A move re-attaches the panel's host; the panel is not rendered
again, so a draft and a scroll position survive a move, a close, a layout change and a
trip to Home or a page, which covers the dock and does not unmount it. The creating view
of a new session replaces the agents panel's content; Home and an archived session's page
show in the work area. The current dock state (version 4: tree, maximized,
minimized, lastPlaces) is in `localStorage` (`spinner.dock.v1`). A version-2 state is
from before the pages left the dock and a version-3 state from before the sessions drawer:
`projects`, `settings`, `tickets` and `sessions` are dropped from it and the rest of the
tree is kept at its proportions, and a tree that held nothing else becomes the default
(`withoutRetired`). Their `sideHidden` flag is not read. A revision-1 five-panel tree and
the older three-pane record load as the default tree at their widths. Named layouts in
`settings.yaml` store that dock state in `tree` and are read the same way; an old
`{ root }` entry still loads.

The list of sessions is not a dock panel. It is the window's drawer
(`packages/ui/src/drawer.ts`, [DESIGN.md](DESIGN.md#the-window)): a column of the
window's grid beside the dock, a 36 px strip that pulls out into the list. `Cmd+B`
toggles it. Its choice (open, width, side) is in `localStorage` (`spinner.drawer.v1`).
The dock area gets narrower when it opens and announces its new frames, so the desktop
app's native preview follows; a move to the other edge is announced too.

Three panels from the sketch:

- **Sessions / board** (left): every session with its pipeline stage, its `needs_human` line, and badges (stack up/down, agents working/blocked, checks, open bot/human threads, queue position). Sorted so sessions waiting on you are on top. `new session`. The same data is `spinner board` in the terminal.
- **Activity feed** (bottom of the middle panel): pipeline transitions and notifications across all sessions ("s17: review bot posted 4 comments", "s14: popped out of queue, rebasing", "s12: merged"), so you never have to visit a tab to learn something changed.
- **Context tab** (per agent): the agent's context chain (user, session, repo, directory files), each editable, with git-tracked files marked; the loaded skills and commands with their paths.
- **Agents** (middle): one tab per agent, chat transcript rendered from pi events (text, tool calls with collapsible output, cost), prompt box, `create PR / run local / stop local`, a mission panel showing `MISSION.md` with the Roster highlighted and the operator's sections editable in place.
- **Previews** (right): tabs for admin / web / api / temporal, each an embedded view of that session's hostname, with open-in-new-window, reload and a "report to agent" button that drops the current URL and a screenshot into a message.

Everything in the UI is driven by daemon events; the UI holds no state the daemon does not.

## Web app vs desktop app for the embedded previews

Both shells give you the thing you asked for: sidebar, agent chat and running previews in one encapsulated window per workbench, with each session's stack reachable at its own hostnames. They differ in how the previews are embedded and what you can do with them.

**Web app (browser tab, or Chrome's "Install app" for a standalone window).** A preview is an `<iframe src="http://admin.s17.localhost">`. Nothing special is needed for your own apps; for anything that sends frame-blocking headers, Traefik strips them. Devtools work on iframes. The limits are browser policy: the Spinner page cannot read the iframe's console or network log (cross-origin), and the preview's login cookies are "third-party" from the Spinner page's point of view, so they work in Chrome with default settings, in Firefox (partitioned, but consistently), and not in Safari, which blocks them. Practical answer: use Chrome, which is where you already live.

**Desktop app (Electron).** `pnpm --filter @spinner/desktop install-app` builds an unsigned `Spinner.app` and copies it to `~/Applications`. The operator opens it from the Dock or Spotlight, not from a terminal. A preview is a `WebContentsView` placed inside the window. It is a top-level page, so frame headers and cookie policy do not apply at all, and each session can get its own cookie jar via a `partition`. The real gain is what the daemon can do with it: capture the preview's console errors and failed requests and hand them to the agent automatically, take a screenshot on demand and attach it to a message ("this is what I see at /refunds"), pop a preview out into its own native window on another monitor, and open per-preview devtools. The costs are packaging, signing and notarization on macOS, auto-update, and a second process model that contributors have to understand. Tauri is lighter but its multi-webview support is still behind an unstable flag, so Electron is the safer pick when the time comes.

**Screenshots for agents (2026-12-04).** The daemon now takes a screenshot on demand, without the desktop app. An agent calls the tool `screenshot`; the daemon opens the page in a headless Chromium-family browser that is already on the machine and drives it over the DevTools protocol. The browser runs on its own profile under `<home>/browser/`, on `--remote-debugging-pipe` and never on a port. One browser serves the daemon: it starts at the first picture and closes after 60 s without one, and when the daemon stops. `SPINNER_BROWSER` names the browser's binary, and `SPINNER_BROWSER_IDLE_SECONDS` changes the 60 s. Each picture is a new page in its own browser context, closed after it. The capture sits behind one interface, `shoot(request)`, in `packages/daemon/src/shots/engine.ts`; the browser module is its one implementation. [DAEMON_API.md](DAEMON_API.md) has the route, and [SESSION_PROTOCOL.md](SESSION_PROTOCOL.md) says where the pictures go.

**Recommendation.** Web first, built so the Electron wrap is a thin shell. The UI is a pure web app that talks only to the daemon; the preview component is the one place that knows whether it is an iframe or a `WebContentsView`. Milestone M3 ships the web UI; M4 adds the Electron wrapper and the console/screenshot-to-agent feedback loop, which is the feature that makes the desktop version worth its weight.

## Repository layout

```
spinner/
├── packages/
│   ├── protocol/       shared types: session.yaml schema, events, REST/WS API, spinner.yaml schema
│   ├── daemon/         spinnerd: sessions, agents, stack, git, API
│   ├── cli/            spinner
│   ├── pi-extension/   loaded into every pi agent
│   ├── ui/             React app
│   └── desktop/        Electron wrapper (M4)
├── plugins/            integrations, each a package the base finds by itself (PLUGINS.md)
├── docs/
├── sessions/           dogfood sessions used to build Spinner (committed as worked examples)
├── examples/
│   ├── sample-stack/   tiny api + web + Postgres anyone can run; the CI vehicle for the stack runner
│   └── sessions/       dogfood session templates (s001, s002), copied out to ~/.spinner to run
├── local/              gitignored: private stack specs (local/<project>/spinner.yaml)
└── tools/              doc-metrics.py and other repo tooling
```

pnpm workspace, TypeScript throughout, Node 24, Vitest. Docker Desktop (or OrbStack) is a hard requirement for stacks; `gh` for PRs; `pi` installed globally or vendored as a dependency.

## Event model

One event bus in the daemon; the UI and CLI subscribe over WebSocket.

```
session.created  | session.updated | session.closed
pipeline.updated (stage, needs_human, per-PR facts) | pipeline.transition (from, to, why)
pr.updated       (repo, number, state, checks, threads, review, queue)
threads.updated  (repo, number, opened[], resolved[])  | queue.popped (repo, number, reason)
slack.activity   (post, author, kind: reply | mention | reaction)
agent.spawned    | agent.event (pi JSON event passthrough) | agent.settled | agent.exited
stack.state      (per service: starting | healthy | unhealthy | stopped) | stack.log
mission.changed  (section diff, author) | inbox.message
usage            (machine, every up stack and its services; once per sample)
settings         (the whole settings document, after a PUT)
project.renamed  (from, to, and the path of the project's file before and after)
```

`agent.event` is pi's own JSON event stream forwarded untouched, so the UI renders exactly what a pi TUI would and nothing is lost in translation.

## Decisions so far

- Plain files for all session state; the daemon is stateless apart from process handles.
- The pipeline stage is derived from collected facts, never set by hand; `needs_human` is a single line per session and the board sorts by it.
- GitHub via `gh api graphql` polling first; webhooks optional later. Bot vs human review threads are told apart by author login.
- Slack is read-only except `spinner post`, which posts only after you confirm the composed message.
- Whether the lead may resolve a human reviewer's thread is configuration (`threads.resolve_human`). Design questions get flagged, not argued.
- Files, no database. A SQLite index is allowed later only as a rebuildable cache.
- The core (sessions, worktrees, stacks, agents, mission, previews) is generic. The pipeline tracker is configuration with plain-GitHub defaults. Private config lives in `~/.spinner/` or `local/`, never in the repo.
- Your harness configuration is inherited: pi runs with your agent directory, so your skills, extensions and `AGENTS.md` apply.
- No operator gate stands between green checks and the review: the verify tick and `spinner approve` were removed on 2026-11-30 (the tick gated nothing since 2026-11-17; no session ever used approve). `land` is the operator's.
- No stage waits for a bot re-review; new bot threads re-enter *fixing* whenever they appear.
- One `pi --mode rpc` subprocess per agent; the daemon holds the transcript and the tab is a chat (2026-11-23; the pseudo-terminal harness was removed). The adapter interface is kept narrow so another harness can be added.
- The daemon's configuration and the operator's preferences are two files; the app edits only the second.
- Resource usage is sampled by the daemon, kept in memory, and pushed on the bus; nothing is written to the session.
- Hostname-per-service-per-session behind one Traefik, no host ports per service.
- Shared Postgres with template-database clones by default; per-session Postgres as the escape hatch.
- Temporal per session, never shared.
- Web UI first; Electron wrapper later; the UI never talks to anything but the daemon.
- TypeScript monorepo.

## Open questions

- Frontends that bake the API URL at build time: do admin and web read `API_URL` at runtime in dev? If not, each session needs its own build or a runtime config shim.
- How big is the seed? Template cloning is fast up to a few GB; past that, a prebuilt per-session image or a ZFS/overlay snapshot approach is better.
- Does the backend need any other services (Redis, queues, S3-compatible storage) per session?
- Agent transcripts in the session directory contain code and possibly secrets from tool output. Archive policy on `close`?
- Model routing: fixed model per agent tab, or let the brief pick (cheap model for review agents)?
- For the example team's approval action: does it re-run on every `pull_request_review` only, or also on `synchronize`? Decides whether a rebase shows `approval_check: pending` immediately or only after the next review event.
- Does that action identify "the person who instructed the bot" from the PR body or from the bot's own session? For adopted bot PRs the tracker assumes `owner_login`.
- Slack permissions: reading the channel of the Slack posts needs a user or bot token with `channels:history`; which one is acceptable?
- Does pi reload context files in RPC mode without a restart? If not, the daemon restarts the process between turns after a *Context* edit.
- Codex and Cursor: do they read `AGENTS.md` from directories above the git root? If not, the session file must be linked into the worktree instead (gitignored).

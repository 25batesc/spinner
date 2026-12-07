# Plugins

A plugin adds an integration to Spinner without a change to the base app. The base app is
the packages under `packages/`. A plugin is one package under `plugins/<id>/`. This is the
guide for a person who writes one.

Two plugins ship with Spinner: `plugins/linear/` (`@spinner/plugin-linear`) and
`plugins/aws/` (`@spinner/plugin-aws`). Each one's own README says what it does.
`examples/plugins/hello/` is a small plugin to copy.

## What a plugin is in 1.0

- **A package in the checkout.** The daemon and the UI find a plugin by its directory,
  `plugins/<id>/`. There is no install at run time, no registry and no download. To add a
  plugin, put its directory there and build. To remove one, remove the directory.
- **Trusted code.** A plugin's daemon half runs inside the daemon with the daemon's full
  rights: your files, your `gh` login, your network. Its UI half runs inside the app's
  page. Spinner does not sandbox a plugin. Read a plugin before you add it, as you read
  any code you run. A poll round hands a plugin `round.gh`, which is your own authenticated
  `gh`. The rule for a plugin: it makes read calls with it in a round. It writes to GitHub
  only when that write is its purpose and the operator turned it on.
- **Optional.** The base names no plugin and runs without any. A plugin is off or on by one
  switch, and it ships off. A plugin that fails is listed as failed while the daemon runs
  on.
- **Built for one plugin API.** A plugin states the version it was built for. See "The
  public surface".

## The 10-minute path

```sh
tools/new-plugin.sh greeter      # copies examples/plugins/hello to plugins/greeter
pnpm install && pnpm -r build
```

1. Restart the daemon. Open Settings › Integrations. `Greeter` has a row, switched off.
2. Switch it on. The foot of the sessions list gets its page. Inside a session the Layout
   menu gets its panel, which shows the session's note.
3. Read `plugins/greeter/README.md`. It walks through each file in the order to write it.
4. For UI work without a daemon: `pnpm --filter @spinner/ui fixture`, then
   `pnpm --filter @spinner/ui dev`.

The script takes an id of lower-case letters and digits. `tools/check-plugin-template.sh`
runs this path in a temporary copy of the checkout and calls the new plugin on a daemon
over an empty home. A plugin copied by hand must also change `../../../` to `../../` in
its two tsconfig files, because the example sits one directory deeper.

## The parts of a plugin

| Part | Entry | Runs in |
|---|---|---|
| manifest | `package.json`, key `spinner.plugin` | read by the daemon, the UI build and the fixture server |
| `protocol/` | the plugin's own choice | its types and pure rules, shared by its other parts |
| `daemon/` | `daemon/index.ts`, built to `dist/daemon/index.js`, export `plugin` | the daemon (Node) |
| `ui/` | `ui/index.ts`, export `plugin` | the web UI (React), as a chunk of its own |
| `fixture/` | `fixture/index.ts`, export `plugin` | the UI's fixture server, for UI work and screenshots |

The manifest:

```json
"spinner": { "plugin": {
    "api": 1,
    "daemon": "./dist/daemon/index.js",
    "fixture": "./fixture/index.ts",
    "default_enabled": false
} }
```

The plugin's **id** is the `id` its daemon half and its UI half export: lower-case letters,
digits and dashes, at most 32. It is the key the plugin owns in three files and the segment
of its routes. It cannot be a key the base uses in `session.yaml`.

## Discovery

- **Daemon.** At start the daemon lists `plugins/*/package.json` of its checkout, at most
  16, and reads no other directory. A package with `spinner.plugin.daemon` is a plugin.
  The daemon imports that file and reads its `plugin` export.
- **UI.** Vite finds `plugins/*/ui/index.ts` at build time (`plugin-loader.ts`), and the
  manifest beside it. `main.tsx` loads every chunk before the first render.
- **Fixture.** The fixture server lists the same packages and imports
  `spinner.plugin.fixture` of each.

All three refuse a plugin whose `api` is not theirs, in one sentence:
`Plugin greeter was built for plugin API 2; this Spinner has 1.` The daemon lists it as
`failed` in `GET /integrations`. The UI and the fixture say it on the console and run
without it.

## The switch

Every plugin is switched by `integrations.<id>.enabled` in `settings.yaml`. The base owns
that key and reads it. While the key is absent, the switch is the manifest's
`default_enabled`, which is `false` when not stated.

A bundled plugin ships switched off. `plugins/linear` states `default_enabled: false`, so a
fresh install has no Linear until a person switches it on in Settings. A home whose
settings say `enabled: true` stays on, and one that says `false` stays off.

The base draws the plugin's row in Settings › Integrations: its label, its one status line
and the switch. A plugin draws no switch and has no rule of its own for on and off.

While a plugin is off, the base calls none of its hooks and draws none of its slots:

- no poll work, no slice on a session or a project, and so no badge and no search word;
- no line of a project's check, no variable and no prompt line for an agent, and no check
  of an agent's `bash` commands;
- its session routes answer 409 and `<Label> is off. Turn it on in Settings › Integrations.`,
  and its project routes answer 404;
- its section leaves each project's page;
- its dock panel is not drawn and leaves the New tab and the Layout menu, and its page
  leaves the foot of the sessions list;
- its row in Settings shows the label and the switch, and no status line.

Nothing else says that the plugin is off. Its data stays in the files. Switched on again,
it continues from them, and its panel shows again where it was: the stored layout keeps
it while the plugin is off.

A plugin that failed to load has its row with the failure sentence and no switch.

## The data rule

A plugin owns the key named by its id, in three files:

| File | Key |
|---|---|
| `session.yaml` | `<id>` at the top level |
| `settings.yaml` | `integrations.<id>`, apart from `enabled`, which is the base's |
| a project's `spinner.yaml` | `<id>` at the top level, and `pipeline.<id>`, the older place |

So a plugin's id cannot be a key the base has at the top of `spinner.yaml` (`name`, `base`,
`repos`, `services`, `database`, `proxy`, `accounts`, `pass_env`, `harness`, `pipeline`,
`requires`, `files`, `designs`). The host refuses such a plugin, as it refuses an id that
is a key of `session.yaml`.

A plugin also has one file of its own, outside the sessions:

| File | What it is |
|---|---|
| `<home>/plugins/<id>/state.json` | the plugin's store: one JSON document, read and written with `ctx.store` |

`ctx.store.dir()` answers the directory of that file, `<home>/plugins/<id>`, made with mode
0700 when the plugin asks. It is for a file that a program outside the daemon reads by its
path. The plugin bounds what it puts there and keeps its own data in the document.

The store is for what must outlive a session, for example work that waits after its session
was archived. It is one document of at most 1 MiB (`PLUGIN_STORE_BYTES_MAX`), and the plugin
bounds what it puts in it. The base writes it to a temporary file and renames that, so a
crash leaves the old document or the new one. The directory is made on the first write,
with mode 0700. A read answers the empty document when the file is absent. A file that does
not parse is renamed to `state.bad-<time>.json` beside it, the log says so once, and the
read answers the empty document. A daemon without the plugin never opens the directory, so
the file waits there untouched.

**A plugin's project block is read from the project's current spec.** `ctx.spec_block`
answers `pipeline.<id>` of the project's `spinner.yaml` as the file is now. A session keeps
a copy of the spec from the day it was made. A plugin's block is the project's policy. So a
change to the project's file holds for every session of the project at the next round. The
session's copy is read only when the project or its file is gone or does not load. The log
says so once per session. A session that names no project reads its copy. In a poll
round the base reads each spec file once, whatever the number of sessions and plugins.

**A plugin's own top-level block of `spinner.yaml`.** The key `<id>` at the top of a
project's file is the plugin's. The loader keeps it, the project's page shows it with the
file, and export writes it out. Two points read it:

- **`check_project_block(block, spec)`.** The loader calls it for a file that has the
  block, while the plugin is on. `spec` is the file's `name` and the keys under `repos`.
  The plugin answers its problems, each `{ path, message }`: `path` is inside the block,
  and `message` is a sentence that names the key, in the loader's own style. The base
  adds the line of the file. At most 20 problems of 300 characters
  (`PLUGIN_BLOCK_PROBLEMS_MAX`, `PLUGIN_BLOCK_PROBLEM_CHARS_MAX`). A hook that throws is a
  problem of the block. While the plugin is off, and in a Spinner without it, the block
  is carried and not checked.
- **A problem is flagged, and the project loads.** A problem in a plugin's block never
  fails the load: the project is listed, opens, starts sessions, and its agents get what
  they got before. A problem in a key of the base fails the load as before. The base
  carries the problems with the project, as `block_problems` of its row and its page
  (`ProjectView`), each `{ plugin, message }` with the line in the message. It shows them
  as warnings: once at the top of the project's page, and as the line `<id>.block` of the
  project's check, which `spinner project check` prints.
  So a plugin's check line cannot have the id `block`. An import of the file is not
  refused, and an export keeps the block as it is.
- **`ctx.project(name)`.** A project the daemon lists, by its name: the name, the path of
  its file, the plugin's block as parsed, `problems` (what the plugin's own check
  answered for that block, each with its line; empty for a block that is fine), and the
  repos, each with its key, its path made absolute and its base branch. Null for an
  unknown project and for a file that does not load. The plugin refuses the work that
  needs the block while `problems` is not empty, and says them in its refusal; what
  needs no block goes on.

The base is the only writer of the three files. **A plugin never opens them.** It reads its
block through the context and stores it with `ctx.write_block`. The base never reads inside
a plugin's key. It hands the block over as parsed JSON (`PluginJson`), and the plugin
checks it. A person can edit the files, so a reader takes what is there and does not throw.

The base carries every key it does not own. This holds with the plugin absent, off or
failed, and for a key no plugin claims:

- **`session.yaml`.** Every write reads the file again and writes the other keys back as
  they are. A session held in memory cannot overwrite a plugin's block.
- **`settings.yaml`.** `GET /settings` answers the base's keys and the blocks of the loaded
  plugins. `PUT /settings` replaces those and writes back what else the file holds. A `PUT`
  body that names an unknown key is refused.
- **`spinner.yaml`.** The daemon writes a project's spec only as the text a person or an
  agent sent.
- **Schemas.** `packages/protocol/schema/` describes the base's keys only. A plugin keeps
  the schema of its blocks in its own directory.

## The daemon half

A plugin exports one `DaemonPlugin` (`packages/protocol/src/plugin.ts`). The base calls
`start(ctx)` once, and the plugin answers the hooks it has. Every hook is optional.

| Point | Who calls it, and when |
|---|---|
| `env` | the host, at start: the variable names the plugin reads. It gets no other. |
| `check_settings(block, source)` | `settings.ts`, on each read and each `PUT` of the settings: the plugin's own keys to store, or the problem |
| `start(ctx)` | `start_daemon`, once |
| `after_pr_sync(round)` | the poller, at the end of each round, after GitHub was read. `round.dirs` lists the sessions; `round.gh(args)` is the round's `gh` |
| `routes` | `create_app` mounts them under `/sessions/:dir/<id>/`; a request calls `handle` |
| `integration_status()` | `GET /integrations`, which Settings reads on each visit |
| `session_view(session)` | `build_session_view`, for each session's view and each event that carries one |
| `project_summary(block, project)` | `projects.ts`, for each project's row and page. `project` is its name and the path of its file |
| `project_routes` | `create_app` mounts them under `/projects/:name/<id>/`; a request calls `handle` |
| `project_checks(project)` | the project's check of the machine, each time it runs: the plugin's lines |
| `agent_env(session, inherited)` | the harness, at each start of an agent: the variables to set and to unset |
| `agent_env_required` | read with `agent_env`: true stops the start of an agent whose variables could not be set |
| `check_project_block(block, spec)` | `projects.ts`, for each listed project whose file has the plugin's block: its problems, which the base flags |
| `approval_answered(approval)` | the approvals store, once for each approval the plugin asked |
| `tools` | the session's view lists them; `POST /sessions/:dir/plugin-tool` calls `run` |
| `prompt_lines(session)` | `build_session_view`: lines of the prompt of the session's agents |
| `bash_guard` | the host, for a `bash` command of an agent that matches the guard's trigger |
| `rename_blocker(project)` | the rename of a project, before it writes, and `GET /projects/:name/rename`: a sentence, or null |
| `project_renamed({ from, to })` | the rename of a project, after the base wrote its own files: the plugin moves what it keeps |

The context is what a plugin has of the daemon. Every member is bound to the plugin's key:
`env`, `log(line)`, `settings()`, `sessions()`, `session(dir)`, `write_block(dir, block)`,
`spec_block(session)`, `project_summaries()`, `store`, `project(name)`, `jobs`, `approvals`
and `notify(session, text)`. The reference at the end says what each answers.

A route answers an error sentence, or names a session. The base then answers that
session's view and tells the open windows, as its own routes do.

### A project: routes and check lines

- **`project_routes`.** `GET`, `POST` and `DELETE` under `/projects/:name/<id>/`. The base
  finds the project first and answers 404 for an unknown one. The route gets
  `request.project`: the name and the path of its file. It answers an error sentence or
  `{ status: 200, body }`. `body` is the plugin's own JSON. The routes pass the same
  gate as every route of the daemon. A plugin whose id is a segment the base has under
  `/projects/:name/` (`spec`, `export`, `check`, `accounts`, `inspect`, `rename`) cannot
  have one.
- **`project_checks(project)`.** At most 8 lines (`PLUGIN_CHECKS_MAX`), each
  `{ id, name, help?, look, fix? }`. The base appends them after its own lines and the
  `requires` lines, under the id `<plugin>.<id>`. It shows them in `This machine` on the
  project's page and in `spinner project check`. `look` runs when the check runs and can
  start a command; a `look` that throws is a line that is `unknown`. A fix runs as the
  base's `fix` job, with the job's 30 minutes, and writes to the job's log. The id is 1 to
  40 lower-case letters, digits and dashes. The base cuts a name and a fix label to 80
  characters, a help to 400 and a detail to 4096. A plugin that answers more lines, an id
  that is not one, or the same id twice adds no line, and the log says why.

### A project is renamed

The operator can rename a project ([DAEMON_API.md](DAEMON_API.md#a-projects-rename)). A
plugin that keeps anything by a project's name has two hooks for it.

- **`rename_blocker(project)`** answers one sentence when the project must not be renamed
  now, else null. The base asks it for the list of what blocks and again before it writes.
  It answers from what the plugin holds. It does not wait for a process or the network:
  the base asks, checks and writes in one stretch. A sentence is cut to 400 characters
  (`PLUGIN_RENAME_BLOCKER_CHARS_MAX`). A hook that throws blocks the rename.
- **`project_renamed({ from, to })`** tells the plugin that the project `from` is `to`. The
  plugin moves what it keeps by the name, in its store and in memory, before it returns.
  The hook is synchronous. A throw undoes the whole rename, and the refusal names the
  plugin; the plugin then holds what it held before the call. When a later write of the
  same rename fails, the base calls the hook again with the names swapped.
- **A session's block needs nothing.** The base rewrites `project` in `session.yaml` and
  carries the plugin's block as it is.
- **A default that follows the name.** A plugin that derives a name from the project's
  name blocks the rename until the value is written down. The AWS plugin does so for
  `aws.prefix`, which names the cloud stacks.

**A plugin that is off is not asked and not told**, as for every hook. Its store would
keep the old name. So the base refuses the rename while a plugin that has
`project_renamed` is switched off and its stored document holds the project's name. The
blocker says to switch the plugin on. The base searches the document as text, so a name
that is part of another word can block too; with the plugin switched on, the rename runs.
This was chosen over a move at the next switch-on: nothing waits in a file to be replayed,
and nothing is lost.

### An agent: variables, prompt lines and a `bash` guard

These three points change what an agent has or can do. The base bounds each one hard.
The plugin's row in Settings shows what it added. It names the variables and never shows
a value. It shows the prompt lines with their size, and it says that the plugin checks
commands.

- **`agent_env(session, inherited)`.** Called at each start of an agent of a session: the
  lead and each worker, a resume and a restore too. `inherited` is the names of the
  daemon's variables the agent would get, without the values. The plugin answers
  `{ set, unset }`. The base removes `unset` from what the agent inherits and then adds
  `set`. It refuses a name that starts with `SPINNER_` or `PI_` in either list. In `set` it
  also refuses any name that `is_secret_name` accepts: a plugin hands an agent no secret. At most
  16 names in `set` and 64 in `unset`; a name has at most 64 characters and a value 1024.
  An answer the base refuses is applied in no part. A hook that throws, or a refused
  answer, does not stop the start. The agent starts with the base's environment. The log
  says so, and the plugin's row shows the reason.
- **`agent_env_required: true`.** A plugin for which that is unsafe marks the hook as
  required. Then a hook that throws, or an answer the base refuses, stops the start: the
  agent does not start. The spawn fails with one sentence, `The <Label> plugin could not
  set the variables of <agent> (<reason>), so the agent was not started.` It shows where a
  failed start shows: the job's error for the lead of a new session, the answer of the
  route for a worker and a resume, the daemon's log for a restore after a restart. The
  plugin's row in Settings shows the reason too. A hook that is not marked keeps the
  behaviour above.
- **`prompt_lines(session)`.** At most 6 lines of 160 characters, each one line
  (`PLUGIN_PROMPT_LINES_MAX`, `PLUGIN_PROMPT_LINE_CHARS_MAX`). The operator pays for every
  token on every turn. The pi extension puts the lines in the session's prompt section,
  before the agent's brief. One line too many or too long, and the base adds none of the
  plugin's lines and shows the reason on its row.
- **`bash_guard: { trigger, check(session, command) }`.** `trigger` is the source of a
  regular expression of at most 200 characters. The pi extension gets the triggers with
  the session's view at the start of each run. It tests every `bash` command of the agent
  against them. A command that matches none runs with no round trip. For one that
  matches, the extension calls `POST /sessions/:dir/bash-guard { command }`. The daemon
  asks `check` of each plugin that is on and whose trigger matches. `check` answers the
  sentence the agent reads, or null. The daemon has 3 seconds (`PLUGIN_GUARD_WAIT_MS`).
  When it does not answer, the command is refused with a sentence that says so. A `check`
  that throws refuses the command too. A command over 32 768 characters is refused, and a
  refusal is cut to 600. A pair of regular expressions cannot say "this program is
  allowed only in these forms" safely across quotes and `;`. So the plugin answers in code. **A guard is not a boundary.** It reads the command line of the `bash` tool and
  nothing else. A script file, an interpreter, an alias and a command put together at run
  time pass it. An agent that never got a session's view has no trigger at all. A plugin's
  README must say what passes its guard.

### A job of a plugin's own

`ctx.jobs.start({ project, session?, title, parallel? }, work)` starts a job and answers
it at once, state `running`. It is a job like the base's: `GET /jobs` lists it, the
`job.*` events carry it, and its `action` is `plugin`. `job.plugin` holds the plugin's id,
the title and the project.

- **`work(job)`** gets three things. `job.log(line)` writes one line. `job.step(n, m,
  text)` writes `step n of m: text`, as the import job writes its steps. `job.secret(value)`
  marks a value the work fetched at run time: every later line of this job's log, and its
  error, has `[redacted:secret]` in its place. At most 16 values of 8 characters or more.
- **A throw** ends the job as `failed` with the throw's sentence.
- **Where it shows.** On the project's page, above the plugin's section, while it runs.
  With `in_section: true` the base draws no strip there: the plugin's section draws the
  job itself, and the page says nothing twice.
  With `session`, also in that session's strip above the chat. The title is cut to 80
  characters and a step's text to 300. The log holds 2 000 lines, as every job's does.
- **One at a time.** While a job of the plugin runs for the project, a second start
  throws, unless the plugin says `parallel: true` and keeps its own order. The daemon runs
  at most 8 jobs at once, of any kind.
- **It holds no session.** A plugin's job touches nothing of a session's state. It runs
  beside the session's own jobs and does not disable the session's buttons.
- A job is in memory. It ends with the daemon. What must outlive a restart is in the
  plugin's store.

### An approval

An approval is the base's, so that every plugin's approval looks the same and the operator
keeps reading them. A plugin draws none.

`ctx.approvals.ask(request)` stores the request and shows it. It answers the approval,
state `waiting`. The request:

| Field | Bound | Meaning |
|---|---|---|
| `project` | | the project whose page shows it |
| `session` | optional | the session whose agent asked: its chat and its row show it too |
| `key` | 64 characters | the plugin's own name for what waits, handed back with the answer |
| `title` | one line, 200 | what, where, with which identity |
| `summary` | 600 | a plain sentence or two |
| `items` | 200, each one line of 300 | what will change; each has a kind: `add`, `change`, `replace`, `remove`, `note` |
| `commands` | 20, each 2 000 | the exact commands that run after `approved` |
| `act` | 24 | the word on the primary button, as `Apply` |
| `phrase` | optional, 64 | what he must type to approve |
| `expires_in_s` | 1 second to 7 days | its life: unanswered, it expires |

A request past a bound throws. At most 8 approvals of one plugin wait for one project.

- **How it is drawn.** In the import screen's manner: the items, the commands, one
  primary button that names the act (`I read it. Apply`), and `Refuse`. With a `phrase`,
  the button is off until he typed it, and the daemon checks it again.
- **Where it shows.** On the project's page, under `Needs you`. With `session`: in that
  session's chat as a needs-you box with `Review`, and as the mark on that session's row.
  `SessionView.approvals` carries the waiting ones, and one that was withdrawn a moment
  ago. A plugin's section gets its own waiting approvals as `approvals` and points at one
  with `reviewApproval(id)`.
- **It waits across a restart.** The base keeps the approvals in `<home>/approvals.json`,
  a file only the operator's user can read.
- **One answer, once.** `POST /approvals/:id/approve` and `/refuse` take it. A second
  answer is refused with 409. An approval whose time passed is `expired`. The record says
  who answered, `operator` or `timer`, and when.
- **The answer reaches the plugin** at `approval_answered(approval)`: `approved`,
  `refused` or `expired`. The base calls the hook once. If the daemon dies between the
  answer and the end of the hook, it calls it once more at the next start. So the plugin
  keys what it does by `key`, and does nothing for an answer it has handled. While the
  plugin is off, the answer waits for it.
- **The plugin can take it back.** `ctx.approvals.withdraw(id, reason)` withdraws an
  approval of the plugin's own that waits, with a reason of one line of at most 120
  characters (`APPROVAL_REASON_CHARS_MAX`), as `replaced by plan p-3`. The approval is
  then `withdrawn`, and the record keeps who (`answered_by: plugin`), when and why
  (`reason`). The base answers nothing more for it: an approve or a refuse gets 409 with
  one sentence that holds the reason, it is never approved, also after a restart, and
  `approval_answered` is not called, because the plugin did this itself. Its card and the
  mark on the session's row leave at once, with the `approval.changed` event. Where the
  card was, one line says the reason (`Replaced by plan p-3`) until a later approval of
  the same plugin and project is there, and for 120 seconds at most
  (`APPROVAL_WITHDRAWN_SHOWN_S`). `withdraw` throws for an unknown approval, for a reason
  past its bound, and for an approval that has its answer: the operator was first, and
  the plugin acts on his answer. A plugin that withdraws before it changes what the
  approval was about never leaves him an approval of something that is gone.

**What an approval is not.** The routes are behind the daemon's gate, like every route.
The gate is not a login: a process that runs as the same user can call the daemon. An
agent runs as that user. The pi extension refuses an agent's `bash` command whose command
line holds an approvals route with `approve` or `refuse`. That stops an agent that tries
the plain thing. It does not stop a script file, an interpreter, or a route put together
at run time. So an approval stops a mistake and a misled agent. It is no proof that a
person answered, and a plugin must not treat it as one. [SECURITY.md](../SECURITY.md) says
the same.

### A tool for agents

A plugin gives the session's agents tools with `tools`. Each one:

| Field | Bound |
|---|---|
| `name` | lower-case letters, digits and `_`, at most 40; it starts with the plugin's id and `_` (a `-` of the id is a `_`); it is no tool of the base |
| `description` | 1 to 600 characters |
| `parameters`, `required` | at most 8 parameters, each a string or a number with a description of at most 200 characters |
| `roles` | `lead`, `worker`, or both |
| `run({ session, agent, args })` | answers the text the agent reads; a throw is the tool's error |

At most 4 tools (`PLUGIN_TOOLS_MAX`). A plugin whose tools break a bound does not load.

- **How an agent gets one.** `SessionView.agent_seam.tools` lists the tools of the plugins
  that are on. The pi extension reads the view when the agent loads, and registers each
  tool whose roles name the agent's role. A use is one call, `POST
  /sessions/:dir/plugin-tool { tool, agent, args }`. The daemon checks the role again and
  calls `run`. The extension waits 120 seconds (`PLUGIN_TOOL_WAIT_MS`). An answer is cut
  to 8 000 characters.
- **A tool of a plugin that is off does not exist.** It is in no view, and a call of it
  answers an error.
- **A description is prompt text.** The operator pays for it on every turn. The plugin's
  row in Settings shows the tools and their size in characters, with the prompt lines.

### A notice to a session's agents

`ctx.notify(session, text)` sends one notice to every running agent of the session, as a
failed stack job does. It writes one line in the session's Log, `- HH:MM spinner: <id>:
<first line>`. The text is cut to 2 000 characters (`PLUGIN_NOTICE_CHARS_MAX`). It answers
the names of the agents reached; none when no agent of the session runs.

### When a plugin fails

- A hook that throws is caught and logged as `plugin <id>: …`. The round, the request and
  the other plugins go on. A route that throws answers 500 and one sentence.
- `after_pr_sync` has 120 seconds per plugin per round (`PLUGIN_ROUND_BUDGET_MS`). A plugin
  that passes it is left to end by itself, and is skipped while it has not.
- A `round.gh` call that fails throws: a rate limit, no network. That is an operating
  condition. A plugin catches it, logs one sentence and asks again at the next round. One
  it does not catch costs that plugin its round and nothing else.
- A plugin that cannot load or start is listed `failed`: its file is missing, its `api`
  is another, its id is a base key, or a route is outside its prefix.
- A settings file that does not load reads as one without the plugin's block.

## The UI half

A plugin exports one `UiPlugin`. It states the slots it fills. The base draws each slot
(`PluginSlots.tsx`) and knows nothing of its content. An empty slot leaves no gap.

| Point | The base draws it | What it is for |
|---|---|---|
| `panels` | the dock of a session, the Layout menu, the New tab of each group's `+` | dock panels: id, label, content |
| `mainTabs` | the foot of the sessions list, after Projects; the page in the work area | pages: id, label, an optional count, content |
| `PrsSection` | the top of the PRs panel | a section about the open session |
| `prChips(view, change, pr)` | a pull-request row | badges on the row |
| `groupChips(view, group)` | a group headline | badges on the headline |
| `searchTerms(view)` | the sessions search | more words a session matches |
| `SettingsSection` | under the plugin's row in Settings | the plugin's own settings |
| `projectChips(project)` | a project card | chips on the card |
| `projectFacts(summary)` | a project page | lines of its Integrations list |
| `ProjectSection` | a project page, after `This machine` | a section of the plugin's own: it gets the project's name, its summary, the window's jobs and the plugin's waiting approvals |
| `ServicesSection` | the Services panel of a session, under the base's own services | a section about the open session: it gets the session's view and the window's jobs |

A plugin's data reaches its UI as `view.plugins.<id>`, which is what `session_view`
answered.

**A section of the Services panel.** `ServicesSection` gets `{ view, jobs }`: the open
session's view, so `view.summary.session.project` names its project, and the jobs this
window knows, so the section can follow a job it started. The base draws it under its own
service rows, and also in a session that has no stack. It has no route kind of its own: it
reads through the plugin's project routes, with `pluginProjectGet` and `pluginProjectPost`.
The dock keeps a panel mounted while another tab covers it, so a section that reads on a
timer first looks whether it is in sight. A section with nothing to say draws nothing, and
the base draws none of a plugin that is off.

The window is one level (DESIGN.md, "The window"): the sessions list, and a work area that
shows Home, a session or a page. A page about the app, across the sessions, is an entry of
`mainTabs`. The name is from 2026-12-01, when such a page was a tab of a main view; the
contract (`api: 1`) did not change when the main view went on 2026-12-02, and a plugin
written for the tab builds and runs as it is. The base lists the page at the foot of the
sessions list, by its label and count, and draws it in the work area beside the list. Its
id is its address, `#/<id>`, so it is not `s`, `sessions`, `home`, `projects`, `settings`,
`new` or `archive`; the base leaves out a page that takes one of those. Its component gets every session, the session the operator was in
last, and `onSelect(dir)`, which enters a session. `count(sessions)` is the number beside
the label. A view of the open session is a dock panel: `panels`. It opens as a tab of the
largest group, and the operator moves it like the base's. A saved layout that names a panel
the build does not have drops that panel and keeps the rest. `UiPanel.railLabel` and
`UiPanel.icon` named the panel's icon on the rail; the rail went on 2026-12-01, the
base reads neither, and both stay optional so that a plugin written with them still builds.

## The public surface

A plugin imports these four entries of the base and nothing else of it:

| Entry | What it exports |
|---|---|
| `@spinner/protocol` | the seam's types and constants, and the types of every view |
| `@spinner/ui/plugin-kit` | the UI seam's types, `SettingRow`, `StateMark`, `changeStatus`, the calls to a plugin's routes, `startCheckFix`, `fetchIntegration`, `fetchProjects` |
| `@spinner/ui/plugin-fixture` | the types of a fixture part, and `fixtureView` for UI tests |
| `@spinner/daemon/plugin-testing` | `plugin_bed`, the test kit of the daemon half |

The `exports` maps of `@spinner/ui` and `@spinner/daemon` leave no other path. The test
`packages/daemon/src/plugins/public-surface.test.ts` reads every file under `plugins/` and
`examples/plugins/`. It fails on an import of `@spinner/<package>/src/…` or `/dist/…`, on
a relative path that leaves the plugin's directory, and on any other `@spinner/` entry.

**The promise for 1.0.** The plugin API is `PLUGIN_API_VERSION = 1`. An addition keeps the
number: a new optional hook or slot, a new export of a kit, a new field of a view. A
removal or a changed meaning raises it, and a plugin that states the old number is then
refused until it is updated. Every hook and every slot is optional so that an addition
breaks no plugin.

## Testing a plugin

`plugin_bed({ plugins })` makes a temporary home with the plugins given, each with the
default its manifest states. Close it after each test.

| Member | What it does |
|---|---|
| `serve()` | starts a real daemon on the home, with a fake pi and no poller |
| `poll()` | one poll round against a fake GitHub, then each plugin's `after_pr_sync` |
| `archive_session(dir)` | moves a session to the archive, as closing it does |
| `restart()` | the daemon stopped and started on the same home: each plugin's `start` is called again |
| `adopt_pull_request()` | a project, a repository and a session that follows `FAKE_PR_URL` |
| `create_project(name)` | a project the daemon lists, without a repo or a service |
| `start_lead(title, project?)` | a session whose lead runs, started through `POST /sessions` |
| `agent_starts()` | what each started agent reported of its own environment: the variables whose names start with a prefix of the bed's `report_env` |
| `create_session(title)`, `edit_session(dir, change)` | a session, and a change to the base's fields of it |
| `session_file(dir)`, `slices(dir)` | `session.yaml` as it is, and `SessionView.plugins` |
| `context(plugin)` | the context the daemon hands the plugin |
| `home`, `root`, `logged` | the home, the temporary directory, the log lines |

`plugin_bed({ plugins, gh })` takes the test's own answers of `gh`. The bed asks them first,
for its own poll and for `round.gh`; null leaves a call to the bed's fake GitHub.

A bed's plugins see the environment the test passes and no variable of the machine. Test
through HTTP and the files. Test a UI half's pure functions on `fixtureView(dir, title)`
with the plugin's slice added. `pnpm --filter @spinner/plugin-<id> test` runs them.

## The UI rules

A plugin's UI follows [DESIGN.md](DESIGN.md), as the base's does.

- Take every colour, size, space and radius from the tokens. Write no literal colour.
  `colour-count.test.ts` reads a plugin's stylesheets and fails on one.
- Draw controls with the `ui-` classes (`ui-btn`, `ui-input`, `ui-badge`, `ui-card`,
  `ui-empty`) and settings with `SettingRow`. A plugin's stylesheet holds layout only.
- A badge icon is the `d` of one path on a 16-unit grid. The base strokes it 1.5 units with square caps and mitred joins, as it draws its own controls.
- Keep it sharp, flat and dense. Say a thing once. A slot with nothing to say draws nothing.

## What a plugin must not do

- **Open `session.yaml`, `settings.yaml` or a `spinner.yaml`.** Use the context.
- **Add a tool to the pi extension past `tools`, or prompt text past `prompt_lines`.** The
  operator pays for prompt tokens. Both points are bounded, and the plugin's row shows
  what each adds.
- **Draw an approval of its own, or treat an approval as proof of a person.** The base
  draws every approval. An approval stops a mistake; see "An approval".
- **Hand an agent a secret.** `agent_env` sets names and plain values. A credential stays
  where its own tool keeps it.
- **Call its guard a boundary.** A `bash_guard` stops a mistake. What limits an agent is
  what its credentials may do.
- **Write to GitHub with `round.gh`**, unless that write is the plugin's purpose and the
  operator turned it on.
- **Call a service from `session_view`, `project_summary` or `integration_status`.** The
  base calls them often and waits for them. Call a service from `after_pr_sync` or a
  route, and keep what the views need in the plugin's block.
- **Add a route outside `/sessions/:dir/<id>/` and `/projects/:name/<id>/`.** The host
  refuses the plugin.
- **Name itself in the base.** No file under `packages/` and no other document under
  `docs/` names a plugin. `base-names.test.ts` checks it for every plugin under `plugins/`.
- **Log a secret, or write one to a session.**

## Proposing a new extension point

The seam has the points that the plugins in this repository and the example use. A plugin that needs
another asks for it:

1. Open an issue. Say what the plugin must do and which point is missing.
2. Propose the smallest point: who calls it, when, what it is handed and what it answers.
   It is optional, it is bound to the plugin's own key, and the base stays ignorant of the
   plugin.
3. Send it with a use: a change to `examples/plugins/hello` or to a plugin, and a test in
   `host.test.ts`. A point without a user is not added.
4. Add its row to the tables here. An addition keeps `api: 1`.

## A release without a plugin

A release that leaves a plugin out removes its directory, then installs and builds:

```sh
rm -rf plugins/linear          # or the whole plugins/ directory
pnpm install --frozen-lockfile
pnpm -r build
```

`pnpm-workspace.yaml` lists `plugins/*`, which then matches nothing. `pnpm-lock.yaml` still
names the importer; pnpm 10 accepts a frozen install with that directory gone. Old files
load: the base carries the plugin's keys. `tools/release.sh` stamps the version on every
plugin that is present, and on the example.

## Reference

### The context

| Member | What it answers |
|---|---|
| `env` | the variables the plugin declared that are set and not empty |
| `log(line)` | one line on the daemon's log |
| `settings()` | the plugin's own keys of `integrations.<id>` as the file says now |
| `sessions()` | every live session, read now |
| `session(dir)` | one session: its summary, its changes, the plugin's block; null when gone |
| `write_block(dir, block)` | stores the block in `session.yaml` as the file is now; undefined removes the key |
| `spec_block(session)` | `pipeline.<id>` of the session's project, from the project's spec as it is now. The session's own copy when that spec is gone or does not load |
| `project_summaries()` | what `project_summary` answered for each listed project |
| `store.read()`, `store.write(document)` | the plugin's one JSON document at `<home>/plugins/<id>/state.json`; a write over 1 MiB throws |
| `store.dir()` | `<home>/plugins/<id>`, made with mode 0700 when absent |
| `project(name)` | a listed project: its name, the path of its file, the plugin's top-level block with the problems its own check answered, the repos with their paths and base branches; null when gone |
| `jobs.start(options, work)` | starts a job of the plugin's own and answers it; throws when the start is refused |
| `approvals.ask(request)` | stores and shows an approval; answers it, state `waiting`; throws past a bound |
| `approvals.get(id)` | one approval of the plugin's own; null for an unknown one |
| `approvals.withdraw(id, reason)` | takes back an approval of the plugin's own that waits; throws for one that has its answer |
| `notify(session, text)` | one notice to the session's running agents and one line in its Log; the names reached |

### The round

| Member | What it is |
|---|---|
| `dirs` | the session directories the round listed |
| `gh(args)` | the `gh` the round read GitHub with: the operator's own login. It answers the command's output and throws when the command fails |

### The UI kit

| Export | What it is |
|---|---|
| `UiPlugin`, `UiPanel`, `UiPanelProps`, `UiMainTab`, `UiMainTabProps`, `UiChip`, `UiSettingsProps`, `UiProjectSectionProps`, `UiServicesSectionProps` | the types of the UI seam |
| `SettingRow` | one row of a Settings section: title, hint, control |
| `StateMark` | the base's mark for a state, beside plain words: the cutter in the state's tone. `state` is `needs`, `seen`, `failed`, `ok`, `plain` or `working` (the one that turns); `size` is 12, or 10 inside a badge. There is no dot class: a plugin draws a state through this |
| `changeStatus(change)` | the base's word and tone for where a change stands |
| `pluginPost(id, dir, rest, body)`, `pluginDelete(id, dir, rest)` | a call to the plugin's own route, made as the base makes its own |
| `pluginProjectGet(id, name, rest, signal?)`, `pluginProjectPost(id, name, rest, body)`, `pluginProjectDelete(id, name, rest)` | a call to the plugin's own project route; it answers the plugin's JSON or rejects with the daemon's sentence |
| `startCheckFix(name, line)` | starts the fix of a line of the project's check as the base's `fix` job |
| `reviewApproval(id)` | brings the operator to the base's card of an approval on the page he is on; false when the page has none |
| `fetchIntegration(id, signal)` | the plugin's row of `GET /integrations` |
| `fetchProjects(signal)` | every project the daemon lists, each with the plugin's slice as `plugins.<id>` |

### The manifest

| Key | Meaning |
|---|---|
| `api` | the plugin API the plugin was built for; required |
| `daemon` | the built daemon entry, relative to the package; required |
| `fixture` | the fixture entry; optional |
| `default_enabled` | the switch while the settings do not state it; `false` when absent |

## Decisions

- 2026-12-07 Two additions to the daemon seam, which keep `api: 1`: `rename_blocker` and `project_renamed`. The operator: "lets build the rename functionality and make some checks so we dont rename while something is mid turn". A project's name is a key in a plugin's store, so a rename that the plugin is not told of strands what it keeps. Both hooks are synchronous, because the base checks and writes in one stretch. A plugin that is off blocks a rename of a project its store names; the other choice, a move at the next switch-on, needed a record of renames to replay. Their users are `plugins/aws` and the example.
- 2026-12-07 One addition to the UI seam, which keeps `api: 1`: `ServicesSection`, a section of a session's Services panel. The operator, on a project that is bound to a cloud account: "maybe in services if a project is connected to aws we can view what is live and the state of the aws instances and servers and db?" The section gets the session's view and the window's jobs, draws under the base's own services, and reads through the project routes the seam has; no route kind was added. Its users are `plugins/aws` and the example.
- 2026-12-05 Two additions to the seam, which keep `api: 1`, and one changed meaning made before the 1.0 release. The operator answered four questions on the AWS plugin with "1.yes 2.load and flag 3. yes 4. yes". On the first, whether a new plan may replace one that waits: a plugin can withdraw an approval it asked for (`ctx.approvals.withdraw`), and the base then answers nothing more for it. On the second, whether a project whose plugin block has a problem should still load, with the problem flagged: a problem that `check_project_block` answers no longer fails the load. The base carries it with the project (`block_problems`), shows it as a warning and hands it back as `ctx.project(name).problems`, so the plugin refuses its own work. This changes what the hook's answer does and keeps its signature; the number stays 1, as on 2026-12-01, because the change is made before the release from which the promise holds. A problem in a key of the base fails the load as before. Each point has a user in `plugins/aws` and in the example.
- 2026-12-04 Six more additions to the seam, which keep `api: 1`, for a plugin that changes something after the operator approved it. The operator, on a plan and its apply: every change goes through an infrastructure file and a plan he approves ("lets go with your recommendations"), and an agent may ask for a plan by itself ("yes"), with nothing applied without him. The points: a plugin's own top-level block of `spinner.yaml` with a check and `ctx.project`; a job of the plugin's own; an approval that the base owns, draws and keeps; a tool for agents; a notice to a session's agents; and `agent_env_required`. On the last one, asked if an agent refuses to start when a plugin fails while it sets the agent's variables, he answered: "ok lets refuse to start in this case". The rule of 2026-12-01, "the seam has no point for a tool", becomes a bound: 4 tools, each description at most 600 characters, shown with its size on the plugin's row. Each point has a user in `plugins/aws` and in the example.
- 2026-12-04 Six additions to the seam for a plugin that reaches a cloud account, which keep `api: 1`. The operator asked for a project tied to one command-line profile of the machine: "since people use aws for work on the same computer, we will need to be very careful and clear with how aws is being access and make sure we are only accessing the account authorized in the spinner app." Asked if this is a plugin or core, he answered: plugin. The base stays ignorant of it and gains what any such plugin needs. The points are project routes, lines of a project's check, variables for an agent, bounded prompt lines, a `bash` guard, and a section of a project's page. `project_summary` is also handed the project, and `ctx.store.dir()` answers the plugin's own directory. The rule of 2026-12-01, "must not add text to an agent's prompt", becomes a bound: 6 lines of 160 characters, shown with their size on the plugin's row. Each point has a user in `plugins/aws` and in the example.

- 2026-12-01 Linear leaves the base app and becomes a plugin. The operator: "Can we have a bot encapsulate the Linear functionality into a separate plugin, so that the base Spinner app has no Linear in the main code, and we can release a 0.1 version of Spinner without the half baked Linear support." The rule: an integration is a package under `plugins/<id>/`; the base defines the seam above, finds the plugins that are present and names none; a plugin owns the key named by its id, and the base carries that key untouched. Slack and Godot are to use the same seam; nothing is built for them yet.
- 2026-12-01 The seam becomes a base for contributors, for the 1.0 release. The operator: "We should ship with the plugin present, with a nice base and instructions for how to add more plugins for other open source contributors." A plugin imports four public entries and nothing else of the base, and states the plugin API it was built for (`api: 1`). The switch is the base's: `integrations.<id>.enabled`, else the manifest's `default_enabled`. A plugin that is off is asked for nothing and shows nothing but its row in Settings. `examples/plugins/hello` is the plugin to copy; it is built and tested with the repository and never loaded.
- 2026-12-02 The main view went, and `mainTabs` stays as it is. The operator: "I think we actually want to go back to the previous way we worked." A plugin's page is now listed at the foot of the sessions list and drawn in the work area beside it, at the same address `#/<id>`, with the same props. The name, the type and `api: 1` do not change, so a plugin written for the tab builds and runs unchanged; `home` joins the ids a page cannot take. [DESIGN.md](DESIGN.md#the-window) has the window.
- 2026-12-01 The window gets two levels, and the UI seam one more point: `mainTabs`, a tab of the main view. The operator: "a context level of the app is outside of a session, where you view projects, sessions, linear, settings." A plugin's page about the app is a tab there, with an optional count; Linear's Tickets moved from a dock panel to such a tab. A plugin's dock panel is a panel of a session, as every dock panel now is. The rail went, so `UiPanel.railLabel` and `UiPanel.icon` are optional and unread. The API stays `1`.
- 2026-12-01 A bundled plugin ships switched off. The operator, asked if a fresh install starts with Linear off: "It can start with Linear off." Linear's manifest states `default_enabled: false`. A home that says `integrations.linear.enabled: true` stays on.
- 2026-12-01 Three additions to the seam, which keep `api: 1`. `round.gh` hands a plugin the poll round's own `gh`, for read calls. `ctx.store` is one bounded JSON document per plugin at `<home>/plugins/<id>/state.json`, for what must outlive a session. The test kit takes a test's `gh` and can archive a session and restart. The first user is the bundled plugin, which finds a merged change on the production branch after the session was archived.
- 2026-12-01 A plugin's project block is read from the project's current spec. The operator changed his project's file, and nothing changed for the sessions that were open. Each read the copy of the spec it took when it was made. `ctx.spec_block` now answers the project's spec as it is at each round, for every plugin. It reads the session's copy only when the project or its file is gone or does not load, and says so once per session. This changes what `spec_block` answers and keeps its signature. The number stays 1. The change is made before the 1.0 release, from which the promise above holds. No plugin in this repository relied on the copy.

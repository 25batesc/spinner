# Changelog

## Unreleased

**Publish a private project library to a repo**

- A project using `library: private` with at least one repo now offers `Publish to repo` in the `Library` section of its project page and in the head of the `Project` root inside a session's Library. The operator: "live sharing between parallel sessions matters more … lets do a publish to repo button yes."
- The preview dialog chooses a target repo and folder (`docs` by default, remembered per project in `localStorage`), fetches `origin/<base>` without touching any working tree, lists added, updated, and removed files, notes skipped hidden files, and warns (without blocking) when text files mention Spinner or `.spinner/`.
- `Publish` copies eligible files inside a temporary worktree on a fresh `docs/library-…` branch starting at `origin/<base>`, commits with a tool-neutral message (`Update <path> documentation`), pushes without force and opens one tool-neutral pull request through `github_write`, and always removes the temporary worktree and temporary local branch in `finally`. Main checkouts and session worktrees stay untouched, and dotfiles like `.gitkeep` in the target folder are preserved.
- Publishing is blocked while any agent of a session of the project is mid turn, when the repo is not in `pipeline.github.write_repos`, or when another publish for the same project is running. Up-to-date libraries return `unchanged: true` with no branch or pull request.
- For a client of the daemon: `POST /projects/:name/library/publish/preview` and `POST /projects/:name/library/publish` ([DAEMON_API.md](docs/DAEMON_API.md#project-library)).

**Wide tables in the chat**

- A table an agent writes in the chat may now grow equally to the left and right beyond the 600 px text column while staying centred, up to two thirds more than the column width (5/3, or 1000 px: 200 px on each side) and bounded by the panel's side room and scrollbar. The operator: "i meant more like the content would extend on the left and right and stay centered up to maybe 2/3rds extra than the normal chat window and any more it becomes scrollable."
- A table that fits the column stays on the column as before, and one wider than the bound scrolls sideways inside its own centred box; the chat itself never scrolls sideways, and every table stands on whole pixels with no `transform` blur. Inside an open fold a table never crosses the level's rail: it starts on the level's left edge and grows to the right up to the same right edge a bounded top-level table reaches.
- Cells of running prose (at least 24 characters across words outside file cards) keep a minimum content width of `24ch`, so an unbreakable column such as file cards never squeezes a prose column to one or two words per line, in a wide panel or a narrow one. Prose, operator messages, the working line, code blocks, the chat box and the Library's reader are unchanged.

**Behind base and `update`**

- The daemon now fetches `origin/<base>` at most once every 5 minutes per repo clone used by live sessions, touching no working tree and no local branch. Each session's `RepoSync` records optional `base`, `base_behind`, `library_behind` (changed files in the project library since the merge base), and `base_fetched`. A repo without a remote or whose fetch fails logs once until it recovers and shows nothing on screen.
- In the Library's `Project` root, when the base has newer library documents than the session's worktree, one quiet line at its head says `<base> has newer versions of <n> documents` with `update`. In the Library's `Code` root, a repo behind its base shows `<n> commits behind <base>` with `update`. Nothing shows on the session's row, in the title bar, or as a notification, and up-to-date or never-fetched repos show nothing.
- `update` (`POST /sessions/:dir/repos/:repo/update`) refuses while an agent is mid turn, a job runs for the session, or tracked files have uncommitted changes. It fetches the base, merges `origin/<base>` for a pushed branch (git's default commit message, never a force push) or rebases onto `origin/<base>` for a never-pushed branch, refreshes the facts to 0, and queues one short line for the lead's next prompt without starting a turn. On a conflict it aborts back to the exact prior HEAD and status, lists up to 10 conflicting files, and offers `ask Spinner to update` to send one operator message to the lead.

**Comments that wait, and are sent together**

- Comments on session documents, project library documents, and lines of code now offer `add to review` beside `send now`. The operator: "if i comment on a doc, what happens? does it trigger an agent immediately? or can i mark up a document with comments and then let it know i added comments?" `send now` stays the initial default and keeps `⌘Enter`; whichever control was used last in this window becomes the default (`localStorage`). Preview comments keep `send now` only.
- A draft (`state: draft`, `waiting_on: none`) is saved on disk so it survives reloads and daemon restarts, delivers nothing, queues nothing, stays hidden from `comments_list`, and never sets `needs_human` or a waiting mark. Drafts appear in place with a plain `StateMark` beside `not sent` and can be edited or discarded (a draft is the one comment record that can be removed, because nothing ever read it). Old comment files load unchanged.
- Where drafts exist, `send N comments` in the open file's head or `send all N` in the Library's `Comments` place opens a dialog with the count, target agent(s), a notice past 30 comments, and an optional note up to 500 characters. Each agent receives one compact message in document order (chunked at 30) with one opening instruction and one closing rule. After sending, every draft keeps its id as an ordinary open comment; stopped agents and failed deliveries queue once without losing or duplicating drafts.
- For a client of the daemon: `NewCommentRequest.draft`, `PUT` and `DELETE /sessions/:dir/comments/:id`, and `POST /sessions/:dir/comments/send` ([DAEMON_API.md](docs/DAEMON_API.md#preview-comments)).

**A project's library**

- A project's `spinner.yaml` now accepts an optional `library` key: `library: { repo: web, path: docs }` for a folder inside one of the project's repos, or `library: private` for a shared folder at `<home>/library/<project>/`. A spec without `library` changes nothing. A session's own stack spec refuses `library`.
- In a session whose project has a library, the Library panel gains a `Project` root beside the session folders and `Code`. For an in-repo library it shows this session's worktree with uncommitted work, or falls back to the main checkout with a one-line note when the session has no worktree of that repo. For a private library it shows `<home>/library/<project>/`.
- Library files open as rendered documents rather than source: Markdown with relative images and links, and HTML inside the same sandboxed site viewer that session HTML artifacts use. The page is read-only; agents edit the files. Hidden and secret files (`.env`, `credentials*.json`, `seed_files`, `.git`, dotfiles in a private folder) are never listed or served, and any path or symbolic link that leaves the library folder is refused.
- Select text in a library document to comment on a passage (`library` comment anchor). The comment reaches the agent with the repo, path, file path and quote. Old comment files load unchanged.
- The New tab's `Files` section lists library documents, and paths to library documents in chat messages link straight into the `Project` root.
- A project's page shows one line (`docs/ of web` or `private, in Spinner's home`) and lists its documents from the main checkout (or private folder) in the same rendered reader.
- Every agent of a session with a library gets one short line (at most 160 characters) in its prompt naming the library path for lasting project knowledge while keeping session work in `artifacts/`.
- Renaming a project moves its private library folder inside the same all-or-nothing writes and undo. Deleting a project never deletes `<home>/library/<project>/`, and exporting a project does not carry it. A private library is a plain folder with no version history (last write wins).
- For a client of the daemon: `/sessions/:dir/library` and `/projects/:name/library` routes, `SessionView.library`, `ProjectSummary.library`, and the `library` comment anchor ([DAEMON_API.md](docs/DAEMON_API.md#project-library)).

**Run a command from the chat**

- A command an agent wrote in the chat has `Run` beside it. A click opens a new Terminal panel in front, starts a shell and types the command, and the cursor is in the terminal. The operator: "in cases like this can we give a nifty 'run command' button next to the command? so i dont need to go anywhere to run i t". Before, you copied the command, opened a terminal and pasted it.
- A fenced block is a command when its language is `bash`, `sh`, `shell`, `zsh`, `console` or `terminal`, or when it has no language and is one line. A block in another language, a block over 4000 characters, your own message and a tool call's output have no `Run`. In a `console` or `terminal` block the `$ ` before a line is left out.
- The shell starts where the agent works: in its worktree when it has one, else in the session directory. You see the command run and you answer what it asks.
- The command runs once. A double click runs it once, and so does a shell that is slow to start or a connection that drops and comes back.
- With all 16 Terminal panels in use `Run` is off and its tooltip says why. The terminal host is unchanged: the command goes to the shell as typed input.

**Visible subagents in the Agents panel**

- Running subagents and workers now show in the lead's head as one quiet indicator with the turning blade (`builder running · 4 min`, `2 builders running`, `2 builders, 1 scout running`) and disappear when none run. Clicking opens the agents menu at `Subagents`. The operator: "i would love if this was visaully clear while they were running so i could see the subagents it ran, when they were running etc. just like at the top some indicator there are other agents running."
- A hosted lead whose own turn is idle while subagents run reads `waiting` beside the indicator instead of bare `idle`. The sessions list row keeps its turning blade on line 1 and adds the same short words (`2 builders running`) on line 2 when there is room, with no second mark.
- Each subagent step stands as its own line in the lead's chat outside the folded `Working` line, placed stably by its `started` time against the turns' timestamps. While running it shows the turning blade, name, short model and minute-clock elapsed time; when it ends the same line becomes its result (`done`, `failed` with the failed mark, or `stopped`, ran duration, tokens and cost). Up to three subagents of one launch show as consecutive lines; four or more fold into one expandable line. Clicking any line opens that subagent's own view.
- In the agents menu, `Subagents` lists running steps above finished ones, newest first, showing short model, start time (`2:10 AM`, `yesterday 2:10 AM`), duration or `running 4 min`, and cost on two lines. Up to six finished subagents show without a fold; older ones sit under `n earlier` up to the watcher's 200-run bound.
- A subagent's own view shows its facts once in the head (agent, state, model, tokens, cost, start time, duration and `read-only`) instead of repeating a summary in the body.
- For a client of the daemon: `GoldfishView.ended` carries the step's ISO 8601 end time from `status.json`'s `endedAt`, or null while running or absent on older runs ([DAEMON_API.md](docs/DAEMON_API.md#the-leads-subagents)).

**The session's code in the Library (a trial)**

- The Library shows the session's code. Under `Code` there is one entry for each repo of the session that has a worktree, and it opens that worktree as it is on disk now, with the agents' uncommitted work. The operator: "it makes me want to peak into the code and see the repo structure and view the models". It is a reader and never an editor. `Open in VS Code` is on a file, at the line in view, and on the repo, when the machine has VS Code.
- The tree lists what git would commit: tracked files, and new files that are not ignored. It reads one directory at a time. Never listed and never served, tracked or not: `.env` and `.env.*` (except `.env.example` and `.env.sample`), `.npmrc`, `.netrc`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `id_ed25519*`, `credentials*.json`, the project's `seed_files`, and anything under `.git`.
- A file shows as its source, with colours by its extension and line numbers. A file over 512 KiB or 20 000 lines is cut, and one line says so. A binary file is one line with its size.
- The tree marks what the session changed against its base, and `changed only` shows those files alone.
- You comment on lines. Drag over the line numbers, select text, or use Shift and the arrows from a focused line number, then `Comment`. "the comments are the main way to request changes to specific code". The comment goes to the agent you pick, as a comment on a document does, and the agent sees the repo, the path, the lines, the commit and the quoted lines. The thread stays with its lines while the file changes around them. When the lines are gone it says `the code has changed since` and shows its quote.
- A path of a session repo in a document or a chat message is a link that opens it under `Code`: `src/domain`, `src/domain/world/tile.ts:12-20`, `web:src/App.tsx`. A string that only looks like a path is not a link.
- A code file has an address, `#/s/<session>/code/<repo>/<path>:<lines>`. A reload restores it, and Back returns from it.
- A comment's thread stands in the code. Asked "Should a thread be pinned at its lines and scroll with the code?", the operator said "yes". The thread is a row of the reader under the last line of its range, at every width, and its lines keep their mark. There is no rail beside a code file any more. The Library's document reader keeps its rail.
- The reader's head says how many comments the file has, `2 comments`, with previous and next that scroll to each thread. A file without comments shows nothing there. The head stays in view while the code scrolls.
- The box of a new comment opens under the selected lines, and the saved thread stays there. A thread whose lines are not found any more stands at the top of the file, with `the code has changed since` and its quote. A resolved thread is one line where it stood, `c3 resolved: Rock should cost 2…`, and a click opens it.
- A project's page shows its main checkout. Asked "Do you want the project's main checkout on the project's page?", the operator said "yes". The page has a `Code` section: each repo of the spec, the path of its primary checkout, and the branch and commit that are checked out there, or `not cloned on this machine`. A row opens that checkout in the same tree and reader, at an address like `#/projects/<name>/code/<repo>/<path>`.
- The main checkout is shown as it is on disk, and the reader's head says `main checkout`, the branch and the commit. It has the same rules as a session's code: what git would commit, never a name that can hold a secret, never a `seed_files` entry, nothing under `.git`. It takes no comment and marks nothing as changed. When a live session of the project has the repo, one line links the same file in that session's Library.
- A file the session changed has a `file / diff` switch. Asked "Do you want a diff of a changed file?", the operator said "optional". So `file` is the default and the choice is not kept. `diff` shows the file against the session's base, uncommitted work included, with the new file's line numbers. A thread's lines keep their mark there. A comment is made in `file`: a click on a line number in the diff goes to that line.
- `Open in VS Code` without a selection now names the first line in view. It named line 1 before.
- Not in this step: search in file contents, blame and history, the diff of a deleted file, and editing.
- For a client of the daemon: the routes under `/sessions/:dir/code` and `/projects/:name/code`, and the `code` anchor of a comment ([DAEMON_API.md](docs/DAEMON_API.md#session-code)).

**The database viewer**

- A session has a `Database` panel: a quick, read-only look at the session's own Postgres database. You open it from the `+` of a group of panels. It shows the database's name and server, the tables and views with their estimated row counts, and the chosen table's rows, 100 at a time.
- A click on a column's header sorts by it, and one filter box keeps the rows where a column contains or equals a text. A click on a row opens it as a list of column and value, with long text and JSON whole. A click on a foreign key's value goes to the row it names.
- A query box, folded until you ask for it, runs one statement and shows at most 200 rows, the time it took, or Postgres's own sentence. The up key recalls the last 20 statements of the session.
- It cannot change your data or your schema. Every statement runs in a read-only transaction with a 5 second timeout, and Postgres itself refuses a write. There is no edit, insert or delete anywhere in the panel.
- A column whose name looks like a secret's (`password_hash`, `api_key`, `token`) shows `hidden` until you press its eye.
- A session whose project has no `database` block, and a session with no project, show two lines that say so.
- Not built: editing data, engines other than Postgres, a project's hosted database in a cloud, a database inside a service's own process, and the template database. Agents get no tool for it.
- For a client of the daemon: five routes under `/sessions/:dir/database` ([DAEMON_API.md](docs/DAEMON_API.md#the-database-viewer)).

**Rename a project**

- A project can be renamed. `rename` beside the project's name on its page opens a small dialog; `Rename` runs it. The operator: "lets build the rename functionality and make some checks so we dont rename while something is mid turn".
- Everything that holds the name follows, or nothing changes: the folder under `projects/` (a link stays a link, and its target stays where it is), the `name:` line of `spinner.yaml` (comments and order stay), every session of the project, live and archived, with its recorded addresses, the entered accounts, the default project of the settings, the approvals that wait, and what a plugin keeps. A write that fails undoes the ones before it, and one sentence says which.
- A rename waits while it would break something. It is refused while an agent of the project is in the middle of a turn, while a job runs for one of its sessions, while one of its stacks is up or spinning up, and while a plugin says no. The dialog lists each reason with the session's title, and asks again by itself: a turn that ends unblocks `Rename` without a reopen.
- Not touched: the repos' folders, GitHub, a session's branch and directory, running stacks, and everything in a cloud account.
- A spec with a `database` block and no `template` gets `template: <old name>_seed` written into it, so the stack still finds its template database.
- AWS: the binding, the pins, the last reads and the plans follow the project. A project whose `aws:` block writes no `prefix` is asked to write `prefix: <old name>` first, because its cloud stacks are named after it. No rename runs while a plan is made or applied.
- Every open window follows a rename: a window on the old page goes to the new one, and the group in the sessions list keeps its fold.
- For a client of the daemon: `GET` and `POST /projects/:name/rename`, and the event `project.renamed` ([DAEMON_API.md](docs/DAEMON_API.md#a-projects-rename)).
- For a plugin: two optional hooks, `rename_blocker` and `project_renamed`, which keep `api: 1` ([PLUGINS.md](docs/PLUGINS.md#a-project-is-renamed)).

**Replying to a passage**

- You can reply to a part of what an agent wrote. Select text in its chat (a reply, a remark, or a thought or a tool call's output in an open fold) and press `Reply`, the control at the end of the selection, or the key `R`. The passage goes into the message box as a quote above your text, and the cursor is in the box. Before, you retyped or pasted what you answered to.
- The box holds up to 5 quotes, each with an `×` that removes it. A quote shows 3 lines, and its tooltip has all of it. A passage over 2000 characters is cut, ends with ` […]`, and says `cut to 2000 characters`.
- The agent gets standard Markdown: each quote as `> ` lines, then your text. A quote with no text does not send. It works while a turn runs, as a steer, and for every agent of the session.
- Your message in the chat shows the quote as a quote block over your words, also for a message from elsewhere that starts with `> ` lines.
- Quotes in the box count as text you hold: the page does not reload for a new build while they are there, and a send that fails puts them back.

**The model**

- An agent waits out a provider's rate limit. When a model call fails, the agent's pi now tries it again up to eight times over about 4 minutes; before, it tried three times in 14 seconds and then ended the turn with no answer. A retry count in your own pi settings still wins.
- A turn that ends on a model error says so. The chat ends it with one line: `The model refused 9 times in 4 min: rate limited by the provider. Nothing was answered.` The whole error is the line's tooltip. Before, such a turn showed `Worked for 1m 6s · 1 step` and then `Idle. Ready for work.`, with no answer and no word of the error.
- While the agent waits between tries, the working line says so: `rate limited by the provider · try 5 of 8 in 32 s`. The session row and the agent's row name the try. A try that answers leaves no error line.
- Spinner tries the turn again by itself: after 5, 10, 20 and 30 minutes, then every 30 minutes, for 2 hours. The status line says when: `Spinner tries again at 14:25.` The rows say it too, also for a chat you never opened. `try again` beside the line starts the turn now, and `stop trying` ends the tries. So does Stop, and so does a message you send. After 2 hours Spinner stops, the session is in Needs you, and one notification says `<session title>: the model has refused for 2 h`.
- An error that does not pass by itself (a bad request, a refused key) is not tried again by Spinner. The line says the error, and `try again` is the only way.
- A try adds one short line to the agent's chat, `Spinner: the model call failed; continue where you stopped.`, and nothing else. A restart of the daemon keeps the schedule. Nothing is stopped: a turn is only started.
- The agent's last words of a turn always show. A turn that ended with no answer (on a tool call, on a `wake`, on a model error, or by Stop) now shows its last text under the folded work. Before, that text was inside the fold and the turn showed no words of the agent.
- For a client of the daemon: `AgentActivity` gains the kind `refused` and the optional `model_error`, and there is `POST /sessions/:dir/agents/:name/model-retry` ([DAEMON_API.md](docs/DAEMON_API.md#what-is-running-notes-and-wake)).

**Terminals**

- Closing a Terminal panel ends its shells. Before, the tab closed and the shell ran on, so closed terminals piled up in the New tab with no way to end one but to open it again and use its menu. The tab's `×`, a middle click, `Close` in the tab's menu and the Layout menu's row all do it, for the shells the open session has in that panel. There is no confirm.
- A change of layout still ends nothing: a preset, a saved layout or the reset can leave a Terminal panel out, and its shells run on. The New tab lists such a panel, now with `end` beside it, which ends its shells without opening the panel.

**A step that does nothing**

- Spinner notices a tool call that does nothing and says so. When a call has written nothing, used no CPU and started no process for 15 minutes, the session row and the agent's row read `step idle 16 min: bash …` with the warning mark, and the chat's status line reads `This step has produced nothing and used no CPU for 16 min (bash …). Stop ends the turn and keeps your messages.` One notification says `<session title>: a step has done nothing for 15 min`. The warning goes by itself when the call works again.
- Nothing is stopped. There is no time limit on a command and no automatic stop: a test that runs for two hours and a hung script look the same from outside, so you decide with Stop.
- A call that only sleeps says so: `sleeping until 14:20 (sleep 7200)`, with no warning and no notification.
- A session row and an agent's row say how long the running tool call has run, also for a chat you never opened. Before, they said the time since the agent's last event, and a message you sent restarted that time: a command of 21 hours read `11 min`.
- Every agent is told in one line to set a `wake` for a long wait and not to `sleep` inside a turn.
- For a client of the daemon: `AgentActivity` gains the optional `step_since` and `step` ([DAEMON_API.md](docs/DAEMON_API.md#what-is-running-notes-and-wake)).

**Readable addresses**

- A service's address names its session and its project: `http://web.pricing-evals.atlas.localhost`, where it was `http://web.s039.localhost`. A session with no project has `http://play.platformer.localhost`. The address with the session's id still reaches every service, always, so a bookmark and a project file that names it keep working.
- A session has a short name, its name in its addresses. It is given once, at the first spin up, from the session's title of that moment, and a new title does not change it. You change it in the Services panel while the stack is down; while the stack is up the field is off and says why.
- A stack spec writes `http://api.${SESSION_HOST}` for the address of one of its services. `${SESSION_ID}` means what it meant.
- A project whose stack spec writes its addresses with the id (`${SESSION_ID}.localhost`) keeps the addresses with the id, and works as before. That is a supported state: its check has a note, not a lack, with the offer `use readable addresses`, which rewrites that text in the project's file and keeps the file as it was.
- A stack that is up when this build starts keeps the addresses it has; its session gets a short name at its next spin up.
- The preview bar cuts a long address in its middle, so the service and `.localhost` stay in a narrow panel. The tooltip and a copy give the whole address.
- Two sessions of one project now share the project's part of the address. A cookie with no `Domain` still stays with its session. An app must not set a cookie's `Domain` to `<project>.localhost`, and must not rely on `SameSite` between two sessions of one project (docs/STACK_SPEC.md, "Addresses").

**The chat while a turn runs**

- While an agent's turn runs, the chat shows what it says: its newest remark stands under the working line, and older ones are in the fold. Before, everything it wrote was folded until the turn ended.
- A message you send while a turn runs gets its reply at once: the agent's first text after it is drawn under your message, and the work after it folds under the reply.
- Under such a message one line says what became of it: `sent`, then `delivered · read after this step: bash pnpm test · running 40 s`, and it goes when the agent takes the message in. A message sent during a compaction says `held while the context is compacted · sent when that ends`.
- The working line reads `Working 12 min · 31 steps · bash pnpm --filter api test`. The time and the steps are the turn's, and the time ticks by itself.
- A tool call that has run for 2 minutes or more shows its own time: `· this step 21 h 14 min`. The time is the call's own start; the quiet hint (`has written nothing for …`) uses it too. After 10 minutes the line under a waiting message adds `Stop ends the turn and keeps your messages.`
- A session row and an agent's row name a running tool call as the chat does: `bash pnpm test`, `read src/app.ts`, where they said `running: pnpm test` and `reading src/app.ts`.
- The lead is told that you see what it writes during a turn at once, to answer a message of yours first, and to say one sentence when a stage of long work ends.

**The chat's levels**

- Everything in the chat that opens looks and works one way: a turn's work, a turn that Spinner or another agent started, a thought and a tool call. The row starts with `›`, the pointer and a band mark the whole row, and the row's end says how much is inside: `· 8 steps`, `· 40 lines`.
- A row that does not open has none of that. A thought of one line, a notice of one line and a working line with nothing under it yet are plain rows.
- An open level has a line down its left side, so you see where it ends and which rows are its own. A click on that line folds the level. Each level stands 20 px further in.
- A thought of several lines folds to its first line inside a turn's work, as a tool call folds to its command.
- A click on the body of an open level folds it, as before, and now waits a quarter of a second first, so a double click selects a word there and a triple click a line. Before, the first click of a double click folded the level. The head, the line at the left and Escape fold at once, and Escape puts the focus on the level's head.
- A level you opened stays open while its turn goes on and when the turn ends.

**Small**

- The conveyor plays once at the line that counts the ended pull requests when the last pull request of a change group merges. Before, nothing played then, because the group's head left the panel.
- A file attached in a chat box holds an automatic reload back, as text does. Before, a new build reloaded the page and the attached files were lost.

**A stack without a project**

- A session with no project can have a stack. The lead writes the session's own stack spec with its `stack` tool and spins the stack up; the services run from the session's `artifacts/` directory, and each has a preview at its own hostname. A demo that needs a server no longer needs a project.
- `spin up`, `spin down`, the Services panel, the previews, the logs and the row's `stack up` label work for it as for a project's stack. The Services panel says `Runs from the session's own stack spec, in artifacts/.`
- A session's own stack spec has services only: no repo, no database, no sign-in account, no built image, no AWS and no export. The daemon refuses each other key with one sentence. A project is the way to those, and the lead makes one only when you ask.
- A session with no project still has no worktree, no change and no pull request.
- In a session with no stack spec, `spin up` is off and says why, and the previews panel names both ways to one: a stack spec of the session's own, or a project.
- The words are now four: a project, a stack spec (the text), a stack (the running thing) and a session.

**Skills**

- A new page, Skills, is at the foot of the sessions list beside Projects. It lists every pi skill of this machine as pi finds it: your skills, the directories that pi's settings list, `~/.agents/skills` and each package. A row says if the skill is on, off, shadowed by another of the same name, or not loaded and why, and how many characters its name and description add to every prompt. The head line has the count that is on and the total.
- You switch a skill off and on. The page writes pi's own exclusion into pi's `settings.json`, changes no other byte of the file, and keeps the file as it was before its first change as `settings.json.spinner-backup`. A change holds for pi in a terminal and for Spinner's agents, and reaches the agents that start after it.
- Remove moves one of your skills to `removed-skills` in Spinner's home and deletes nothing. A skill of a package, of a listed directory or of `~/.agents/skills` is switched off instead, or the whole package is removed with `pi remove`.
- Browse lists repositories of skills: the two collections pi's documentation names, and the ones you add. Before an add you see the skill's `SKILL.md` and every file with its size, with the scripts marked, and you press `I read it. Add`. The add copies one directory, records the commit it came from, and runs nothing.
- A click on a file of a skill shows its text in place, in the review before an add and on an installed skill's page. A file longer than 256 KiB is cut there, and a file that is not text shows its size and kind. The review says how many scripts the skill has and how many of them you opened.
- An add that collides with an installed skill says `It conflicts` and why, by pi's order. For a skill of your own `skills/` you choose: `Override` moves the installed one to `removed-skills` and puts the source's in its place, after a confirm that names both paths, or `Rename to add` copies the skill under a new name and changes only the name in the copy's `SKILL.md`. A skill of a package, of a listed directory or of `~/.agents/skills` is not replaced: you switch it off, or rename.
- An installed skill whose source has a newer version says `newer` in its row. `Update from <source>` on its page shows what differs and replaces it the same way.
- A skill's number is now what pi really adds to its system prompt for it: the name, the description, the path of its file and the markup. The total also counts the text around the list, once. A skill with `disable-model-invocation` costs nothing. The page shows the number of pi in a terminal and says by how much a Spinner agent's differs.
- The Skills page shows how often each skill is used in Spinner's sessions. A row has `Used`: the loads of the last 30 days and when the last one was, `never`, or `new` for a skill of less than 30 days. A load is an agent's read of the skill's `SKILL.md`, or your `/skill:name`. The stored sessions, the archived ones too, are read once, so the history is there from the first day. pi in a terminal is not counted.
- A line in the head says what the skills that are on and were not used in 30 days cost in every prompt, and `Show them` filters to them. The list sorts by `Least used first`. One skill's page has its uses in 7, 30 and 90 days and in all, its last ten uses with a link to each session, and the sessions that use it most. A skill that was removed keeps its history under `No longer installed`.
- An agent's `context` tab says which skills that agent read in the session.
- pi packages are listed with what each carries. A package is installed by `pi install` after you tick the sentence that a package can carry code. The package gallery is a link.

**Agents look at what they build**

- Every agent has a new tool, `screenshot`. It takes a picture of a page of the session's stack, of an HTML file of the session or of a worktree, or of an `http` or `https` URL such as a dev server. The agent sees the picture in the tool's answer, with the page's title, its address and its console errors.
- A call chooses a window size (default 1440x900), a theme (dark or light), a scale (2 by default), and one element by `selector` for detail. `pair` marks a picture as `before` or `after`.
- The daemon takes the pictures with a headless Chrome, Chromium, Edge or Brave that is already on the machine. It uses a profile of its own under the Spinner home, so your own browser is not touched. The browser starts at the first picture and closes after a minute without one. `SPINNER_BROWSER` names another browser, and `spinner doctor` says which one is found.
- The pictures are kept in the session under `artifacts/shots/`, one folder per day, with one line per picture in `artifacts/shots/index.jsonl`. The Library shows them, and a path in a chat message is a file card. Spinner does not limit or delete them: the folder is yours to clean.
- The agents are told to take a picture of each view they changed before they say done, and the lead takes a worker's views again itself.
- A service that needs a sign-in is shown signed out for now. Pictures in a pull request are not part of this step.
- A record of pi that is larger than 16 MiB is skipped with a line in the log. Before, it ended the daemon; a run with many pictures makes such a record.

**Sessions without a project**

- A session with no project has no PRs panel. A pull request needs a repo, and a repo belongs to a project, so the panel had nothing to show there. Its tab is gone from the dock, the Layout menu and the New tab do not list it, and a link to a change opens the session. Where the panel had a group of its own, as in the `Review` layout, the other groups take its room.
- Your layout is not changed. A session with a project shows the PRs panel where you put it, and a switch between the two kinds of session moves nothing else.
- The panel stays for a session with no project that already holds a pull request, a change that is not empty, a group of changes or a linked Linear ticket.
- The panel of a plugin that is switched off is hidden the same way. It shows again where it was when the plugin is switched on, also after a reload.

**Docs**

- The glossary in `docs/WRITING.md` gives each word one meaning: project, stack spec, stack and session, and the words that had two meanings. `python3 tools/check-glossary.py README.md docs/*.md` fails a doc that uses a banned phrase, and CI runs it.

**Home**

- The small plate `SPINNER · SOFTWARE FACTORY` over Home's question is gone.
- A new session starts with `No project`. `+ New session`, `Cmd+N`, the strip's `+`, a launch and the box after a start no longer take the project of the session on screen or the project started last. The `+` of a project's header still chooses that project, and a default project set in Settings still applies.

**The dock**

- The control that folds a group away is now the last one in the group's tab row, at its far end. For a group beside another it is an arrow into the side, `Collapse to the side`, and the group becomes a strip at that side; for a group above or below another it stays `Minimize to tabs`.

**Words**

- The glossary settles two words that named two things. A **group** is a set of tabs in the dock, and the changes that ship together are a **change group**. A **machine** is the computer Spinner runs on, as the screens say, and a mark of the family is a **machine mark**.

**Agents**

- Every agent is told in one line to put nothing that names Spinner into a repo that is not Spinner's own: no file, code or comment. There is no check behind it.

**Fixes**

- Home's question had fallen to small type and its box had a second border, since the Skills page arrived: a style sheet had moved ahead of two others in the bundle. The order is back, and a test holds it.
- An open window loads the page again by itself when the daemon comes back on a new build, at the same address. It waits while you are typing: with text in a chat box, the start box, a comment, a rename, a search field or a form, or with a dialog open, the status strip shows `New build · reload` instead. The page then reloads once your text is sent or cleared, or when you press the control.
- After a daemon restart on a new build, the desktop app could show the page of the build before for about an hour, also after it was opened again. The daemon now tells a client to ask for the page on every load.

**A state's mark is the cutter**

- Every state's mark is the cutter, where a dot or a ring stood. A cutter that turns is work that runs. A cutter that stands still is a state, and its colour says which: amber for a line that needs you, a dimmed amber once you have seen it and for a warning, red for a failure, green for a healthy service or a state that passed, and grey for a state with no colour (idle, pending, draft, on hold, the daemon's connection).
- It stands in the sessions list, the agents' faces and menu, the PRs panel's labels, the chat's `Needs you` box and its status line, Services, the preview tabs, a project's check, the import's steps and the status strip. It is 12 px beside a line and 10 px in a label. A session row is as tall as before and its title did not move.
- A session whose setup failed has the red cutter before `setup failed`, where the warning's ring stood: a failed setup is a failure. A stalled agent and one that waits on the model keep the warning's mark.
- Seen and not seen differ by brightness, so the tooltip says it in words: `Needs you, not seen yet` or `Waits on you`.
- A theme has one more tone, `warn_dim`, the dimmed amber. A theme file from before gets it from its own `warn`; a file may set it.
- The Layout menu's rows start at the left with a tick column, as the other menus do, and so do the sessions of a project's page. A pull request that cannot be taken over says why in grey, not amber, under Home's start box.
- The icons of the controls are drawn in the machines' hand: square ends and hard corners where they were round. The chat box's `+`, microphone, send and stop, a dock tab's close and the `+` of a new tab are drawings of that one set now, where the font or a drawing of another weight stood. The pull-request glyphs keep their round ends.
- For plugin authors: `StateMark` of the plugin kit has two more states, `ok` and `plain`, and a `size` of 10 for a label. The classes `ui-dot` and `ui-mark` are gone; draw a state through `StateMark`. A badge's icon path is stroked with square caps and mitred joins.

**A project and its AWS profile**

- The `AWS` section of a bound project says which profile does what. One head line has the account id and the region, each once. Under it a table has two rows: `Spinner`, which plans and applies, and `Agents`, which read only, each with its profile, who it is and the state of its sign-in. Who a profile is reads in plain words, as `PowerUserAccess as sam` for an IAM Identity Center role; the full ARN is the title of those words. One sentence says what each side may do: `Spinner changes AWS only through a plan you approve. Agents read with <profile>, which you added as read-only: what it may do is set in AWS.` Without a read-only profile the `Agents` row says `the same profile as Spinner` and `an agent can change what this profile can change`. A sign-in that ended has its sentence and `Sign in again` in the row of its profile. The buttons are `Change region`, `Change profile` and `Unbind`, and in the `Agents` row `Change` and `Remove`. Settings lists each bound project with the same plain words.
- While agents of the project run that started before the last bind or change, the section counts them and says what follows: `2 agents of this project started before this change. They keep the old profile until the daemon restarts.` Adding or removing the agents' read-only profile is such a change.
- A session's Services panel shows what matters for its project in the project's AWS account, and no longer the whole account. Under the session's own services a group `AWS` names the profile, the account id and the region. Then it lists what needs a look, one row per environment, and the things you pinned. `Needs a look` holds each environment and each pinned thing whose state is not its good one, and is absent when there is none. An environment's row has the state of the cloud stack Spinner made and the count of its resources; a click opens the resources in place. `Pinned` holds the things of the account you pinned for the project, as the distribution of your website or a database made by hand: at most 24, kept per project on this Mac, in no project file. One closed line at the foot, `Everything else in this account`, reads and lists the whole account by kind when you open it, and each row there has a pin: EC2 instances, RDS databases and clusters, ECS services, Lambda functions, Lightsail instances and databases, Elastic Beanstalk environments, App Runner services, Amplify apps, S3 buckets, CloudFront distributions with their aliases, Route 53 hosted zones and the other CloudFormation stacks. Spinner asks AWS only for what the group shows: the default read is one call per environment and one per kind that holds a pin, and the whole account is read only while its line is open. A state is plain words, with a mark only when it is not the good one. The group only shows: it has no start, stop or delete. It reads the region of the project's binding and no other; S3, CloudFront and Route 53 have no region. A kind that AWS refuses or that does not answer in 15 seconds says why, and the others still show. `Refresh` reads again, at most once in 10 seconds. A session of a project that is not bound, and a session with no project, show nothing of AWS there. No tag's value and nothing that looks like a secret is shown or kept. Nothing in this step was run against a real AWS account. [plugins/aws/README.md](plugins/aws/README.md) has the commands, the calls of each read and the bounds.
- For plugin authors: one addition to the UI seam, which keeps `api: 1`. `ServicesSection` is a section of a session's Services panel, under the base's own services; it gets the session's view and the window's jobs, and reads through the plugin's project routes. [docs/PLUGINS.md](docs/PLUGINS.md) has it.
- A sign-in made with `aws login` is now repaired by a button. Where the sign-in of a profile has ended, the `AWS` section says `The sign-in of <profile> has ended.` and has one button, `Sign in again`. It is there when you choose a profile, before the project is bound, and for a bound project's profile and its agents' profile. The button runs `aws login --profile <name> --region <region>`, or `aws sso login --profile <name>` for an IAM Identity Center profile, as a job, and shows the job's log with the sign-in URL. `This machine` has the same repair as the fix of its sign-in line. A plan or an apply that meets an ended sign-in says the same sentence and points to the button. Before, the plugin knew IAM Identity Center only, and its advice for any other profile was a guess.
- A profile that is the account's root user is named. The confirm step and the bound section say `This is the account's root user. It can do everything in the account, and so can an agent of this project unless you add a read-only profile for agents.` Settings says `root user` for such a binding. Nothing is blocked.
- An agent of a bound project is told where the AWS plugin's README and example template are on your machine, so it can write the `aws:` block and the infrastructure file itself.
- A database rule accepts `!If` with two literal values when both pass the rule, so one infrastructure file can keep 14 days of backups in `prod` and 1 day elsewhere.
- A new plugin, AWS, ships switched off. Switched on in Settings › Integrations, a project's page has a section `AWS`: choose one of the AWS CLI profiles of this Mac, see which account and which identity it is, and confirm with a button that names the account. Spinner keeps the profile's name and the account id in its own home and stores no credential. Nothing in this step creates or changes a cloud resource.
- The agents of a bound project start with that project's profile and region, and with none of the `AWS_*` variables the daemon itself has. The agents of any other session find no profile at all. A project can name a second, read-only profile for its agents, in the same account.
- Before the profile is used, Spinner asks AWS which account it is. A profile that now answers with another account is refused, with both ids shown, and the project's agents get no AWS until you bind it again.
- `This machine` and `spinner project check` have the plugin's lines: the CLI, the profile, the sign-in, the account. An ended sign-in of an IAM Identity Center profile has `aws sso login --profile <name>` as its fix.
- An agent's `aws` command runs when it reads (`describe-*`, `list-*`, `get-*`, and a few more). A command that changes something is refused with a sentence, and so are another profile, a secret's value and a changed `AWS_*` variable. This is a guard against a mistake, not a boundary: [plugins/aws/README.md](plugins/aws/README.md) says what passes it.
- For plugin authors: six additions to the seam, which keep `api: 1`. A plugin can have routes about a project, lines of a project's check with a fix, variables for an agent, up to 6 prompt lines, a guard for an agent's `bash` commands, and a section of a project's page. A plugin's row in Settings shows what it adds to an agent. [docs/PLUGINS.md](docs/PLUGINS.md) has the bounds.
- A change to AWS is now a plan you approve, then the apply. Add an `aws:` block to the project's `spinner.yaml`: the environments, and the repo and path of one CloudFormation template. The `AWS` section lists each environment with its cloud stack's state, the last apply and its outputs. `Plan` asks AWS for a change set and changes nothing. Nothing in this step was run against a real AWS account: every test uses a stand-in `aws`.
- Every plan that changes something waits for you: the project, the environment, the profile and the account id, each resource with `add`, `change`, `replace` or `remove`, and the exact commands. `I read it. Apply` starts the apply; a protected environment asks you to type its name. The apply checks the account, the change set and the template again, executes the change set once, and shows each resource that completes as a step. It goes on in AWS when the daemon stops, and the record is finished after the restart.
- A plan that would remove or replace a database, a table, a bucket or a file system is refused at once, in every environment, with the resource named. A template is refused before AWS is asked when it uses a resource type the project does not allow, or holds a database without deletion protection or a data resource without `DeletionPolicy` and `UpdateReplacePolicy` of `Retain` or `Snapshot`. A protected environment is planned only from the base branch as the remote has it.
- An agent has one new tool, `aws_plan`: it asks for a plan of an environment and answers the changes. It cannot apply. A plan an agent asked for shows as a `Needs you` box in that session's chat and as the mark on its row.
- An agent whose AWS variables could not be set does not start. The failed start says one sentence that names the plugin and the reason.
- For plugin authors: six more additions to the seam, which keep `api: 1`. A plugin can own a top-level block of `spinner.yaml` and check it, run a job with steps and a redacted value, ask the operator for an approval that the base draws and keeps across a restart, give agents up to 4 tools, send a session's agents a notice, and mark its agent-variables hook as required. A plugin's row in Settings shows its tools with their size. [docs/PLUGINS.md](docs/PLUGINS.md) has the bounds, and [SECURITY.md](SECURITY.md) says what an approval is not.
- A new plan for an environment whose plan waits for you now replaces it: the old approval is withdrawn, its change set is deleted, and where its card was one line says `Replaced by plan p-<n>` until the new approval is there. An approve of the old one is refused with that reason, and nothing runs. A plan that is being made, was approved or is being applied still holds its environment. An agent's tool says which plan it replaced.
- A project whose `aws:` block has a problem now loads. It stays in the project list, opens and starts sessions, and its agents get the same AWS variables as before. Its page shows the problem at the top and in the `AWS` section, `This machine` and `spinner project check` have a line for it, and `Plan`, the agents' tool and the live read of the environments are refused with the problem until the block is corrected. A problem in a key of the base still stops the file from loading.
- A template is also refused before AWS is asked when a database (`AWS::RDS::DBInstance`, `AWS::RDS::DBCluster`) has no backups (`BackupRetentionPeriod` must be a number from 1 to 35), is not encrypted (`StorageEncrypted: true`), can be reached from the internet (`PubliclyAccessible: false` must be written), or has its master password written in the file. Each must be a literal value. The refusal lists every broken rule at once. [plugins/aws/README.md](plugins/aws/README.md) has the table.
- A plan for a protected environment fetches the base branch from the remote first, and reads the template at the remote's commit. The plan's job shows the command and its result. If the fetch fails or takes more than 30 seconds, the plan is refused. The fetch changes no file, no index and no local branch. An unprotected environment fetches nothing.
- For plugin authors: two more additions to the seam, which keep `api: 1`. A plugin can withdraw an approval it asked for, and a problem in a plugin's own block of `spinner.yaml` is flagged while the project loads, with the problems handed back to the plugin. [docs/PLUGINS.md](docs/PLUGINS.md) has the bounds.

**The loud Home**

- Home has one cutter far larger than the window behind the start box, one step off the window's tone, cut by the right edge. When Home appears it turns one tooth and rests. It does not turn with Motion off or under the system's reduced motion.
- The question is a stamped plate: capitals in a condensed bold face the system has (DIN Condensed on a Mac). A line of the small machines runs along the floor.
- Home's title bar has the wordmark: the cutter and `SPINNER`. Projects, Settings and a session keep their plain title bars, and nothing else in a session changed.
- In a narrow window the big blade gets smaller and stays beside the box; in a window lower than 700 px the line of machines is not drawn. The start box, its footer and everything under it work as before.

**The machines**

- A session you start goes first in the sessions list at once, also while the pointer rests on the list.
- The lead begins its answer to a new ask with one or two sentences on what it will do, then starts the work.
- The lead writes no code itself. It plans, briefs builders, reviews their work and integrates it. Every piece of building goes to a `builder` subagent on the model your routing names, several at once when the pieces touch different files. The lead edits a file itself only to merge or to change a line or two after a review.
- The value of a variable named `*_SECRET_ACCESS_KEY` (the AWS secret key) is redacted in tool results and job logs.
- A session whose agent works shows a small cutter blade after its title, and the blade turns: one tooth, then a rest, once a second. All working sessions turn together. It replaces the ring that breathed, also on an agent's face, on a running tool call in the chat, on a new session while it starts, and in the check and the import of a project.
- While an agent compacts its context, a small press works before the chat's status line and beside the agent's context figure. When the compaction ends it stands open for a moment and leaves.
- A group of pull requests has a small conveyor at its head in the PRs panel. It plays once when a pull request of the group is merged while you look at the panel.
- `setting up` in a session's row and in the Services panel has a gear before it, and Settings in the status strip is the same gear. `stack up` and `stack starting` have a small stack before their words; the words and colours are as they were.
- Settings, General has a Motion switch. Off, every mark is there and still. The system's reduced motion does the same. The switch is `motion: false` in `settings.yaml`; a file without it is unchanged.

**The window has no hue**

- The accent is a steel: a light, almost white grey in the dark themes and a near black in `light`. The blue is gone from the primary button, the focus, links, the selected row's edge, the selected tab's line, a toggle that is on and the drop target of a dragged tab. The colours of state are now the only hues in the window: needs-you amber, failure red, ok green, merged violet, the pull-request marks and the stack's labels. None of them moved.
- Each job of the accent has a second cue, because a steel is close to the text's own tone. A link is underlined always, and the line is heavier under the pointer. The primary button is the one filled button, with dark text on a light fill in a dark theme. The focus ring stands 2 px off the primary button, so it does not join it. Selected text has a grey band in the chat, in fields, in code and in the terminal.
- Code no longer takes a colour from the accent: a keyword has the terminal's blue.
- Themes: `dark`, `light`, `workbench` and `ink` have the steel accent. `rainbow` keeps its colours. A custom theme file keeps the accent it names and needs no change; a file may now set `on_accent`, the text on the primary button, and gets white without it.

**The factory's words**

- A stack that is coming up says `spinning up` (was `stack starting`), and the button that stops a session's stack says `spin down` (was `stop`).
- Home's button says `Run` (was `Start`); the key is still `⌘Enter`.
- The chat's line while the agent rests says `Idle. Ready for work.` (was `Spinner is ready when you are`).
- The PRs panel counts the ended pull requests as `shipped` (was `finished`). A pull request closed without a merge is counted apart: `14 shipped · 2 closed`.
- The button that starts a session's stack says `spin up` (was `run local`), and while the stack comes up it says `spinning up…` (was `starting…`). A project's page has `spin up` and `spin down` on each session (were `run local` and `stop local`).
- A session without a stack says `Nothing spun up: this session has no stack.` in Services.

**The steel cutter**

- The app has a new icon: a milling cutter of five teeth on a hex bolt. It is steel in two tones on a black plate, with no hue. It is one drawing at every size from 16 to 1024 px. The two drawings before it, one for large sizes and one for small, are gone.
- The tray icon is the same cutter as a silhouette, with smooth edges at 16 and 32 px.
- The web UI has a tab icon, the same drawing, at `/favicon.svg`. A page load no longer asks for `/favicon.ico` and gets a 404.
- The installed app keeps its old icon until you install it again: quit Spinner, then run `pnpm -r build`, `pnpm --filter @spinner/desktop package` and `pnpm --filter @spinner/desktop install-app`.

**A chat that is easier to follow**

- The chat is a narrower column: 600 px with the text one step larger, about 85 letters to a line where it had about 125. It shows about a third less of a long answer on one screen; the shorter line was chosen because it is easier to follow.
- The gaps are one scale: 24 px before a new turn, 12 px between the blocks of a turn, and 4 px between the row of the agent's work and the answer it led to.
- The chat box and the status row have exactly the column's edges, also when the message list has a scrollbar that takes space. Your own message is at most 75% of the column.
- The agent's head is aligned with the column and one row shorter: what the agent does now stands at the right of the `chat` and `context` tabs. The Context tab stands in the same column, and a file with a wide table can use the pane's width.
- When the lead ended its turn with a question to you, the question is marked: one `Needs you` box at the end of the answer. It goes when you send a message.
- A table in an answer has the look of the other tables. Headings, bold words and list numbers are a step brighter than the text.

**One fill and cards, and colour only as a small mark**

- The window and its panels have one fill. The sessions list is a card and the whole dock is one card: a soft edge, a 6 px corner, and 6 px between the two and to the window's edges. A page (Projects, Settings, a plugin's page, the import) is one card beside the list, and Home lies on the window with the start box as its one object. The title bar and the status strip have no line.
- Where two dock groups meet there is one quiet hairline, which is also what you drag. It marks itself under the pointer and has the accent while it has the keyboard focus or is dragged.
- What you type into is no longer a dark hole: every input, the chat box, the start box and the terminal's screen have their card's fill and an edge. Only code and logs are one step darker.
- A tab row, a button, a hovered row and what floats are one step lighter than the fill. The selected row is a band with the 2 px accent edge; a row of the sessions list is inset from the card's edges. Menus, popovers and dialogs keep the one shadow.
- A state is one small mark and the words beside it are plain. A session's second line is no longer written in amber or red: a mark stands before it, filled while you have not seen the line and a ring after, and the unseen dot after the title is this mark now. In the PRs panel a badge keeps its dot and has plain words, and the summary, `CI green` and the `Needs you` sentences are plain. The same holds for the check list, the chat's notice lines, the title bar's stack state and the status strip's dot, which has no colour while the daemon is connected.
- Three things keep their colour: the pull-request marks of a session (green, violet, red while a check fails), the selected row's accent edge, and the `stack up` and `spinning up` labels.
- The Needs-you box of the chat keeps its dot and has a soft outline in place of the amber edge. A notice keeps its coloured edge and has no tint. The lead's avatar and the underline of the tabs inside a pane are neutral: the accent is for the one primary button, the focus, a link and a selection's edge.
- A group in a container is an outline with no fill; in the PRs panel it is a hairline under the group, because the dock's card already frames it.
- Titles have their own tone, one step over the body text.
- Themes: every built-in gets these tones by the same derivation a custom file gets, and the five theme files changed (`dark` has the fill `#181818`). A custom theme file needs no change; one that set `bg_chrome`, `bg_group` or `bg_well` itself keeps those values. The ladder of surfaces of 2026-12-03 was never released and is withdrawn.

**Signing in to previews**

- A preview signs in by itself. A service's spec says how its login form is filled (`services.<name>.login`: the account, the login page, a CSS selector per field, the submit control), and `accounts.<name>` names an account and its fields. Enter the account once under `Accounts` on the project's page; every session's preview of that service then signs in first and shows the page after.
- The values are kept in `<home>/accounts/<project>.json`, a file only your user can read. They are never in the project file, a session file, a log, an event or an export, and the daemon never sends one back to the app.
- The previews pane has `Sign in again` in its bar for such a service, and one line when there is something to do: the account is not entered (a link to the project's page), or the app's login needs you (a second factor, a single sign-on, a wrong password). The app's own login page shows then.
- `Open it in a tab` signs in too. A service marked `preview: top-level` is signed in there and in the desktop app's view.
- `spinner project check` and `This machine` have one line per account a service uses. The import page lists the accounts a file will ask for.
- The daemon has the routes: `GET`, `PUT` and `DELETE /projects/:name/accounts[/:account]`, `POST /sessions/:dir/services/:service/login`, and the sign-in page at `/__spinner/login/<token>` on the service's own host, the one path that passes the gate by a token.
- A `login` is read from the project's file as it is now, so it reaches every session of the project, also one that was made before. A stack that is already up gets its sign-in route on the first sign-in, with no restart.
- The sample stack has a login to try: its web page has `/login` (any email; the password is `sample`).

**Shared projects**

- A project can be sent as one file. `spinner project export <name>` writes the project's `spinner.yaml` with each repo's git URL, `${REPO_<KEY>}` and `$HOME` in place of this machine's paths, and the small files it names beside itself, and warns about every path it could not make portable. The file never holds a secret.
- `spinner project import <file>` makes that file an ordinary project on another machine. It shows the repos with the clones it found, and every command the file can run, and asks before anything is done. Each repo is a clone that was found, a path you give, or a new clone. A project of the same name is kept as `<name>.replaced-<time>` when you pass `--replace`.
- `spinner project check <name>` says what this machine lacks for a project, one line per fact: the repos, the files a worktree copies, the `pass_env` names, Docker, the proxy's port, the database and its template, the images, then the project's own `requires` lines. `spinner project fix <name> <id>` runs the fix of a line that has one.
- `spinner.yaml` has four optional additions: `repos.<key>.url`, `requires`, `files` and the variable `${REPO_<KEY>}`. A file without them loads as before.
- The daemon has the routes for all of it: `GET /projects/:name/export`, `POST /projects/import/inspect`, `POST /projects/import`, `GET /projects/:name/check` and `POST /projects/:name/check/:id/fix`.
- The app imports a project file without a terminal. `Import project` on the Projects page opens the import page (`#/projects/import`); a first start, which has no project of its own, also has `Import a project file…` on Home. Choose the file, drop it on the page or paste its text. The page shows the project's repos, services and files, then every command the file can run. Nothing is imported before you press `I read them. Continue`.
- Each repo of the file then gets a place: a clone that was found on the Mac, another folder, or `Clone it for me` into a folder you can change. The page shows the steps of the import as they run. A clone that fails shows git's sentence, and `Try again` keeps every choice.
- A project of the same name is kept as `<name>.replaced-<time>` after you tick `Replace the project`. The example and a linked project are never replaced: the page says so and does not offer the import.
- `This machine` is the check as a list: one row per line with what was found and what to do, and a button for a line that has a fix. The fix runs as a job, its last line shows on the row, and the list is read again when it ends. `Ask Spinner to finish the setup` starts a session without a project and gives it the lines that are still missing. The list is the last step of the import and a section of every project's page; on a project's page it runs when you press `Check this machine`.
- `Export…` on a project's page shows the project as one file, with the lines that still name your machine listed above it, and `Download <name>.spinner.yaml` and `Copy`.
- An import whose `Clone it for me` folder already holds a clone of that repo uses it. A second try after a failed clone goes on from there.

**The window**

- The window is one level again. The list of sessions is at the left, and beside it one work area shows Home, a session or a page. The main view, its tabs and its `‹ Main view` button are gone.
- Home is the box of a new session, centred in the work area. `+ New session`, the first row of the list, and `Cmd+N` show it from anywhere, also from inside a session; the session you were in stays in the list, and Escape in the empty box returns to it.
- The project of a new session is chosen inside Home's box. The row of project chips under the box is gone. The box has a footer row: a project picker at the left and `Start` at the right. The picker reads the chosen project, or `No project`. Its menu has a search box, `No project`, then the projects, the one you used last first. Each row says what the project holds in words, for example `3 repos · 6 services`; the number on a chip was the count of repos. `Import a project file…` and `Ask Spinner to set up a project` are at the foot of the menu, on a first start and after it.
- Tab from the text reaches the picker. Enter, Space or Down opens the menu, Up and Down move, Enter chooses and Escape closes; the focus then returns to the text. The hint that stood under the box is the box's placeholder, and `Start` names `Cmd+Enter` in its tooltip.
- Every session is one row of the same height in the list: the title, then one line with what it needs from you or what it does now, its pull requests, its stack and its cost. A dot marks a session that needs you with a line you have not seen. The tooltips have the rest.
- A row shows its pull requests as one small mark per state: open, merged and closed, each with its own glyph and a count. The open mark is red while a check fails. Point at a mark, or Tab to it, and a list of those pull requests shows beside the sessions list: the title, `repo#number`, the size, failing or running checks and the author. A row of it opens the pull request on GitHub; past eight, `n more in the PRs panel` enters the session there. A click on a mark keeps its list open until Escape or a click elsewhere.
- Themes have a colour for a merged pull request, `merged`. A theme file without it takes its terminal `magenta`, so an old or custom theme loads unchanged.
- The app starts in the session you opened last. It starts on Home the first time, and when that session is archived or gone. Home's address is `#/new`, so a reload on Home stays on Home; an address without a place (`#/`) is a start of the app.
- The rows are in the order you last changed something in them, the most recent first; the order is kept across a restart. A session rises when you change it: a message or a steer to an agent, an action on its stack or its pull requests, a saved, moved or renamed file, a comment, a spending limit, a new session. Opening a session, clicking in it, opening a panel or switching the agent does not move it, and neither do a preview's sign-in, a refresh from GitHub or a terminal. The sort menu calls this order `Last changed by you`, beside `Last worked`, `Name`, `Cost` and `Needs you first`. The app still starts in the session you opened last.
- The list is grouped by project. Each project that has a session has a header with its name, the count of its sessions and a `+`; the sessions without a project are the last group, `No project`. The groups follow the sort, so the project you worked in last is on top. Every row keeps its height and its width.
- A click on a header folds its project, and the fold is kept across a restart. A folded header shows a dot when a session in it needs you, and the accent edge when it holds the session you are in. A search shows every group open. Up and Down walk headers and rows, Left and Right fold and unfold, and Enter or Space does both.
- `Group by project` in the sort menu switches the groups off: the list is then the flat list as before. A window that stored its sort before this change shows the groups.
- A new session takes the project you ask from. The `+` of a header chooses that project. `+ New session`, `Cmd+N` and the strip's `+` choose the project of the session you are in; on Home and on a page they keep the project you used last. The text you typed stays, and the picker still changes the project.
- The title bar of a session says its project before its name, for example `webshop › Refund flow`. The project's name is a link to the project's page. A session without a project shows its name alone.
- The `+` at the end of a group's tabs opens a New tab in that group instead of a menu. Its page has a search box and three lists: the closed panels and `New terminal`, the session's pull requests (open first, then merged, then closed) and its artifact files (the last changed first). Pull requests and files show five rows and `n more`. Typing filters all three. A click or Enter on a row turns the tab into that panel, that pull request in the PRs panel, or that file in the Library; a PRs panel or Library that is already open comes to the front where it is. Down and Up move through the rows, Escape clears the search and then closes the tab. The New tab is never kept in a layout: a reload, a preset and a saved layout are without it.
- `Cmd+T` opens the New tab in the group you are in, also from the chat box and a terminal, with its search focused; Escape in the empty search closes it and returns to where you were. A browser tab keeps `Cmd+T` for itself, so there the `+` opens it.
- A session whose stack is up has a small green label `stack up` after its title in the list, in place of the small green dot. A needs-you line no longer shows the `**` of its markdown.
- A page has a close control at the top right of its bar, and the settings gear pressed again closes Settings; both go where Escape goes.
- In the desktop app the status strip says the zoom (`zoom 120 %`) while it is not 100 %, and for two seconds after it changes.
- The start box has the model and the thinking level of the session about to start, beside Start. They are the defaults of Settings, shown and changed in the box.
- A Terminal panel starts its first shell by itself when you look at it. It asks with `New terminal` only after you ended its shells or the shell exited.
- Projects and the pages of plugins are rows at the foot of the list, and show beside it. With the list closed to its strip, one button at the strip's foot has them, and `+` shows Home.
- The filter `Archived` of the list shows the archived sessions. A click on one opens its read-only page; `Restore` and `Delete` are on the row's menu (right-click, or `…` on hover) and on the page. Archiving the session you are in lands on Home.
- A session that was archived and restored in the same window shows again without a reload.
- `Cmd+Shift+H` does nothing now. Links of the earlier window still open.
- The list of sessions is a drawer pinned at the window's left edge, outside the dock. Closed, it is a 36 px strip: a count of the sessions that newly need you and two letters per session, toned by whether it needs you, is working or is quiet. Open, it is the list with search and filter, at a width you drag. `Cmd+B` toggles it, and its `…` menu moves it to the right edge. It shows beside Home, a session and a page alike.
- The Sessions dock panel is gone, and so is the side column that `Cmd+B` used to hide. A stored dock state or a saved layout that names the panel loads without it and keeps the rest. `Working` now has the Library in the dock's leftmost column, beside the drawer.
- Settings has one control: a gear in the window's bottom-left corner, on every screen. `Settings` in a session's `…` menu is gone.
- The count of the sessions that need you is on the drawer's strip only.

## 1.0.0 (2026-12-01)

The first public release. Spinner built itself with its own sessions from 2026-10-26.
The record is in [docs/history/](docs/history/README.md). Each choice is a dated line
under *Decisions* in [docs/SESSION_PROTOCOL.md](docs/SESSION_PROTOCOL.md).

**Models**

- The model of an agent is chosen in a menu you can search, in place of a dropdown of 300 entries. It is in the chat box's footer, in the add-agent form and at `Default model` in Settings. Type parts of a name in any order: `gem neon` finds `google/gemini-4-neon`.
- The menu shows the models you used last under `Recent`, then every model under its provider, and under its vendor inside `openrouter`. A row shows the context window and whether the model reasons. A `:batch` variant follows its base model.
- `Refresh the model list`, at the foot of the menu, has pi fetch its newest catalog (`pi update --models`) and reads the list again. The foot says how many models there are, how old the list is and how many a refresh added; new models are marked `new`. When pi cannot refresh, the foot says why and the list stays.
- The daemon no longer keeps its first model list until a restart. It reads a list older than six hours again, and `GET /models` says when the list was read (`read_at`). `POST /models/refresh` is the route behind the menu's action. A model also carries pi's display name.

**Sessions and agents**

- A session starts from one paste. Its lead agent takes the text, writes the goal and the plan, and adds other agents.
- Each agent is a `pi` process in RPC mode that the daemon hosts. The chat shows each message as it arrives, and an agent resumes with its transcript.
- A session holds several changes. A change is one branch and its pull request in each repo it touches.
- `wake` lets an agent end its turn and start again when a file exists, a command passes or a time comes.
- A note between agents survives a daemon restart and arrives once.
- Each session and each agent shows its cost. Spinner raises a notification when a session needs you.
- `close` moves a session to the archive; the app lists the archive and restores a session.

**The window**

- The main view lists the sessions as rows in three groups: Needs you, Working, Quiet. It also holds the projects, the settings and the tabs of plugins.
- A session is a dock of panels: Agents, Library, Services, PRs, previews and Terminal panels. You split, stack, minimize and maximize them, pick one of four presets, and save your own layouts.
- `Cmd+K` switches sessions, `Cmd+J` goes to the next session that needs you, and `Cmd+Shift+H` goes back to the main view.
- The desktop app (macOS, built from source) shows the same UI with previews as top-level pages, pop-out windows and its own notifications.

**Pull requests**

- The daemon reads GitHub every minute with your `gh` login: checks, approvals, review threads and the merge queue.
- The PRs panel shows each change with what it needs from you, and the actions test locally, post, approve and merge.
- The autopilot tells the lead about a new review or a failed check. The lead answers review threads with its tools.
- A lead does not push or write to GitHub unless you switch that on in Settings.

**The Library**

- The Library shows the session's files, with viewers for Markdown, images, web pages, audio, video and PDF.
- You comment on a passage of a document for an agent. A file that an agent names in the chat shows as a card that opens it.
- A move to the trash asks first and can be undone. The app never deletes a session file.

**Stacks and previews**

- A project's `spinner.yaml` names Docker services and host services. Each session runs its own copy at its own hostnames, with its own database clone.
- A preview shows a service of the session. A preview comment marks a place on the page and sends it to an agent.
- A stack stop never ends an agent.

**Terminals**

- A session has any number of Terminal panels. The shells run in a separate host process and outlive a daemon restart.

**Plugins**

- An integration is a plugin: one package under `plugins/`, behind a seam with a public surface ([docs/PLUGINS.md](docs/PLUGINS.md)). `examples/plugins/hello` is a plugin to copy.
- One plugin ships, switched off on a fresh install: Linear tickets for a session's pull requests.

**Safety**

- The daemon binds to `127.0.0.1` and answers Spinner's own page only.
- An HTML page that an agent wrote runs sandboxed, with an opaque origin.
- A session pauses its agents at its spend limit until you raise the limit.
- A watchdog restarts a model call that is silent for 5 minutes, at most twice in a turn.
- A daemon from an older build refuses to start on a home that a newer build has used.

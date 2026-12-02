# Changelog

## Unreleased

**The window**

- The list of sessions is a drawer pinned at the window's left edge, outside the dock. Closed, it is a 36 px strip: a count of the sessions that newly need you and two letters per session, toned by whether it needs you, is working or is quiet. Open, it is the list with search and filter, at a width you drag. `Cmd+B` toggles it, and its `…` menu moves it to the right edge. It shows in every session and on every main-view page except the Sessions tab.
- The Sessions dock panel is gone, and so is the side column that `Cmd+B` used to hide. A stored dock state or a saved layout that names the panel loads without it and keeps the rest. `Working` now has the Library in the dock's leftmost column, beside the drawer.
- Settings has one control: a gear in the window's bottom-left corner, on every screen. The gear in the main view's title row and `Settings` in a session's `…` menu are gone.
- The count of the sessions that need you is on the drawer's strip only. The back-out and the Sessions tab no longer show one.

## 1.0.0 (2026-12-01)

The first public release. Spinner built itself with its own sessions from 2026-10-26.
The record is in [docs/history/](docs/history/README.md). Each choice is a dated line
under *Decisions* in [docs/SESSION_PROTOCOL.md](docs/SESSION_PROTOCOL.md).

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

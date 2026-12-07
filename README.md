# Spinner

Spinner is a local app that runs several coding agents on one feature, runs the app they
change, and follows the feature's pull requests until they merge.

![A session: the list of sessions pulled out at the left, the chat with an agent, the pull requests and a preview of the running app](docs/images/session.png)

## What it does

- A **session** is one feature: a directory of plain files, the agents, the git worktrees,
  the running stack and the pull requests.
- Several agents work on one session. A lead agent takes your request, adds other agents
  and tells them what to do. You talk to any of them in a chat.
- Each session runs its own **stack**: the Docker services and host services that a
  stack spec names. The stack spec is the project's (`spinner.yaml`), or, in a session
  with no project, the session's own. A preview shows each service at its own hostname.
- Spinner reads GitHub every minute for the session's pull requests: checks, reviews and
  review threads. The PRs panel and the list of sessions say what needs you, and the
  chat marks the question the lead asks you.
- The **Library** shows the session's files. An agent leaves documents and HTML pages
  there; you read them, edit them and comment on a passage. Under `Code` it also shows
  the session's repo worktrees, read-only: you look at the code the agents write and
  comment on its lines. A comment's thread stands in the code, under its lines. A file
  the session changed has a `file / diff` switch. This part is a trial.
- An agent looks at the UI it builds. Its `screenshot` tool takes a picture of a service's
  page, an HTML file or a URL, at a size and a theme, and the agent sees the picture in
  the tool's answer. The pictures are kept in the session, under `artifacts/shots/`.
- Terminal panels are shells in the session's worktrees. You open as many as you want.
- You arrange a session's panels in a dock: split, stack, minimize, maximize. Four presets
  come with the app, and you save your own layouts.
- The `+` of a group of panels opens a New tab. There you choose what it becomes: a
  panel, one of the session's pull requests or one of its files. A search finds them.
- The list of sessions is pinned at the window's left edge in every layout: a narrow strip
  that marks the sessions that need you or are working, and pulls out into the list.
- The **Skills** page shows the pi skills of your machine: which ones pi loads, what each
  does and what it costs in every prompt. You switch a skill off, remove it, and add one
  from a repository after you read its files.
- A plugin adds an integration. One ships with the app, switched off: Linear tickets for a
  session's pull requests.

## Status

Version 1.0. One person has used Spinner daily on macOS since October 2026.

- **macOS 14 or newer**: the author uses the app there and tests it by hand.
- **Linux**: CI runs the build, the lint and every package's tests on Ubuntu, and brings the
  sample stack up with Docker. Nobody uses Spinner on a Linux desktop yet.
- **Windows** is not tested.
- **The desktop app is macOS only, unsigned, and built from source.** No download exists:
  the app starts the daemon from the checkout that built it. An app you build yourself
  opens directly. macOS blocks an unsigned app that came from another machine until you
  open it with the Finder's right-click **Open**.

Spinner needs:

- [pi](https://pi.dev) (`@earendil-works/pi-coding-agent`) with a model provider logged in.
  Every agent is a `pi` process.
- Node 24 and pnpm 10.
- Docker Desktop or OrbStack, for stacks.
- `git`, and `gh` logged in, for pull requests.
- Optional: Chrome, Chromium, Edge or Brave, for the agents' screenshots. Spinner bundles
  no browser; `SPINNER_BROWSER` names another one, and `spinner doctor` says which is found.

## Install and first run

```bash
git clone https://github.com/25batesc/spinner.git && cd spinner
pnpm install
pnpm -r build
pnpm spinner doctor            # one line per check; a FAIL line says what to do
pnpm spinner daemon start      # background; the log is ~/.spinner/daemon.log
open http://localhost:7777     # the web UI
```

In the UI, press **+ New session**, pick a project and say what you want. Spinner creates
the session and starts its lead agent. A project is a codebase you come back to: its
repos, and its stack spec, the `spinner.yaml` that says what must run. The Projects page
makes one, and [docs/STACK_SPEC.md](docs/STACK_SPEC.md) describes the file. A project's
page also shows the main checkout of each repo under `Code`, read-only, with the branch
that is checked out there.

`pnpm spinner daemon status|stop|restart|logs` manage the daemon. `daemon install` starts
it at login on macOS. The daemon finds `pi` on `PATH`; set `SPINNER_PI` when it is
elsewhere.

### The sample stack

`examples/sample-stack` is a small API, a web page and Postgres. It needs no secrets.

```bash
pnpm spinner new --project examples/sample-stack "try it"   # prints the session; s001 on a fresh machine
pnpm spinner seed rebuild s001     # once per machine; starts the shared Postgres
pnpm spinner up s001               # the proxy, three containers, a database clone; prints the URLs
```

The session now shows in the UI with its services, and the preview shows
`web.try-it.sample.localhost`: the service, the session's short name and the project.
`web.s001.localhost` reaches it too. Browsers resolve `*.localhost`; `curl` on macOS needs
`curl -H 'Host: api.s001.localhost' http://127.0.0.1/items`. `pnpm spinner close s001`
removes the containers, the database clone and the worktree; the branch stays.

To share a project with a teammate:

1. Open Projects, then the project, and press `Export…`.
2. Read the warnings: each one is a line that still names your machine.
3. Press `Download <name>.spinner.yaml`, or `Copy`.
4. Send the file. It never holds a secret.

The teammate opens Projects and presses `Import project`. A first start, with no session
yet, has `Import a project file…` on Home. The page reads the file and shows every command
it can run. After `I read them. Continue` each repo gets a place: a clone that was found,
another folder, or `Clone it for me`. `Import` writes the project, and `This machine` lists
what the Mac still lacks, with a `Fix` button where the file has a fix.

A service whose spec has a `login` is signed in for you: enter the account once under
`Accounts` on the project's page, and every session's preview of that service signs in
before it shows the page. The values stay in a file on your Mac that only your user can
read. See [Signing in to previews](docs/STACK_SPEC.md#signing-in-to-previews).

The same three steps are commands: `pnpm spinner project export <name> --out
acme.spinner.yaml`, `pnpm spinner project import acme.spinner.yaml` and `pnpm spinner
project check <name>`. See [Sharing a project](docs/STACK_SPEC.md#sharing-a-project).

### The desktop app

```bash
pnpm --filter @spinner/desktop package       # an unsigned Spinner.app under packages/desktop/dist-app/
pnpm --filter @spinner/desktop install-app   # copies it to ~/Applications
open -a Spinner
```

The desktop app is the same UI in an Electron window. Its previews are top-level pages, so
an app that keeps its login in cookies stays logged in. It also posts the notifications.

### What was run for this page

On 2026-12-01, on macOS, from this tree: `pnpm install`, `pnpm -r build`,
`pnpm spinner doctor`, and `daemon start`, `status`, `restart` and `stop` on a scratch
home, with the UI served on its port. Not run that day: the `git clone` line, the sample
stack commands and the desktop commands. CI runs `new`, `seed rebuild`, `up` and `close`
on the sample stack on every push.

## A tour

![Home](docs/images/home.png)

Home: the box of a new session, and the list of sessions beside it. The app starts in the
session you opened last, and on Home the first time. Every session is one row of the
list, under the header of its project, the one you changed last first. Opening a session
does not move it; a message, an action or a saved file does. A click on a header folds
its project, and its `+` starts a session in that project. A row says what the session
needs or does, its pull requests by state, its stack and its cost. A click on a row
shows the session: its chat and its panels. The title bar of a session says its project,
then its name.

![The Library](docs/images/library-artifact.png)

The Library, open on an HTML page an agent wrote. The page runs sandboxed.

![The PRs panel](docs/images/pull-requests.png)

The PRs panel: each change of the session with its checks, its review and what it needs
from you.

![Terminals and a saved layout](docs/images/terminals-layout.png)

Two Terminal panels below a preview, and the layout menu with the presets and a saved
layout.

![Settings, Integrations](docs/images/settings-plugins.png)

Settings, Integrations: the Linear plugin switched on. It adds the Tickets page.

![The import of a project file](docs/images/import-project.png)

The import of a project file a teammate sent: the commands it can run, then a place for
each repo.

Keys: `Cmd+K` opens the session switcher, `Cmd+J` goes to the next session that needs you,
`Cmd+B` pulls the list of sessions out and pushes it back, and `Cmd+N` shows Home for a new
session from anywhere. Pressed in a session, `Cmd+N` chooses that session's project. In
the list, Up and Down walk the headers and the rows, and Left and Right fold and unfold a
header. In a session, `Cmd+T` opens a New tab in the panel group you are in.
A browser tab keeps `Cmd+N` and `Cmd+T` for itself; the desktop app has both. Projects,
Skills and the pages of plugins are at the foot of the list. The Skills page changes pi's
own configuration, so a change holds for pi in a terminal too. It reaches the agents that
start after it. The gear in the bottom-left corner opens
Settings from every screen.

## How it works

One daemon owns everything. It keeps each session as a directory of YAML, Markdown and
JSONL under `~/.spinner`, with no database. It hosts each agent as a `pi` process in RPC
mode, runs each stack, reads GitHub with your `gh` login, and serves the web UI. The CLI,
the browser and the desktop app are clients of the daemon. A pi extension gives the agents
their Spinner tools. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the detail.

```
  browser UI      desktop app (Electron)      spinner (CLI)
       └────────────────┬──────────────────────────┘
                        │ HTTP and WebSocket on 127.0.0.1:7777
┌───────────────────────▼──────────────────────────────────────┐
│ spinnerd, the daemon (packages/daemon)                        │
│ sessions · agents · stacks · pull requests · files · plugins  │
└──────┬──────────────┬───────────────┬──────────────┬─────────┘
       │              │               │              │
 ~/.spinner/     pi --mode rpc    Docker and     GitHub, through
 sessions/<id>/  one per agent,   host services  your gh login
 plain files     in a worktree    per session
                 + pi extension   (spinner.yaml)
```

## Safety

- Everything runs on your machine: the daemon, the agents and the stacks.
- The daemon listens on `127.0.0.1` only. It answers its own page and refuses a request
  from any other web page. This is not a login: a process on your machine can call the API.
- **Agents are not sandboxed.** An agent is a `pi` process with your rights. It works in
  the session's worktrees, and it can read and change anything that you can.
- By default a lead agent does not push or write to GitHub; you do that from the PRs
  panel. This is a guard in the agent's tools, not a boundary. Settings has a switch that
  lets the lead push, comment and merge as you.
- An HTML page that an agent wrote runs sandboxed, with an opaque origin. It cannot call
  the daemon or read another session.
- Secrets live in `~/.spinner/env`, mode 600. Spinner never writes that file, and the
  daemon refuses a secret in `config.yaml`.
- A session can have a spend limit. At the limit Spinner pauses the session's agents until
  you raise the limit.
- A plugin runs with the daemon's full rights. Read a plugin before you add it.

[SECURITY.md](SECURITY.md) says how to report a problem and what counts as one.

## Plugins

An integration lives outside the base app, as one package under `plugins/`.
Spinner ships with one, [Linear](plugins/linear/README.md), switched off; turn it on in Settings › Integrations.
To write one, run `tools/new-plugin.sh <id>`, which copies [the example](examples/plugins/hello/README.md), and read [docs/PLUGINS.md](docs/PLUGINS.md).

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the daemon and its parts, the stack runner, the hostnames, the clients.
- [docs/SESSION_PROTOCOL.md](docs/SESSION_PROTOCOL.md): the session directory and `session.yaml`. The Decisions at its end record every choice.
- [docs/STACK_SPEC.md](docs/STACK_SPEC.md) and [docs/stacks/](docs/stacks/README.md): `spinner.yaml`, and recipes by stack shape.
- [docs/DAEMON_API.md](docs/DAEMON_API.md): every route of the daemon, the events and the settings.
- [docs/PLUGINS.md](docs/PLUGINS.md): how to write a plugin.
- [docs/DESIGN.md](docs/DESIGN.md) and [docs/WRITING.md](docs/WRITING.md): the design language of the UI, and the writing rules of the docs.
- [docs/designs/](docs/designs/README.md): the design the product follows.
- [packages/desktop/README.md](packages/desktop/README.md): the desktop app.
- [CHANGELOG.md](CHANGELOG.md): what each release holds.

History: [docs/history/](docs/history/README.md).

## Why

An agent writes a well-described change for almost nothing. What takes the day is what
comes after: the review bot, the comments, a local test, the peer review, the merge. With
four features in flight, that work spreads over transcripts, pull requests and branches.
Spinner puts one feature in one window and tells you which one needs you now.
[docs/WHY.md](docs/WHY.md) has the longer account, and the sketch that started this:

![The sketch that started this](docs/images/first-sketch.png)

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to build, test and send a change.

## Credits

Spinner is by Cullen Bates. Its agents are [pi](https://pi.dev) processes.

Spinner's subagent rows and several of its ideas come from running Google's Elephant-Goldfish Model (EGM, Apache-2.0, https://github.com/google/elephant-goldfish-model). Spinner no longer fetches or bundles EGM; its skills work as ordinary pi skills. EGM is not an officially supported Google product.

## License

MIT. See [LICENSE](LICENSE).

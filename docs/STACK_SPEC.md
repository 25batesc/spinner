# Stack spec (`spinner.yaml`)

A stack spec is the text that says what must run. A project owns one, in one file, and every session of the project runs a stack from its own copy of it. A session with no project can own one too: see [A session's own stack spec](#a-sessions-own-stack-spec). Spinner renders a stack spec, per session, into `stack/compose.yaml` and `stack/.env`. The format is generic: any set of repos and services that Docker Compose can run. Nothing in Spinner knows about a specific company's repos.

## Where the file lives

Spinner looks for the spec in this order:

1. `--project <path-or-name>` on the command line.
2. `spinner.yaml` at the root of the current repo (a monorepo commits it and shares it with the team).
3. `local/<name>/spinner.yaml` inside a Spinner checkout (gitignored; for private multi-repo setups).
4. `~/.spinner/projects/<name>/spinner.yaml` (private, outside any repo).

A multi-repo project (several repos, one app) uses option 3 or 4, because the spec spans repos and should not live in one of them. Everything under `local/` and `~/.spinner/` stays on your machine.

Everything marked `# TODO` below is a placeholder for the real command, port or path.

## Example: a multi-repo project

The fictional *acme* project has an API, an admin app and a customer web app in three repos, plus Postgres and a Temporal dev server.

```yaml
name: acme
base: main                                   # the branch PRs land in

repos:
  backend:
    path: ~/code/acme-backend
    base: develop                            # optional: overrides the top-level base for this repo
  admin:
    path: ~/code/acme-admin
  web:
    path: ~/code/acme-web

services:
  backend:
    repo: backend
    image: spinner/acme-backend-dev          # built once from repos.backend/Dockerfile.dev
    runtime: node                            # node (default) | python; picks the dev image base and deps volume kind
    wrapper: bin/doppler-run.sh acme         # optional: prefix for `command`, run from the worktree (secrets injection)
    workdir: .                               # optional: directory inside the worktree where `command` runs
    command: pnpm dev                        # TODO
    port: 3000                               # the port the dev server listens on
    host: api                                # → api.<short name>.acme.localhost
    env:
      DATABASE_URL: postgres://postgres:postgres@postgres:5432/${SESSION_DB}
      TEMPORAL_ADDRESS: temporal:7233
      PUBLIC_URL: http://api.${SESSION_HOST}
    healthcheck: GET /health
    depends_on: [postgres, temporal]
    deps_volume: pnpm-store                  # named volume keyed by lockfile hash

  worker:                                    # a second process from the same repo
    repo: backend
    image: spinner/acme-backend-dev
    command: pnpm worker
    env:
      DATABASE_URL: postgres://postgres:postgres@postgres:5432/${SESSION_DB}
      TEMPORAL_ADDRESS: temporal:7233
    depends_on: [temporal]

  admin:
    repo: admin
    image: spinner/acme-admin-dev
    command: pnpm dev --host
    port: 5173
    host: admin
    env:
      VITE_API_URL: http://api.${SESSION_HOST}
    depends_on: [backend]

  web:
    repo: web
    image: spinner/acme-web-dev
    command: pnpm dev --host
    port: 5173
    host: web
    env:
      VITE_API_URL: http://api.${SESSION_HOST}
    depends_on: [backend]

  temporal:
    image: temporalio/temporal:1.3.0         # pin a version
    command: server start-dev --ip 0.0.0.0 --db-filename /data/temporal.db
    port: 8233                               # Temporal web UI
    host: temporal                           # → temporal.<short name>.acme.localhost
    volumes: [temporal-data:/data]

database:
  mode: template                             # template | per-session
  server: spinner-postgres                   # shared container, started once by spinnerd; or `external`
  # external: { host: 127.0.0.1, port: 54322, user: postgres }   # a server Spinner does not manage
  version: "16"
  template: acme_seed
  seed:
    migrate: cd backend && pnpm migrate      # run inside the backend image
    fixtures: cd backend && pnpm seed        # or restore a scrubbed dump
    # dump: ~/dumps/acme-scrubbed.sql.gz

proxy:
  http_port: 80                              # Traefik; falls back to 8080 if 80 is taken
  strip_frame_headers: [temporal]            # services to embed that send X-Frame-Options

harness:
  default: pi                                # the harness new agents use; pi in v1
  pi:
    trust_projects: true                     # pass --approve so project .pi/ skills and extensions load

pipeline: {}                                 # see ARCHITECTURE → Pipeline tracker. Empty = plain GitHub.

designs:                                     # where a session's EGM design doc lives (optional)
  repo: backend                              # a key of repos; default: the first repo
  dir: docs/designs                          # relative to that repo; default: docs/designs
```

A monorepo needs one entry under `repos` and `path: .`. A single-service project needs one service and no `proxy` changes.

## Semantics

**Repos.** Each entry becomes a git worktree per session at `worktrees/<name>` on the session branch. Seed links and seed file copies happen then. When a `seed_links` lockfile differs from the primary checkout, `install:` runs in a `setup` job beside the lead, not before the lead starts. See [stacks/worktree-dependencies.md](stacks/worktree-dependencies.md). A repo with no commits ahead of its base at `spinner pr` time gets no PR. The base is `repos.<name>.base` when set, otherwise the top-level `base`; worktrees start from it, PRs target it, and the pipeline watches merges into it.

**Services.** Each becomes a compose service in project `spinner-<id>`. If `repo` is set, the worktree is bind-mounted at `/app` and `command` runs there (in `workdir` when set), so edits hot-reload. `runtime: python` selects a Python dev image base and a `venv` dependency volume instead of a package-manager store; the lockfile hash that keys the volume comes from `uv.lock`, `poetry.lock` or `requirements*.txt`. `wrapper` is a command prefix that runs every `command` of that service, for a secrets injector such as Doppler; Spinner never reads or stores the secrets it injects. `spinner build` builds `image` from the repo's dev Dockerfile and caches it; it rebuilds when the Dockerfile or lockfile changes. `port` + `host` produce Traefik labels, one `Host()` for each address of the service (see [Addresses](#addresses)); services without `host` are internal only. `healthcheck` gates the previews and the `up` command's exit. `preview: top-level` marks a service whose app needs its own top-level page, for example one with a `SameSite=Lax` login cookie: the desktop app shows it in a `WebContentsView`, and the browser UI keeps the iframe but says to open it in a tab. The default, `frame`, is an iframe in both.

**Variables available in `env`.** `${SESSION_HOST}` (the address after the service's label, e.g. `evals.atlas.localhost`; write `http://api.${SESSION_HOST}`), `${SESSION_ID}` (e.g. `s17`), `${SESSION_DB}` (`spinner_s17`), `${SESSION_BRANCH}`, `${SESSION_DIR}`, plus anything in the host environment allow-listed under a `pass_env:` key (API keys for third-party services the backend needs).

**No database.** A spec without a `database` block has no database: `up` starts no Postgres container, clones no template and joins none to the session network; `close` and `reset` drop nothing; `${SESSION_DB}` still names `spinner_<id>` and nothing uses it. This is the shape of a project whose checks are its own tests, such as Spinner itself.

**Database, `template` mode.** `spinnerd` keeps one Postgres container alive, or, with `server: external`, connects to a server it does not manage (for example the Postgres inside a local Supabase stack). With an external server Spinner only creates and drops databases there; `spinner doctor` checks that the server answers and refuses `up` otherwise. Services that use the server's other APIs (auth, storage) keep sharing them across sessions; only the database is per session. `spinner seed rebuild` creates the template database from scratch (migrations, then fixtures or a dump) and marks it as a template. `spinner up` clones it into the session's database; `spinner db reseed <session>   # planned; today: close and new` drops and re-clones; `spinner close` drops it. Cloning is a file copy inside Postgres, so a few hundred MB takes a couple of seconds. The daemon prompts for a rebuild when the migration directory hash changes on `base`.

**The database viewer.** A session's `Database` panel reads the session's own database, `spinner_<id>`, on the server this block names: Spinner's own `spinner-postgres`, or the `external` one with its host, port, user and password. It lists the tables and views and shows their rows, and it has a query box for one statement. It works while that database exists, also while the stack is down, and it never reads the template database. It cannot change the database's data or schema: every statement runs in a read-only transaction, and Postgres refuses a write for every role. That does not cover what Postgres lets a superuser do on the server itself (`COPY … TO PROGRAM`, `COPY … TO` a server file, `lo_export`, `pg_terminate_backend`), and Spinner's own `spinner-postgres` connects as a superuser. The password never reaches the browser. A spec without a `database` block has nothing for the panel to show, and the panel says so. The routes and their bounds are in [DAEMON_API.md](DAEMON_API.md#the-database-viewer).

**Database, `per-session` mode.** A `postgres` service is added to the session's compose project from a prebuilt image whose data directory already contains the seed (`spinner seed rebuild` builds that image). Slower to start, fully isolated, lets a branch run a different Postgres version.

**Temporal.** Optional, like any other service. When present, it runs per session, so workflow tasks never cross branches, and its UI gets a preview.

**Proxy.** The daemon starts one shared Traefik container on the first `up`.
Docker publishes `proxy.http_port` (default 80) on `127.0.0.1` only. Use the service's
`.localhost` URL on the same machine. Spinner leaves an already running proxy in place.
Labels on each service do the routing. `strip_frame_headers` adds a response-header
middleware that removes `X-Frame-Options` and the `frame-ancestors` CSP directive so the
web UI can embed the service.

**Harness.** Which agent harness new agents use, and harness-specific options. For pi, `trust_projects: true` passes `--approve`, so the repo's `.pi/` skills, extensions and settings load. Your user-level pi configuration (`~/.pi/agent`: skills, extensions, `AGENTS.md`) always loads, because Spinner runs pi with your agent directory.

**Pipeline.** Settings for the pipeline tracker: review-bot logins, the approval check and policy, merge-queue kind, Slack. See [ARCHITECTURE.md](ARCHITECTURE.md#pipeline-tracker-packagesdaemonsrcpipeline). An empty block means a plain GitHub repo: PR open → checks → reviews → merged, with no bot stage and no Slack.

**Designs.** Where the design doc of a design-track session lives ([designs/egm-adoption.md](history/designs/egm-adoption.md), D3). `repo` is a key of `repos` and defaults to the first repo. `dir` is relative to that repo and defaults to `docs/designs`. The lead's `design_doc` tool accepts only a `.md` file directly in that directory of the repo's worktree. `spinner.yaml` is refused when `designs` is not a mapping, when a key is not a non-empty string, or when `repo` is not a key of `repos`.

**A plugin's block.** A plugin owns the top-level key named by its id ([PLUGINS.md](PLUGINS.md#the-data-rule)). The base carries such a block and reads nothing inside it: the loader keeps it, the project's page shows it with the file, and export writes it out. While the plugin is on, the plugin checks its block, and a problem is one sentence with the key and the line, as for a base key. Such a problem does not fail the load, as a problem in a base key does: the project is listed, opens and starts sessions, its page and `spinner project check` show the problem as a warning, and the plugin refuses its own work for the project until the block is corrected. While the plugin is off, and in a Spinner without the plugin, the block is carried and not checked. A top-level key that neither the base nor a plugin owns is carried too.

## Addresses

An address is the URL of one service of a stack. A service with a `host` has two, and both reach it for as long as the stack is up:

| Session | Address | Also |
|---|---|---|
| A session of the project `atlas`, short name `pricing-evals` | `http://web.pricing-evals.atlas.localhost` | `http://web.s039.localhost` |
| A session of the project `arena`, short name `gear-drops` | `http://console.gear-drops.arena.localhost` | `http://console.s073.localhost` |
| A session with no project, short name `platformer` | `http://play.platformer.localhost` | `http://play.s081.localhost` |

The readable one is `<host>.<short name>.<project>.localhost`, or `<host>.<short name>.localhost` for a session with no project. The other is `<host>.<session id>.localhost`, which is what every stack had before 2026-12-06. It is never taken away, so a bookmark and a file that names it keep working. The proxy listens on `proxy.http_port`; an address has that port unless it is 80.

**The short name** is the session's name in its addresses. It is one DNS label: lower-case letters, digits and dashes, a letter first, at most 30 characters, and never of the form `s<digits>`, which is an id. A session gets it once, at the first spin up of its stack, from its title at that moment: the words in lower-case ASCII, without filler words (`the`, `of`, `for`) and without the project's own words, the first three, joined by dashes. `Pricing evals` in `atlas` gives `pricing-evals`; `Fix the refund flow in checkout` gives `fix-refund-flow`; a title that leaves no word gives the session's id. A name that another live session of the same project has gets `-2`, `-3`. A new title does not change it. You change it in the Services panel while the stack is down (`PUT /sessions/:dir/short-name`); while the stack is up or spinning up the change is refused with a sentence, because the routes and the services' environment carry the name. The lead has no tool for it. The name is kept as `short_name` in `session.yaml`.

**The project in the address** is the project's name, which is already lower-case letters, digits and dashes. A name that is not a DNS label (a dash first or last, more than 63 characters) or that reads as a session id (`s3`) is left out, and the sessions of that project have the address with the id only.

**`${SESSION_HOST}`** in a service's `env` is the address after the service's label: `pricing-evals.atlas.localhost`, or `platformer.localhost`. A stack spec writes `http://api.${SESSION_HOST}` for the address of its `api` service. `${SESSION_ID}` means what it always meant.

**A project's new name.** You rename a project on its page (`POST /projects/:name/rename`, [DAEMON_API.md](DAEMON_API.md#a-projects-rename)). The rename is refused while a stack of the project is up, because the addresses carry the name. A session of the project then has the new name in its readable address, and the address with the id is the same as before. A spec with a `database` block and no `template` gets `template: <old name>_seed` written into it: the template database keeps its name.

**Which address Spinner shows.** Spinner shows, opens and gives to the agents the readable address. There is one exception: a stack spec that writes its own services' addresses with the id (the text `${SESSION_ID}.localhost` in an `env`). A page opened at one name that calls its API at the other can fail the app's own origin rules, so for such a stack the address with the id stays the shown one, and `${SESSION_HOST}` is `s039.localhost` there. This is a supported state and nothing asks you to leave it. The rule is one function, `shown_address` in the protocol's `address.ts`.

**From `${SESSION_ID}.localhost` to `${SESSION_HOST}`.** The check of such a project (`This machine` on the project's page) has one line, a note and not a lack: `addresses use the session's id`, with the number of places. Its button, `use readable addresses`, says what it will do before it runs: it writes `${SESSION_HOST}` in place of exactly `${SESSION_ID}.localhost` in the project's file, and keeps the file as it was in `<home>/projects/<name>.replaced-<time>/spinner.yaml`, the way a replaced project is kept. Nothing rewrites a project's file by itself. A new session has the new file from the start. A session that exists keeps its copy until its project is attached again (the lead's `project` `attach`, `POST /sessions/:dir/attach`), and shows the readable address from its next spin up.

**A stack that is up when a build with readable addresses starts** keeps the addresses it has. Its session gets a short name at its next spin up, and nothing changes under it before that: its route file is not rewritten.

**What shares a name in the browser.** A browser separates pages by host and by site, and the site of `web.pricing-evals.atlas.localhost` is `atlas.localhost`. Checked in Chrome 145 on 2026-12-06 with two hosts under one parent:

- A cookie with no `Domain` stays with its host. One session's login is never sent to another session's service, with or without a project in the address.
- A cookie with `Domain=pricing-evals.atlas.localhost` is shared by the services of that one session, as `Domain=s039.localhost` is.
- A cookie with `Domain=atlas.localhost` is kept by the browser and sent to every session of the project. With the id in the address the like of it (`Domain=localhost`) is refused by the browser. An app must not set a cookie's `Domain` to the project's part of the address; `${SESSION_HOST}` is the widest it may name.
- Two sessions of one project are one site. A request from a page of one to a service of the other is `same-site`, so `SameSite=Lax` and `SameSite=Strict` cookies of the other session go with it. With the id in the address they are two sites and those cookies stay behind. An app must not rely on `SameSite` to keep the page of one session from acting on another session of the same project; it checks `Origin`, which still differs.
- `localStorage` and the other storage are per origin and do not change.
- The browser may put two sessions of one project in one process; two sites get a process each.

Sessions with no project, and sessions of different projects, are separate sites, as two sessions always were.

## Sharing a project

A project file can be sent to another person. Four keys make that work; all are optional, and a file without them loads as it always has.

| Key | What it is |
|---|---|
| `repos.<key>.url` | The git URL of the repo. Export fills it from the primary checkout's `origin`. Import finds a clone by it, or clones from it. `path` stays as a hint: teams often use the same folders. |
| `requires:` | A list of `{name, check, fix?, help?, repo?}`: what a machine needs that no other key says (a tool, a login, a file). `check` is a shell command; exit 0 means the machine has it. `fix` is a command Spinner runs when the person asks for it. `help` is one sentence. `repo` makes that repo's primary checkout the working directory; without it the commands run in the project directory. At most 32 lines; a command has at most 2000 characters. |
| `files:` | A map of relative path to text, written under the project directory on import. Export fills it with the text files the spec names beside itself (each `dockerfile`, the seed `dump`). At most 16 files of 64 KB each. A path is relative, has no `..`, and is not `spinner.yaml`. |
| `${REPO_<KEY>}` | The path of that repo's primary checkout. `<KEY>` is the repo key in upper case with `-` as `_`: `repos.acme-web` is `${REPO_ACME_WEB}`. It expands wherever `${SESSION_ID}` does (`env`), and in `wrapper`, `install`, `preflight`, `command`, the `requires` commands and the seed commands. A name that is no repo's is an error that names the line, unless `pass_env` lists it. |

```yaml
repos:
  backend:
    path: ~/code/acme-backend                # a hint on another machine
    url: git@github.com:acme/acme-backend.git

services:
  backend:
    repo: backend
    runtime: host
    wrapper: ${REPO_BACKEND}/bin/doppler-run.sh acme
    command: $HOME/.local/bin/uv run serve   # the shell fills $HOME

requires:
  - name: doppler login
    check: doppler me
    fix: doppler login
    help: Each person logs in to Doppler with their own account.
  - name: backend dependencies
    check: test -d .venv
    fix: uv sync
    repo: backend

files:
  docker/backend.Dockerfile: |
    FROM python:3.12
```

The four steps, as commands. The app has the same steps as screens: `Export…` on a project's page, `Import project` on the Projects page, and `This machine` at the end of the import and on a project's page.

1. **Export.** `spinner project export acme --out acme.spinner.yaml` (or `GET /projects/acme/export`) writes the project as one file: the spec with its comments, `url` beside each repo's path, `${REPO_<KEY>}` in place of a repo's path inside commands and `env`, `$HOME` in place of the home directory inside commands, and the named files under `files:`. It prints a warning for each thing it could not make portable: a repo without an `origin`, a file too large to carry, and every absolute path left in a command that runs on the host, with its line. Nothing on the machine changes.
2. **Send the file.** It is text. It never holds a secret: `pass_env` and `requires` name what is needed, and each person brings their own values and logins.
3. **Import.** `spinner project import acme.spinner.yaml` prints the repos with the clones found on this machine, the services, and every command the file can run, then asks. A project file is code: read the commands before you say yes. Nothing of the file runs before that. Each repo is then a clone that was found (by its `origin`, at the hinted path first, then in a search of the home directory three levels deep), a path you give (`--repo backend=~/work/backend`), or a new clone (`--clone-into ~/spinner-projects/acme` clones each repo that has no clone on this machine into `<dir>/<key>`, with your own git credentials; a clone that was found is used, not cloned again). The result is an ordinary project, `<home>/projects/acme/spinner.yaml`, with this machine's paths. A project of the same name is refused unless you pass `--replace`; the old directory is then kept beside it as `acme.replaced-<time>`. The example and a linked project are never written over.
4. **Check.** `spinner project check acme` says what this machine lacks, one line per fact: each repo is a clone with the right `origin`; each `seed_files` and `seed_links` path exists in its primary checkout; each `pass_env` name has a value; Docker answers; the proxy's port is free or Spinner's own; an external database answers; the template database exists; each image Spinner builds is built. The `requires` lines follow. A line is `ok`, `missing` or `unknown` (the check could not run, or ran past 20 seconds). `spinner project fix acme <id>` runs the fix of a line that has one: a `requires` line's `fix`, the seed rebuild for a missing template, the build of a missing image. It exits 1 while a line is missing. The check works for every project, imported or not.

[examples/sample-stack/spinner.yaml](../examples/sample-stack/spinner.yaml) has two `requires` lines to copy from.

## Signing in to previews

Every session has its own hostnames, so every session is a new origin with an empty cookie jar. A service can say how its login form is filled, and a person enters the account once per project on his machine. When a preview of that service opens, Spinner signs in first and then shows the page.

```yaml
accounts:
  dev:
    label: Your acme dev account          # one line, shown where he enters it
    fields: [email, password]             # 1 to 6 names; a field named `password` is masked

services:
  web:
    host: web
    login:
      account: dev                        # a key of accounts
      page: /auth/signIn                  # a path on the service's host that shows the form
      fill:                               # 1 to 6 entries: a CSS selector per field
        - { field: email, into: 'input[type="email"]' }
        - { field: password, into: 'input[type="password"]' }
      submit: 'button.sign-in'            # a CSS selector; pressed after the fields are filled
      left: /auth                         # optional; default: `page`
```

| Key | What it is |
|---|---|
| `accounts.<name>` | A `label` of one line (at most 120 characters) and `fields`, 1 to 6 names. At most 8 accounts. A name is lower-case letters, digits, `-` and `_`. |
| `services.<name>.login.account` | A key of `accounts`. A service without a `host` cannot have a `login`. |
| `login.page` | An absolute path on the service's host that shows the login form. |
| `login.fill` | 1 to 6 entries `{field, into}`: a field of the account and the CSS selector of its input. A selector has at most 300 characters. |
| `login.submit` | The CSS selector of the control that is pressed. |
| `login.left` | A path prefix. The app is signed in when the page's path no longer starts with it. Default: `page`. |

A file that names an unknown account, a field the account lacks, a `page` or `left` that is not an absolute path, or an empty selector does not load; the sentence names the key and the line. A file without these keys loads and renders as before. Export keeps them: they hold no secret.

**What is stored where.** The spec holds the names. The values are entered under `Accounts` on the project's page and kept in `<home>/accounts/<project>.json` (directory mode 700, file mode 600), on this machine only. They are never in the project file, a session file, a log, an event or an export. `spinner project check` has one line per account a service uses, `account.<name>`.

**How it runs.** For a service with a `login`, the session's proxy sends `/__spinner/` on the service's own hostname to the daemon. The preview opens `http://<host>/__spinner/login/<token>?next=<path>`. The daemon answers one small page of the app's own origin. The page loads `page` in a frame, waits until every `fill` selector and the `submit` selector match, pauses 400 ms, sets each field as a person's typing does (the native value setter, then `input` and `change` events, so React and other frameworks see it), presses `submit`, and goes to `next` when the frame's path has left `left`. An app that is signed in already leaves its login page by itself, and the page goes to `next` at once. After 20 seconds without that, the page goes to the app's own login page and the person signs in by hand. The token is random, good for one load within 60 seconds, and bound to the session and the service.

**Which spec is read.** A session keeps a copy of the spec it was made with, and everything that says what its stack is (the services, their hosts and ports) comes from that copy: that cannot change under a running session. `accounts` and each `services.<name>.login` are the exception. They are read from the project's spec as it is now, each time they are needed: for the preview, for the sign-in address and for the page that fills the form. A sign-in rule changes how a page is filled, not what the stack is, so a `login` you add or a selector you fix reaches every session of the project at once, also one that has been up for weeks. The project is found by the session's project name, as the plugins find it. A session whose project is gone, or whose spec no longer loads, has no sign-in, and the preview says so in one sentence. A `login` of a service that the session's own stack does not have is ignored.

**A stack that is already up.** `spinner up` writes the proxy route. A stack that was brought up before its project had a `login`, or by an older Spinner, has none. The first sign-in request writes it, with the same function `up` uses, into the directory the running proxy watches; a file that already holds the route is not touched. Nothing is started or restarted: the proxy takes a changed file by itself. The request then asks the proxy until the sign-in path answers as the daemon does, for at most 6 seconds, and only then answers the address. When no proxy runs, or the route does not answer in that time, the preview says to run `up` again.

**Limits.**

- A second factor, an expired password, a captcha or a login by single sign-on only is not automated. The person gets the app's own login page, and the preview says why.
- An app whose login page refuses to be framed (`X-Frame-Options`, `frame-ancestors`) is not signed in; list the service under `proxy.strip_frame_headers`.
- An app that keeps its login in a `SameSite=Lax` cookie needs `preview: top-level`. The desktop app's view and `Open it in a tab` sign it in. A frame of the browser UI cannot hold that cookie, so Spinner does not try there.
- The password is in a file that only your user can read. A keychain is later work.
- The proxy reaches the daemon at `host.docker.internal`, which Docker Desktop and OrbStack resolve on macOS. On Linux the proxy container needs a `host-gateway` entry for that name and the daemon must listen on the bridge address; neither is built, and Linux is not tested.

[examples/sample-stack](../examples/sample-stack/spinner.yaml) has a `login`: its web page has a form at `/login` (any email; the password is `sample`). A session of the sample finds it with no setup.

## The project library

An optional top-level `library` key maps a project library for the project. A spec without `library` has no project library, and nothing changes for it.

```yaml
library: { repo: web, path: docs }   # a folder of one repo of the project
library: private                     # a private folder in the home directory
```

**In a repo.** `repo` names a key under `repos`. `path` is a relative folder below the repo's root. It cannot be empty, cannot be `.`, and cannot hold `..` or `.git`. Every session reads and writes the folder in its own worktree, and changes reach other sessions through a merge.

**Private.** `library: private` uses `<home>/library/<project>/`, created when first needed. Use it for a project whose repo does not take your notes. All sessions of the project share that one folder.

- A rename of the project moves `<home>/library/<project>/` with the rest of the rename writes.
- Deleting the project never deletes `<home>/library/<project>/`. The folder stays in the home directory so no notes are lost.
- Exporting the project does not carry the private folder. The folder stays private on this machine.
- A session's own stack spec refuses `library`, as it refuses `repos`.

## A session's own stack spec

A session with no project has no worktree, no change and no pull request. It builds under its `artifacts/` directory. When that work needs a server, the session can have a stack spec of its own and a stack that runs from it, with no project. The operator, 2026-12-04: "doesnt it make sense to decouple the project concept from a stack so that a session can have a stack without being in a project?"

The lead writes it with the `stack` tool: `help`, then `define` with the text, then `up`. The daemon checks the text and keeps it at `<session>/stack/spinner.yaml`, the place where the copy of a project's stack spec lives. An agent does not edit that file.

An example for a small web demo whose files are in `artifacts/demo/`:

```yaml
services:
  web:
    runtime: host
    command: python3 -m http.server $PORT    # Spinner gives the port
    workdir: demo                            # artifacts/demo
    host: web                                # → web.<short name>.localhost
    healthcheck: GET /
```

**The subset.** A session's own stack spec has these keys and no other.

| Key | What it is |
|---|---|
| `services` | 1 to 16 services. A name is lower-case letters, digits and dashes, at most 63 characters. |
| `services.<name>.runtime` | `node` (the default), `python` or `host`. |
| `services.<name>.image` | For `node` and `python`: the image, pulled and never built. At most 200 characters. A host service has none. |
| `services.<name>.command` | What runs. Required for `runtime: host`. At most 2000 characters. |
| `services.<name>.workdir` | A folder under `artifacts/` where `command` runs. A path that leaves `artifacts/` is refused. |
| `services.<name>.port` | The port a container listens on, 1 to 65535. A host service has none: it listens on `$PORT`. |
| `services.<name>.host` | The label of the service's address, `<host>.<short name>.localhost` ([Addresses](#addresses)). A container with a `host` needs a `port`. |
| `services.<name>.env` | At most 64 names; a value is text, a number, `true` or `false`, at most 2000 characters. `${SESSION_HOST}`, `${SESSION_ID}`, `${SESSION_DIR}` and `${PORT}` expand as in a project's stack spec. |
| `services.<name>.healthcheck` | `GET /path`. `up` waits for it. A container needs a `port` for it. |
| `services.<name>.depends_on` | A list of services of this spec. |
| `proxy.http_port` | The port the machine's proxy listens on, when it is not 80. |

The text has at most 64 KB. The daemon sets `name` (the session's id) itself, and writes `base` and an empty `repos` into the file so that everything that reads a stack spec reads this one too.

**Where a service runs.** A service has no `repo:`. It runs from the session's files.

| Runtime | Where `command` runs |
|---|---|
| `host` | On this machine, in `<session>/artifacts/<workdir>`, on the files as they are. |
| `node`, `python` | In a container of `image`, with `<session>/artifacts` mounted at `/app`, in `/app/<workdir>`. |

**What is refused.** Each refusal is one sentence that names the key, and a text with two problems gets two sentences.

- A key that belongs to a project: `repos`, `base`, `accounts`, `requires`, `pipeline`, `files`, `harness`, `pass_env`, `designs`, the block of a plugin, and on a service `repo` and `login`. The sentence is `` `repos` belongs to a project; a session's own stack spec has no `repos`. ``
- `name`: the daemon sets it from the session.
- `database`: a session's database is a copy of a project's template database, and the runner has no other way to make one.
- Every other key of a service, and of `proxy`, that a project's stack spec has (`dockerfile`, `wrapper`, `preflight`, `env_file`, `deps_volume`, `install`, `volumes`, `upstreams`, `publish`, `preview`, `proxy.strip_frame_headers`). They need a repo, a lockfile or a path outside `artifacts/`.
- The write on a session that has a project: `This session's stack spec is its project's: change the stack spec of the project <name>.`
- The write while the stack is up or spinning up: what a stack is does not change under it. Spin it down first.

**What it runs like.** `up`, `down`, the service states, the logs, the previews, the proxy route, the terminal and the usage are the same as for a project's stack. Archive spins the stack down. A daemon restart finds it again. `up` in a session with neither a project nor a stack spec of its own fails with one sentence that names both ways. In the app such a session has nothing to spin up: the title bar's `spin up` is off and its tooltip names both ways, and the previews panel says the same in a card.

**What it cannot do.** A session's own stack has no repo, so it has no worktree, no change and no pull request. It has no database, no sign-in account for its previews, no built image, no dependency volume, no block of a plugin (so no hosting and no tickets), no export and no import. Nothing turns it into a project yet. A project is the way to each of these: the lead makes one when the operator asks for it. Attaching a project to the session replaces the session's own stack spec with the project's copy; the stack must be spun down first.

## Commands this drives

```
spinner build                 # build/refresh dev images for all services with a repo
spinner seed rebuild          # rebuild the template DB (or seed image)
spinner up <session>          # clone DB, compose up -d, wait for healthchecks, print URLs
spinner down <session>        # compose stop (volumes kept)
spinner logs <session> [svc]  # compose logs -f
spinner exec <session> <svc> -- <cmd>
spinner db reseed <session>   # planned; today: close and new
spinner close <session>       # compose down -v, drop DB, remove worktrees
spinner project export <name> [--out <file>]   # the project as one file to send
spinner project import <file> [--repo <key>=<path>]... [--clone-into <dir>] [--replace] [--yes]
spinner project check <name>  # what this machine lacks, one line per fact
spinner project fix <name> <id>                # run the fix of one check line
```

## Recipes

Stacks that need more than the defaults are described by shape under [stacks/](stacks/README.md): a service on the host, a secrets injector, Supabase, a webpack dev server, cloud APIs with fixed origins, worktree dependencies.

## What to find out about your repos before M1

- Dev commands and ports for each app, and whether the frontends read the API URL at runtime or at build time.
- How the backend runs migrations and whether a fixture or seed script exists, or whether a scrubbed dump is the practical seed.
- Whether background workers are separate processes.
- Any other service the backend expects locally (Redis, object storage, mail catcher).
- Node version and package manager per repo, for the dev images.

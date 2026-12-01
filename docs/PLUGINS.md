# Plugins

A plugin is an integration that lives outside the base app. The base app is the packages
under `packages/`. A plugin is one first-party package under `plugins/<id>/`. The first
plugin is `plugins/linear/` (`@spinner/plugin-linear`); its own README says what it does.

The base never names a plugin. It finds the plugins that are present, and it runs without
any. A checkout without `plugins/linear` builds a base app with no Linear feature. There
is no runtime install: a plugin is part of the checkout the daemon runs from and of the UI
build. Third-party plugins are not supported in 0.1.

## What a plugin is

| Part | Entry | Runs in |
|---|---|---|
| `protocol` | `protocol/` | its types and pure rules, shared by its other parts |
| `daemon` | `daemon/index.ts`, built to `dist/daemon/index.js` | the daemon (Node) |
| `ui` | `ui/index.ts` | the web UI (React), as a chunk of its own |
| `fixture` | `fixture/index.ts` | the UI's fixture server, for screenshots and UI work |

A plugin is **active** when it is present and enabled, by its own block of `settings.yaml`.

## Discovery

- **Daemon.** At start the daemon lists `plugins/*/package.json` of its checkout, at most
  16. A package is a plugin when it has `spinner.plugin.daemon`, the path of its built
  entry. The daemon imports that file and reads its `plugin` export. A plugin that fails
  to load is logged in one sentence and listed as `failed` in `GET /integrations`. The
  daemon runs on. A test passes its plugins to `start_daemon` and skips the scan.
- **UI.** Vite finds `plugins/*/ui/index.ts` at build time (`plugin-loader.ts`). `main.tsx`
  loads every chunk before the first render, so the dock knows every panel by then.
- **Fixture.** The fixture server lists the same packages and imports
  `spinner.plugin.fixture` (`packages/ui/fixture/plugins.ts`).

## The data rule

A plugin owns the key named by its id, in three files:

| File | Key |
|---|---|
| `session.yaml` | `<id>` at the top level |
| `settings.yaml` | `integrations.<id>` |
| a project's `spinner.yaml` | `pipeline.<id>` |

The base is the only writer of these files. A plugin never opens them. The base never reads
inside a plugin's key. It hands the block to the plugin as parsed JSON (`PluginJson`), and
the plugin checks it.

The base carries every key it does not own. This holds with the plugin absent, off or
failed, and for a key no plugin claims:

- **`session.yaml`.** `read_session` puts the keys of `Session` in the session and answers
  the others apart (`carried`). Every write reads the file again and writes those other
  keys back as they are. A session held in memory cannot overwrite a plugin's block.
- **`settings.yaml`.** `GET /settings` answers the base's keys and the blocks of the loaded
  plugins. `PUT /settings` replaces those, and writes back what else the file holds: a
  top-level key this build does not know, and `integrations.<id>` of a plugin that is not
  loaded. A `PUT` body that names an unknown key is still refused.
- **`spinner.yaml`.** The daemon writes a project's spec only as the text the operator or
  an agent sent. A session's copy of the spec is the whole parsed file.
- **Schemas.** `packages/protocol/schema/` describes the base's keys only. A plugin keeps
  the schema of its blocks in its own `schema/`.

## The daemon seam

The types are in `packages/protocol/src/plugin.ts`. The host is
`packages/daemon/src/plugins/`. A plugin exports one `DaemonPlugin`.

| Point | The base calls it | What it is for |
|---|---|---|
| `id`, `label` | discovery, `GET /integrations` | the owned key, and the name a person reads |
| `env` | the host, at start | the variable names the plugin reads; it gets no other |
| `check_settings(block, source)` | `settings.ts`, on a read and a `PUT` | the block to store, or the problem |
| `enabled(block)` | the host, before each hook | the plugin's switch |
| `start(ctx)` | `start_daemon`, once | answers the hooks below |
| `after_pr_sync(round)` | the poller, at the end of a round | the plugin's work on the sessions |
| `routes` | `create_app` | routes under `/sessions/:dir/<id>/` |
| `integration_status()` | `GET /integrations` | one row: `enabled`, `state`, `detail` |
| `session_view(session)` | `build_session_view` | `SessionView.plugins.<id>` |
| `project_summary(block)` | `projects.ts` | `plugins.<id>` of a project's row and page |

The context (`ctx`) is what a plugin has of the daemon: `env` (the declared variables that
are set), `log(line)`, `enabled()`, `sessions()` and `session(dir)` (a session read now,
with its changes and the plugin's block), `write_block(dir, block)`, `spec_block(session)`
(`pipeline.<id>` of the spec the session runs on) and `project_summaries()`.

Rules of the host:

- A hook that throws is caught and logged as `plugin <id>: …`. The round, the request and
  the other plugins go on.
- `after_pr_sync` has 120 seconds per plugin per round (`PLUGIN_ROUND_BUDGET_MS`). A plugin
  still at work when the next round comes is skipped for that round.
- `after_pr_sync` and `session_view` run only while the plugin is enabled. A plugin that
  is off writes nothing and shows nothing. Its data stays in the files. A settings file
  that does not load counts as an absent block, and the plugin's rule decides.
- A route answers an error sentence, or names a session. The base then answers that
  session's view, as its own routes do.
- A plugin whose id is a base key, or whose route is outside its prefix, is listed `failed`.

## The UI seam

The types and the registry are in `packages/ui/src/plugins.ts`; they name React, so they
are not in the protocol package. A plugin exports one `UiPlugin`. The base draws each slot
(`PluginSlots.tsx`) and knows nothing of its content. Without a plugin a slot draws
nothing: no gap, no heading, no rail icon.

| Point | The base draws it | What it is for |
|---|---|---|
| `enabled(settings)` | `App.tsx` | the rail and the `+` leave out the panels of a plugin that is off |
| `panels` | `dock.ts`, `DockArea`, the Layout menu, the rail | dock panels: id, label, icon, content |
| `PrsSection` | the top of the PRs panel | a section about the open session |
| `prChips(view, change, pr)` | a pull-request row | badges on the row |
| `groupChips(view, group)` | a group headline | badges on the headline |
| `searchTerms(view)` | the sessions search | more words a session matches |
| `SettingsControl` | Settings, Integrations | the control of the plugin's row |
| `projectChips(project)` | a project card | chips on the card |
| `projectFacts(summary)` | a project page | lines of its Integrations list |

A plugin's panel is a view of the app, not of one session. The Layout menu and the rail
list it after Sessions, and it opens in the side column. A saved layout that names a panel
the build does not have drops that panel and keeps the rest of the tree; the layout saved
in `settings.yaml` is not rewritten. Settings lists the Integrations section only in a
build that has a plugin.

## What a plugin can and cannot do

A plugin can import `@spinner/protocol` and the base UI's modules (`@spinner/ui/src/…`),
read the variables it declares, call its own service, and keep data under its key.
A plugin cannot open `session.yaml`, `settings.yaml` or a `spinner.yaml`. It cannot add
text to an agent's prompt or a tool to the pi extension: the seam has no such point. It
cannot add a route outside `/sessions/:dir/<id>/`. No file under `packages/` and no other
document under `docs/` names it: `packages/daemon/src/plugins/base-names.test.ts` checks.

## A release without a plugin

A release that leaves a plugin out removes its directory, then installs and builds:

```sh
rm -rf plugins/linear          # or the whole plugins/ directory
pnpm install --frozen-lockfile
pnpm -r build
```

`pnpm-workspace.yaml` lists `plugins/*`, which then matches nothing. `pnpm-lock.yaml` still
names the importer `plugins/linear`; pnpm 10 accepts a frozen install with that directory
gone and leaves the lockfile as it is. Old files load: the base carries the plugin's keys.

## Decisions

- 2026-12-01 Linear leaves the base app and becomes a plugin. The operator: "Can we have a bot encapsulate the Linear functionality into a separate plugin, so that the base Spinner app has no Linear in the main code, and we can release a 0.1 version of Spinner without the half baked Linear support." The rule: an integration is a package under `plugins/<id>/`; the base defines the seam above, finds the plugins that are present and names none; a plugin owns the key named by its id, and the base carries that key untouched. Slack and Godot are to use the same seam; nothing is built for them yet.

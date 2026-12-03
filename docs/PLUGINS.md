# Plugins

A plugin adds an integration to Spinner without a change to the base app. The base app is
the packages under `packages/`. A plugin is one package under `plugins/<id>/`. This is the
guide for a person who writes one.

One plugin ships with Spinner: `plugins/linear/` (`@spinner/plugin-linear`), whose own
README says what it does. `examples/plugins/hello/` is a small plugin to copy.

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
- its routes answer 409 and `<Label> is off. Turn it on in Settings › Integrations.`;
- its dock panel closes and leaves the New tab and the Layout menu, and its page leaves the
  foot of the sessions list;
- its row in Settings shows the label and the switch, and no status line.

Nothing else says that the plugin is off. Its data stays in the files. Switched on again,
it continues from them, and a panel the switch closed opens in its place.

A plugin that failed to load has its row with the failure sentence and no switch.

## The data rule

A plugin owns the key named by its id, in three files:

| File | Key |
|---|---|
| `session.yaml` | `<id>` at the top level |
| `settings.yaml` | `integrations.<id>`, apart from `enabled`, which is the base's |
| a project's `spinner.yaml` | `pipeline.<id>` |

A plugin also has one file of its own, outside the sessions:

| File | What it is |
|---|---|
| `<home>/plugins/<id>/state.json` | the plugin's store: one JSON document, read and written with `ctx.store` |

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
| `project_summary(block)` | `projects.ts`, for each project's row and page |

The context is what a plugin has of the daemon. Every member is bound to the plugin's key:
`env`, `log(line)`, `settings()`, `sessions()`, `session(dir)`, `write_block(dir, block)`,
`spec_block(session)`, `project_summaries()` and `store`. The reference at the end says what
each answers.

A route answers an error sentence, or names a session. The base then answers that
session's view and tells the open windows, as its own routes do.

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

A plugin's data reaches its UI as `view.plugins.<id>`, which is what `session_view`
answered.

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
| `@spinner/ui/plugin-kit` | the UI seam's types, `SettingRow`, `changeStatus`, `pluginPost`, `pluginDelete`, `fetchIntegration` |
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
- A badge icon is the `d` of one path on a 16-unit grid.
- Keep it sharp, flat and dense. Say a thing once. A slot with nothing to say draws nothing.

## What a plugin must not do

- **Open `session.yaml`, `settings.yaml` or a `spinner.yaml`.** Use the context.
- **Add text to an agent's prompt, or a tool to the pi extension.** The seam has no such
  point. The operator pays for prompt tokens. A point that adds prompt text must be asked
  for and must show what it adds.
- **Write to GitHub with `round.gh`**, unless that write is the plugin's purpose and the
  operator turned it on.
- **Call a service from `session_view`, `project_summary` or `integration_status`.** The
  base calls them often and waits for them. Call a service from `after_pr_sync` or a
  route, and keep what the views need in the plugin's block.
- **Add a route outside `/sessions/:dir/<id>/`.** The host refuses the plugin.
- **Name itself in the base.** No file under `packages/` and no other document under
  `docs/` names a plugin. `base-names.test.ts` checks it for the bundled one.
- **Log a secret, or write one to a session.**

## Proposing a new extension point

The seam has the points that the two plugins in this repository use. A plugin that needs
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

### The round

| Member | What it is |
|---|---|
| `dirs` | the session directories the round listed |
| `gh(args)` | the `gh` the round read GitHub with: the operator's own login. It answers the command's output and throws when the command fails |

### The UI kit

| Export | What it is |
|---|---|
| `UiPlugin`, `UiPanel`, `UiPanelProps`, `UiMainTab`, `UiMainTabProps`, `UiChip`, `UiSettingsProps` | the types of the UI seam |
| `SettingRow` | one row of a Settings section: title, hint, control |
| `changeStatus(change)` | the base's word and tone for where a change stands |
| `pluginPost(id, dir, rest, body)`, `pluginDelete(id, dir, rest)` | a call to the plugin's own route, made as the base makes its own |
| `fetchIntegration(id, signal)` | the plugin's row of `GET /integrations` |

### The manifest

| Key | Meaning |
|---|---|
| `api` | the plugin API the plugin was built for; required |
| `daemon` | the built daemon entry, relative to the package; required |
| `fixture` | the fixture entry; optional |
| `default_enabled` | the switch while the settings do not state it; `false` when absent |

## Decisions

- 2026-12-01 Linear leaves the base app and becomes a plugin. The operator: "Can we have a bot encapsulate the Linear functionality into a separate plugin, so that the base Spinner app has no Linear in the main code, and we can release a 0.1 version of Spinner without the half baked Linear support." The rule: an integration is a package under `plugins/<id>/`; the base defines the seam above, finds the plugins that are present and names none; a plugin owns the key named by its id, and the base carries that key untouched. Slack and Godot are to use the same seam; nothing is built for them yet.
- 2026-12-01 The seam becomes a base for contributors, for the 1.0 release. The operator: "We should ship with the plugin present, with a nice base and instructions for how to add more plugins for other open source contributors." A plugin imports four public entries and nothing else of the base, and states the plugin API it was built for (`api: 1`). The switch is the base's: `integrations.<id>.enabled`, else the manifest's `default_enabled`. A plugin that is off is asked for nothing and shows nothing but its row in Settings. `examples/plugins/hello` is the plugin to copy; it is built and tested with the repository and never loaded.
- 2026-12-02 The main view went, and `mainTabs` stays as it is. The operator: "I think we actually want to go back to the previous way we worked." A plugin's page is now listed at the foot of the sessions list and drawn in the work area beside it, at the same address `#/<id>`, with the same props. The name, the type and `api: 1` do not change, so a plugin written for the tab builds and runs unchanged; `home` joins the ids a page cannot take. [DESIGN.md](DESIGN.md#the-window) has the window.
- 2026-12-01 The window gets two levels, and the UI seam one more point: `mainTabs`, a tab of the main view. The operator: "a context level of the app is outside of a session, where you view projects, sessions, linear, settings." A plugin's page about the app is a tab there, with an optional count; Linear's Tickets moved from a dock panel to such a tab. A plugin's dock panel is a panel of a session, as every dock panel now is. The rail went, so `UiPanel.railLabel` and `UiPanel.icon` are optional and unread. The API stays `1`.
- 2026-12-01 A bundled plugin ships switched off. The operator, asked if a fresh install starts with Linear off: "It can start with Linear off." Linear's manifest states `default_enabled: false`. A home that says `integrations.linear.enabled: true` stays on.
- 2026-12-01 Three additions to the seam, which keep `api: 1`. `round.gh` hands a plugin the poll round's own `gh`, for read calls. `ctx.store` is one bounded JSON document per plugin at `<home>/plugins/<id>/state.json`, for what must outlive a session. The test kit takes a test's `gh` and can archive a session and restart. The first user is the bundled plugin, which finds a merged change on the production branch after the session was archived.
- 2026-12-01 A plugin's project block is read from the project's current spec. The operator changed his project's file, and nothing changed for the sessions that were open. Each read the copy of the spec it took when it was made. `ctx.spec_block` now answers the project's spec as it is at each round, for every plugin. It reads the session's copy only when the project or its file is gone or does not load, and says so once per session. This changes what `spec_block` answers and keeps its signature. The number stays 1. The change is made before the 1.0 release, from which the promise above holds. No plugin in this repository relied on the copy.

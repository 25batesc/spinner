# The example plugin

`@spinner/plugin-hello` keeps a note on a session. It does nothing useful: it exists to be
copied. It uses each extension point that a small plugin needs, once, and imports nothing
of Spinner but the public surface ([docs/PLUGINS.md](../../../docs/PLUGINS.md)). The last
section lists the points it leaves out.

The repository builds, lints and tests it, so it cannot fall behind the seam. The app does
not load it: the daemon and the UI read `plugins/` only, and this directory is under
`examples/`.

## Start your own plugin from it

```sh
tools/new-plugin.sh greeter     # copies this directory to plugins/greeter, renamed
pnpm install && pnpm -r build
```

Restart the daemon, open Settings › Integrations and switch `Greeter` on. The foot of the
sessions list then has its page, and inside a session the Layout menu has its panel, which shows the session's
note. For work on the UI
alone, `pnpm --filter @spinner/ui fixture` and `pnpm --filter @spinner/ui dev` serve the
plugin from its fixture part.

`tools/check-plugin-template.sh` runs these steps in a temporary copy of the checkout and
calls the new plugin on a daemon over an empty home. Run it after a change to this example.

## The files, in the order to write them

### 1. `package.json`: the manifest

The base finds a plugin by the `spinner.plugin` key:

```json
"spinner": { "plugin": {
    "api": 1,
    "daemon": "./dist/daemon/index.js",
    "fixture": "./fixture/index.ts",
    "default_enabled": false
} }
```

`api` is the plugin API the plugin is built for; a Spinner with another number lists the
plugin as failed and runs without it. `daemon` is the built daemon entry. `fixture` is
optional. `default_enabled` is the switch while `settings.yaml` does not state
`integrations.hello.enabled`; leave it `false` so that a person turns a new plugin on.

The dependencies are `@spinner/protocol`, `@spinner/ui` (for its two kit entries) and, for
the tests, `@spinner/daemon` (for its test kit). `tsconfig.json` compiles `protocol/` and
`daemon/` to `dist/` for Node; `tsconfig.ui.json` checks `ui/` and `fixture/`, which Vite
and Node run from source.

### 2. `protocol/hello.ts`: the blocks

Decide what the plugin stores before you write a hook. A plugin owns the key named by its
id in three files: `hello` in `session.yaml`, `integrations.hello` in `settings.yaml`, and
`pipeline.hello` in a project's `spinner.yaml`. This plugin has no third one. This file has the
id, the type of each block and a reader for each. The base hands a block over as parsed
JSON and checks nothing in it, so a reader fills in defaults and never throws.

### 3. `daemon/index.ts`: the daemon half

It exports `plugin`, a `DaemonPlugin`: `id`, `label`, `env` (the environment variables the
plugin reads; it is handed no other), `check_settings` and `start`. `start(ctx)` is called
once and answers the hooks. The context is all the plugin has of the daemon.

| Hook | Here it |
|---|---|
| `check_settings(block, source)` | checks `greeting`, the plugin's one setting |
| `after_pr_sync(round)` | counts each session's pull requests into the block |
| `routes` | `POST /sessions/:dir/hello/note` sets the note |
| `integration_status()` | answers the line of the row in Settings |
| `session_view(session)` | answers the block, which reaches the UI as `view.plugins.hello` |
| `project_summary(block, project)` | says if the project was greeted, for its row and page |
| `project_routes` | `GET`, `POST`, `DELETE /projects/:name/hello/greeting`, which answer the plugin's own JSON |
| `project_checks(project)` | adds one line, `hello.greeted`, to the project's check, with a fix |
| `agent_env(session, inherited)` | sets `HELLO_GREETING` for each agent the daemon starts |
| `agent_env_required` | is stated as `false`: an agent starts without the greeting. `true` stops the start of an agent whose variables could not be set |
| `prompt_lines(session)` | adds the session's note to its agents' prompt, as one line |
| `bash_guard` | refuses the made-up command `hello-shout` in an agent's shell |
| `check_project_block(block, spec)` | checks `hello.greeting`, the plugin's own top-level block of a project's `spinner.yaml`. A problem is flagged by the base, and the project loads |
| `approval_answered(approval)` | takes the operator's one answer to a wave: `approved` greets the project |
| `tools` | gives the session's agents `hello_wave`, which asks for a wave |
| `rename_blocker(project)` | blocks a rename of a project while a wave at it waits, in one sentence |
| `project_renamed({ from, to })` | moves the greeting and the last wave of a renamed project in its store |

And the context, beside `write_block` and `store`:

| Member | Here it |
|---|---|
| `ctx.project(name)` | reads the project's `hello:` block by the project's name, with the problems its own check answered: a wave is refused while there is one |
| `ctx.jobs.start(options, work)` | runs a wave as a job with two steps and one redacted value |
| `ctx.approvals.ask(request)` | asks the operator before the project is greeted out loud; the base draws the approval |
| `ctx.approvals.withdraw(id, reason)` | takes back a wave that still waits when a newer wave is asked; the base then answers nothing more for it |
| `ctx.notify(session, text)` | tells the session whose agent asked how the wave ended |

`agent_env`, `prompt_lines`, `bash_guard` and `tools` change what an agent has or can do,
so the base bounds them and shows what they add under the plugin's row in Settings. A
guard like this one stops a mistake. It is not a boundary: a script file runs the same
command unseen. An approval is not a boundary either: it is the base's, it takes one
answer, and docs/PLUGINS.md says what it does not prove.

Three things to copy from it. It writes through `ctx.write_block` and never opens
`session.yaml`. Its route answers an error sentence or names a session, and the base
answers that session's view. Its poll hook bounds its work with a named constant and
writes only when something changed.

The base reads the switch. While the plugin is off none of these is called, its route
answers 409, and its data stays in the files.

### 4. `daemon/index.test.ts`: tests on a real daemon

`plugin_bed` of `@spinner/daemon/plugin-testing` makes a temporary home with the plugin.
`serve` starts a real daemon on it. `adopt_pull_request` and `poll` run a poll round against
a fake GitHub with one pull request. `session_file` reads the session file and `slices`
the plugin's slice. `create_project` makes a project, `start_lead` starts a session's lead
(a fake pi), and `agent_starts` reads what that agent reported of its own environment.
The tests go through HTTP and the files, as a user would.

### 5. `ui/hello.ts` and `ui/hello.test.ts`: the pure rules of the UI

What each slot shows is computed by plain functions from `view.plugins.hello`. They are
tested without a browser, on a view from `@spinner/ui/plugin-fixture`.

### 6. `ui/HelloPanel.tsx`, `ui/HelloNotes.tsx`, `ui/HelloPrs.tsx`, `ui/HelloSettings.tsx`, `ui/HelloProject.tsx`, `ui/HelloServices.tsx`, `ui/hello.css`

The components. They call the plugin's routes with `pluginPost` and `pluginProjectGet` of
`@spinner/ui/plugin-kit`.
They draw controls with the base's classes (`ui-input`, `ui-btn`, `ui-empty`) and its
`SettingRow`. Every colour and space comes from the tokens of
[docs/DESIGN.md](../../../docs/DESIGN.md). The stylesheet holds layout only.

### 7. `ui/index.ts`: the UI half

It exports `plugin`, a `UiPlugin`, with the slots this plugin fills: `panels` (a dock panel
of a session), `mainTabs` (a page of the work area, listed at the foot of the sessions list), `PrsSection`, `searchTerms`,
`SettingsSection`, `ProjectSection` (a section of a project's page) and `ServicesSection`
(a line under the services of a session's Services panel). The UI's build finds the file by its path.

### 8. `fixture/index.ts`: the fixture part

The slice of a seeded session, the status line and the routes, in memory, with the line
of the check and what the row shows of an agent. With it you can
work on the UI half and take screenshots without a daemon.

## What this example leaves out

The seam has more points than a note needs. `plugins/linear` uses them:

- badges on a pull-request row and a group headline (`prChips`, `groupChips`);
- a chip and a line for a project (`projectChips`, `projectFacts`);
- the older place of a project's block, `pipeline.<id>` (`ctx.spec_block`);
- an environment variable, and a `DELETE` route.

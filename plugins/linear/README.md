# The Linear plugin

`@spinner/plugin-linear`: Linear tickets for the pull requests of a session. It is a plugin
of Spinner ([docs/PLUGINS.md](../../docs/PLUGINS.md)): the base app names nothing in this
directory, and a checkout without it is a Spinner with no Linear feature. Old files load
either way: the base carries the plugin's blocks and reads none.

It ships with Spinner, **switched off**. Turn it on in Settings › Integrations.

## Status for the first release

What works, by the plugin's own tests against an in-memory Linear and a fake GitHub:

- one ticket per pull request, and a parent ticket over a unit with two or more;
- the ticket says where the work is: in progress, in the staging state, done, closed, on
  hold;
- a change is found on the production branch, also after its session was archived;
- a ticket Linear already links is adopted, and its words are left alone;
- a ticket linked by hand or found by its id is shown, refreshed and never written;
- the switch stops every call, and nothing is deleted; old files load with or without the
  plugin.

What is incomplete:

- **No test calls Linear or GitHub.** The GraphQL client is checked against a transport that
  records the request, not against the service. The three GitHub reads are checked against
  fixtures written by hand after GitHub's REST reference (`test/fixtures/github/`). A
  change on either side shows first in the daemon's log, as `linear …`.
- **Set up by hand.** The API key goes in `<home>/env` and the team in a project's
  `spinner.yaml`. Settings has the switch and the status line, and no form for either.
- **One team per project**, and one key: every ticket is assigned to the key's user.
- **A release is found by the pull request's number or its merge commit.** A squash
  commit whose subject was edited and then cherry-picked is not found. See "How a release
  is found".
- **A session archived before this build first ran is not followed.** Its tickets were
  never put in the store.
- The key hint always names `~/.spinner/env`, also for a daemon on another home.

| Part | Files | What it holds |
|---|---|---|
| `protocol/` | `linear.ts` | the types of the three blocks, and the pure rules the parts share |
| `daemon/` | `index.ts`, `sync.ts`, `release.ts`, `github.ts`, `client.ts`, `routes.ts`, `integration.ts`, `config.ts`, `store.ts` | the `plugin` the daemon loads: the sync, the release finder and its three GitHub reads, the GraphQL client, the two routes, the integrations row |
| `ui/` | `index.ts`, `TicketsPane.tsx`, `SessionTickets.tsx`, `tickets.ts` | the Tickets tab of the main view, the Tickets section of the PRs panel, the badges |
| `fixture/` | `index.ts` | the same, in memory, for the UI's fixture server |
| `schema/` | `session.json`, `project.json`, `settings.json` | the JSON schema of each block; `pnpm schema` writes them |
| `test/` | `fake-linear.ts`, `fake-github.ts`, `fixtures/github/` | the in-memory Linear and the fake GitHub of the tests |

The plugin reads one environment variable, `LINEAR_API_KEY`, from the daemon's environment
(`<home>/env`). The key is never logged and never written to a session. Without it the
plugin makes no call to Linear.

## Its three blocks and its store

| File | Key | What it is |
|---|---|---|
| `settings.yaml` | `integrations.linear` | `{ enabled }`: the switch, which the base reads. Absent means off. The plugin has no key of its own. |
| a project's `spinner.yaml` | `pipeline.linear` | the team, the labels, the state names and the production branch (below) |
| `session.yaml` | `linear` | the tickets of the session: `prs`, `parents`, `linked`, `skipped` |
| `<home>/plugins/linear/state.json` | the whole file | the tickets that wait for production: `waiting`, `pages` |

The project's block is read from the project's spec as it is now, at each poll round. A
change to it holds for every session of the project at the next round, old sessions
included.

The switch is the base's, as every plugin's is. The plugin's manifest states
`default_enabled: false`. So a home whose `settings.yaml` does not state
`integrations.linear.enabled` has no Linear: no sync, no tab, no badge. A home that says
`enabled: true` stays on, and one that says `false` stays off.

While it is off the base calls no hook of the plugin: no read from and no write to Linear,
and the session view carries no tickets. Stored tickets in `session.yaml` stay. Turning it
on continues from them. `GET /integrations` has the plugin's row. While it is on, its
`detail` is one of
`team GKA, 3 tickets synced · working In Progress · staged In Dev Env · done Done · production main`,
`no API key: put LINEAR_API_KEY in ~/.spinner/env`, or `no project has a linear block`.
Projects whose mappings differ are listed each with its team.

## What it does

The plugin keeps Linear tickets for a session's pull requests (`protocol/linear.ts`,
`daemon/sync.ts`). Switched on, it writes nothing until two things exist: `LINEAR_API_KEY`
in the daemon's environment (`<home>/env`), and a `linear:` block with a `team` in the
project's `pipeline:`.

```yaml
pipeline:
  linear:
    team: GKA                                  # the team's key; without it nothing is written
    labels: { backend: Backend, admin: Frontend }   # a label per repo key; made when missing
```

That is enough for a project with one branch. Its tickets are `In Progress` while a pull
request is open and `Done` when it is merged.

### The stages

A ticket says where the work is. The stage comes from the pull request, and each stage has
a workflow state of the team.

| Stage | When | State by default |
|---|---|---|
| `working` | the pull request is a draft or open | `In Progress` |
| `staged` | it is merged into a branch that is not production, and the change is not found in production yet | the `working` state |
| `done` | the change is in production | `Done` |
| `closed` | the pull request was closed without a merge | `Canceled` |
| `hold` | the pull request is open and its group is on hold | `Canceled` |

The defaults are the names of Linear's own workflow, so a team that changed nothing has
them all.

`production` names the production branch. Without it there is no `staged` stage: a merged
pull request is `done`, and GitHub is never asked. With it, a pull request merged into the
production branch itself is `done`, and one merged into another branch is `staged` until
its change is found on the production branch.

A project with a development branch and a production branch:

```yaml
pipeline:
  linear:
    team: GKA
    labels: { backend: Backend, web: Frontend }
    # The state of each stage.
    states:
      working: In Progress
      staged: In Dev Env
      done: Done
      closed: Canceled
      hold: Canceled
    # One name for every repo, or a name by repo key:
    #   production: { backend: main, web: release }
    production: main
```

The mapping in one line: `working In Progress · staged In Dev Env · done Done · production main`.

A spec written before 2026-12-01 names the pull request's states and still loads. `draft`
and `open` both name `working`; when they differ, `open` is used and the log says so once.
`merged` names `staged`. A new key wins over an old one. A state name the team does not
have stops the session's ticket writes for that round, and the log says which states the
team has.

### The tickets

A unit of work is a group of changes, or a change in no group. Each pull request of a unit
gets one ticket, with its repo's label, assigned to the key's user. A unit with two or more
pull requests also gets a parent ticket, named after the group (or the change), and its
tickets go under it. A change in one repository therefore has one ticket; a change in two
repositories has a parent and two tickets.

| When | What the daemon sends |
|---|---|
| A pull request is first seen open or as a draft | It asks Linear for a ticket already linked to the pull request's URL. With one, it adopts it: the state and the parent follow, the title and the description stay as written. Without one, it makes the ticket in the `working` state and attaches the pull request (`attachmentLinkGitHubPR`, Linear's own GitHub link). |
| A unit gets its second pull request | The parent ticket, then `parentId` on each ticket of the unit. |
| A draft is marked ready | Nothing: both are `working`. |
| A pull request merges | The `staged` state, or the `done` state: see "The stages". |
| The change of a `staged` ticket is found on the production branch | The `done` state. |
| A pull request is closed without a merge | The `closed` state, for a ticket the daemon made. Opened again, the ticket returns to its stage. |
| A group is put on hold | The `hold` state for the ticket of each open pull request of the group and for its parent, for tickets the daemon made. A merged ticket keeps its stage. When the hold ends, each returns to the stage of its pull request. |
| The title of the pull request or the purpose of the group changes | The title and the description of the tickets the daemon made. |

A parent ticket is as far as the least advanced of its pull requests, in the order
`working`, `staged`, `done`. A dropped pull request does not hold it back. A parent whose
pull requests were all dropped is closed, and a parent whose unit is on hold is on hold.

### When a state is sent

The daemon sends a state when the state it wants for the ticket is another than the one it
last wanted: the stage changed, or the spec gave the stage another state. It never sends a
state because a person moved the ticket since. So a state set by hand stays until the
stage changes. Two stages with the same state name send nothing between them.

For example, a team uses `In Review` for the review on the development environment. A
person puts a `staged` ticket there. It stays `In Review` through every round and through
a change of its title, and becomes `Done` when the change reaches production.

### What Spinner never does to a ticket

- It sends no comment.
- It makes no ticket for a pull request that was already merged or closed when first seen.
- It moves no ticket that a person put in a completed, cancelled or duplicate state. It
  opens again only a ticket it closed itself.
- It never rewrites the title or the description of an adopted ticket, and never sends it
  the `closed` or the `hold` state: another pull request or another person can still carry
  it. An adopted ticket's state does move forward with its pull request: `working`,
  `staged`, `done`.
- It never writes a linked ticket.
- It never sends a state because a person moved the ticket: see "When a state is sent".

### How a release is found

This runs only for a project that names a production branch, before the ticket sync of
each poll round. The daemon's own poll stops at the merge, so the plugin asks GitHub
itself. It uses the round's `gh`, the operator's own login. Every call is a GET
(`daemon/github.ts`).

1. **Where the pull request went.** For each merged pull request with a ticket, once:
   `GET repos/<owner>/<name>/pulls/<number>`. The base branch, the merge commit and the
   merge time are kept on the ticket (`merge`). At most 10 are asked in a round. Until
   the answer is there, no ticket of that unit is moved.
2. **One listing per repository.** For each repository with a `staged` ticket, the commits
   of its production branch since the oldest merge among those tickets, less one day:
   `GET repos/<owner>/<name>/commits?sha=<branch>&since=…`. A ticket is `done` when a
   commit is the pull request's merge commit, or when a commit's subject holds the
   pull request's reference `(#<number>)`. The parentheses make it a whole token: `(#12)`
   is not in `(#123)`. The first rule finds a release that merges the development branch.
   The second finds a squash commit that was cherry-picked, which keeps its subject.
3. **A compare, when a merge reached the branch.** When the listing shows a commit with two
   parents and a ticket is still not found, one call asks if the branch contains the merge
   commit: `GET repos/<owner>/<name>/compare/<branch>...<commit>`. At most 5 tickets are
   compared in a round. A ticket is compared once for each head of the branch.

A listing reads at most 3 pages of 100 commits in a round. A longer one says so in the log
and goes on from the next page at the next round, then starts at the newest commit again.
With no ticket `staged`, GitHub is asked nothing. A call that fails is logged in one line
and asked again at the next round. One repository that fails does not stop another.

**Sessions end before releases happen.** The tickets that wait are kept in the plugin's
store, `<home>/plugins/linear/state.json`, outside the sessions. An entry holds the ticket,
the pull request, the merge and the name of the `done` state. A live session's entries are
written again from its tickets at each round. An archived session's entries stay as they
were. When the change of one is found, the plugin moves that ticket to `done` itself, and
its parent with the last of its tickets. The store holds at most 500 tickets. A ticket
waits at most 90 days after its merge; then one log line says so and the entry goes.

The sync runs at the end of each poll round, after GitHub was read. `session.linear` records
each ticket (`prs` by pull request URL, `parents` by unit) with a signature of what was last
sent, and for a merged pull request its `merge` and, once found, the production commit as
`released`. A round in which nothing moved makes no call to Linear. One round sends at most 20
writes per session. A failure is logged as `linear <session>: …` and tried again at the next
round; it never fails the poll. A ticket whose attach call failed is recorded as `unlinked`
and attached at the next round, so it is never made twice.

A session can also hold tickets that are not one of its pull requests'. `session.linear.linked`
is that list, at most 50. Each entry is the issue's id, identifier, url, title, state name and
type, assignee name when Linear sent one, `linked_by` (`operator` or `found`), `found_in` for a
found ticket (where the id was seen: `title`, `first message`, `branch feat/gka-2688-…`,
`PR #412 title`) and `at`. An old `session.yaml` without `linked` loads as before.

## Its routes

`POST /sessions/:dir/linear/link` with `{ "ticket": "GKA-2688" }` or a `https://linear.app/…/issue/GKA-2688/…`
URL reads the issue and stores it. It writes nothing to Linear. It refuses, in one sentence,
when the daemon has no `LINEAR_API_KEY`, the text is not an id or a Linear URL,
the issue is not found, or the session already has that ticket (linked, or a pull request's).
While the plugin is off the base answers 409 for both routes and does not call them.
`DELETE /sessions/:dir/linear/link/:identifier` removes a linked ticket only. A pull request's
ticket is refused: it follows the pull request. Unlinking a found ticket is remembered
(`linear.skipped`, `why: unlinked`), so the finder does not store it again. An identifier Linear
does not know is remembered the same way (`why: missing`) for the life of the session record.

The poller's Linear step, after the pull-request tickets, searches the session's title, the
lead's brief (not the transcript; the paste itself is not stored), the branch names and the
pull-request titles for identifiers of the project's team key only. Each new one is fetched
once and stored as `linked_by: found`. The same step refreshes linked tickets' title, state
and url, at most 20 reads a round, round-robin, so 50 linked tickets take three rounds. A
linked ticket is read and never written: no state change, no comment, no attachment, no label,
no rename. That is stricter than an adopted ticket, which the daemon may still move.

## In the UI

In the UI, the PR view has a Tickets section above the pull requests: linked tickets, then
each pull request's own. Each row of the PR view still carries its ticket id, a link to Linear,
and a group's headline carries the parent's. A row whose title or branch names a linked ticket
shows that ticket's badge too. The Tickets tab of the main view lists every ticket across
sessions, including linked ones, each with its session; a row enters its session. The session card's search matches a
ticket's identifier and title.

`SessionView.plugins.linear` is the session's block as the UI reads it; a project's row and
page carry `plugins.linear: { team, labels }`. With the switch off the base draws none of
this: no tab, no section, no badge. The row in Settings says `Off`.

## Tests

`pnpm --filter @spinner/plugin-linear test` runs them. They use an in-memory Linear, the
fake GitHub of the daemon's test kit (`@spinner/daemon/plugin-testing`) and the plugin's own
fake for its three reads (`test/`). None calls Linear or GitHub. `daemon/release.test.ts`
holds the table of stages, the release finder with its call counts, the archived session
across a daemon restart, and the states set by hand.
`daemon/plugin.test.ts` proves the switch as the plugin ships: off on a fresh home, on for
a home that says `enabled: true`. It also proves the other side: a daemon without the
plugin keeps a session's, a project's and the settings' Linear blocks as they were through
its own writes.

## Decisions

These lines were in `docs/SESSION_PROTOCOL.md` until the plugin left the base on 2026-12-01.

- 2026-12-01 Tickets can be linked to a session by hand or found by id. A linked ticket is read, never written. `session.linear.linked` holds them. The finder reads the title, the lead's brief, branch names and pull-request titles for the project's team key. Unlinking a found ticket, or an id Linear does not know, is remembered so it is not fetched again.
- 2026-11-24 Linear tickets. For a project whose `pipeline.linear` names a team, the daemon keeps one Linear ticket per pull request and a parent ticket over a unit of work (a group of changes, or a change in no group) with two or more pull requests. It makes the ticket when the pull request is first seen open, attaches the pull request through Linear's own GitHub link, and moves the state with the pull request: draft, open, merged (`In Progress`, `In Review`, `In Dev Env` by default). A pull request closed without a merge, and an open one whose group is on hold, close the ticket (`Canceled` by default); the ticket opens again when the pull request reopens or the hold ends. It adopts a ticket Linear already links, never rewrites that ticket's words and never closes it. It sends no comment and sets no state past `merged`. `session.linear` records the tickets. The key is `LINEAR_API_KEY` in `<home>/env`.
- 2026-11-30 Integrations are switched in Settings. Linear is the first. Off means the poller makes no Linear call and the session view carries no tickets. Stored ticket records stay; nothing is deleted. Turning it on continues from them.
- 2026-12-01 The switch is the base's, and the plugin ships switched off. The operator: "It can start with Linear off." The manifest states `default_enabled: false`; a home that says `integrations.linear.enabled: true` stays on. The plugin draws no switch and says nowhere that it is off: the base draws none of its slots, and its row in Settings shows the switch. This replaces "absent means on" of 2026-11-30.
- 2026-12-01 A ticket says where the work is. The operator: "My Linear tickets are marked in review when they are not even merged to dev yet - we should say in progress if we are working, in dev if we merge to dev, and then done if we merge it to production." The stages are `working`, `staged`, `done`, `closed` and `hold`; the old keys `draft`, `open` and `merged` of a spec still load. A project names its production branch as `linear.production`; without one, merged is done. A staged ticket becomes done when its change is found on the production branch, by the pull request's reference `(#<number>)` in a commit's subject, by the merge commit, or by one compare call. The tickets that wait are kept in the plugin's store, so a ticket of an archived session is still done. A state is sent when the state the daemon wants changed, never because a person moved the ticket. The defaults are Linear's own names: `In Progress`, `Done`, `Canceled`. This replaces "sets no state past `merged`" of 2026-11-24. He confirmed the same day: the production branch is `main` in his three repositories, a parent follows its least advanced child, and his open tickets move from `In Review` to `In Progress`.
- 2026-12-01 The project's block is the project's policy. The operator changed the state names in the project's file, and the sessions that were open kept the old ones, because each read its own copy of the spec. A plugin's block is now read from the project's spec as it is at each round; the session's copy is read only when the project's file is gone or does not load.

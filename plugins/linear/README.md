# The Linear plugin

`@spinner/plugin-linear`: Linear tickets for the pull requests of a session. It is a plugin
of Spinner ([docs/PLUGINS.md](../../docs/PLUGINS.md)): the base app names nothing in this
directory, and a checkout without it is a Spinner with no Linear feature. Old files load
either way: the base carries the plugin's blocks and reads none.

It ships with Spinner, **switched off**. Turn it on in Settings › Integrations.

## Status for the first release

What works, by the plugin's own tests against an in-memory Linear and a fake GitHub:

- one ticket per pull request, and a parent ticket over a unit with two or more;
- the ticket's state follows the pull request: draft, open, merged, closed, on hold;
- a ticket Linear already links is adopted, and its words are left alone;
- a ticket linked by hand or found by its id is shown, refreshed and never written;
- the switch stops every call, and nothing is deleted; old files load with or without the
  plugin.

What is incomplete:

- **No test calls Linear.** The GraphQL client is checked against a transport that records
  the request, not against the service. A change on Linear's side shows first in the
  daemon's log, as `linear <session>: …`.
- **Set up by hand.** The API key goes in `<home>/env` and the team in a project's
  `spinner.yaml`. Settings has the switch and the status line, and no form for either.
- **One team per project**, and one key: every ticket is assigned to the key's user.
- **`merged` is the last state the plugin sets.** A ticket goes no further by itself.
- The key hint always names `~/.spinner/env`, also for a daemon on another home.

| Part | Files | What it holds |
|---|---|---|
| `protocol/` | `linear.ts` | the types of the three blocks, and the pure rules the parts share |
| `daemon/` | `index.ts`, `sync.ts`, `client.ts`, `routes.ts`, `integration.ts`, `config.ts`, `store.ts` | the `plugin` the daemon loads: the sync, the GraphQL client, the two routes, the integrations row |
| `ui/` | `index.ts`, `TicketsPane.tsx`, `SessionTickets.tsx`, `tickets.ts` | the Tickets panel, the Tickets section of the PRs panel, the badges |
| `fixture/` | `index.ts` | the same, in memory, for the UI's fixture server |
| `schema/` | `session.json`, `project.json`, `settings.json` | the JSON schema of each block; `pnpm schema` writes them |

The plugin reads one environment variable, `LINEAR_API_KEY`, from the daemon's environment
(`<home>/env`). The key is never logged and never written to a session. Without it the
plugin makes no call to Linear.

## Its three blocks

| File | Key | What it is |
|---|---|---|
| `settings.yaml` | `integrations.linear` | `{ enabled }`: the switch, which the base reads. Absent means off. The plugin has no key of its own. |
| a project's `spinner.yaml` | `pipeline.linear` | the team, the labels and the state names (below) |
| `session.yaml` | `linear` | the tickets of the session: `prs`, `parents`, `linked`, `skipped` |

The switch is the base's, as every plugin's is. The plugin's manifest states
`default_enabled: false`. So a home whose `settings.yaml` does not state
`integrations.linear.enabled` has no Linear: no sync, no panel, no badge. A home that says
`enabled: true` stays on, and one that says `false` stays off.

While it is off the base calls no hook of the plugin: no read from and no write to Linear,
and the session view carries no tickets. Stored tickets in `session.yaml` stay. Turning it
on continues from them. `GET /integrations` has the plugin's row. While it is on, its
`detail` is one of `team GKA, 3 tickets synced`,
`no API key: put LINEAR_API_KEY in ~/.spinner/env`, or `no project has a linear block`.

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
    # The state of each stage; these are the defaults.
    states: { draft: In Progress, open: In Review, merged: In Dev Env, closed: Canceled, hold: Canceled }
```

A unit of work is a group of changes, or a change in no group. Each pull request of a unit
gets one ticket, with its repo's label, assigned to the key's user. A unit with two or more
pull requests also gets a parent ticket, named after the group (or the change), and its
tickets go under it. A change in one repository therefore has one ticket; a change in two
repositories has a parent and two tickets.

| When | What the daemon sends |
|---|---|
| A pull request is first seen open or as a draft | It asks Linear for a ticket already linked to the pull request's URL. With one, it adopts it: the state and the parent follow, the title and the description stay as written. Without one, it makes the ticket and attaches the pull request (`attachmentLinkGitHubPR`, Linear's own GitHub link). |
| A unit gets its second pull request | The parent ticket, then `parentId` on each ticket of the unit. |
| A draft is marked ready, a pull request merges | The state: `draft`, `open` or `merged` of `states`. A parent is as far as its least advanced pull request. |
| A pull request is closed without a merge | The `closed` state, for a ticket the daemon made. A parent whose pull requests were all dropped closes too. Opened again, the ticket returns to its stage. |
| A group is put on hold | The `hold` state for the ticket of each open pull request of the group and for its parent, for tickets the daemon made. A merged ticket stays merged. When the hold ends, each returns to the stage of its pull request. |
| The title of the pull request or the purpose of the group changes | The title and the description of the tickets the daemon made. |

Never sent: a comment; a ticket for a pull request that was already merged or closed when
first seen; a state for a ticket that a person moved to a completed, cancelled or duplicate
state (the daemon reopens only a ticket it closed itself); the `closed` or `hold` state for
an adopted ticket, because another pull request or another person may still carry it.
`merged` is the furthest state the daemon sets: the ticket goes no further by itself.

The sync runs at the end of each poll round, after GitHub was read. `session.linear` records
each ticket (`prs` by pull request URL, `parents` by unit) with a signature of what was last
sent; a round in which nothing moved makes no call to Linear. One round sends at most 20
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
shows that ticket's badge too. The dock's Tickets panel lists every ticket across
sessions, including linked ones, each with its session. The session card's search matches a
ticket's identifier and title.

`SessionView.plugins.linear` is the session's block as the UI reads it; a project's row and
page carry `plugins.linear: { team, labels }`. With the switch off the base draws none of
this: no rail icon, no panel, no section, no badge. The row in Settings says `Off`.

## Tests

`pnpm --filter @spinner/plugin-linear test` runs them. They use an in-memory Linear and the
fake GitHub of the daemon's test kit (`@spinner/daemon/plugin-testing`); none calls Linear.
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

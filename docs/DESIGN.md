# Design language

Direction A, Editor, modelled on VS Code Dark Modern. The operator asked for
sharp angles and content first, not a UI that tries to be pretty. Colour is
for state, selection, focus, links and the one primary button.

## Principles

Content first. Depth comes from four neutral layers and a hairline, not from
boxes, shadows or tints. One accent, rationed. Green, amber and red are a dot,
an icon or a few words. Radius 4 for controls and 6 for boxes. One of each
component. Rows of 28 px, heads of 36 px, the status strip of 24 px.

## Tokens

`--bg-chrome` is the title bar, status strip and pane heads. `--bg-pane`
is a pane body. `--bg-raised` is a control, card, menu or dialog. `--bg-well`
is a sunken well. `--line` and `--line-soft` are the hairlines. `--text`,
`--text-2` and `--text-3` are primary, secondary and hint. `--accent` is the
edge, focus and link. `--accent-fill` is the darker primary fill, white text
on it (`--on-accent`). `--accent-select` is kept for themes; a selected row is
raised with a 2 px accent edge, not a blue block. `--ok`, `--warn`, `--fail`
and `--info` each have one `-tint`.

`theme: system` is A dark, or A light when the OS is light. Named themes:
`light` and `dark` are A. `workbench` and `ink` are directions B and C, dark
only, because a theme is a named palette and not a light/dark pair. `rainbow`
still loads. A file with only the ten old keys still validates. `derive_layers`
in `packages/protocol/src/theme.ts` fills the rest: pane, raised, line and
secondary text copy the old keys; chrome, well, hint, accent fill and select
are fixed `color-mix` rules, dark or light by the background luma. `info` mixes
accent 40% into ok.

The old names were aliases during the migration and are removed.

`--ansi-0` through `--ansi-15` are the theme's terminal block in ANSI order
(black, red, green, yellow, blue, magenta, cyan, white, then the bright eight).
The terminal panel reads them at mount and again when the theme changes. Its
background is `--bg-pane`, foreground and cursor `--text`, selection
`--accent-select`. Black on a dark pane and white on a light pane are the
usual ANSI exceptions; the other normal colours stay at least 3:1 on the pane.

## Components

`packages/ui/src/ui.css`, imported once. `.ui-pane-head` (36 px, chrome,
hairline). `.ui-tabs` / `.ui-tab` (2 px accent underline). A dock group uses that row on
`--bg-chrome` with a hairline. The active tab of the focused group has the accent
underline; the active tab of another group has a `--text` label and a `--line`
underline. A tab shows a small `×` on hover and while it is active; middle-click and
the tab menu's Close do the same. The session name in the title bar is a button with a
chevron: the switcher ("The two levels"). Drop zones, while a tab is dragged, are translucent `--accent-select`
overlays with a 1 px `--accent` outline: the centre and four edges of a group, and a
thin band on each outer edge of the work area. `.ui-toolbar` (32 px).
`.ui-row` (28 px; hover raised; selected is raised plus a 2 px accent edge).
`.ui-card`. `.ui-btn`, `.ui-btn-primary`, `.ui-btn-danger` (red text),
`.ui-btn-fill` (red fill, confirm only), `.ui-btn-icon`. `.ui-input`,
`.ui-select`, `.ui-textarea`, `.ui-check`, `.ui-toggle`. `.ui-menu` and
`.ui-menu-item`. `.ui-dialog`. `.ui-badge` and state classes (text and dot, not
a coloured fill). `.ui-dot` and state classes. `.ui-notice`. `.ui-empty`.
`.ui-avatar` (square, radius 4; the lead uses the accent fill). `.ui-kbd`.
`.ui-label`. Focus uses `--focus` and shows on keyboard focus only.

The old globals sit on the same rules: bare buttons, `.primary`, `.danger`,
`.side-add`, `.icon-button`, fields, `.tabs`, `.badge`, `.pill`, `.dot`,
`.menu`, `.confirm`, `.link`, and `.needs-human` (warn text, not a chip).

A zero count is not shown.

The dock panels are Sessions, Tickets, Projects, Settings, Agents, Library,
Services, PRs, previews and Terminal. Terminal is closed in every preset. There
can be up to 16 Terminal panels: `Terminal`, `Terminal 2`, and so on. A panel
with one shell has no inner strip, and its dock tab names the place
(`Terminal · web`). With two or more, the strip names each shell by place
(`web · 1`, or `web · vim` when the shell sets a title). The pane has no second
header. A group's `+` lists each closed Terminal panel that holds shells
(`Terminal 2 · web · vim`) and `New terminal panel`. Closing a panel ends
nothing; the strip's `×` ends a shell, after a confirm.

## The two levels

The window has two levels (the operator, 2026-12-01: "a context level of the app is
outside of a session"). The address is the hash of the URL (`route.ts`): a reload restores
the level, the session and the tab, and a launch opens the main view.

**The main view** holds what is not about one session. It is one fixed page and does not
dock. Its title row is `Spinner`, the tabs `Sessions n` and `Projects n`, a tab for each
page a plugin that is on adds (`Tickets n`), then `+ New session` and the Settings gear.
One page shows at a time; each keeps its scroll position, its search and its filter while
another page or a session shows. Sessions are rows grouped by who has to act: Needs you,
Working, Quiet. A row is the session's card laid flat (`session-rows.ts` reads `cardFace`):
Session (title, project), Now, Pull requests, Stack, Cost, Worked. The row of the session
he was in last has the 2 px accent edge. Under 1280 px the Now sentence moves under the
title, in the rows and in the column heads alike; no fact and no head is dropped. A click
enters the session. The composer of a new session and the page of an archived session
stand where the rows would be. A home without a session opens on the composer.

**A session** is the dock with that session's panels: Agents, Library, Services, PRs,
previews, the Terminal panels and the panels of the plugins. Projects, Settings and
Tickets do not dock. Sessions may: `Default` leaves the panel closed and `Working` opens
it over the Library in a side column; docked, it is the compact switcher (cards, search,
filter). The title bar is the back-out, the session's name, the stack control, Layout and
`…` (whose `Settings` opens the main view's page).

**The back-out** is at the far left: `‹ Main view`, in words, because it is the one link
between the levels. Beside it, in the warn tone, `2 need you`: the OTHER sessions with a
needs-you line he has not seen. It is the one place inside a session that says so, and it
is not drawn while the docked Sessions panel shows, whose cards say it. The dock stays
mounted under the main view, so the way back in finds the chat as he left it.

**Switching** does not need the main view. `⌘K` opens the switcher from anywhere in a
session, also from the chat box and a terminal: a box that filters, the sessions in the
same three groups with their one line, Enter to switch, Escape to close. At the main view
`⌘K` goes to the Sessions search. `⌘J` goes to the next session that needs him, in list
order, wrapping. `⌘⇧H` goes to the main view; Escape there returns to the session he came
from. `⌘B` hides the side column where the layout has one.

## How to check a change

Open `/#style`. No tab leads to it. It draws every component on each layer
and the contrast of each text token on each layer. `packages/ui/src/colour-count.test.ts`
fails when a css file's literal colours or off-token radii rise above
`colour-allowlist.json`. Lower the allowlist when you remove one. Do not raise it.

## Stage 2 (done 2026-11-30)

Every view draws with the tokens and the shared components. The old names (`--bg`,
`--surface`, `--border`, `--muted`, `--link`, the fills) are gone from the code: use the
tokens above. What is left to remove is counted in `colour-allowlist.json`: literal colours
and off-scale radii in `styles.css` and `ui.css`, and rules in `styles.css` that no
component uses any more.

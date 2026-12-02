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

`--bg-chrome` is the rail, title bar, status strip and pane heads. `--bg-pane`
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
the tab menu's Close do the same. The launcher rail is 40 px at the left: Sessions,
the panels of the plugins, Projects, and Settings at the bottom. An icon is lit while its panel
is showing. The session name in the title bar is a button with a chevron; the menu
lists sessions in the same order as the sessions panel, with a filter when there are
more than eight, and `+ New session` at the bottom. Drop zones, while a tab is dragged, are translucent `--accent-select`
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

## How to check a change

Open `/#style`. It is not in the rail. It draws every component on each layer
and the contrast of each text token on each layer. `packages/ui/src/colour-count.test.ts`
fails when a css file's literal colours or off-token radii rise above
`colour-allowlist.json`. Lower the allowlist when you remove one. Do not raise it.

## Stage 2 (done 2026-11-30)

Every view draws with the tokens and the shared components. The old names (`--bg`,
`--surface`, `--border`, `--muted`, `--link`, the fills) are gone from the code: use the
tokens above. What is left to remove is counted in `colour-allowlist.json`: literal colours
and off-scale radii in `styles.css` and `ui.css`, and rules in `styles.css` that no
component uses any more.

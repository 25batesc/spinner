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

Old names stay as aliases in `styles.css` until a view is converted. Fills and
the old accent wash are neutral mixes of `--text`.

## Components

`packages/ui/src/ui.css`, imported once. `.ui-pane-head` (36 px, chrome,
hairline). `.ui-tabs` / `.ui-tab` (2 px accent underline). `.ui-toolbar` (32 px).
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

## How to check a change

Open `/#style`. It is not in the rail. It draws every component on each layer
and the contrast of each text token on each layer. `packages/ui/src/colour-count.test.ts`
fails when a css file's literal colours or off-token radii rise above
`colour-allowlist.json`. Lower the allowlist when you remove one. Do not raise it.

## Stage 2

Convert these views off the aliases. Counts are uses, not the definition.

- `styles.css`: bg 3, surface 6, border 6, muted 22, fill 4, fill-soft 8,
  accent-tint 7, warn-fill 1, fail-fill 1.
- `agent-rows.css`: surface 5, muted 9, fill-soft 3, accent-tint 2, fail-fill 1.
- `chat.css`: bg 2, surface 4, border 3, muted 13, fill 3, fill-soft 4,
  accent-wash 1, accent-tint 2, fail-fill 1.
- `file-browser.css`: bg 4, surface 9, muted 17, fill-soft 9.
- `file-viewers.css`: surface 2, muted 2.
- `hub-pages.css`: bg 6, surface 2, border 1, muted 5, link 1.
- `markdown.css`: bg 1, surface 1, border 1, muted 8, link 3, fill-soft 2.
- `pr-table.css`: surface 1, border 1, muted 13, fill-soft 3.
- `pr-view.css`: muted 1.
- `projects.css`: border 2, muted 1.
- `session-chrome.css`: bg 2, surface 4, muted 3, link 1.
- `session-files.css`: bg 4, surface 6, muted 14, fill-soft 4.

Agents chat, PR rows, the Library list and reader, Services, preview content,
Projects cards and Settings rows are still their own layouts. They render
through the aliases and the unified globals. They are unconverted, not broken.

# Design language

Direction A, Editor, modelled on VS Code Dark Modern. The operator asked for
sharp angles and content first, not a UI that tries to be pretty. Colour is
for state, selection, focus, links and the one primary button.

## Principles

Content first. The surfaces are flat: no gradient, no tint, and no shadow but
under what floats (a menu, a popover, a dialog). The window and its cards have
one fill, and structure comes from a card's edge, its corner and the gap around
it, not from steps of tone. One accent, rationed. A state is one small mark, and
the words beside it are plain. Radius 4 for controls and 6 for boxes, and nothing
is rounder. One of each component. Rows of 28 px, heads of 36 px, the status
strip of 24 px.

## The surfaces

The operator, 2026-12-04, with a picture of another editor's window: "can we
make our app depth and color look more like this - right now our colors feel
unbalanced and the depth feels wrong". Of the two samples: "lets do b it looks
great".

The ladder of 2026-12-03 is withdrawn. It had five surfaces, each lighter than
the last (`well`, `chrome`, `pane`, `container`, `raised`), and a rule that a lighter
surface is nearer. Measured, its darkest and lightest surfaces stood 1.42:1
apart, and the box he types in was the darkest thing on the screen. The picture
he sent keeps its whole window inside 1.15:1: the window and its panels have one
fill, each panel is an outline with a corner and a gap, a tab row is one step
lighter, and only the editor is one step darker. That is the rule now.

| Token | What it is | What has it |
| --- | --- | --- |
| `--bg-pane` | The fill. | The window, every card, a box he types in (an input, the chat box, the start box, a search field) and the terminal's screen. |
| `--bg-chrome` | The window itself. The same colour as the fill. | The page behind the cards, the title bar, the status strip. |
| `--bg-raised` | The lighter step. | A button, a select, his own message, a hovered row, a menu, a popover, a dialog. |
| `--bg-group` | The lighter step, by the name the heads use. The same colour as `--bg-raised`. | A dock group's tab row, a table's head, a notice, the Needs-you box. |
| `--bg-well` | The darker step. | Code and logs only: a code block, inline code, a tool's output, the commands of a project file. Nothing is darker. |
| `--bg-hover` | The band: the fill with a tenth of the text's colour. | The selected row, and the hover of a button and of a menu's row. |

A light scheme reads the same way: its fill is a light grey, the lighter step
is white and code is a grey one step under the fill. The band goes toward the
text in either scheme, so in a light one it is darker than code; it is a state
and not a surface.

**A card** is the fill with a 1 px edge in `--line-soft`, the box radius
(6 px) and a gap of 6 px (`--card-gap`) to the next card and to the window's
edges. Asked how round, the operator said: "lets make them towards the sharper
side". The sessions list is a card, also as the closed strip. A page (Projects,
Settings, a plugin's page, the import page) is one card beside the list. The
title bar and the status strip lie on the window with no line. Home lies on the
window too: its start box is its one object.

**The dock is one card.** Every group is inside it, side by side or one above
another, and where two groups meet there is a hairline, which is also the
divider he drags (the operator: "yeah i think we can join them to one card and
see how it looks"). The hairline is `--line-soft` at rest, the hint tone under
the pointer, and the accent while it has the keyboard focus or is dragged; its
handle is the 6 px the dock keeps between two groups. A maximized group fills
the card, and a minimized group's strip is inside it.

**A box he types in is not a hole.** It has its card's fill and a 1 px edge in
`--line`, and the accent edge while it has the focus. The chat box and the
start box have the box radius.

**A row** hovers on the lighter step. The selected row is the band with a 2 px
accent edge at its left (the operator, asked if the edge could go: "i like the
blue side"; the edge stays, and since the accent lost its hue it is steel). A row
of the sessions list is inset 4 px from its card's edges and
has the control radius.

**A group in a container** is `.ui-group`: one hairline outline with the box
radius, hairlines between its rows and no gap between them. It has no fill of
its own, because its card is the object. It is for rows that belong together and
for nothing else: a section's rows in Settings, the repos of the import page,
the check list, a project's accounts, a section of the New tab. In the PRs
panel a group fills its panel, so an outline would run beside the card's edge all
the way round; there a group keeps the hairline under it and has no sides. A table, the chat and a file's view have no container, and neither has a
menu or a dialog, which is a surface already.

**What floats** (a menu, a popover, a dialog) is the lighter step with the
clearer edge (`--line`), the box radius and the one shadow.

**The dock's active tab is drawn as a tab**: the panel's tone, a hairline at its
top and sides and no line under it, so it joins its panel. The other tabs are
names on the row. The focused group's active tab has a clearer top edge in the
secondary text tone; which group has the focus is not an action, so it has no
accent.

`derive_layers` in `packages/protocol/src/theme.ts` gives every theme these
tones, and the built-ins use it as a custom file does. A theme file's `bg` and
`surface` are its two base tones, read by lightness: the darker is the fill and
the lighter is the lighter step. Code is the fill darkened until it stands
1.07:1 under it, keeping at least 45% of it. The band mixes a tenth of `text`
into the fill. A file may set any of the tokens itself and that value is kept,
so a file from before this change loads unchanged. The tests of
`packages/protocol` hold each built-in to these bounds, as WCAG contrast
against the fill:

| | Bound | dark | light | workbench | ink | rainbow |
| --- | --- | --- | --- | --- | --- | --- |
| The fill | | `#181818` | `#f3f3f3` | `#383838` | `#161618` | `#17142a` |
| The lighter step | 1.05 to 1.15 | 1.08 | 1.11 | 1.11 | 1.10 | 1.12 |
| Code | 1.05 to 1.10 | 1.07 | 1.07 | 1.08 | 1.07 | 1.07 |
| The band | 1.15 to 1.30 | 1.24 | 1.20 | 1.28 | 1.25 | 1.25 |
| A card's edge (`--line-soft`) | 1.15 to 1.30 | 1.22 | 1.19 | 1.19 | 1.20 | 1.22 |
| A control's edge (`--line`) | 1.30 to 1.50 | 1.35 | 1.40 | 1.45 | 1.36 | 1.49 |
| The hint text | 3 or more | 4.14 | 4.53 | 3.22 | 3.90 | 3.71 |

## Colour

A state is one small mark, and the words beside it are plain. Before
2026-12-04 the session screen had 47 coloured elements, 28 of them coloured
text: a line that needed him was written in amber and had an amber dot as well.
Now it has 24, of which 6 are text, and Home went from 17 (11 text) to 13 (5).

**The mark is the cutter** (`StateMark.tsx`), the blade of "The machine marks". The
operator, 2026-12-04, with a clip of a row that still had the amber ring: "i
thought these icons would be changed to the spinner ones?" Of three samples he
chose the second: "ok lets do b. we should keep the iconography and theming
consistent in the entire app". One component draws every state's mark in the
app, and the dot and the ring are gone. Turning means work, still means a
state, and the colour says which:

| state | the cutter | where |
| --- | --- | --- |
| work that runs | turns, in the text's tone | a working session's row, an agent's face in its turn, a running tool line, a job's running step |
| needs him, not seen yet | still, `--warn` | a session row's second line, a folded group's head, `needs you` in the PRs panel, the Needs-you box, a dock tab that waits |
| seen, or a warning | still, `--warn-dim` | a row whose line he has seen; a service that starts or is unhealthy; a status that waits on someone else; a missing line of the check; a quiet agent's status line; the socket while it connects |
| failed | still, `--fail` | a failed setup, stack, step or agent; `CI failing`; the closed socket |
| ok | still, `--ok` | a healthy service, a stack that is up, an agent that is done, a status that is ready, a ticket that is done, a turn that runs in the chat's status line |
| no colour | still, `--text-3` | idle, queued, stopped, pending, draft, on hold, building, an unknown service, the open socket |

A failed setup is a failure and not a warning: red is the colour kept for
failure, so the row that says `setup failed` has the red cutter, and its
tooltip says `Failed` (the lead's choice, 2026-12-04, on the operator's "can
you choose for the other questions"). A stalled agent and one that waits on the
model stay a warning.

It is 12 px beside a line and 10 px inside a badge or a tab's label. A session
row stays 44 px and its title's edge does not move; the second line's words
start 8 px further right than they did after the 6 px ring, at the edge the
gear of a `setting up` line already had.

**The dimmed warn tone** is `--warn-dim`: `warn` mixed 65% into the fill in a
dark scheme and 72% in a light one (`derive_layers`; a file may set `warn_dim`
itself). The bounds are 3:1 or more on the fill, 3:1 or more on the selected
row's band, and 1.6:1 or more between the full and the dimmed mark. `light` and
`workbench` cannot hold the last two together: their band stands 4.74:1 and
4.03:1 from the full tone, so a tone 3:1 over the band is at most 1.58:1 and
1.34:1 from the full one. There the mark keeps its distance from the full tone
and its 3:1 on the fill, and is under 3:1 on the band. The tests of
`packages/protocol` hold the table:

| | Bound | dark | light | workbench | ink | rainbow |
| --- | --- | --- | --- | --- | --- | --- |
| `--warn` | | `#cca700` | `#7a5b00` | `#d9a400` | `#d9a53a` | `#ffb347` |
| `--warn-dim` | | `#8d7508` | `#9c8644` | `#a17e14` | `#95732e` | `#ae7b3d` |
| dimmed on the fill | 3 or more | 3.96 | 3.20 | 3.08 | 4.10 | 4.87 |
| dimmed on the band | 3 or more | 3.20 | 2.67 | 2.40 | 3.29 | 3.90 |
| full and dimmed apart | 1.6 or more | 1.94 | 1.78 | 1.68 | 1.97 | 2.07 |

Seen and not seen differ by brightness alone, so the words carry the
difference: the tooltip says `Needs you, not seen yet` or `Waits on you`, and a
row's spoken name ends in `not seen yet`. The words beside a mark say the
state, so a screen reader hears it once, from the words; a mark that stands
without words (an agent's face in the menu, a service's mark in a preview tab,
a dock tab that waits, an interrupted tool line) has the state as its name.

Two things keep their colour, by the operator's word:

- The pull-request marks of a session row: open in the ok tone (the fail tone
  while a check fails), merged in the merged tone, closed dim ("keep green and
  violet").
- The `stack up` label, green, and `spinning up`, warn (2026-12-03: "can we
  add a small green banner on sessions with a stack up that say stack up").

The selected row's 2 px edge stays too ("i like the blue side"), in the accent's
steel.

A normal state has no colour: the status strip's mark is the hint tone while the
socket is open, the dimmed warn tone while it connects and fail when it is
closed; `CI green` is plain. A notice's state is its 2 px edge, and its fill is the lighter step.

A sentence keeps a state's tone only where no mark stands beside it: an error a
form or a job reports (`.needs-human`, `.ps-fail`, `.job-notice-error`,
`.sc-start-error`), the warnings of an export, the model list's line when a
refresh failed, the machine line of the status strip while memory is short, and
the cost of a session paused at its limit. On the closed strip of the sessions
list the two letters of a session are themselves the mark, so they keep the
warn tone. The additions and deletions of a pull request keep green and red in
the list of a mark, as numbers.

**The accent** is the theme's, and every use goes through `--accent`,
`--accent-fill`, `--on-accent`, `--accent-select` and `--focus`, so another
accent is a change of tokens. It is the one primary button of a screen, the
keyboard focus and a focused box's edge, a link, the selected row's edge, a
control that is on, the divider while it is dragged, and where a dragged tab
will land. The lead's avatar and the underline of the tabs inside a panel are
neutral.

**The accent has no hue.** In `dark`, `light`, `workbench` and `ink` it is a
steel: a light, almost white grey in a dark theme (`#e6e8ec` in `dark`) and a
near black in `light` (`#1c1e21`). The operator, 2026-12-04, on a study of
three colour treatments: "i like the window with no hue in it", and when that
was read as the blue everywhere: "i dont want the blue everywhere", "i thought
no hue meant this we would do this example where theres a light almost white
grey steel color". So the states' colours are the only hues in the window:
needs-you amber, failure red, ok green, merged violet, the pull-request marks
and the `stack up` and `spinning up` labels. They did not move. Two more hues
are not the window's own: `--info`, the teal edge of a plain notice, and the
colours of code and of the terminal, which come from the theme's terminal block. `rainbow` keeps its
colours, because colour is its point, and a custom theme file keeps the accent
it names.

A steel is nearly the text's own tone, so no job of the accent rests on its
tone alone. Each has a second cue:

| The accent's job | What tells it apart |
| --- | --- |
| The primary button | It is the one filled button: the steel fill with the fill's own dark tone as its text (`--on-accent`), and a step toward the card under the pointer and when pressed. Disabled, it is the lighter step with hint text, as every disabled button is. |
| A link | Its underline, always; the line is 2 px under the pointer. A session file in the chat keeps its dotted line. |
| The keyboard focus | A 2 px ring, 1 px off the thing. Round the primary button and a toggle that is on, which have the ring's own tone, it stands 2 px off, so the card shows between the two. A box he types in has the steel edge in place of its `--line` edge. |
| The selected row | The band and the 2 px edge. |
| The selected tab | A dock tab is drawn as a tab; a tab inside a panel has its 2 px line and a heavier name. |
| Where a dragged tab or file will land | The translucent rectangle with its 1 px outline; the chat box's edge turns dashed for a dropped file. |
| Selected text | `::selection` is the band `--accent-select` with the title's tone on it, in the chat, in a field and in code. |
| A control that is on | A toggle's knob moves and its track fills; its word beside it says On or Off. A checked box has its tick. |
| A mark on a preview's picture | The steel line with a line in `--on-accent` round it, so one of the two shows on any page. |

Code never borrows the accent: a keyword of a code block has the terminal's
blue (`--terminal-blue`), as its strings and numbers have the ok and warn
tones.

| | dark | light | workbench | ink |
| --- | --- | --- | --- | --- |
| The accent, the focus, the primary fill | `#e6e8ec` | `#1c1e21` | `#ebedf1` | `#ebedf3` |
| on the fill | 14.47 | 15.06 | 10.00 | 15.44 |
| on the lighter step | 13.44 | 16.71 | 8.98 | 14.03 |
| on the band | 11.70 | 12.54 | 7.80 | 12.39 |
| The text on the primary (`--on-accent`) | `#181818` | `#ffffff` | `#383838` | `#161618` |
| on the primary fill | 14.47 | 16.71 | 10.00 | 15.44 |
| The primary under the pointer | `#cdcfd3` | `#36383a` | `#d6d7db` | `#d1d3d9` |
| its text on it | 11.38 | 11.77 | 8.15 | 12.07 |
| Selected text's band (`--accent-select`) | `#454647` | `#bbbcbc` | `#5c5c5d` | `#454548` |
| on the fill | 1.88 | 1.72 | 1.76 | 1.89 |

The bounds are 4.5:1 for text and 3:1 for a mark, a focus ring and a control's
edge against what it stands on; the tests of `packages/protocol` and
`packages/ui` hold them. A steel in a dark theme is the theme's text lifted
halfway to white with a slight cool tilt. The band of selected text is the
derivation's mix in `dark` and `ink`. In `light` that mix is the terminal's own
ground, so the band is a 30% mix; in `workbench` it is a 20% mix, so the text
stays 4.5:1 on it.

## The machine marks

Spinner is a factory for software, and its states are shown by the machine marks of
a line. The operator chose them from a study with live samples on 2026-12-04:
"the cutter direction is superb. i love the spinning cutter logo, i love the
animation for it." "i like the idea of subtly visually incorporating these in
the app - it will make it fun to use and more memorable."

`MachineMark.tsx` holds every path and `machines.css` holds every motion. A mark
is one outline, drawn through `currentColor` in the tone of the text beside it,
so it follows the theme and the accent. It is 12 px beside a line, 14 px at
most, and 10 px inside a label or a badge. A screen reader does not hear it: the words beside it say the
state.

| machine | its one job | where it stands | motion |
| --- | --- | --- | --- |
| blade | work that runs | a session row, after the title; the pending row; an agent's face in its turn; the lead head's running-subagents indicator; the chat's running tool line and running subagent line; the check of a project, the import and the start box | one tooth (72°) in 0.38 s with `cubic-bezier(0.3, 0, 0.1, 1)`, then 0.62 s of rest |
| press | an agent compacts its context | the chat's status line, before the words; the agent's row, before its context figure | the platen comes down 4 px on three lines and leaves one slab, 2.8 s a cycle |
| conveyor | a group of pull requests on its way to the merge | the head of a group in the PRs panel; the line that counts the ended ones, for the pass of a group that left | still; one pass of 1.2 s at a merge |
| gear | setting up | Settings in the status strip; a row's `setting up` line; the Services panel's setup line | still |
| stack | a session's stack | before `stack up` and `spinning up` in a row and the title bar; the Services panel's first line | `stack starting`: two plates land on the first, 2.4 s a cycle; `stack up`: still |

**The blade.** "all sessions that have an active agent doing work should turn."
The blade is the cutter: five teeth on a hex bolt, in the true-circle drawing
he accepted ("yes sure"). Every tooth's land lies on one circle and every
gullet on one arc. It has two uses. Turning, in the text's tone, it is work
that runs, and its tooltip, and its name where it has one, is `Running`. Still,
in a state's tone, it is that state's mark ("Colour"): a row may then show two
blades, the turning one after its title and the still one before its second
line, which stand a line and the row's width apart. Every blade turns
on one clock. An endless animation of a mark starts at the
zero of the document's timeline, whenever the mark mounted (`inStep`). A row
that scrolls in late is then at the same angle as the others.

**The press.** "it would be awesome to play a compaction animation while we are
compacting an agents context." It runs while the agent's transcript says
`compacting`. When the compaction ends the press stands open over the one slab
for 0.6 s and then leaves. The context figure changes when the daemon reports
the new one, which is that moment. The words stay as they were. In the agent's
row the press stands in place of the blade.

**The conveyor.** "keep the conveyor - animate when we merge a pr." It plays
once when a pull request of the group becomes merged while the panel shows it:
the boxes ride off the belt's end and the next ones ride in. `merge-moment.ts`
compares the states the panel last drew with the new ones. A first load, a
switch to another session and a pull request first seen as merged play nothing.
When the merge was the last of its change group, the group's head leaves the
panel with its last row, so the pass plays once at the line that counts the
ended ones (`10 shipped · 4 closed`) and the mark leaves with it
(`departedGroups`). A group whose last pull request was closed without a merge
plays nothing.

**The gear and the stack.** The gear is still: two gears that tick in the list
beside the blades were more motion than the state is worth. The style guide
shows it turning for comparison. The stack labels keep their words and their
colours, and each service has its state's mark.

**The icons' hand.** The operator, 2026-12-04: "we should keep the iconography
and theming consistent in the entire app". The family is drawn on a 16-unit
grid with hard corners, square caps and mitred joins, nothing thinner than 1
unit, and an even weight. The machine marks are filled polygons, and their paths
live in `MachineMark.tsx` and nowhere else. The plain controls (search, filter,
close, plus, the panel and layout controls, the preview bar, the file glyphs,
the chat box's microphone, send and stop) are the 50 glyphs of `GLYPHS` in
`PaneHead.tsx`, the one place for theirs: one path each, stroked 1.5 units in
the text's tone, with square caps and mitred joins. A square cap reaches 0.75
units past a line's end, so a line that meets a corner stops half a unit short
of it (the arrows of expand, shrink and pop-out). A solid shape is strokes laid
side by side: the microphone's body, the stop square. A control's glyph is
16 px; it is 14 px on New session and 12 px in a row's pull-request marks and
on a tab's close. The pull-request glyphs are their own drawings and keep their
round ends, as a branch's nodes are round. A plugin's badge glyph is drawn in
the same hand. What the font still draws is listed here so that it is not taken
for a drawing: the fold marks `▸ ▾ ›`, `✓ × ✗ …` in a tool's line and a pull
request's lines, the link arrow `↗`, the sort arrows `↑ ↓`, and `/` in the chat
box, which is the character he types. The thinking level is the system's
select, with its own arrow.

**Destroying has no mark.** Stopping a stack, removing a session and the Trash
stay words and the danger button's red.

**The limits.** Nothing larger than 14 px moves in a session's screen. Nothing
moves without a state the daemon reports. A mark moves by `transform` and
`opacity` only, stands in a box a still mark has, and delays no click. The
moving marks are the working sessions and at most three more: the open agent's
face or press, its tool line or the chat line's press, and one stack label.
`machines.test.ts` holds the properties and the off switches.

**The two off switches.** Under the system's reduced motion every mark is
still: the blade at rest, the press closed on its slab. Settings, General,
Motion does the same when it is off. It is `motion: false` in `settings.yaml`,
and a file without the key has motion on.

## Loud and quiet

The factory shows where he arrives and nothing is yet happening. Where he reads
and decides it is the tool: flat, hairlines and the small machines. A loud thing
is one per screen, made of scale, darkness and repetition and never of an
effect, and it moves only to mark an arrival.

Home is the one loud place. The operator saw the study's picture on 2026-12-04:
"yes i want the loud home screen." "it adds a lot of personality". Earlier: "A
lot of AI stuff feels very generic, middle of the road safe and ends up being
bland. I want my software to have more personality and take a little more risk
with the design". A session, Projects, Settings and every panel stay quiet.

What Home carries (`HomeFactory.tsx`, `home.css`):

| thing | what it is | tone | size |
| --- | --- | --- | --- |
| the big blade | the cutter of "The machine marks", behind the start box | `--bg-raised` on the fill: 1.05 to 1.15 against it in every built-in theme | as high as the work area, 938 px in a 1600 by 1000 window; 35% of it lies beyond the right edge |
| the line of machines | press, blade, conveyor, gear and stack, repeated along the floor | `--line` | 18 px, 34 px over the floor |
| the question | "What should Spinner build?" as a stamped plate | `--text-strong` | 30 px capitals in `--font-plate` |
| the wordmark | the cutter and `SPINNER` in Home's title bar | `--text-strong` | 14 px mark, 17 px capitals |

A maker's plate, `SPINNER · SOFTWARE FACTORY` in a hairline box, stood over the
question until 2026-12-06. The operator: "can we remove the 'spinner * software
factory" part". The question and the wordmark already say the name.

`--font-plate` is a condensed bold face the system has: DIN Condensed on a Mac,
then Avenir Next Condensed, Bahnschrift Condensed, Roboto Condensed, Arial
Narrow and Liberation Sans Narrow, then the UI face. No font file ships. The
capitals are the style sheet's: the text, the heading's name and the window's
title are as written.

All of it is decoration. A screen reader hears none of it: the layer of the
blade and the line are hidden from it, and the wordmark's
text is the app's name. The pointer passes through the blade and the line. The
start box is opaque in the fill's tone, so the blade never lies under its text.
The question can stand on the blade in a narrow window: `--text-strong` is at
least 8.5:1 on `--bg-raised` in every built-in theme.

**The arrival.** When Home appears the big blade turns one tooth, 72° in 0.38 s
with the working blade's easing, and rests. It plays once for each arrival and
never loops. It does not play under the system's reduced motion or with Motion
off. It waits until the settings are read, so it never plays against a setting
that is off. The start box has the focus from its first frame, as before.

**Where things step back.** The blade follows the work area and not the window.
It is at most 73% of the work area's width, so in a narrow window it stays a
shape beside the box. Under 480 px of work area it is not drawn. The line of
machines is not drawn in a window lower than 700 px, and the start box keeps a
band of 64 px clear above the floor where the line is drawn. A page that grows
past the window pushes the line down with it.

Pages keep the plain name in the title bar: Projects and Settings are places
where he reads and decides.

## Tokens

The five surfaces and `--bg-hover` are above. `--line` and `--line-soft` are
the hairlines. The text has four tones: `--text-strong` is a title (a heading,
a session's name, a group's name, the active tab), `--text` the body,
`--text-2` secondary and `--text-3` a hint; `--text-title` is a size, not a
tone. `--accent` is the
edge, focus and link. `--accent-fill` is the primary fill and `--on-accent` the
text on it; `--on-fail` is the text on a filled danger button. `--accent-select`
is the band of selected text, in the page and in the terminal, and the body of a
drop zone; a selected row is the band with a 2 px accent edge, not a filled
block. `--ok`, `--warn`, `--fail`
and `--info` each have one `-tint`. `--merged` is the violet of a merged pull
request, a state as the other four are; it has no tint. `--warn-dim` is the
warn tone of a state's mark he has seen and of a warning ("Colour").

`theme: system` is A dark, or A light when the OS is light. Named themes:
`light` and `dark` are A. `workbench` and `ink` are directions B and C, dark
only, because a theme is a named palette and not a light/dark pair. `rainbow`
still loads. A file with only the ten old keys still validates. `derive_layers`
fills the rest: the surfaces as "The surfaces" says; line and secondary text copy
the old keys; the title tone mixes `text` 55% toward white in a dark scheme and
toward black in a light one; hint, accent fill and select are fixed mixes, dark
or light by the background luma. Two hex colours mix to a hex colour; any other
colour mixes to a `color-mix()` the browser resolves. `info` mixes
accent 40% into ok. `on_accent` is white unless the file names it, so a file
with a coloured accent has white text on its primary button as before; the four
steel built-ins name theirs. `merged` is the theme's terminal `magenta`, a key every
theme file has, so a file from before the token loads unchanged and gets its
own violet; a file may set `merged` itself. `warn_dim` mixes `warn` into the
fill, 65% of it in a dark scheme and 72% in a light one, so an old file gets
its own dimmed tone too. The built-ins take the derived
value: it is at least 3:1 on the fill and on the lighter step in each.

The old names were aliases during the migration and are removed.

`--ansi-0` through `--ansi-15` are the theme's terminal block in ANSI order
(black, red, green, yellow, blue, magenta, cyan, white, then the bright eight).
The terminal panel reads them at mount and again when the theme changes. Its
screen has its card's fill: the background is `--bg-pane`, foreground and cursor
`--text`, selection `--accent-select`. Black on a dark fill and white on a light
one are the usual ANSI exceptions; the other normal colours stay at least 3:1 on
the fill.

## Components

`packages/ui/src/ui.css`, imported once. `.ui-pane-head` (36 px, its card's
fill, a soft hairline). `.ui-tabs` / `.ui-tab` (2 px underline in the secondary text
tone). A dock group's row is the lighter step with a soft hairline, and its active tab
is drawn as a tab ("The surfaces"). A tab shows a small `×` on hover and while it is active; middle-click and
the tab menu's Close do the same. The session name in the title bar is a button with a
chevron: the switcher ("The window"). Drop zones, while a tab is dragged, are translucent `--accent-select`
overlays with a 1 px `--accent` outline: the centre and four edges of a group, and a
thin band on each outer edge of the work area. `.ui-toolbar` (32 px).
`.ui-row` (28 px; hover is the lighter step; selected is the band plus a 2 px accent
edge).
`.ui-group` (a group in a container). `.ui-card`. `.ui-btn`, `.ui-btn-primary`,
`.ui-btn-danger` (red text),
`.ui-btn-fill` (red fill, confirm only), `.ui-btn-icon`. `.ui-input`,
`.ui-select`, `.ui-textarea`, `.ui-check`, `.ui-toggle` (an input and a textarea
have their card's fill; a select is raised, as a button is). `.ui-menu` and `.ui-menu-item` (a hovered
item is `--bg-hover`). `.ui-dialog`. A menu, a popover and a dialog have the one shadow.
`.ui-badge` and state classes (text and a 10 px mark, not
a coloured fill). `StateMark` (a state's mark, "Colour"); there is no dot class.
`.ui-notice` (a 2 px edge in its state's tone on the lighter step). `.ui-empty`.
`.ui-avatar` (square, radius 4; the lead's letter has a title's tone). `.ui-kbd`.
`.ui-label`. Focus uses `--focus` and shows on keyboard focus only.

The old globals sit on the same rules: bare buttons, `.primary`, `.danger`,
`.side-add`, `.icon-button`, fields, `.tabs`, `.badge`, `.pill`,
`.menu`, `.confirm`, `.link`, and `.needs-human` (warn text, not a chip).

A zero count is not shown.

The dock panels are Agents, Library, Services, PRs, previews and Terminal, and
the panels of the plugins. Terminal is closed in every preset. There
can be up to 16 Terminal panels: `Terminal`, `Terminal 2`, and so on. A panel
with one shell has no inner strip, and its dock tab names the place
(`Terminal · web`). With two or more, the strip names each shell by place
(`web · 1`, or `web · vim` when the shell sets a title). The panel has no second
header. The New tab lists each closed Terminal panel that holds shells
(`Terminal 2 · web · vim`) and `New terminal`.

**Closing a Terminal panel ends its shells** (the operator, 2026-12-07: "when i close a
terminal its not actually closed - there is no way to close it for real they pile up").
The tab's `×`, a middle click, `Close` in the tab's menu and the Layout menu's row all
close the panel and end the shells the open session has in it. There is no confirm: the
daemon cannot say if a shell runs a program, and a question on every close is a question
he answers without reading. The strip's `×` ends one shell, after a confirm.

Two cases leave shells in a closed panel, and the New tab lists them with `end` beside the
row. A layout that leaves the panel out (a preset, a saved layout, the reset) ends
nothing, so a change of layout costs no work. And the dock is one for all sessions, so a
panel closed in one session is closed in the others, whose shells run on.

A Terminal panel he looks at that never had a shell in this window starts one by itself
(`startsByItself`), and so does a panel he closed that a saved layout opens again. A panel
whose shells he ended one by one, or whose shell exited, stays empty and offers
`New terminal`.

`Run` beside a command an agent wrote in the chat opens a Terminal panel too (see "`Run`
beside a command" under the chat). Its shell is typed that command once. The command goes
over the terminal's socket as typed input, the way a key does. The terminal host and its
protocol are as they were, so a host of an older build takes it.

### The picker menu

One pattern picks one thing out of a long list: a quiet button that reads the choice and a
chevron, and on it a menu (`PickerMenu.tsx`, `picker-menu.css`). The menu has a search box
on top, rows under optional group labels, and a foot under a hairline. It is the app's
`ui-menu`. The row the keys stand on has the band; the chosen row has the
accent edge and is checked for a screen reader.

Enter, Space or Down on the button opens the menu with the search focused. Up and Down
walk every row and the foot's actions, Enter chooses, and Escape closes the menu and
nothing else. The menu opens under the button, or above it when there is more room there.
It stays inside the nearest box that clips it: it moves left, and narrows in a narrow
group. A bound limits the rows it draws, and one line counts the rest.

The pattern has two uses. The project picker of Home keeps its rows (a name and a dim
fact) and its two actions. The model picker keeps its groups, its facts and its refresh.

**The model picker** stands where a `<select>` of 300 models stood: in the chat box's
footer, in the add-agent form and at `Default model` in Settings. The button reads what
the select read. The menu is 360 px wide and its search box says `Find a model`.

`Recent` is first: the model chosen now, then the models of the sessions spoken to last,
five at most. Every model follows in groups, in pi's order: one group per provider, and
one per vendor inside `openrouter` (`openrouter · google`). A `:batch` or other `:suffix`
variant follows its base model. An alias (`~…`) comes after the plain ids of its group.

A row reads the id without what its label says (`gemini-4-neon`). pi's display name
follows in the dim tone when it adds something. At the right, dim and in two columns, are
the context window (`1.0M`, `200k`) and `reasoning`. The tooltip is the full `provider/id`.

The search splits the text at spaces, and every part must occur in `provider/id name`:
`gem neon` finds `google/gemini-4-neon`. While it has text the groups stay as labels over
their matches and `Recent` is not drawn. A miss is one line, and the mark moves to the
foot's action.

The foot says `298 models · read 3 h ago` and offers `Refresh the model list`. The action
reads `Refreshing…` while it runs. Afterwards the line says the new count and `+4 new`,
and the new rows carry `new` in the ok tone until the menu closes. When pi could not
refresh, the line is the daemon's sentence in the warn tone, and the list stays.

The menu draws 400 rows at most, so a catalog of 2000 models stays quick: one line says
how many more match and to type. A current model that pi no longer lists stays on the
button and is first under `Recent` with a dim `not in the list`.

### The New tab

A group's `+` opens a tab named `New tab` in that group, in front, with its search box
focused (the operator, 2026-12-03: "yeah lets do a multi-faceted tab where we can choose
the content"; the day before, of another tool's side panel: "we might want to steal some
of this design"). Its page is one column of at most 560 px at the top of the panel, and it
chooses what the tab becomes. It replaced the menu of closed panels the `+` had. The rules
are in `new-tab.ts`, the page is `NewTab.tsx`.

The page lists, in this order, and draws no section that has no entry:

- a search box, `Search panels, pull requests and files`;
- `Panels`: every closed panel by its name, each closed Terminal panel that holds shells
  by what it holds, with `end` beside it, which ends those shells without opening the
  panel, and `New terminal`, which opens a Terminal panel and starts one shell;
- `Pull requests`: the session's pull requests as the two-line rows of the sessions list's
  marks (`PrLines`), the open ones first and the newest first, then merged, then closed;
- `Files`: the files under `artifacts/` and the plans library, the last changed first,
  each with the Library's file-type mark, its name and its folder dimmed.

Pull requests and files show 5 rows and then `n more`, which shows the rest in place up
to 100; past that one line counts what is not shown. The search is a substring in any
case over a panel's name, a pull request's title and `repo#number`, and a file's path;
while it has text every match shows. No match is one line, `Nothing matches "<text>"`. The
file list is read once each time the tab opens, as the Library reads it; a listing that
fails is one quiet line.

A click or Enter on a row turns the New tab into that content, in its group and at its
tab position:

- a panel opens there;
- a pull request shows in the PRs panel's PR view, and the address is
  `#/s/<dir>/prs/<change>`;
- a file shows in the Library's reader, and the address is `#/s/<dir>/file/<path>`.

A PRs panel or a Library that is already open is not moved: the New tab closes and that
panel comes to the front where it is, in the same group or in another. A maximize of
another group ends then, and a minimized group opens, so what he chose is on screen. A
pull request's row has a `↗` at its right that opens GitHub and does not choose the row.

Down and Up walk every row from the search box, which is the top. Escape empties the
search. In an empty search it closes the tab and returns the focus to where it was. That
is the `+` that opened it, or what held the focus when `⌘T` opened it. The row under the
keyboard is the band with the 2 px accent edge. The keys are read on
the page, so the chat box and a terminal keep theirs. Each section is a label over a group
in a container, and a row's name says what it is: `Open the Services panel`, `Pull request
web#412: Refund button and form, open`, `File refund-notes.md in artifacts`.

`⌘T` opens the New tab from the keyboard, in a session. Asked on 2026-12-03 if the free
key must open a new tab, the operator said "yes". It opens in the group that holds the
keyboard focus: the group of the chat box, the terminal or the tab he is in. With the
focus in no group (the sessions list, the title bar) it opens in the group that was last
active. Without one it opens in the first group. The rule is `newTabGroup` in
`new-tab.ts`.

The search box takes the focus. A New tab that is open in that group comes to the front,
and one in another group moves, as with the `+`. A maximize of another group ends then, so
the tab is on screen. The key holds in the chat box and in a terminal, which hands it to
the window. Home and a page have no dock: the key does nothing there, and the window
leaves it alone. The tooltip of the `+` names the key.

There is one New tab at most: a `+` in another group moves it there. It drags, splits,
minimizes and maximizes as a panel. Its `×` closes it and changes nothing else: the tab it
was opened over is in front again. It is not a place, so no layout keeps it. It is not in
the Layout menu's panel list and no preset names it. The stored dock and a saved layout
hold `layoutTree`, the tree without it, and the reader drops it from a record that names
it, so a reload shows the dock as it was before the `+`. A tab that is a pull request or
a file by itself does not exist: the panels stay singletons.

## The window

The window is one level (the operator, 2026-12-02: "i want to be able to make new
sessions from inside a session. I think we actually want to go back to the previous way we
worked. it seems the fasted and best for multiple ai sessions and making new ones
quickly"). It has two parts: the list of sessions at an edge, and beside it one work area.
The work area shows Home, a session, or a page. The address is the hash of the URL
(`route.ts`): a reload restores the place, and a launch starts in the session he opened
last. The two levels of 2026-12-01 (a main view over the sessions) and the hub of cards
of the morning of 2026-12-02 are withdrawn. He took the shape from another tool's home:
"can we take some inspiration from devins design", "each session is equally sized on the
session list", and "clicking into a session brings up the session chat and the extra
panels".

**Home** is the start box of a new session, centred in the work area: `What should Spinner
build?` and one box. It is the composer with its draft and its reading of pull-request
links. Nothing else is on Home. Its address is `#/new`, so a reload on Home stays on Home.
`+ New session` and `⌘N` show it from anywhere with the box focused. The session he was in stays in the list, one click away, and Escape in the empty
box returns to it. `Start` enters the new session. A home without a session, live or
archived, shows Home alone, without the drawer.

**The start box** is one bordered box, the sibling of the chat box. The text is on top, and
its placeholder is the hint: `Paste a ticket, a PR link, or a sentence`. Under the text,
inside the same border, is one footer row: the project picker at the left and `Start` at
the right. `Start` is the one primary control of Home, and its tooltip names its key,
`⌘Enter`. The box has the accent border while the text has the focus. The pull requests
found in the text, and an error, show under the box.

The choices of a new session are inside the box because they belong to the message, not
to the page. Until 2026-12-03 the projects were a row of chips under the box. Ten projects
wrapped to two rows, and only a thin edge marked the chosen one. The operator asked: "can
we make the project selection for this screen a lot cleaner? its kinda messy. how would
other top of the line software manage a screen like this". The tools that start from a
message box put its context in the footer of the box. They do not lay a list of choices
out on the page.

**The project picker** is a quiet button that reads the chosen project and a chevron, or
`No project`. The button cuts a long name with an ellipsis. Its menu is the picker menu
(see *The picker menu*): a search box on top (`Find a project`), then the rows. `No project` is
first, with what it is for: a script, a report, files. The projects follow, the one a
session used last first, then by name, as on the Projects page.

A row has the name and a dim line of what the project holds, in words: `3 repos · 6
services`. The number on a chip was the count of repos. The example that comes with
Spinner is marked `example`. The chosen row has the accent edge and is checked for a
screen reader. At the foot, under a hairline, are the two ways to a project that is not
there yet: `Import a project file…` and `Ask Spinner to set up a project`.

Typing filters by name. A miss is one line. The menu draws 200 rows at most and counts the
rest. It opens under the button, or above it when the panel has no room below. Tab from the
text reaches the picker, and Enter, Space or Down opens the menu with the search focused.
Up and Down move through the rows and the two actions of the foot, and Enter chooses.

Escape closes the menu and nothing else: it does not leave Home. Every way the menu closes
puts the focus back in the text. The picker has no shortcut of its own, because the app
has no free key that other tools use for it.

**The project the box takes.** A new session has no project unless he asks for one (the
operator, 2026-12-04: "new session needs to default to no project"). `+ New session`, `⌘N`
and the strip's `+` open the box with `No project`, also while a session of a project is
on screen, and so does a launch and the box after a start. The `+` of a project's header
in the list is the one way to ask for a project: it chooses that project (2026-12-03: "if
we create a new session in the project it will auto grab those settings"), and the `+` of
`No project` chooses none. If Settings names a default project, a fresh box starts from
it. A box he is writing in keeps the project he chose in it; a text he typed always
stays, and the picker still changes the project. A project that is gone leaves the choice
as it is. The project he started last is no longer remembered. The rule is `boxProject`
in `session-groups.ts`.

**A launch** is a load with no place in the address: no hash, `#` or `#/`. It shows the
session he was in last. Asked on 2026-12-02 "Should launch open the session you were in
last, instead of Home?", the operator said: "yes". An entry into a session by any way
stores it as the last one: its row, a mark of the strip, the switcher, `⌘J`, a
notification, a link, or a reload inside it. `last-session.ts` keeps that one session and
the time of the entry, in `localStorage` under `spinner.last-session.v1`. It is apart
from the list's order, which reads his changes and not his entries (see *A change*). The
window decides before its first render, from the stored value alone, and writes the
session's address over the launch's in the same history entry. So Home's box is not
drawn on the way in, and Back does not return to the launch. Without a stored value the
launch shows Home, and the address becomes `#/new`. A window from before 2026-12-03 has
no such value yet: its first launch reads the latest entry of the old record of openings
(`spinner.opened.v1`). When the last session is gone or archived, the window learns it
once the sessions have loaded and shows Home then, as for any link to a session that is
not there; it does not pick an older session. That fallback replaces the stale address
too. The dock is drawn empty for that moment, as it is at a reload inside a session.
`+ New session`, the strip's `+`, `⌘N`, archiving the session he is in and every
fallback go to `#/new`.

**A session** is the dock with that session's panels: Agents, Library, Services, PRs,
previews, Database, the Terminal panels and the panels of the plugins. A click on its row shows it.
The title bar is the session's name, which is the switcher, then the stack control, Layout
and `…`. `Working` puts the Library in the dock's leftmost column, beside the drawer. The
dock stays mounted under Home and under a page, so the way back finds the chat as he left
it.

**The panels a session has.** The dock is one layout for every session, and a session
draws it without the panels it does not have. A pull request needs a repo, and a repo
belongs to a project. So a session with no project has no PRs panel (the operator,
2026-12-04: "a session with no project wont need pull requests is my assumption. that
means we also dont need the pr view in sessions with no project. this should free up ui
space in some cases"). The tab is not drawn. The Layout menu and the New tab do not list
the panel, and the New tab's search names panels and files only. A link to a change
(`#/s/<dir>/prs/<change>`) opens the session, and the address becomes the session's. A
group whose only tab it was is not drawn, and its room goes to its neighbours, as the room
of a closed panel does: in `Review` the previews take the whole left column. In `Default`,
`Working` and `Build` the panel is one tab of a group, so no group changes its size there,
and the room that is free is the tab's place in its row.

The layout itself is not rewritten (`shownDock` in `dock.ts`). The stored record, the
presets and a saved layout keep the panel. So a session with a project shows it where he
put it, and a switch between the two kinds of session moves nothing. A maximize of a group
that held the PRs panel alone does not hold in a session without it: the dock shows its
other groups, and the flag holds again in a session that has the panel. A group with
another tab stays maximized on that tab. A minimized group that held the panel alone has
no strip. A move or a divider drag made without the panel is written to the stored layout
(`moveShown`, `resizeShown`), and the panel keeps its place and its share.

**The control that minimizes a group** is the last of the group's controls, at its far end,
and it says where the group goes. A group in a row folds to an upright strip at the side it
is nearer to: the control is an arrow that runs into that side, named `Collapse to the
side`. A group in a column becomes its tab row: the control is the line, named `Minimize to
tabs`. For the group at the window's right edge the control is then at the window's edge,
where the strip appears (the operator, 2026-12-05: "i really miss the collapse to side on
the right panel", and "i know we have minimize but its not on the far right"). The rule is
`minimizeTo` in `dock-geom.ts`. The last open group has no such control.

The panel stays for a session with no project that already holds what the panel shows, so
nothing he has is hidden (`hasPrsPanel` in `session-panels.ts`):

- a group of changes;
- a change that is not empty or has a pull request (a session adopted without a project
  tracks its pull requests);
- a slice of a plugin that is on and draws at the top of the panel, such as a linked
  ticket. The base reads nothing of the slice, only that the session has one.

The panels of a plugin that is switched off are left out the same way.

The title bar says the project before the session (the operator, 2026-12-03: "it will say
at the top what project and session we are in"): `webshop › Refund flow`. The project's
name is dim and is a link to the project's page; the separator is quiet. A long project
name is cut with an ellipsis before the session's name is, and its tooltip has the full
name. A session without a project shows its name alone. A project that is gone shows its
name without a link. The bar of Home and of a page did not change, and the other controls
of the bar did not move. The rule is `barProject` in `session-groups.ts`.

**The chat** is one column in the middle of the Agents panel (the operator, 2026-12-03:
"right now my issue is that the chat in the middle feels a little spacey or wide"; "i
just think we can massage values and chat width or other stuff a little to make it even
better and more balanced and focus the chat more"). Its measures are five custom
properties on `.agents-view`, in `chat.css`:

| Property | Value | What it is |
|---|---|---|
| `--chat-width` | 600 px | The column: the messages, the status row and the chat box. |
| `--chat-table-max` | `calc(var(--chat-width) * 5 / 3)` | Bound on a wide table: two thirds more than the column (1000 px). |
| `--chat-turn-gap` | `--space-5`, 24 px | From the end of a turn to his next message. |
| `--chat-block-gap` | `--space-3`, 12 px | Between the blocks of a turn, and over the status row. |
| `--chat-work-gap` | `--space-1`, 4 px | From a work row to the answer it led to. |

The chat's text is `--text-title` (14 px), one step over the body size, at a line height
of 1.55. A line of the 600 px column holds about 85 letters; the 820 px column with 13 px
text held about 125, which is too long to follow. The cost is density: the column shows
about a third less of a long answer on one screen than the 820 px column did. The work
rows and the status row keep the body size, so they are quieter than the answer. A
heading of an answer is not smaller than the text: `h1` and `h2` are `--text-heading`,
`h3` and smaller are the text's size. Headings, bold words and the numbers of a list are
`--text-strong` in all rendered markdown. A code block scrolls inside itself and keeps
the column's width.

**A wide table in an agent's text** may grow beyond the column on both sides, staying
centred (the operator, 2026-12-08: "i meant more like the content would extend on the
left and right and stay centered up to maybe 2/3rds extra than the normal chat window
and any more it becomes scrollable"). The table keeps its flat `.ui-table` look inside a
`.table-slot` flex container. Its unused side room sets `pointer-events: none`, so it
swallows no clicks or selections. CSS computes `--chat-table-side` from `50cqi`,
`--chat-side` and `--chat-width`, capped at 200 px per side (1000 px total) and rounded
down to a whole pixel. Both `.chat-column` and `.chat-dock` round their left margin down
to a whole pixel. `snapTableWidth` in `chat-table.ts` rounds a table's wrap to an even
integer width, so every table stands on whole pixels with no `transform` and no sideways
scroll. A table that fits stays on the column, and a wider table scrolls inside
`.table-wrap`. Inside an open fold, a table is the one exception: it never crosses the
level's rail, starts on the level's left edge, and grows right to the same right edge a
bounded top-level table reaches. Running prose cells (at least 24 characters across words
outside file cards; `isProseCell` in `chat-table.ts`) keep a `24ch` content floor. An
unbreakable column therefore never squeezes prose in a wide or narrow panel. Prose,
operator messages, the working line, code blocks, blockquotes, the chat box and the
Library's reader (`.sf-doc`) do not move.

In a panel wider than the column, the column is centred with equal margins. In a narrower
panel it fills the panel. His message is a box on the lighter step at the column's right edge, at most
75% of the column. The chat box and the status row have the column's left and right
edges. The message list keeps room for a scrollbar at both sides (`scrollbar-gutter:
stable both-edges`), and `AgentChat` gives the chat box the same room (`--chat-gutter`),
so the edges are equal also when a scrollbar takes space.

The agent's head stands on the column's edges, on the `chat` tab and on the `context`
tab. It has two rows: the agent's name, role and state with the model, the context
figure and the cost; then the tabs, with what the agent does at their right. Under
400 px the first row wraps as it did, and the line of what the agent does takes its own
row over the tabs. The Context tab's list is the column too. A file with a table that
needs more room widens the list, up to the panel's width; prose does not. A subagent's
transcript stands in the same column.

**The lead's subagents** stay visible while they run and after they end (the operator,
2026-12-07: "i would love if this was visaully clear while they were running so i could
see the subagents it ran, when they were running etc. just like at the top some indicator
there are other agents running"). The rules live in `goldfish.ts`, `agent-rows.ts`,
`chat.ts` and `session-list.ts`.

- **The indicator in the head.** While at least one subagent or worker of the session
  runs, the lead's head shows one quiet control with the turning blade and the grouped
  names: `builder running · 4 min` for one (elapsed shown once a minute has passed),
  `2 builders running`, or `2 builders, 1 scout running` (at most three distinct kinds,
  then `+n more`). When none runs it is absent. Clicking it opens the agents menu focused
  on the `Subagents` group. Beside it, a hosted lead whose own turn is idle while
  subagents run reads `waiting`, not `idle`; a working lead reads `working`, and when
  nothing runs it reads `idle`. In the sessions list, a row already turns its blade on
  line 1 while a subagent runs; line 2 adds the same short words (`2 builders running`)
  only when they fit inside the row's remaining width, with no second mark.
- **The line in the lead's chat.** Each subagent step stands in the lead's chat outside
  the folded `Working` line, placed chronologically by its `started` timestamp against the
  turns' persisted timestamps (`mergeSubagentBlocks`), so reloads and daemon restarts keep
  every line in the same spot. While it runs, the line shows the turning blade, the agent
  name, the short model (`gemini-4-neon`) and the minute-clock running time (`4 min`, no
  per-second timer). When it ends, the same line becomes its result: `done`, `failed`
  (the only finished state that carries a mark) or `stopped`, the duration it ran (omitted
  when `ended` is absent on older runs), short tokens (`18.2k tokens`) and cost (`$0.42`).
  Up to three subagents of one launch stand as consecutive lines so each is readable
  without a click; four or more fold into one expandable level (`4 builders · 2 running ·
  1 done · 1 failed`) using the chat's rail pattern. Clicking a line opens that
  subagent's own view.
- **The list in the agents menu.** Under `Subagents`, running and queued steps stand
  above finished ones, newest first within each. Every row uses two lines no taller than a
  session agent's row: name and short model on line 1, start time (`2:10 AM`, `yesterday
  2:10 AM`, `Oct 20 2:05 PM`) and `running 4 min` or ran duration on line 2, and cost at
  the right. Up to 6 finished subagents show directly without a fold; past 6, one `n
  earlier` fold opens the rest, up to the watcher's 200-run bound (`GOLDFISH_RUNS_MAX`).
- **The subagent's own view.** Its head states every fact once: name, `subagent`, state,
  short model, tokens and cost on row 1, and `started … · ran/running … · read-only` on
  row 2, with no duplicate summary in the transcript body.

**A turn that runs** shows what the agent says and does (the operator, 2026-12-06, after
a turn of 29 minutes that showed him nothing and answered his "hello" when it ended:
"the non responsiveness during a turn"). The rules are `chatBlocks` in `chat.ts`.

| What is in the transcript | What the chat draws |
|---|---|
| His message, then a turn that runs | His message, the working line, and under it the agent's newest remark: its newest text that has a tool call after it. Older remarks are in the fold. |
| A turn that has written or done nothing yet | The working line alone. |
| The turn's last text, with no tool call after it | The answer, under the working line while the turn runs. A turn of text alone has no working line. |
| The turn ended | The work folded to `Worked for 29m 44s · 51 steps`, then the answer. |
| The turn ended with no answer: on a tool call, on a `wake`, on a model error, by his Stop | The work folded, then the agent's last words: the turn's last text, drawn as a remark. |
| The turn ended on a failed model call | After the last words, one line with the failed mark: `The model refused 9 times in 4 min: rate limited by the provider. Nothing was answered.` |
| Spinner's message that starts such a turn again | Its one line as a notice of Spinner's. The turn goes on: what the agent then writes is the answer to his message. |
| A message of his that entered the running turn | His message; the agent's first text after it as the reply under it, also while tool calls follow; then the work after it, folded, or the working line. |
| Two such messages in a row | Both, then one reply. |
| Such a message, and no text before the turn's last | The work, then the answer: the answer is the reply. |
| A message from Spinner or another agent in the turn | Its one line. No reply: the agent's next text is a remark. |

The text that turns out to be the answer is the node that stood there as the turn's
newest text, so nothing moves and nothing is drawn twice when the turn ends: the working
line becomes the folded line in its place, and the measured shift is 0 px. A remark
longer than 6 lines (`--chat-remark-lines`) shows its first 6 and `show all`; the answer
and a reply are never cut. A turn that Spinner or another agent started stays folded to
its one line and the brief of its answer, as before; when it ended with no answer, the
brief is its last words. In a finished transcript one thing
reads differently from before: the first text after a message of his that entered a turn
now stands under that message, where it was inside the fold.

**The working line** of a turn that runs reads `Working 12 min · 31 steps · bash pnpm
--filter api test` after the turning cutter ("this i think is a great value add"). The
time counts from the turn's start and the steps are the turn's tool calls; a message of
his that enters the turn restarts neither, because it is one turn. The time is `40 s`
under a minute, then `12 min`, then `2 h 14 min` (`ageText`, which every line with a
time uses). The line reads the clock itself each second, so the chat around it is not
drawn again, and it ticks with motion off: it is text. What the turn does now is the
running tool call in the words of the fold's rows (`toolWords`: the tool's name, then
what it acts on), cut by the line's width, or `thinking` while no call runs. The agent's
row and a session row's second line say the same words: they said `running: pnpm test`,
`reading src/app.ts` and `editing src/app.ts` before, and now say `bash pnpm test`,
`read src/app.ts` and `edit src/app.ts`. When a message asks for several calls, the line
names the first that has not ended, as the daemon's activity does. A tool call that has
run for 2 minutes or more is said with its own time after the line: `· this step 21 h 14
min`. That time is the call's own start, which the daemon says (`step_since`). The
activity's `since` is not that time: every event of the agent's pi moves it, also a
message of his that is queued for the turn, and so a command of 21 hours read as 11
minutes. The quiet hint of the status row (`has written nothing for …`) says the longer
of the two, and the agent's row and a session row say the call's own time, also for a
chat he never opened. With a daemon that does not say the start, the lines fall back to
the time of the message that asked for the call. The finished line did not change.

**A step that does nothing** is said, and nothing is stopped (the operator, 2026-12-06,
of a time limit: "the timeout seems like it will complicate longer running processes").
The daemon looks at a tool call that has run for 2 minutes or more: did pi send output,
did the processes below the agent use CPU, did a process appear. When none of the three
happened for 15 minutes, the session row's second line and the agent's row read `step
idle 16 min: bash cd … && node look.mjs`, in the warn tone with the dimmed warn mark, as
a stalled model reads. The chat's status line reads `This step has produced nothing and
used no CPU for 16 min (bash cd …). Stop ends the turn and keeps your messages.` in
place of the quiet hint. It is a warning and not a failure, and it is not his turn: the
session stays out of Needs you, and `⌘J` does not go to it, as with a stalled model. One
notification says `<session title>: a step has done nothing for 15 min`. When the call
works again the lines read as before, with no action of his. A call whose only work is a
plain `sleep` is a wait on purpose: the rows and the working line read `sleeping until
14:20 (sleep 7200)` in the plain tone, with no warn mark, no quiet hint and no
notification. A step the daemon could not look at reads as any other call.

**A turn that ends on a model error** says so, and Spinner tries it again (the operator,
2026-12-07: "i asked for something and it just worked and then went idle, i asked again
and it just worked and then went idle"). pi records a failed model call as a message
with no text, and such a message drew nothing: the turn showed `Worked for 1m 6s · 1
step` and the status line said `Idle. Ready for work.` Now the turn's end is one line
outside the fold, with the failed mark: `The model refused 9 times in 4 min: rate limited
by the provider. Nothing was answered.` The count and the span are the transcript's; one
failure has neither. The reason is `rate limited by the provider`, `the provider is
overloaded` or `no connection to the provider`, else the first 120 characters of the
error. The status code is not said in the line; the whole error is the line's title.
The agent's last text of the turn stands over the line, outside the fold, as it does
for every turn that ended with no answer.

While pi waits between its own tries, the working line reads `Working 1 min · 1 step ·
rate limited by the provider · try 5 of 8 in 32 s`, and reads as before when the try
starts. A try that answers leaves no line. The agent's row and a session row's second
line read `rate limited by the provider · try 5 of 8`. The rows renew once a minute, so
they name the try and not the seconds. For the same reason a row says a time of day to
the minute for a later try (`next try 14:25`), and never a count of seconds.

When pi has given up, the status line under the chat reads `The turn stopped on a model
error. Spinner tries again at 14:25.` The rows read `the model refused: rate limited by
the provider · next try 14:25` in the warn tone with the dimmed warn mark, also for a
chat he never opened. Two controls stand beside the line of the chat's last turn. `try
again` starts the turn now. `stop trying` ends Spinner's own tries, and the lines then
read `Spinner has stopped trying.` and `· stopped trying`. His Stop does the same, and
so does a pause at the spending limit. A message of his is the next turn and ends the
tries too. An error that does not pass by itself (a bad request, a refused key) is
never tried again by Spinner: the status line says so, and `try again` is the only
way. After 2 hours Spinner stops: the status line reads `Spinner tried for 2 h and has
stopped trying.`, the rows read `the model has refused for 2 h · stopped trying`, the
session is in Needs you, and one notification says `<session title>: the model has
refused for 2 h`. A Mac that slept through the 2 hours gets one last try when it wakes,
and Spinner stops only after that try fails. Nothing is stopped by any of this; a turn is
only started.

**The line under his message** says what became of a message he sent into a running
turn, in the hint tone at the box's right edge, until the transcript holds the message.
It reads `sent` until the daemon answers; then `delivered · read after this step: bash
pnpm test · running 40 s`, because pi keeps a message until the running tool calls end
(the daemon answers `queued`); then it goes, and the agent's reply follows. When the
call has run for 10 minutes or more the line adds `Stop ends the turn and keeps your
messages.` It does not promise an answer: in the one real case (a call that ran 21 hours)
the messages were in the transcript after the stop, and the agent answered after his next
message. A message sent while the agent compacts reads `held while the context is
compacted · sent when that ends` (the daemon answers `held`). A message to an agent at
rest has no line: the working line appears under it. A session paused at its spending
limit takes no message; its box is off and says `Paused at the spending limit`. The
states come from the daemon's answer to the request and from the transcript; nothing
was added to the protocol. The lead is told that he sees what it writes during a turn at
once, to answer a message of his first in one or two sentences, and to write one
sentence when a stage of long work ends (`LIVE_LINES` in the extension's `prompt.ts`).

**The levels that open** have one pattern at every depth (the operator, 2026-12-06, at a
chat where a notice's turn was open: "when we hover the bot avtivity chat we can expand it
down, and then expand down more, and then expand even more like into bash commands. i think
we need to make it clear to click deeper and deeper in the thinking logs with visual
indicators like the mouse and some sort of visual indicator on or around the actual text -
maybe it makes sense to have something alont the side? not sure"). The parts are
`LevelHead` and `LevelBody` in `AgentChat.tsx` and `.chat-level-head`, `.chat-level-body`
and `.chat-rail` in `chat.css`.

| What opens | Depth | Before | Now |
|---|---|---|---|
| A turn's work: `Worked for 2m 29s · 14 steps`, or the working line | 1; 2 in a notice's turn | The sign `›`. The pointer and a lighter tone on the words alone. | The pattern. A working line with nothing under it yet is a plain row. |
| A notice's turn: `Spinner wake w3: … · 8 steps` | 1 | The sign and the count. The pointer on the words alone. Its message had a 2 px rule of its own. | The pattern. The message's one line is the rail. |
| A notice inside a turn | 1 | The sign, on every notice. No count. | It opens when it holds more than its line, and says `· 4 lines`. One line is a plain row. |
| A thought | 2 or 3 | Did not open: the whole text stood in the list. | One line is a plain row. A longer one folds to its first line and says `· 3 lines`; open, its head reads `thinking` and the text stands under it. |
| A tool call | 2 or 3 | No sign. The pointer on the row; the command lighter under it. | The pattern: the sign, then the state's mark. `· 40 lines` is its output. |

- **The sign** is `›`, first in the row at every depth: a 12 px column, 14 px, in the
  chat's face also in a tool call's mono row. It turns down when the level is open. A row
  that does not open has no sign, no pointer and no band, and keeps the sign's column
  empty, so its words stand under the other rows' words.
- **The head** is a button as wide as its level. The pointer is `pointer` over all of it,
  and under the pointer it has the lighter step as a band (`--bg-raised`, as `.ui-row`)
  and the body's tone. The keyboard's focus is the app's ring.
- **The count** stands at the end of a folded row, in the secondary tone at 11 px, one a
  row at most: `· 8 steps` for a turn, `· 40 lines` for a tool call's output, a thought
  or a notice. One line has no count, because the row shows that much itself. The count
  of a turn's work is in its line already.
- **The rail** is one hairline (`--line`) down the left side of an open level, in the
  middle of the sign's column, from the head's lower edge to the last row. It is always
  drawn, so he sees where a level ends without the pointer. It takes the pointer over
  the 12 px of the sign's column. It is clearer (`--text-2`) under the pointer and while
  the pointer is on its level's head, and a click on it folds its level and no other, at
  once.
- **The step** is 20 px (`--chat-step`: the sign's column and the 8 px gap after it). A
  level's rows start under the first letter of its head, and the rails stand 20 px apart.
  Three depths take 60 px of the 600 px column. A long command is cut in its row and
  wraps in the opened one, right of its rail.

A click on the body of an open level folds that level again (the operator, 2026-12-01:
"when I click open the working text box, we should be able to click the entire expanded
working log to collapse it again: same with any Spinner or bot notifications."). The level
that is hit takes the click: a click on a tool call's output folds that tool call, and a
click on a remark or on a thought of one line folds the turn's work it stands in. A click
on a link, a button or another control is that control's click, and a click that ends a
text selection folds nothing (`foldClickCloses`). The body's fold waits 250 ms
(`FOLD_CLICK_WAIT_MS`, `bodyFold`) and is dropped when a second press or a selection comes
first, so a double click selects a word and a triple click a line; before 2026-12-06 the
first click of a double click folded the level. A page cannot read the system's
double-click time, which is about half a second by default. 250 ms is the lead's figure: a
second press later than that finds the level folded. Over the body the pointer is the
browser's own, the text cursor over text he can select and the arrow between; the hand is
on the heads, the rails, links and buttons alone.

The head, the rail and Escape are the ways that do not wait. Enter and Space on a head open
and fold its level. Escape on a row folds the level the row stands in and puts the focus on
that level's head; on the head of an open level it folds that level. The rail is no tab
stop and a screen reader does not hear it: the head says `expanded` or `collapsed`.

Nothing opens by itself. A level he opened stays open while the turn's events arrive,
when an older remark joins the list before it (a row's key is its entry's place in the
transcript), and when the turn ends and the working line becomes `Worked for …` in its
place. A level he folds forgets what was open inside it. Opening is instant: the sign
turns and the rows are there, with no motion to switch off.

**A reply to a passage** starts from a selection. The operator, 2026-12-07: "i think we
should add the ability to highlight text from the agent and reply to it". A long answer
has several points, and an answer to "the second one" is not clear to the agent. When he
selects text that the agent wrote, one control, `Reply`, shows at the end of the selection.
The agent's text is its answer, its reply and its remark outside a fold. Inside an open
fold it is a thought and a tool call. It is also the agent's brief of a turn it handled
alone. A selection in his own message, in a notice, in the box or outside the chat shows
nothing. A selection that runs from one block into another shows nothing too. The parts
are `ReplyOffer.tsx`, `chat-quote.ts`, and `.chat-reply` and `.chat-quote` in `chat.css`.

- **The control** is a small button with the float's shadow. It stands 4 px under the
  last line of the selection, from the selection's end on. In the right half of the
  column it stands before the end, so it never leaves the column. Where the list's box
  ends under that line it stands over the line (`offerPlace`). It is absolute in the
  column: it moves with the list and moves nothing. It shows when the mouse button is up,
  and it goes when the selection goes. A press on it does not take the selection.
- **The key** is `R` alone, with the focus in no field. No shortcut of the window is a
  plain letter, and a browser owns none: `⌘R` stays the browser's reload. In a field `R`
  is a letter he types. The control's tooltip names the key: `Reply to the selected text
  (R)`.
- **The quote in the box** is the Library's quote block (`.comment-quote`): a 2 px rail
  in `--line` and the text in `--text-2` at 12 px. It stands above the textarea, shows 3
  lines at most and has its whole text in its tooltip. The `×` at its right removes it.
  A click on `Reply` puts the focus in the textarea and clears the selection. The box
  holds 5 quotes, and with 5 the control is not offered. A quote is 2000 characters at
  most. A longer passage is cut and ends with ` […]`, and its block says `cut to 2000
  characters`.
- **The message** the agent gets is Markdown: each quote with `> ` before every line, a
  blank line after each quote, then his text. An agent reads a Markdown quote, so no
  prompt says what it is. A quote with no text under it is no message, and the send
  control is as with an empty box. While a turn runs the message is a steer, as any
  other. A send that the daemon refuses puts the quotes back with the text.
- **His bubble** shows each quote as the same block over his words (`quotedParts`). That
  holds for the message he just sent, for the message read from the transcript, and for a
  message from elsewhere that starts with `> ` lines. The text under the quotes keeps its
  line breaks.

A selection and a click on `Reply` fold nothing: the control stands outside every level's
body. A new quote does not scroll a transcript he scrolled away in. At the newest message
the chat stays there, as it does when the box grows with his text. The box is one for the
session's agents, so a quote stays in it when he changes the agent, as his text does.

**`Run` beside a command** runs it in a terminal. The operator, 2026-12-07, at a reply
that said "Run this in your own terminal:" over one long command: "in cases like this can
we give a nifty 'run command' button next to the command? so i dont need to go anywhere to
run i t". Such a command asks him to type something before it changes anything. So it
needs a real terminal, and the Terminal panel is one. The parts are `run-command.ts`, the
chat's fence rule in `markdown.ts`, `.code-run` in `markdown.css` and `run` in
`terminalDock.tsx`.

- **Which blocks.** A fenced code block in an agent's reply or remark is a command when
  its language is `bash`, `sh`, `shell`, `zsh`, `console` or `terminal`. A block with no
  language is a command when it is one line. A block in another language has no control,
  and a block over 4000 characters has none (`commandOf`). His own message, a tool call's
  output and a Library document have none. In a `console` or `terminal` block the `$ `
  before a line is not part of the command. A block of a reply that still streams gets
  the control when its closing fence is there, so no half of a command can run.
- **The control** is a small button at the top right of the block's well: the `play`
  glyph and the word `Run`, with the title `Run in a new terminal`. At rest it is a
  hairline and `--text-2`. On hover and on keyboard focus it has the hover band and
  `--text`. It stands beside the code and not over it. The well is a wrap round the
  code's box and the control, so a long line scrolls in its own box. The language's name
  keeps its corner of that box, left of the control.
- **The markup** comes from the chat's renderer, as a file card's does, and it passes the
  sanitizer under the sanitizer's own rules. It names no command. The chat takes the
  click as it takes a link's click and reads the command from the block the control
  stands in. So what runs is what the block shows. The control is a real button in the
  tab order. It is no text: a selection does not take it, and it does not hold back the
  reload for a new build.
- **A click** opens a new Terminal panel as the Layout menu's `New terminal panel` does:
  the lowest unused panel, in front. The shell starts in the place of the agent that
  wrote the command when a terminal can start there (`runPlace`). For an agent with no
  worktree of its own that is the session directory. The shell is typed the command and
  Enter, each line of a block with its own Enter. The keyboard focus goes to the
  terminal, so he sees the command run and answers what it asks.
- **Once.** A second click within 1 second does nothing (`runsOnClick`). The terminals'
  store keeps what the new terminal is typed and hands it out once (`takeTyped`), so a
  reconnect of the socket types nothing again. The screen asks for it when the daemon
  has attached its socket (`replay_done`) and the shell has written. A shell that stays
  silent is typed ahead after 2 seconds (`TYPED_WAIT_MS`), and reads the command when it
  is ready.
- **Bounds.** With all 16 Terminal panels in use the control is off, and its title says
  `All 16 Terminal panels are in use. Close one to run a command.` When the daemon
  refuses the shell, the new panel shows the daemon's sentence and nothing is typed. A
  chat with no dock round it has no control: a panel in a window of its own, and a
  subagent's transcript.

A click on `Run` inside an open fold folds nothing: a control's click is its own
(`foldClickCloses`).

**The Needs-you box** marks the question that waits on him (the operator, 2026-12-03:
"lets go with B for all choices in the page"). It shows at the end of the last answer
when three things are true: the session view names this agent in `waiting_on_operator`,
the agent does not work, and that answer is finished and is the chat's last block. A
message he sends is at once the last block, and a turn that starts makes the agent work,
so each removes the box before the daemon clears the wait. The daemon sets the wait for
the lead only, so today only the lead's chat has the box. The box holds the block of the
answer that asks: the last paragraph or list that contains the wait's excerpt, or the
last one when the excerpt is found nowhere. That block is drawn in the box and not in
the answer, so nothing is said twice. A code block or a table is never the question and
stays in its place. The rules are `askingParts` and `operatorAsk` in `chat.ts`. The box
is a box on `--bg-group` with a soft outline, a warn dot and a bold `Needs you`. The
dot is its one mark, so it has no coloured edge. Nothing else in the chat has this look. A screen reader hears a region named
`Needs you`, once.

**A page** is Projects (and one project), the page of each plugin that is on (`Tickets`),
Settings, or the read-only page of an archived session. A page shows in the work area,
with the list beside it, under a title bar that says its name. Projects and the plugins'
pages keep their scroll position, search and filter while something else shows. Escape on
a page returns to the session he was in; without one it goes to Home. Old links keep
their meaning: `#/projects/<name>`, `#/settings/<section>`, `#/archive/<dir>`, `#/<plugin
page>`, `#/s/<dir>` and its deep links. `#/`, which was Home until 2026-12-02, is a
launch.

**The sessions drawer** is the list of sessions, pinned at the window's edge (the
operator, 2026-12-01: "the sessions still need to be pinned [...] with the pullout menu,
no matter what view"). It is a column of the window, beside the work area and outside the
dock, under the title bar and above the status strip. It is not a panel: no preset, saved
layout, `Reset to default`, close, minimize or maximize changes it, and a maximized
group fills the dock area only. It has two states, remembered for the window in
`localStorage` (`spinner.drawer.v1`) with its width and its side. A window without a
stored choice starts with the list pulled out, at the left edge.

- Open, it is the list (`SessionsPane.tsx`, rules in `session-list.ts`). Its head has the
  toggle, the search box, the sort and filter behind one icon, and `…`. The first row is
  `+ New session`. Then come the rows of the sessions, under a header per project. At the
  foot are
  the pages as quiet rows: `Projects n`, then each plugin's page. The row of what the
  work area shows has the 2 px accent edge: a session's row, a page's row, or
  `+ New session` on Home. A divider on the inner edge sets the width between 220 and 420 px, by a drag
  or the arrow keys.
- Closed, it is a strip 36 px wide. From the top: the toggle; `+`, which shows Home; the
  count of the OTHER sessions with a needs-you line he has not seen (warn tone, not drawn
  at zero); one mark per session; and at the bottom one button whose menu has the pages.
  A mark is two letters of the title (`markInitials`), in the warn tone when the session
  needs him, plain when it is working and dim when it is quiet, in that order. A mark is
  a button 24 px tall that switches to its session; its tooltip is the session's title
  and state. Marks that do not fit become `+n`, which pulls the drawer out. The strip is
  the window's only rail.

**A row** is one session in two lines at one height, 44 px (`ROW_PX`). A row has no box:
it is inset 4 px from the card's edges, hovers on the lighter step, and the row of the
session that shows is the band with the accent edge. Every row says the same kinds of
fact in the same places, so the eye reads down the list.

- Line 1 is the title on one line, cut with an ellipsis; the full title is its tooltip. A
  ring after it marks a session that works.
- Line 2, small, has one state text at the left, cut with an ellipsis, in the secondary
  tone. It is the first of these that holds: why the session needs him (a failed setup
  reads so too); a warning about its agents, as a stall or a spend pause; a failed stack;
  what it does now; its age by the last work (dim). The tooltip has the full text, and
  under it each state that also holds and is not shown.
- A mark stands before the state text when the line waits on him (see *Colour*). It is
  filled for a needs-you line he has not seen (the `Seen` record) and becomes a ring
  when he enters the session. A warning has the ring, and a failed stack the fail mark.
  Until 2026-12-04 the line itself was amber or red and the unseen dot stood after the
  title; the title's left edge and the row's height did not change.
- The right end of line 2 is fixed and never cut: the pull-request marks, and the cost,
  in the warn tone while the session is paused at its limit.
- A session whose stack is up has a small green label `stack up` after its title, and
  one that is starting has `spinning up` in the warn tone (the operator, 2026-12-03,
  after a dot, a line and a glow were tried: "can we add a small green banner on sessions
  with a stack up that say stack up"). The app has no glow.
- A pull-request mark is a glyph and a count, one per state that has a pull request, in
  the order open, merged, closed. It counts pull requests, one per repo of a change; a
  draft is open. Each state has its own glyph, so the shape says the state; the colour
  repeats it: open is `--ok`, or `--fail` while a check of an open one fails; merged is
  `--merged`; closed is `--text-3`, because a closed pull request is over and red is kept
  for a failure. The state text keeps the room of about 14 letters: a list too narrow
  for that drops the closed mark first, then the merged one, and the tooltip of the
  right end says what is not drawn (`pr-marks.ts`).
- A mark is a button of its own beside the row's button, after it in the Tab order; its
  name is `13 merged pull requests`. The row keeps the marks' room on line 2 with a copy
  that is not drawn, and a layer over the row draws the buttons in that place.
- Pointing at a mark for 150 ms, or focusing it, shows the list of the pull requests of
  that state: a menu's box (`.ui-menu`) beside the sessions list, over the work area,
  level with the row and inside the window. A row of it is a link to the pull request on
  GitHub, in two lines: the title, cut with an ellipsis; then, small, the state's glyph,
  `repo#number`, `+additions −deletions` in ok and fail, the checks of an open one in the
  PRs panel's words while they fail or run, and the author. The newest are first; past
  eight, one line `n more in the PRs panel` enters the session at that panel. The list
  stays while the pointer is on the mark or on it, and 300 ms after; a click on the mark
  pins it. Escape, a press elsewhere and a scroll of the sessions list close it. One is
  open at a time, and the list's order holds while one is.
- The row's name for a screen reader says the title, the state and the counts in words.
- A right-click, or the `…` that shows on hover and on focus, opens the row's menu:
  `Archive`, which asks first. Under the filter `Archived` the rows are the archived
  sessions: a click opens the read-only page, and the menu has `Restore` and `Delete`.

A card of the drawer said more than a row does. The counts by status (`2 open · 1 CI
failing · 4 closed`) are in the tooltip of the right end and in the PRs panel. The cost's
limit (`$8.50 / $10.00`) and the pause sentence are in that tooltip; the row shows the
cost alone. The age is in the tooltip when the state text is something else. The lead's
activity under a needs-you line is in the state's tooltip. A stack that is down says
nothing on the row, as it said nothing on the card.

The rows stand in groups by project (the operator, 2026-12-03: "i like the idea of
organizing sessions by project on the side bar"). After `+ New session` comes one group
per project that has a session in the list. A group is a header, then that project's
rows in the order of the sort. The sessions without a project are the group `No
project`, which is last. A session whose project is gone keeps its group, under the name
it recorded.

A group stands where the sort puts its first row. So with `Last changed by you` the
project he worked in last is on top: a project rises when he changes something in one of
its sessions. The rules are in `session-groups.ts`.

A header is one line of 28 px, lower than a row, in the tone of a label. It has a small
chevron, the project's name, the count of its sessions in the dim tone, and `+` at the
right. It is not a card and has no box, and no line stands between two groups. The `+`
starts a session in that project (see *The project the box takes*). The group of a
project that is gone has no `+`. A row does not repeat the project's name: the header
says it once.

The rows are not indented under their header. A row is 44 px with its title 12 px from
the list's edge, in a group as in a flat list, so no title loses width. The chevron
stands in that 12 px margin, and the header's name starts at the edge of the titles. The
height and the tone of the header say that it is a header.

A click on a header folds its group. A folded header also says what its rows would say.
It has the filled mark when a session in it needs him with a line he has not seen. It has
the accent edge when it hides the session he is in. A search shows every group open and
does not change the fold. A group without a match is not drawn. The filter `Archived`
is grouped the same way.

The folded projects are remembered across restarts in `localStorage`
(`spinner.session-folds.v1`), as the dock's layout is. The record holds at most 200
names, and a write drops the projects that are gone.

Up and Down walk the headers and the rows in order, and skip the rows of a folded group.
Enter or Space on a header folds or unfolds it. Right unfolds and Left folds, as in a
tree. Tab after a header reaches its `+`. A screen reader hears `webshop, 4 sessions,
expanded`, and `collapsed, 1 needs you` for a folded group with such a session.

The sort menu has `Group by project`, which is on for a window without a stored choice.
Off, the list is one flat list with no header: after `+ New session` come the rows, in
the order of the sort. This is the list of 2026-12-02. Asked that day "Should the list be
one flat "Recent" list [...] instead of three groups?", the operator said: "yes". Those
three groups were by state: Needs you, Working and Quiet. They stay gone from the list;
the switcher keeps them, and the strip's marks keep their order by state.

A row says its state itself, in its second line and its mark. Without a stored choice the
rows of a group are in the order he last changed something in them, the most recent
first, whatever their state. A session he never changed comes after the changed ones, by
its last work. The row of the session he is in has the accent edge wherever it stands.

Opening a session does not move it. The order of 2026-12-02 was by the last opening, and
a look into a session put it on top. The operator, 2026-12-03: "clicking into a session
and clicking somewhere should not make it move to The top of the most recently selected
list, it should only move to the top if you've actually modified something". So the list
says where he worked, not where he looked.

**A change** is a write he makes to the session. These are changes:

- a message, a steer or an answer to an agent, compact, resume, a model, a thinking
  level, a stop;
- adding an agent, or saving an agent's context file;
- the stack's up and down, a setup retry, a project attached, a spending limit;
- an action of the pipeline: approve, post, merge, create a PR, hold, resume, rename a
  group, a reply to a review thread;
- a file saved, moved, renamed, trashed, restored, dropped in or attached, a new folder;
- a comment, and an action on one;
- a write of a plugin, such as linking a ticket;
- starting the session: a new session is first from its first render.

These are not changes:

- opening a session, by any way, and a reload inside it;
- selecting, scrolling, opening a panel, switching the agent, changing the layout;
- typing in a terminal, and starting, moving or ending a shell: the Terminal panel starts
  its first shell by itself when it shows;
- a preview's request for a sign-in address, which the panel also sends by itself;
- a refresh that reads GitHub again: the PRs panel's, and the review threads';
- a statement of the Database panel's query box, which the daemon runs read-only;
- showing a file in the file manager, and copying it to Downloads;
- a write the daemon refused.

The rule is in one place. Every write to the daemon goes through a few helpers
(`postAction`, `postAgent` and `sendJson` in `events-client.ts`, `send` and `postFile` in
`remote.ts`; a plugin's calls use the first two). A helper reports a write the daemon
did not refuse. `changedSession` in `session-writes.ts` turns the method and the path
into a session or nothing: a write under `/sessions/<dir>/` is a change in that session,
unless its path is one of the quiet ones named there. No caller says what its write
means, so a new action counts without more code. The Terminal panel does not use the
helpers, and its paths are among the quiet ones too.

`changed.ts` keeps the time of his last change in each session, in `localStorage` under
`spinner.changed.v1`, so the order is there the next day and two windows share it. The
record drops the sessions that no longer exist and holds at most 500 entries. A window
that has the record of openings of 2026-12-02 (`spinner.opened.v1`) and no newer one
starts from its times, so his order does not jump on the day of the update. That old
record is read until the first write of the new one; it is never written or deleted. A
stored sort `opened` reads as the sort it became.

The list is on screen while he changes a session. It keeps its order while the pointer
or the focus is in it and takes the new one when he leaves it, so a row does not move
away under his pointer. A message from the chat box, with the pointer there, moves the
row at once: the focus is in the dock. The groups keep their order the same way.

A window without a stored choice sorts by `Last changed by you`. The menu also has
`Last worked`, which is the daemon's stamp of his last word to the session; it is the
same in every window and it does not read this record. Then come `Name`, `Cost` and
`Needs you first`. The last one puts the sessions that need him before
the others, each part by its last work; it was removed while the list had groups by
state and is back since the flat list. The menu says the order, so the list has no
heading for it. A window keeps the choices he made (`spinner.cards.v1`, per window): the
sort, the filter and `Group by project`. A choice stored before 2026-12-03 reads as
grouped.

The open drawer pushes the work area; it does not cover it. A switch from the drawer
brings no panel forward: the dock is one layout for every session. The `…` on its head
has `Move to the right edge` and `Move to the left edge`. A window under 900 px draws
the strip whatever the stored choice is, and the wide window finds the choice as he left
it. The drawer shows beside Home, a session and a page alike. It does not show while
there is no session at all, live or archived.

Keys in the open list: Tab reaches the search box and each row, the up and down arrows
move between them, Enter switches. Escape in the search box clears it; Escape again, or
on a row, moves the focus back to the work area.

**Settings** has one control: a gear icon in the window's bottom-left corner (the
operator, 2026-12-02: "settings should stay accessible in the bottom left always as well
as a little icon"). It is the first item of the status strip, so it shows on every screen
and no drawer state or layout removes it. It is as wide as the drawer's strip, so the
strip's icons and the gear stand in one column while the drawer is at the left.

**The zoom** is said at the right end of the status strip, left of the machine line, in
the desktop app's main window: `zoom 120 %` while the zoom is not 100 %, and for two
seconds after it changes, so going back to 100 % is confirmed too (the operator,
2026-12-03: "a zoom level indicator so i know when i press shift + and zoom in or out").
The page measures it as its outer width over its inner width (`zoom.ts`). A browser tab
shows nothing: the browser has its own bubble, and a side panel would falsify the measure.

**A new build** of the daemon loads the page again by itself, at the same address. After
a restart the window had kept the page of the build before (the operator, 2026-12-04:
"mine still looks like this", "my ui has the old look still"). His rule: "the page reloads
by itself after a restart, unless a chat box or the start box holds text; then it shows a
small 'New build, reload' control and waits." The control stands in the status strip beside
`daemon:`: one steel dot and the words `New build · reload`, with no hue. Its tooltip says
what it waits for: `A new build is running. The page loads again when your text is sent or
cleared, or press here.` A screen reader hears it once, from a polite live region. It is
no toast and no dialog, and it covers nothing.

The page waits for text he typed: the start box, a chat box, a comment, a rename, a search
field, a form in Settings or in a project's Accounts, an import that has its file, and any
open dialog. It waits for a file attached in a chat box too, also when the box holds no
text: the chips are the chat's own state, in no field, and say so with
`data-holds-reload`. The quotes of a reply to a passage say the same. A field that shows
what is saved says so (`data-as-saved`) and does not
count; a terminal does not count, since its shell outlives the page. A job, an agent's
turn and a stack are the daemon's and hold nothing back. Once the text is sent or cleared
and no write has been out for 2 seconds, the page reloads. Pressed, the control reloads
at once. The page reloads by itself once for a build and never under Vite
(`new-build.ts`).

**Keys.** `⌘N` shows Home with the start box focused. `⌘K` opens the switcher from
anywhere in a session: a box that filters, the sessions in three groups by who has to act
(Needs you, Working, Quiet) with their one line, Enter to switch, Escape to close. On Home and on a page `⌘K` goes to the
list's search box and pulls the drawer out for it. `⌘J` goes to the next session that
needs him, in list order, wrapping. `⌘B` pulls the drawer out and pushes it back. `⌘T`
opens the dock's [New tab](#the-new-tab) in a session. The five hold in the chat box and
in a terminal. A plain `R` is the chat's key. With a selection in an agent's text and the
focus in no field, it adds the passage to the box as a quote. `⌘⇧H` went with the main
view and does nothing. A browser tab keeps `⌘N`
for its own new window and `⌘T` for its own new tab. The desktop app's menu binds neither,
so the window gets them there. The page does not fight the browser for a key: in a browser
tab the `+` of a group opens the New tab.

## Sharing a project

A teammate gets one file and has never written a `spinner.yaml`. Three screens take the
file from one machine to the other: the export panel, the import page and the check list.
They use the routes of [DAEMON_API.md](DAEMON_API.md#a-project-as-one-file-export-import-check).

**The way in.** `Import project` stands beside `Ask Spinner to set up a project` on the
Projects page. A home without a session has no list of sessions, so it has no way to
Projects. On Home, `Import a project file…` is at the foot of the project picker's menu,
on a first run and after it. Both open `#/projects/import`.

**The import page** is one column. Its steps show in order on one page, and the result of
each step stays above the next. It is not a wizard in a dialog: he can scroll back and read
what he agreed to.

1. *The file.* A button, a drop anywhere on the page, or a paste. The page keeps the text
   for the window, so a reload reads the file again. A file that does not load shows its
   problems as sentences with their lines, and no later step.
2. *What it is.* The name, the repos with their URLs, the services with one line each, the
   files with their sizes. A project of the same name is named here with what import does
   to it. For the example and a linked project the page stops: import never writes over
   them.
3. *What it can run.* "This file runs commands on this Mac. Read them before you import."
   Every command shows with the key it comes from, in a mono block of twelve lines that
   scrolls. `I read them. Continue` is the one primary button.
4. *Where the repos are.* One row per repo: each clone that was found (the first is
   chosen), `Another folder…`, and `Clone it for me into` with the folder shown. A repo
   without a URL has only the folder, and says why. `Import` is enabled when every repo has
   a place and, for a project of the same name, `Replace the project` is ticked.
5. *Importing.* The `step n of m` lines of the job as they come. A failure shows the
   job's error and `Try again`; every choice stays and can be changed first.
6. *This machine.* The check list, then `Start a session` and `Open the project`.

The commands come before `Import` because a project file is code. Its `requires` checks
run on import and its fixes run on a click. The page sends nothing to `POST
/projects/import` before the confirm: the read (`POST /projects/import/inspect`) runs
nothing. A reload asks for the confirm again.

The focus moves with the steps. It goes to the commands when the file is read, and to
the first repo's choice after the confirm. After a failure it goes to `Try again`, and at
the end to `This machine`. Tab passes the folder field of a kind that is not chosen, so a walk by keys changes no
choice. Problems and failures have `role="alert"`.

**The check list** is one component, on the import page and under `This machine` on a
project's page. A summary comes first (`All 9 present.`, `3 of 9 are missing.`) with
`Check again`. Then comes one row per line, in the daemon's order, as a group in a
container. A row has a mark, the
name, the first line of the detail and the `help` sentence. A line with a fix has a button
with the fix's own label. The mark is
a quiet tick for a line that is present, a dot in the warn tone for a missing one, and a
hollow dot for one that could not be checked. Each mark has its word for a screen reader.
More output of a failed `requires` check is under a fold.

A fix is a job. Its last line shows on the row while it runs. When it ends the list is
read again. A fix that failed shows the job's error and its last line on the row. While a
line is open, `Ask Spinner to finish the setup` starts a session without a project. Its
first message names the project, its file and each open line with its detail and help.

The check runs the project's own commands, and Docker can take seconds to answer. So on a
project's page it runs when he presses `Check this machine`, not when the page opens and
not on a poll. On the import page it runs by itself, because he confirmed those commands a
moment before.

**Export.** `Export…` in the head of a project's page opens a panel above the page. One
sentence says what the file holds and that it never holds a secret. The warnings are a
list in the warn tone under `These lines still name this machine:`. The text is read-only
and mono, and it scrolls. `Download <name>.spinner.yaml` is the primary button, beside
`Copy` and `Close`. The daemon writes nothing; the file leaves by the download or the
clipboard.

**Rename.** A quiet `rename` stands beside the project's name in the head of its page: dim
text, no border, the hover band under the pointer. A project of `examples/` has none. It
opens a small dialog in the `ui-dialog` pattern: `Rename <name>`, a field with the name,
and one line: `Its sessions follow. The repo's folder, GitHub and running stacks are not
touched.` The buttons are `Cancel` and `Rename`. `Rename` is off until the daemon said
that nothing blocks, and while the field holds the same name. What blocks is a list in a
warn notice, one sentence each, and each sentence names its session by its title. The
dialog asks the daemon again when the window gets the focus and when a stack, an agent's
turn, a job or a plugin's switch changes, so a turn that ends unblocks it without a
reopen. A refusal of the rename is one line in the warn tone under the list, and the typed
name stays. Enter renames and Escape closes.

After a rename the page is `#/projects/<new>`, in place of the old address. Every open
window follows: one that shows the old page goes to the new one, and Back does not return
to the old address. The group of the project in the sessions list reads the new name and
keeps its fold.

## Signing in to previews

**Accounts.** A project's page has `Accounts` above `This machine`, when its spec names an account. One row per account: the label, which services sign in with it, then one input per field and `Save`. A field named `password` is masked. Nothing is ever filled in from the daemon: it does not send a value back. An entered account shows `Entered.` with `Change` and `Remove`; `Change` shows empty inputs. One sentence above the rows says where the values are kept and that only this user can read the file. The check list's `account.<name>` line is a link to the section.

**The preview.** For a service with a `login` whose account is entered, the previews panel asks the daemon for a sign-in address the first time that preview is shown in the window, shows `Signing in to <service>…` while it asks, and loads the address once. The bar's address stays the app's own, so a reload never loads a used address. `Sign in again` in the bar asks for a new one. `Open it in a tab` and the globe open a tab that signs in first. The panel says one quiet line above the page, and only when there is something to do:

- The account is not entered: `Enter <label> on the project's page to be signed in here.` The line is a link.
- The daemon refused: `Spinner did not sign in to <service>.` and the daemon's sentence.
- The form was not found: `Spinner did not find the login form of <service>. Sign in on the app's own page.`
- The app stayed on its login pages: `<service> stayed on its login pages with the account <account> (a wrong password, or a second step). Sign in on the app's own page, or change the account on the project's page.`
- The login page could not be read: `Spinner could not read the login page of <service> (a single sign-on, or a page that refuses a frame). Sign in on the app's own page.`

A sign-in that worked says nothing. A service marked `preview: top-level` is not signed in inside a frame of the browser UI, where its cookie cannot be kept; the tab and the desktop app's view are.

## Addresses

The operator asked, at a preview's address `http://console.s073.localhost`: "are we able to make the server links more like 'spinner.{project_name}/session name.play or some shit like that?" The answer he approved ("the examples above look good") is "project in the address when there is one, a stable short session name, and the old `s073` address kept working beside it so existing project files do not break", with "a short name given once when the session starts, which you can change only while the stack is down."

**Where an address shows.** The preview bar's field and the Services panel show the address Spinner opens: `http://web.pricing-evals.atlas.localhost`, or the one with the session's id for a stack whose stack spec writes `${SESSION_ID}.localhost` ([STACK_SPEC.md](STACK_SPEC.md#addresses)). In the Services panel the address's tooltip names the other one: `Also answers at web.s039.localhost`.

**A narrow preview bar** cuts the address in its middle, not at its end. The path gives way first and the session's part after it, with an ellipsis: `web.pricing-ev….localhost:8080`. The service's label and `.localhost` with the port stay whole. A bar under 280 px leaves `http://` out. The field itself holds the whole address: the tooltip shows it over the page's title, a click shows it for editing, and a copy gives it.

**The short name's control** is the first line of the Services panel: the label `Short name`, a field, and `change`. Beside it one line says where the name is (`In the addresses: web.pricing-evals.atlas.localhost`), or `Given from the title at the first spin up.` before a session has one. While the stack is up or spinning up the field and the button are off, and the line and both tooltips say why: `The stack is up and its addresses carry the name: spin it down to change it.` A text that is not a short name keeps `change` off and the line says the rule; the daemon's refusal (a name another session has) shows in the same place. It is the one place the name changes.

**A stack that keeps the id in its addresses** is a supported state, in his words: "its ok to keep [the project's] original names so that it works well". The control then says `The addresses use the session's id; web.gear-drops.arena.localhost answers too.` in the same quiet tone. No notice, no mark on a row and no line in an agent's instructions asks for a change. On the project's page the check has the note `addresses use the session's id` with a check mark, counted as present, and the offer `use readable addresses`, which reads as a choice and says under the line what it will change.

## The project library

What another harness needs to work on a repo is project knowledge and lives in a folder, not inside one session. The mapping sits in the project's stack spec (`library:`), so nothing in the repo names Spinner.

| Layer | Examples | Home |
|---|---|---|
| Project knowledge | design, direction, system design, runbooks, decisions | a folder of a repo (`docs/`) or `<home>/library/<project>/` |
| Session work | PR write-ups, briefs, screenshots, mission, notes | the session directory (`artifacts/`) |
| Tool and operator state | stack spec, accounts, bindings | the home directory |

**The `Project` root.** In a session whose project has a library, the Library panel gains a `Project` root beside the session folders and `Code`. In a repo, it shows the folder in this session's worktree with uncommitted work. When the session has no worktree of that repo, it shows the main checkout and says so in one line. A session without a project, and a project without a library, show no `Project` root.

**Behind the base.** When the repo's base has newer library documents than the session's worktree, the `Project` root shows one quiet line at its head (`main has newer versions of 2 documents`) with `update`. In the Library's `Code` root, a repo whose base is ahead shows `3 commits behind main` with `update`. Both name the repo's base branch. Nothing shows on the session's row, nothing shows in the title bar, and no notification fires. A session that is up to date, and a repo whose base could never be fetched, show nothing. A refusal prints one plain sentence beside the control. On a conflict, `update` undoes itself and offers `ask Spinner to update`, which sends the lead one operator message naming the base and the conflicting files; nothing is sent by itself.

**Reading and commenting.** Library files open as rendered documents, not as source: Markdown with relative images and links, and HTML inside the same sandboxed site viewer that session HTML artifacts use. The page edits no library file. In a worktree or a private library, select a passage to comment; the comment reaches the agent with the repo, the path and the quote.

**The project's page.** When a project has a library, its page shows one line (`docs/ of web` or `private, in Spinner's home`) and lists its documents from the main checkout (or private folder) in the same rendered reader.

**Private library limits.** `<home>/library/<project>/` is a plain folder shared by all sessions of the project. It has no version history, and the last write wins. Deleting the project leaves the folder at `<home>/library/<project>/`, and an export never carries it.

**Publishing a private library to a repo.** When a project uses `library: private` and defines at least one repo, `Publish to repo` appears in the `Library` section head on the project's page and in the head of the `Project` root in a session's Library. Publishing is strictly one-way: it opens a `ui-dialog` to pick the target repo and folder (`docs` by default, remembered per project in `localStorage`), previews added, updated, and removed files against `origin/<base>` without touching any checkout, notes skipped hidden files and advisory Spinner mentions, and disables `Publish` when unchanged or blocked by a mid-turn agent or `pipeline.github.write_repos`. On `Publish`, the daemon copies eligible files in a temporary worktree on a fresh `docs/library-…` branch, pushes and opens one tool-neutral pull request through `github_write`, and removes the temporary worktree and local branch in `finally`. The main checkout and session worktrees stay untouched.

## Comments that wait, and are sent together

A comment on a session document, a project library document, or lines of code can either go to its agent at once (`send now`) or wait as a draft (`add to review`). Whichever control the operator used last in this window becomes the default and keeps `⌘Enter` (remembered in `localStorage`), with `send now` as the initial default. Preview comments keep `send now` only so their screenshots are never held dangling or detached from a message.

**Unsent drafts.** A draft stays on disk in the session (`state: draft`, `waiting_on: none`) and delivers nothing: no turn starts, nothing is queued for a prompt, `comments_list` hides it from agents, and it never sets `needs_human` or the waiting mark on a session row. It shows at its passage or code lines with a quiet plain `StateMark` beside `not sent` (no new hue), and offers `edit` and `discard`. A draft is the one comment record that can be removed from disk because nothing has ever read it; once sent, a comment can only be resolved.

**Sending together.** While drafts exist, one control sends them: `send N comments` in the open document's or code file's head (for that file), and `send all N` in the Library's `Comments` place (for the session). It opens a `ui-dialog` naming the count, the agent or agents they go to, a notice when any agent has more than 30 drafts (chunked across multiple messages), an optional note of at most 500 characters, and `Send` / `Cancel`. Each agent receives one compact message in document order with one opening instruction and one closing rule. After sending, each draft keeps its id as an ordinary open comment waiting on its agent.

## How to check a change

Open `/#style`. No tab leads to it. It draws every component on each layer, a group in a
`container` on `pane`, and the contrast of each text token on each layer.
`packages/ui/src/colour-count.test.ts` fails when a css file's literal colours or off-token
radii rise above `colour-allowlist.json`. A token's own value is not counted; a literal
mixed into a token (`color-mix(in srgb, var(--bg-pane) 80%, black)`) is, because it makes a
colour no token names: mix tokens with tokens. Lower the allowlist when you remove one. Do
not raise it. `packages/ui/src/theme.test.ts` holds the two token blocks of `styles.css`
equal to what `derive_layers` gives the built-in `dark` and `light`.

## Stage 2 (done 2026-11-30)

Every view draws with the tokens and the shared components. The old names (`--bg`,
`--surface`, `--border`, `--muted`, `--link`, the fills) are gone from the code: use the
tokens above. What is left to remove is counted in `colour-allowlist.json`: literal colours
and off-scale radii in `styles.css` and `ui.css`, and rules in `styles.css` that no
component uses any more.

## The mark

The mark is a cutter: a milling cutter of five teeth on a hex bolt. Each tooth ends in a
flat land and not in a point, so it is a tool and not a weapon. The operator, 2026-12-04:
"the cutter direction is superb. i love the spinning cutter logo". Of four icons on that
drawing: "the steel is the best."

**The drawing.** A 16-unit grid about the centre. Every land lies on one circle of radius
7.8, and every gullet on one arc of radius 4.9, so the hub is round. A tooth has a sector
of 72°. Its back rises from the hub at 4 % of the sector to the land at 40 %. The land ends
at 68 %, and the cutting face falls back to the hub at 54 %. The bolt hole is a hexagon of
radius 2.2 with level flats. The first sector starts 10° before the top, so no tooth points
up and nothing reads as a head. Of the true circles the operator said: "yes sure."

**Steel in two tones, no hue.** The body is the light steel `#e6e8ec`. The facet under each
rake is one step in shade, `#a4a9b0`. The plate is `#141414`. The facets make the icon an
object and not a white sign. The two tones are 1.93:1 apart, and the shade is 7.79:1 on the
plate.

**One drawing at every size.** `packages/desktop/assets/icon.svg` is the app icon from 16
to 1024 px, and `packages/ui/public/favicon.svg` is a copy of it for a browser tab. There is
no second drawing for small sizes. `pnpm --filter @spinner/desktop icon` builds the icon
files and the copy.

**The tray.** The menu bar shows the cutter's silhouette in one tone: the five teeth, the
round hub and the bolt hole. It has no plate and no facet.
`packages/desktop/src/tray-icon.ts` draws it from the same numbers at 16 and 32 px, black
with alpha, and macOS tints it.

# DiamondForge suite language

MoltenTerm, Notulia and the DiamondForge site should read as products of one company. Each app keeps its own identity.
This folder (`frontend/moltenterm-shell/suite/`) is the first cut of the shared UI kit (#658). Notulia is the reference
because its identity is the most finished: `src/index.css` (`.glow-ring`, the radius scale),
`components/SettingsFieldset.tsx` and `components/settings/SettingsShared.tsx`.

## Shared principles (the suite)

- **Sharp editorial corners.** One radius, 4 px, for blocks, icon tiles, dialogs, chips, pockets and the smallest
  marks (MoltenTerm reads it as the control radius, with the 6 px panel radius for its panels, FR-SHELL-118; the kit's
  own defaults stay at 2 to 4 px for the other products of the suite). `rounded-full` is kept for dots, radios,
  switches and pills.
- **Section blocks, not floating headings.** A group of settings is a framed block. Its name is an uppercase chip sunk
  halfway into the top border. The border dives around the chip in a small pocket, and the block's icon sits in an
  accent tile on the top-left corner. One line of description comes first, then the rows, flush with the block's
  edges and divided by hairlines.
- **The label chip.** 24 px high, 11 px semibold uppercase, 0.08 em tracking, filled with the accent (a top-to-bottom
  fade to 85 %), with no drop shadow (#2677). The same chip is the active tab when a block holds tabs.
- **Option rows for short exclusive choices.** A radio, an optional icon, the label, and "Selected" in the accent on
  the right. The selected row gets a 7 % accent wash. Every choice stays in sight, so no menu is needed for four
  choices or fewer.
- **Toggle groups.** Separate bordered rectangles. The chosen one is outlined in the accent rather than filled.
- **The turning light.** A highlighted frame (an open dialog, the block a link or a search lands on) carries a soft
  light that travels around its border: a conic gradient on a 1 px ring, one turn in 8 s. The light only shows while
  the frame is highlighted. Under reduced motion it stands still on the top-right corner.
- **One accent.** Each app has a single accent that does all the colouring. The chrome stays nearly neutral.
- **One icon set.** Lucide, one icon per concept (`suite-icons.ts`). A concept Notulia already draws keeps Notulia's
  icon. A concept only MoltenTerm has is marked `proposed` until the kit settles it.
- **Flat surfaces.** Hairline borders, no gradients on cards, no heavy shadows. Depth comes from the border and the
  accent, not from elevation. Never a frame inside a frame (#2753, "No frame inside a frame" below): a framed surface
  holds flat rows.

## What stays MoltenTerm

- **The accent is the action** (#1319): molten orange in every workspace (`--mt-action`, aliased `--mt-accent`).
  `--df-accent` maps to it, so a block's chip and tile look the same in every workspace, like the molten buttons. The
  workspace colour (`--mt-place`) marks the place only: the workspace dot, the sidebar strip, the bar beside the
  workspace name, the active tile's underline and the focused panel's frame.
- **Its fonts and type scale.** Rows use 12 px and descriptions 12 px (`--mt-text-*`); Notulia uses 14 px. The kit
  reads them through `--df-text-*`.
- **Its warm neutrals** (`--mt-surface-*`, `--mt-line-*`, `--mt-text-*`), the terminal's dark theme, and the
  molten call to action with its wave. The kit's button (`MoltenButton`, `button.tsx` and `button.css`, #2639) draws every
  button of the suite from the `--df-btn-*` slots: an app maps its fill, its state colours and its focus ring, and its
  theme changes the look.
- **Its density.** Rows of 28/32 px elsewhere in the shell, and the terminal stays black.
- **Its motion tokens.** The kit's durations map onto `--mt-duration-*`, so MoltenTerm's reduced-motion setting stops
  the kit as well.

MoltenTerm's light theme (#1341, FR-SHELL-121) is opt-in: Preferences › Appearance › Theme, dark by default.
`app-theme.ts` puts `.mt-light` and the kit's `.df-light` on the root. The `--df-*` slots keep their mapping onto the
`--mt-*` tokens, which hold the light values under `:root.mt-light` (`tokens.css`), so they win over Notulia's light
defaults. The one slot that differs is `--df-accent-ink`, the accent drawn as a line or text (a radio, "Selected", a
chosen toggle). In light it takes the action text `#A84A00`, because the molten orange stays a fill and is never text.
Unset, the kit falls back to `--df-accent`, as Notulia does. The terminal stays dark in the light theme.

## Using the kit in MoltenTerm

- Components (`suite.tsx`): `SectionBlock` (title chip, or `tabs` in the pocket instead of the chip: the selected tab
  is the label chip, the others are off chips, an optional "+N" chip last; `icon`, `description`, `footer` straddling
  the bottom border, `glow`, `tone="danger"`, `titleCase="as-is"`, and for a folding section `collapsible` / `open` /
  `onToggle` and a `summary` line, #2641), `BlockRows`, `OptionList` + `OptionRow`, `RadioDot`, `ToggleGroup`,
  `GlowRing`, `SuiteSignature` (the "MoltenTerm 1.0.0 · A DiamondForge product" line, #740: the app passes its name,
  version and translated label; it sits only in quiet places, the end of Settings' sidebar and under the version in
  the version history, never in the status bar or the tab bar).
- Tips (`tips.tsx`, `tips-controller.ts`, `tips-model.ts`, `tips.css`, #2642): an element says its hover words with
  `data-tip`, never a native `title`, and one `TipHost` mounted once at the root of the window draws them (a pause on
  hover, sooner on keyboard focus, `aria-describedby` while open, Escape; only when the tip adds something to what the
  element shows). `data-tip-accent` and `data-tip-accent-colour` colour a figure of the words, `data-tip-placement` asks
  for a side, `data-tip-anchor` (a selector, matched from the element up) names the part the tip stands against instead
  of the element (the buttons of a tray: the tip stands beside the tray, not on its edge), `data-tip-own` leaves an
  element's popover to another host. A tip names nothing: an icon-only button
  also takes an `aria-label`. A tip that holds a link or a button is `useInteractiveTip` + `InteractiveTip`. The look
  reads `--df-tip-*`, `--df-text-tip` and `--df-duration-tip`, which an app maps on its `:root`.
- Small labels (`labels.tsx` over `labels.css`, #2645), each drawn once and read by every surface:
  - `StatusDot` is the heat scale's mark, one shape per state (a diamond blocked, a turning arc running, a filled dot
    ready, a hollow dot draft or off, a haloed dot waiting), 8 px at least. Straw (warning) is never a dot. MoltenTerm's
    `StateMark` is this dot with the working beat on its arc. A call site picks the state by its meaning: connected is
    ready, reconnecting is running, needs approval is waiting, stopped or off is draft, failed is blocked.
  - `CountBadge` is the count on an icon's corner (the rail), in a state's colour, with a bare-dot form and an `inline`
    form (#2948): the same fill and figure beside a title, in the flow, with no position and no cut-out ring (a card of
    Brokk's notes counts its items by state this way: red blocked, violet waiting, green ready).
  - `Tag` is a short static label: 18 px, the control radius, 11 px medium, no capitals, an optional icon. Tones:
    neutral, accent (only what pushes a choice: orange marks actions, so a status such as "latest" or "prepared" is
    neutral or success), success, warning, danger, running (what goes on now: the running heat on its edge and wash, the
    word in the secondary text, a `DominoLoader` inside in the heat; the terminal header's CI verdict while the CI runs,
    #2740).
  - `Callout` is a banner in a tone (danger, warning, info, success: an orange tint that only informs is info, and
    success is what went through, in the ready colour), with an icon, a `busy` form (the inline dominoes), a `compact`
    size and a `plain` text colour for long content; a short message takes the tone's colour. A message that leaves by
    itself takes `drain` (#3122): a 2 px line along its bottom edge that shrinks from `from` to nothing over `ms`, dimmed
    and still when `held`, drawn anew when `id` changes and absent under reduced motion; the kit does no timing, the
    caller owns the clock.
  - The count pill is `.df-count` (`BlockCount`, 24 px, tabular digits); a block's tag is that pill with its content.
  - The state colours and the secondary text are slots (`--df-state-*`, `--df-text-secondary`, `--df-accent-text`,
    `--df-accent-wash`, `--df-badge-ring`) that an app maps once on its `:root`, like the rest of the kit.
- `LinkMark` (`link-mark.tsx` over `link-mark.css`, #3172) is the mark of a thing the app opens, inside a sentence: a pull
  request, a ticket, a file, a folder, a page, or a run, a job, a commit, a version, a branch, a comparison or a repository
  of a forge (`kind`, #3208), 21 px on the veil with a hairline edge, the icon of its kind and its name, then in grey where
  it is when that is somewhere else (`where`: a repository that is not the open project's). `state` (open, ready, merged, closed) is the icon's shape and colour, given only when it is known, with its
  words in `stateLabel`; `tip` says the rest on hover and focus. It is a link (`href`, or Enter on one without) when
  `onOpen` is given and a plain mark otherwise. The words are the caller's, and a selection leaves them out: a surface that
  puts a mark in the place of a text keeps that text beside it for the copy. A static label stays a `Tag`.
- Panel bars, group heads and tiles (`panel-toolbar.tsx`, `group-header.tsx`, `option-tile.tsx` over `suite-surfaces.css`,
  #2656), each drawn once and read by every surface; the words, the text colour and the data stay the caller's:
  - `PanelToolbar` is the bar under a panel's own header: `layout` (`line`, `wrap` by words, `chips` by chips),
    `density` (`tight`, `snug`, `roomy`: 4, 6 or 8 px above and below), `tone` (`plain`, `well`, `note`) and `size`
    (`meta`, `desc`). A width or a kept metric (`gap-1.5`, `pl-8`) goes in `className`.
  - `GroupHeader` is the head of a group of rows: a mark (`GroupSwatch` or an icon), the name (a string truncates, a node
    is laid out as it is), the count (a number, or what the group counts in words: "2 slots of 2", #2769), `current` (the
    word of the place the user is in) and `actions`. `form="row"` is a
    line of a table, the count a `Tag`; `form="label"` is small muted capitals, the count a plain number;
    `form="band"` is the head of a group of rows across its block (#2694, see "The CI/CD kit pieces" below).
  - `OptionTile` is one tile of an exclusive set: `selected`, `face` (`bare`, `line`, `card`) and `role` (radio, option,
    button, img: the state attribute follows it). The chosen tile carries the selected liseré (`--df-selected-line`) over
    a 10 % accent wash and never an edge of its own colour (DS-SHELL-156); its size and layout are `className`.
  - `build/panel-surfaces.test.ts` fails when a surface draws a bar, a group head or a chosen tile's ring by hand.
- **`Meter`** (`meter.tsx` over `meter.css`, #2769, FR-SHELL-162): one thing shared out (the processor's cores, the memory),
  drawn as a track of parts in order with a ceiling marked on it and every part named in words under it. The head is its
  `name`, an optional `icon` and a `summary` on the right ("8.3 cores of 10", cut with an ellipsis when too long); the track
  is 8 px high in the veil at 7 %, with `parts` (`{ id, tone, value, legend }`) drawn in order at their share of `total`
  (`meterWidths`: a part past the total is scaled with the others, so the parts never fill more than the track), and
  `mark` (`{ at, tip }`: a 2 px line across the track at the ceiling, with a wider hit area for its tip, `data-tip`). The
  tones are the heat scale's slots (`--df-state-*`): `running`, `running-soft` (the same, paler: a share of what runs),
  `warning` (what runs outside the rules), `ready`, `blocked`, `info`, and `neutral` and `free`, the veil's: `neutral` is what
  no state names (30 % of `--df-veil`), `free` is what is left, which is the track itself, so only its legend key is drawn,
  as an outline. A part never rests on its colour alone: the legend names each part with its figure (a wrapped line of
  keys), and the track is `role="img"` with `label`, which says the parts and the ceiling in one sentence. The kit says no
  word and imports nothing of the app; the numbers, the words and the tones are the caller's. `--df-veil` is a slot an app
  maps once (MoltenTerm: `--mt-veil`, which turns around in the light theme); unset it is `--df-text`. A bar of one value
  that fills towards completion (a download) is a progress bar, not a meter. `build/meter-guard.test.ts` fails when a surface
  draws a meter by hand (the kit's classes outside the kit, a stylesheet for a track or a mark, a `role="meter"`, a
  stacked track of percentage spans) and `suite/meter.test.tsx` reads the component. The companion's Resources block draws
  its processor and memory with it.
- The CI/CD kit pieces (#2694, epic #2638, "The CI/CD kit pieces" below): `BarTool` and `BarPlace` (`bar-tool.tsx`), the
  fitting `BlockBar` (`fit-bar.ts`), `StepBar` and `StepTimeline` (`step-timeline.tsx`), `GroupHeader form="band"`,
  `SegmentedControl compact` and `FactRow` (`fact-row.tsx`).
- Form fields (`fields.tsx` over `fields.css`, #2644, #2688): `TextField`, `TextArea`, `SelectField` (the native select, for
  plain text rows) and `SearchField` are the fields. `MenuSelectField` is the select's frame on a button that opens a menu,
  for a choice whose rows say more than an `<option>` can (a state mark, a hint, an action at the row's end): the children
  are the value (a muted word after it is a `.df-select-note`), `open` takes the accent as a focused field does, and the
  caller draws the menu (MoltenTerm's is the app menu, `MenuSelect` in `../menu/menu-select.tsx`). A field shows its focus
  by its frame's accent border only: `fields.css` drops the app's keyboard ring on the bare field, outside the layer, because
  an unlayered ring outranks the layer (#2752, `build/field-focus-ring.test.ts`). The kit has no date field: a date is a
  `TextField type="date"`, the native picker in the text field's frame, its parts in the text slots. A `SearchField` that
  reads typed filters holds them as labels in its own frame (#3003): `before` takes the labels (a `Tag` with a remove
  button each, as the Materials search draws them), which stand between the magnifier and the input and wrap to a second
  line when they do not fit one; `filled` says the field holds a query although its input is empty, so the clear button shows.
- Icons: `suiteIcon("language")` and the other concepts in `suite-icons.ts`. Use named imports from `lucide-react`
  only.
- Time (`time-format.ts`, #2643): `ago(env, at, now, style)`, `when(env, at, style)`, `duration(env, ms, style)`, `unit` and
  `dayAge` write every age ("5 min ago"), moment ("19 Sept, 14:03") and length of time ("3 min 05"). They are pure and import
  nothing: `env` is `{ locale, t }`, the language and the app's translate function, and the words are the `time.*` keys
  (`time.justNow`, `time.now`, `time.ago`, `time.second`, `time.minute`, `time.hour`, `time.day`, `time.minutesSeconds`,
  `time.hoursMinutes`, `time.lessThanMinute`) that the app's dictionaries carry. Dates are written in one locale, English
  as en-GB. MoltenTerm wires its own language in `../time-format.ts`, which is what its surfaces import;
  `build/time-format.test.ts` fails on a surface that formats a date or a duration itself.
- The copied flash (`use-copied-flash.ts`, #2648): `const [copied, flashCopied] = useCopiedFlash();` then `flashCopied()` once
  the text is on the clipboard. `copied` is true for `CopiedFlashMs`, one duration for every copy button of the suite, and
  the timer ends with the component. A model that holds the flag takes the same timer as a `CopiedFlash`. It imports
  nothing of the app. `build/copied-flash.test.ts` fails on a surface that puts a copied flag back to false itself.
- The mapping of the `--df-*` slots lives in `../tokens.css`. The token lint (`build/token-lint.ts`) accepts
  `var(--df-text-*)`, `var(--df-weight-*)` (`-regular`, `-medium`, `-semibold`) and `var(--df-duration-*)`, and fails on a raw colour
  in a kit rule (#2647): a shadow or a darkened fill is drawn with `--df-shade` (the slot an app maps, black by default) and a
  wash with the app's own slots, never with `black`, `white` or an `rgba()`. The build's radius snap (`build/cap-radius.ts`, onto the two radii of FR-SHELL-118)
  leaves `--df-radius-*` alone, and tokens.css maps all three onto the 4 px control radius.
- Applied in #658 to Settings (every group, Secrets, Mods, Advanced files and Keyboard) and the workspace editor
  (Identity, Project, Folder, Danger zone, and the dialog frame through `DialogFrame suite`). Tips follows through
  `PageCard`. Since #890 every `DialogFrame` carries the turning light while it is open (`noGlow` opts out, with the
  reason written at the call site); `suite` only adds the room its section blocks need.
- Since #905 every dialog is framed this way: MoltenTerm's own through `DialogFrame`, Wave's through its `Modal`, which
  draws the same frame (`DialogFrameClass`, `modal.scss`) and the same light. Popovers, menus, toasts and command
  surfaces (palette, command panel) keep their own look with 4 px corners and no light. `dialog-suite-frame.test.tsx`
  fails on a dialog without the frame and on an overlay with the 6 px panel radius.

## The CI/CD kit pieces (#2694)

The pieces the CI/CD panel is drawn with (mockup #2693 v5, `previews/suite-run-kit.preview.tsx` on the preview server).
Every one reads only `--df-*` slots, takes its data through props and imports no model, store or wsh; the words and the
formatted times are the caller's. Another surface of the suite takes them as they are: nothing in them is the pipeline's.

- **`BarTool` and `BarPlace`** (`bar-tool.tsx`). A tool of a block's bar: its `label` is its accessible name and its tip
  (`tip` says more), its states are `pressed`, `opens` (a dialog, and whether it is open), `expanded` and `busy`, and
  `onClick` stops the click, so a tool in a block that opens on click does not toggle it. A tool of icon and words passes
  `icon`, `text` (a short label) and `mark` (its state, a `StatusDot`, the dominoes: it always stays); a tool of a free
  glyph passes children. The companion's `BlockTool` is a `BarTool` with the companion's own class (`mt-cb-tool`) and its
  arranging marker: its look is unchanged. `BarPlace` is a group mark of a bar (this computer, GitHub).
- **A bar that fits its line** (`fit-bar.ts`, in `BlockBar` itself). A bar of tools with `text` or `BarPlace`s measures its
  line, never a breakpoint, because what takes room on the line is the label chip and the pill, whose words the app and the
  language choose. It gives up the place icons first, then the labels from the last to the first, and only then is icons
  only; the line's start items are never cut and the bar never passes the line's end. A label is removed (its tool keeps
  its name in its `aria-label`), a place mark is only hidden visually, so assistive technology still reads where the tools
  after it act. One `ResizeObserver` serves the bar for its whole life, on the line, on the line's other items and on the
  bar itself (a label whose text changes moves the bar), and `document.fonts.ready`: a change it sees is fitted on the next
  animation frame, so the observer never reports a loop, and only when a measure moved. The bar looks again after each
  render too, and refits only when its fit items or their label texts changed. A bar with nothing to give up is not
  measured. A surface never hides a bar's label itself (`build/section-block-tile.test.ts`).
- **`StepBar` and `StepTimeline`** (`step-timeline.tsx`, `step-timeline-model.ts`, `step-timeline.css`, moved from the
  companion's plan). `StepBar` is one thin segmented bar of `steps`: done is the ready colour, the step that runs the running
  colour (it pulses softly, and stops under reduced motion), a step that waits its own, a failed one the blocked colour
  drawn in dashes (a shape, so a failure never rests on its colour alone), what is left the text at 14 % so it shows in
  both themes. It says no word: given a `label` it is a list whose segments carry their names as tips and screen-reader
  text, and with `onPick` and `picked` its segments are buttons (a release's phases): `onPick` takes the `label` that names
  the bar (the types say it) and each step the `label` and `id` that name its button. Picked segments are one tab stop,
  the chosen one's: the arrows move the focus between them, Enter and Space choose, as a segmented control does. A button
  is 24 px tall round the 4 px bar (room taken back as margin) and the chosen one carries the selected liseré
  (`--df-selected-line`). `StepTimeline` is the head (`title`, "<title> · 3 / 7", written by `words.head` from the app's
  dictionary, `suite.stepTimeline.head` in MoltenTerm, and `time` on the right, in the running colour, `timeTone` waiting
  or failed for a step in that state, or `timeQuiet`), the bar, the done
  steps folded into one line that opens (`doneShown` keeps some listed), the step that runs washed in its state with its
  `meta`, and the steps to come, on a rail that turns at the step that runs. A step is `{ text, status, meta?, trail?,
attrs? }`: `status` is `pending`, `in_progress`, `completed`, `waiting` or `failed`; `trail` is what stands beside the
  step (the chip of who works on it, the arrow tag of a step handed on); `attrs` are `data-*` the caller reads. `words`
  gives the marks' names and the fold's line, `mark` replaces the kit's mark with the app's (`step-mark.tsx`: the state
  mark whose arc turns), `testIds` name the parts. A surface sets two slots on the timeline when its look needs them:
  `--df-steps-pad` (how far the rail and the steps stand in from the timeline's left edge, 0 by default) and
  `--df-step-pending` (the fill of what is left in the bar, the text at 14 % by default); the companion's plan sets both,
  so it keeps its look to the pixel. The companion's plan is `StepTimeline` titled "Plan"; a run's unfolded steps are
  `RunSteps` titled with the run.
- **`GroupHeader form="band"`**. The head of a group of rows on a raised band across its block (`--df-hover`), flush with
  the block's edges like `BlockRows` and under the same hairline: its `title` and `count` in the label's capitals ("EN
  COURS · 5") on the rows' text column (`inset`, written to `--df-row-inset`: 16 px by default, the `FactRow`'s; 38 px for the
  rows of a run, after the state mark), and its own `actions` on the right. It says no summary: what the block's pill says is
  not said again. `first` puts the first band where the rows would start, flush under the line, and a band closes the
  gap to the rows it heads. A band has no mark and no tag.
- **`SegmentedControl compact`**. Icons only: a segment that has a `mark` loses its words, which become its `aria-label`
  and its tip, or always with `compact="always"`. A compact control stands in a host of its own (`.df-seg-host`), which
  declares `container-type: inline-size`, takes the room the row leaves it (`flex: 1 1 0`) and keeps the control at its end:
  the words give way when they do not fit that room (#2699). They are measured, never a width of the kit's, because what
  they need is the app's to choose and the language's to change (four French tab names need 375 px): `fit-seg.ts` shows the
  words, reads the control's width against the host's, and sets `data-fit-icons` on the control, which `controls.css` reads;
  it fits again when the host's size, the words or the fonts change, before paint. The host is the container,
  never the window or a panel, so it works under any panel, and, being a container, never grows with the control. The row
  that holds it lets the other items take their own width (a project label that shrinks and truncates, not `flex-1`). The
  chosen segment keeps its fill and its liseré; a segment with no mark keeps its words. A compact control's segments carry
  a text label or a `title` (`NamedSegment`: a type error otherwise); one that has neither keeps its words and the dev build
  warns once, so no segment is ever drawn without a name.
- **`FactRow`** (`fact-row.tsx`). One thing described in a few lines, a job or an action: `title` and `meta` (tags, an id),
  `lead`, `description` (one line that ends in an ellipsis; a text carries its full words in its tip, a node is drawn as it
  is), `facts` (`{ icon, text, tip }`), `relations` (tags), `status` (right, above) and `actions` (right, below), `density`
  `comfortable` or `compact` for a long list. Rows are separated by `BlockRows`, under bands.
- **`RunRow`** (`mission/run-row.tsx`, MoltenTerm's, over the pieces above). Folded: the run's `StepBar` and one line under
  it, the step it is at and its progress in the running colour ("Vitest · 1 min 51"), or why a red run stopped; never a
  label per step, whose names live in the unfolded timeline. What the phase does as the project declares it is the line's
  tip, the note line having folded into the one line (proposal §8, mockup v5). A run that goes on past a failed job names
  the failed job first on that line, with the blocked mark, then the job that runs ("◆ Lint · Vitest · 1 min 44"; "Lint +1"
  for several), so a failure reads in words and in a shape, not in the bar's colour alone. A phase can be picked (a
  release's), each a segment of the bar; when the phase picked is not the one the run is at, the line names it ("Cut ·
  done") and the current one moves to its tip. A run that
  ended or waits is `density="compact"`: one line (the mark, the name and context, `place`, how long, `age`, one action), its
  time and age giving way under 40 rem. Unfolded, `RunUnfolded` lays `RunSteps` across the row's width with the log
  (`RunLogArea bare`) beside it from 72 rem of the container and under it below. The Project's "In progress" band draws
  the same rows.
- `build/panel-surfaces.test.ts` fails when a surface writes these pieces' classes or recipes again; `build/section-block-tile.test.ts`
  guards the bar's fit and the band's geometry; `suite/cicd-kit.test.tsx` and `suite/fit-bar.test.ts` read the pieces.

## Block line, tiles, selection and buttons

The detailed rules behind the pointers in `AGENTS.md` and `.kilocode/rules/rules.md`. Read them before you draw a block,
a tile, a line, a selection or a button.

### Section blocks (#2611, #2613)

- A titled group of controls or information is a `SectionBlock` (`suite.tsx`): the label chip on its top border, an icon
  tile on its corner, an optional scope pill. Never draw a card of your own for it.
- Its icon tile is the app's one brass tile (the companion's recipe: the heat scale's running colour over the surfaces,
  no new colour). It is written once, as the `--df-tile-edge`, `--df-tile-from`, `--df-tile-to` and `--df-tile-fg` slots
  in `tokens.css`, in both themes; `.df-icon-tile` (every block's, the companion's included) and `.mt-icon-tile` paint
  from those slots and nothing else. Write no colour of your own on a tile, and give a new tile the slots. The label
  chips stay grey: orange marks actions only.
- The tile hangs out of its block's corner by `--df-tile-overhang` (derived from `--df-tile-offset`). The surface that
  hosts blocks (a popover, a dialog body, a page) takes the class `df-tile-room`, which pads its sides by that overhang
  plus `--df-tile-room` (its own breathing room, 12 px by default): never a bare `px-*` that happens to fit, which a
  bigger tile would bite through.
- A block rises from its host (#2675): `df-tile-room` also paints the host's ground, `--df-ground`, a step below the
  blocks' `--df-surface` in every theme (MoltenTerm: `--mt-surface-1` under `--mt-surface-2`, Settings' look). A host
  puts no fill of its own on that element; a suite dialog (`DialogFrame` with `suite`) stands on the same ground from its
  header to its buttons, and so does the companion. `build/section-block-tile.test.ts` fails when the ground equals or
  passes the fill, and the gutter sweep reports a block that does not rise from its host (`FLAT`).
- The Project view's content is such a host, and the cards of its row and its "In progress" band are blocks (#2613):
  `CardSlot` in `project-view.tsx` draws a framed card as one, with the `icon` the card names (`LayoutGrid` when it names
  none); a `bare` card frames itself.
- A block that stands for a state, the Project's "In progress" band, carries `data-tile-heat="running|waiting|blocked"`:
  its tile is the same recipe over that state of the heat scale (`--df-tile-heat`, set in `tokens.css`), never a colour
  of the block's own. Its line and its chip's text take the same heat through `--df-tile-heat`. No other component
  carries a heat.
- `build/section-block-tile.test.ts` guards the tile rule: it fails when a stylesheet recolours a tile, when the recipe
  is written twice, when a component draws a tile of its own, when a component other than the band carries a heat, and
  when a listed host loses its room.
- **A section that folds is `collapsible`** (#2641): `SectionBlock collapsible open onToggle`. The label chip is the
  toggle (`h3 > button`, `aria-expanded`, `aria-controls` the body), with a chevron inside the chip before the name that
  turns down while the block is open; the whole chip is the hit area. The caller owns the state. A folded block keeps only
  its line (the tile, the chip, the count pill, the bar) and drops its frame, fill, light and body; `BlockLine` keeps
  measuring, so the gaps stay cut. A section never draws its own chevron, heading or fold button (`foldProps` takes a test
  id or a handler for the button).
- **A list inside a block is `BlockRows`** (#2641): rows flush with the block's edges, divided by hairlines, never a
  `border-b last:border-b-0` of its own and never a bordered `rounded` box in the body. The rows of a group sit under a
  `GroupHeader form="band"`, one `BlockRows` per group.
- **A block with nothing to list is `BlockEmpty`** (#2831): the block keeps its tile, chip and count (0), and its empty
  text is the rows `BlockEmpty` draws (`suite/empty-line.tsx`), never a `BlockRows` holding an `EmptyLine`, a bordered
  line or a quiet line outside the block. The text sits `--df-block-empty-room` (18 px) under the chip and the tile and as
  far above the bottom border: the chip covers the first half of its height under the line, and the rule in
  `suite-surfaces.css` makes up the rest of the block's pad, whatever the surface's own (20 px in a panel, 12 px in the
  companion), so the block is as high as it was. A block with no chip has that room above as well. A block that opens on
  a description, a summary or a band keeps the rows' own 14 px above and below its text, which the hairline above already
  centres. `suite/block-empty.test.ts` measures the geometry from the stylesheets and `build/section-recipes.test.ts`
  refuses the hand-written recipe.
- **A block whose body opens on rows or a group band opens with its `summary`** (#2641): one line of muted text (11 px)
  under the label chip, computed from what the surface already holds, so no band or row touches the line. It is read from
  the five `--df-block-summary-*` slots (`top`, `gap`, `size`, `leading`, `fg`; `tokens.css` maps the MoltenTerm
  values in both themes), cut with an ellipsis when too long, and its whole text is in the tip. It goes with the body when
  the block folds. The count pill keeps the count alone (plus the dominoes while the section works). A block that has
  nothing useful to say gets no summary and no filler: its body starts at the block's padding. A summary is not the
  `description`, which stays the kit's intro line for a form.
- **Sub-headings in a block's body are `GroupHeader`** (#2656, #2641): `form="band"` for a group of rows, `form="label"`
  for the small caps over a list of cards or fields. No surface writes small capitals of its own.

### No frame inside a frame (#2753, #2760)

A surface that is framed already holds flat content. The frames are a `SectionBlock`, a dialog, a popover and a panel's
card: each has its own outline, so a second bordered, rounded box in its body adds noise for nothing and looks dated.

- **What goes inside a frame:** rows divided by the block's hairlines (`BlockRows`, never a `border-b last:border-b-0` or
  a bordered list of your own), groups headed by `GroupHeader` (`band` over rows, `label` over fields), and plain text
  or fields. One thing that stands for itself and needs a place (an agent's batch merge, the merge queue, the line after a
  merge, a notice, Brokk's question, a permission strip) is a row of the block: `px-4 py-2.5` like a `ReviewRow`, the
  state told by the 3 px rail on its left (`RowRail` and `RailColours`, or a `::before` of the same width) and by its mark,
  never by an outline and a tint of its own. A choice among siblings in a block is a row with a wash, the way an
  `OptionRow` is, never a card with a border.
- **What keeps its outline:** a button (`MoltenButton`), an input, a `Tag`, a `CountBadge`, a key, a swatch, a tile or a
  mark of a fixed size, an image or a drawing that scrolls, a code or output well (monospace), and a surface that floats
  over the page (a popover, a toast, a toolbar, a highlight ring: it is the frame itself).
- **A banner is a box on a page's ground only.** A `Callout` is a banner tinted by its state: on a page's ground (outside
  any frame) it keeps its box. Inside a block, a popover or a confirm it is a flat row, written once in `suite/labels.css`
  (`.df-block .df-callout`): no border, no radius, no wash, its tone told by the rail on its left (`--df-callout-icon`) and
  by its icon. Directly in a block's body it runs flush with the block between two hairlines; in `BlockRows` it is one of
  the rows. A caller writes `<Callout>` and nothing more; it never draws its own tinted box (`border-warning/40
bg-warning/10`), which the guard reads as a frame. A dialog's body is such a place too, but its frame is the dialog's own,
  not a class the stylesheet can name: the caller there writes `<Callout flat>` (`data-flat`, #2899), the same flat row.
- **One form per place.** A component that stands on a page's ground (above or under the blocks) may be a framed card; the
  same component inside a block is a flat row. It takes the place as a prop (`inBlock`), never a second component. A card
  written in a stylesheet takes the flat form as a rule of the frame (`.df-block .mt-lib-pcard`), which the guard finds.
- **Exceptions** are listed in `build/no-frame-in-frame.test.ts`, each with its reason: `Allowed` for a class-list box
  that is not nested (it stands on a page's ground, or it is a field with an outline of its own), with how many boxes the
  file may draw, and `AllowedCss` for a stylesheet rule that draws a card, by file and selector. A new box in either list
  fails the guard, and so does an entry that is stale. The guard reads class lists (`.tsx`) and the shell's stylesheets
  (`build/no-frame-in-frame-css.ts`: a border or an inset ring and a card radius, unless the rule is placed or lifted, a
  fixed size, a control, a pill or a code well).

### On the line (#2625, #2629, #2636)

The tile is 30 px (`--df-tile-size`, offset `--df-tile-offset` -13 px, icon 15 px, the panel radius) on the block's
top-left corner; the label chip sits on the block's top line, centred on it, `--df-label-gap` (8 px) after the tile, and
a block without a tile keeps its chip at that place. The outline stays whole: no pocket notch, no U frame. Everything
else on a line (a count or scope pill, a toolbar, a search button, a pager, the tabs, a footer action) sits on it the
same way. A block needs no colour of its host (#2629): what sits on the line is opaque (the chip, the tile, and a bar or
a pill on `--df-line-fill`, the page's surface), and the gutter round each item is a hole cut in the block's own surface
and border, as the old halo ring was: the item's box plus 3 px for the tile (`--df-tile-halo-width`) and 4 px for the
others (`--df-label-halo-width`), with the item's radius plus that clearance. BlockLine measures the items from layout
offsets and writes the holes into `--df-block-clip` (a clip path on `.df-block::before`, never a mask image: an image is
scaled into the box snapped to the pixel grid and leaves a line of the border in the gutter at some widths). Every hole
edge sits on a whole device pixel, outward, and holes that meet are one hole: the union of their rounded shapes, never a
box round them (#2636), so a chip and its pill each keep their own rounded gutter (`line-geometry.ts`). The line's own
piece of the border (`.df-pocket::before`) is cut with the same gaps (`--df-rule-clip`).
`node scripts/moltenterm-block-line-sweep.mjs` proves it in pixels at every width. What is behind the block shows
through the holes, so no colour is painted and no block sets or reads `--df-host`. Nothing on the line casts a drop
shadow (#2677): the chip, the count, the tag, the bar and the tile have none, and the holes alone separate them.

### One line for every block (#2629)

- The line of a block is one component: `BlockLine` (`suite.tsx`), with its bar (`BlockBar`, `BlockBarButton`) and its
  tabs (`BlockTabs`). The suite's `SectionBlock` and the companion's `CompanionBlock` draw it; no block draws a line of
  its own (never `mt-cb-head`, `mt-cb-tools`, `mt-cb-notch`, `df-pocket-tabs` nor `df-chip-off`).
- Left is what the block is: the tile, the label chip, a count pill (`count`), `--df-tile-label-gap` (16 px) after the
  tile, `--df-label-gap` (8 px) between a label and its pill.
- Right is what the developer does, in one bar (`.df-bar`, 28 px, its right edge on the block's right border; its buttons
  are 20 px with 3 px all round to the bar's edge): actions (`actions`, the companion's `tools`), tabs (`tabs`), a pager.
- The bottom line holds the footer (`footer`) and the companion's "Show all · N more", on the right, in the same bar.
- A milestone's tab and its header carry a state dot (`MilestoneDot`, `milestoneState` in
  `companion-milestone-model.ts`): late red, little time left orange (at most seven days, and under a fifth of the
  span), on time green, no date a grey ring, all from the heat scale.

### The companion's block (#2640)

`CompanionBlock` draws a `.df-block` with the suite's `BlockTile`, `BlockChip`, `BlockCount` and `BlockLine`; what is
the companion's own (the flow's place, the cap, the arranging mode, the grip, a block that waits) sits on top of it in
`companion-*.css`, through the suite's `--df-*` slots (`--df-block-pad`, `--df-chip-pad`, `--df-chip-edge`,
`--df-chip-under`, `--df-rule-color`). Never copy the block, tile, chip or count recipe into a
surface's stylesheet: `build/companion-suite-block.test.ts` fails when one does.

### Selection (#2189, #2629)

- Add the class `mt-selected` (place colour: what stands for a place of the workspace, like the strip's tabs and the
  sidebar's views) or `mt-selected-action` (action colour: every other tab or segment) to the selected element, and keep
  its own fill. A surface with other shadow layers composes the token into its own `box-shadow` instead:
  `var(--mt-selected-line)` or `var(--mt-selected-line-action)`.
- A tab in a block's bar (`.df-bar-tab`, `BlockTabs`) is chosen by its fill, the same fill as a hovered button
  (`color-mix(text 12%)`), with no liseré: the other tabs are muted text, with a thin separator between two neighbours
  (hidden beside the chosen one). `build/selected-line.test.ts` guards it ("a tab in a block's bar is chosen by its fill").
- An agent card of the side panel (`.mt-sb-acard`, #2908) is a person, not a sibling view, and carries no liseré: the
  agent in front of the developer is told by its card raised (a 10 % veil under `--mt-shadow-e2`) and by a ring round its
  portrait, `--mt-selected-ring` (1.5 px in the action colour, its outer edge `--mt-selected-ring-reach` off the disc, with
  nothing painted in the 2 px gap, #2920). The ring is the action
  colour, what is in front of the developer and where the keyboard goes; the workspace's colour stays on the liseré of the
  views. The card's head carries `aria-current` (the one announcement) and the card `data-current` (what the stylesheet
  reads), and never `mt-selected`, `mt-selected-action` nor `--mt-selected-line*`; a view row never draws the ring. `build/selected-line.test.ts` guards it ("an agent card is chosen by its raised card and the ring").

### The agent card (#2908)

- The agent of the side panel is a person's card (`sidebar-agent-card.tsx`, `sidebar-agents.tsx`), not a view's row: a
  30 px medallion (`.mt-sb-portrait`) holding the first name's initial, the provider's mark at its foot (`ProviderMark`,
  the generic agent glyph for a provider without a small mark) and the state's `StateMark` on its edge; the first name; the
  state as a sentence on the heat scale. A folded card is 46 px high, and the people around the agent (its sub-agents, the
  agents it is linked to) are small portraits (`.mt-sb-mini`, dashed for a sub-agent) on flat rows.
- The medallion and the small portraits read the brass tile's slots (`--df-tile-edge`, `-from`, `-to`, `-fg`) and write none:
  a portrait is the block tiles' recipe, round, never a colour of its own. Its disc is the box's `::before`, under the
  initial, so a mask can cut it without cutting the marks on it.
- The card has no surface of its own (#2920): its fill is a veil over whatever lies beneath it,
  `color-mix(in srgb, var(--mt-veil) N%, transparent)`, as a view row is drawn (4 % at rest, 7 % under the pointer, 10 %
  raised when selected, 16 % on the project chip after the name), so the theme's sidebar, the workspace's tint and a see-through window show through it in both
  themes. No ground colour is guessed for the marks: the portrait's disc and its selected ring are masked round the
  provider's plate and the state mark (`--mt-sb-portrait-holes`, an SVG mask), a small portrait's disc round its state mark,
  and the people glyph round its count badge (radial-gradient holes, the badge's `--df-badge-ring` transparent). Never a
  `box-shadow` ring of a surface's colour round a mark: it shows as a halo on any ground but that surface.
  `sidebar-agent-card.test.tsx` fails when a fill turns opaque again ("the card follows the sidebar's ground").
- The card stays flat inside: the unfolded body is rows under `GroupHeader form="label"` heads, no bordered box. The account
  of an agent (#2906, "The account tag" below) has its tag after the first name (`AgentAccountSlot place="tag"`, with a
  warning mark when the agent is not on its workspace's account), an "Account" row among the unfolded facts
  (`place="row"`), and, on that mismatch, the state line says "On Work · this workspace uses Personal" in the warning tone
  (`AgentStateLine`) and the actions end on "Reopen on Personal". The card reads its agent's account once, in an
  `AgentAccountScope` (`settings/agent-accounts-view.tsx`), mounted only while an agent has two accounts: a window without
  that reads no list and asks wavesrv nothing.

### The account tag (#2906)

- An account has an identity (FR-ACCT-015): one colour of the palette's eight, a label of 1 to 3 characters (by default the
  first letter of its name) or one of eight icons. It is drawn by `AccountTag` (`account-tag.tsx` over `labels.css`), a key tag:
  a rounded body whose leading edge is cut to a point and punched with a hole (a `clip-path` and a mask, so the fill is
  one colour with nothing drawn over it), in the colour's own text (`--df-acct-N-fg`). Two sizes: `sm` (16 px, in headers,
  cards, menus and fields) and `md` (20 px, in Settings and its editor). No other mark has that shape: the workspace keeps
  its liseré and its dots, a context its ribbon, a state the heat scale, and orange stays the action.
- The palette is eight pairs of tokens, `--mt-acct-N` and `--mt-acct-N-fg`, in `tokens.css`: dark in the root, light on
  `.mt-light`, and the dark values again in the island the light theme keeps for the surfaces that stay dark; the kit reads
  them as `--df-acct-N` slots. It holds no orange and none of the heat scale's colours, its text reads on its fill at 4.5:1
  in each theme, and no free colour can be typed: the data holds the key ("1" to "8"), never a colour.
- The pieces, all in `account-tag.tsx` (a file of its own, not `labels.tsx`: the tag shows only while an agent has two
  accounts, so the startup JavaScript does not carry it, and the surfaces in the entry reach it through
  `settings/agent-accounts-lazy.tsx`, which loads it once and draws the surface's own words until it has arrived):
  `AccountTag` (the label or the icon; its `aria-label`, "Account: Work", is required, so
  the colour is never the only signal), `AccountNamed` (the tag, then the name in the secondary text, then the off mark;
  a narrow host hides `.df-acct-name` and keeps the tag and the mark), `AccountOffMark` (a triangle in the warning tone:
  the agent is not on the account its workspace names) and `AccountSwatch` (a colour of the palette in the editor, a radio;
  one that another account of the agent has is dimmed, never refused). A surface hands an account to the tag through
  `accountTagProps` and never draws a mark, a class (`df-acct-*`, `data-acct`) or a colour slot of its own;
  `build/account-tag.test.ts` guards it, and the palette's contrast and hues.
- A menu row carries `account` (`{ color, label, icon, tag, name? }`) and the menu surface draws the tag before the name; a
  native menu cannot draw it and folds the account's name into the sublabel. The tag shows once an agent has two accounts
  or more, on every surface, Settings included, and never for an agent with fewer.
- The identity is edited in Settings, under the account's row ("Colour and label…", saved with Save) and in the add form
  (it follows the name until the developer changes it), by `AccountIdentityFields`. wavesrv keeps it with the account, on
  this computer only, like the name (`pkg/molten/agentaccounts/identity.go`); the add form's defaults are the twins of the
  Go ones (`addFormIdentities`).

### Buttons (#145, #2639)

Every button of MoltenTerm's own surfaces is a `MoltenButton` (`button.tsx`, a component of the suite kit): `variant` is
`primary` (the filled call to action, with the wave), `warning`, `destructive`, `secondary`, `ghost`, `link` or `icon`,
and `size` is `sm` or `md`. It carries the colours, the hover, the focus ring and the disabled state: `className` only
adds layout (a width, a margin, an alignment) or the metrics a surface kept (`rounded-4`, `px-2`). The companion's tools
are `BlockTool`, which is a `BarTool` (#2694). Secondary actions stay calm (bordered or ghost). Wave's own `Button` (upstream files) maps its classes
onto the same family (`moltenButtonClasses`). The style lives in `button.css` and reads the kit's `--df-btn-*` slots,
which `tokens.css` maps. `build/molten-button-guard.test.ts` guards it.

### Tips (#2642)

- A hover text is `data-tip="…"` on the element, never a native `title`: one `TipHost`, mounted once at the root of the
  window (`tips.tsx`), draws the tip of every element of the page. It opens after a pause on hover and on keyboard
  focus, and only when it adds something to what the element shows.
- A component that takes a title or a tip for its control passes it as `data-tip`; no `popovers ? data-tip : title`
  switch.
- A tip that holds a link or a button is `useInteractiveTip` and `InteractiveTip`. Never draw a tooltip of your own
  (`role="tooltip"`, a floating-ui hover). `enabled: false` keeps it shut while the element says everything already
  (#3199, the facts of `companion/companion-place.tsx`).
- `build/tooltips.test.ts` guards it.

## Molten motion

When MoltenTerm changes something before the developer's eyes (an agent adds a step, a card arrives, a list
reorders), the change flows like molten metal instead of cutting. One vocabulary serves the whole app:
`molten-motion.ts` (class names, timer values, hooks) and `molten-motion.css` (the look). It was introduced by the
pipeline setup's agent board (#1163); later screens adopt the same module, never a local copy.

- **Tokens** (`tokens.css`): `--mt-duration-flow` (320 ms, every change stays under 400 ms), `--mt-duration-fade`
  (120 ms, the reduced-motion form) and the one curve `--mt-ease`. The glow is the accent `--mt-accent`, the colour
  of the molten button's wave.
- **Classes**: `mt-flow-in` (an element grows into place and pushes its neighbours; an SVG node rises from
  `--mt-from-x` / `--mt-from-y` and swells into shape), `mt-arrive` (a whole screen replacing another, such as a
  stepper's next step: keyed by the screen, it rises into place without clipping anything), `mt-melt-out` (the reverse: it cools, blurs and drips away
  while the space closes), `mt-move` (positions and SVG path shapes travel rather than jump), `mt-glow-pass` (one
  pass of the molten glow over what changed) and `mt-glow` (a steady glow on what is pointed at, such as the step
  an agent explains; never a blink).
- **Hooks**: `useFlowList(items, keyOf)` returns entries with a phase (`enter`, `stay`, `exit`), keeping a leaving
  item one flow so it melts out where it was, and `flowClass(phase)` gives its class. A list row is wrapped in an
  element with that class, and the row's own box sits inside it. `useGlowPass(signature)` returns `mt-glow-pass`
  for one flow after the signature changes. `useFlipMove(ref, deps)` makes the `[data-motion-key]` elements under
  `ref` travel from their old place to the new one. Never put that attribute on an SVG element whose own `transform`
  attribute positions it, because the style would replace the attribute.
- **Reduced motion**: the system's preference and MoltenTerm's setting (the app root's `.prefers-reduced-motion`)
  turn every flow into a short fade (`--mt-duration-fade`, opacity only), stop transitions and leave a steady glow
  standing still. `prefersReducedMotion()` and `motionMs()` read the same two signals for timers.
- **Rules**: motion follows a change, never decorates a screen at rest. The first render of a list shows it as it
  is. Keep the terminal side free of layout work, and animate only `transform`, `opacity`, `filter`, `box-shadow`,
  the row's own `grid-template-rows` and an SVG path's `d`.
- **Panel motion** (FR-SHELL-112, `panel-motion/`): three moments, and only one moves at a time.
  - **The view pour**: at a switch, the view's panels slide 8 px from the tiles' side and fade in, and the clicked tile lights up in the action orange. It takes `--mt-duration-base` with `--mt-ease` (`useViewPour`, `PourLight`).
  - **The switch picture** (FR-SHELL-082, #2375, `emain/moltenterm-switch-picture.ts`): a switch of workspace or of view never shows an empty frame. The window cross-fades to the target's last picture in `--mt-duration-base` with `--mt-ease` at the instant of the action, the target wears that picture while it attaches, and the picture dissolves into the live content in `--mt-duration-fast` once its panels have painted. The view's own pour never starts below 70 % opacity, so it never shows through a picture that is dissolving. The pictures are taken when the user shows intent (the pointer resting on a dot for about 100 ms, or its focus; never a key, so typing arms nothing), not at the click, so the readback never competes with the target's reinit. Under reduced motion the picture appears and goes without a fade.
  - **A panel's arrival**: when a panel is added beside others, an orange edge runs once around its frame, then goes out. If the view's pour is still running, the edge waits for it (`PanelArrivalEdge`).
  - **A working agent**: the turning light of `GlowRing` goes round its view's tile in incandescent (`#FFB547`) instead of the dot. It turns in `--mt-duration-turn` (8 s), in 32 steps so that it costs 4 frames a second. It cools in `--mt-duration-cool` with `--mt-ease-cool` once the agent is done (`WorkingLight`).
  - **Under reduced motion**: the pour is instant; the arrival edge stands still as a full ring, then fades; the light stands still on the tile's top-right corner.
  - Only working indicators move continuously.

## Extraction plan

1. **Moves to the kit as is:** `suite.css`, `suite.tsx`, `button.css`, `button.tsx`, `suite-icons.ts`, `time-format.ts` and this document. They import only React,
   `lucide-react` and each other; `suite.test.tsx` fails on any other import, on a Tailwind class inside the kit, and
   on an app variable (`--mt-*`). The package would be published as `@diamondforge/ui` (name to settle) with
   `lucide-react` as a peer dependency pinned to the suite's version (0.563.0 today).
2. **Each app keeps:** its accent and neutrals (the `--df-*` mapping on its `:root`), its type scale and durations
   (optional `--df-text-*` and `--df-duration-*` overrides), its buttons, its translations (the kit takes every word
   as a prop, such as `selectedLabel`), and its own Tailwind setup. The kit's rules sit in `@layer components` and
   re-declare Tailwind's layer order, so an app's utilities can still adjust a block.
3. **Overriding the accent:** set `--df-accent` and `--df-accent-fg` on `:root`. Notulia: `--df-accent:
var(--primary)` and `--df-accent-fg: var(--primary-foreground)` (violet). MoltenTerm: `var(--mt-accent)` and
   `var(--mt-accent-fg)` (the workspace colour). The tints (chip border, wash, shadow, glow) are computed in the
   rules with `color-mix`, so setting `--df-accent` on a subtree recolours just that subtree (that is how
   `tone="danger"` works).
4. **Notulia adopts it:** `SettingsFieldset` → `SectionBlock`, `OptionRow` → `OptionRow`, `.glow-ring` → `.df-glow`.
   The kit's turning light still rotates a conic gradient with a transform, which runs on the compositor, but the
   square is twice the frame's width instead of 99 999 px, so the GPU layer stays small. An animated registered
   `<angle>` property was tried and measured at about 10 % of the main thread while lit. Notulia's domain-tinted
   badges become a `--df-accent` override per block.
5. **Later migration, Font Awesome → Lucide in MoltenTerm.** Not in #658. These names stay Font Awesome for
   compatibility until a migration maps them:
   - Wave's own code (every `fa-*` class in `frontend/app/**`), left alone to ease upstream merges.
   - Icon names stored in user data: the workspace `icon` (`WorkspaceService.GetIcons`), block meta `icon`
     (`frontend/app/block/*`), `widgets.json` and `connections.json` icon names, and tab identity icons. Migrating
     them needs a name map (Font Awesome → Lucide) and a fallback for unknown names.
   - MoltenTerm's own shell surfaces (rail, tab bar, header, menus, command panel, notifications, Mission Control,
     review). They migrate together with their restyle, each through `suiteIcon`.

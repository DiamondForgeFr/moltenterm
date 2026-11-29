Wave Terminal is a modern terminal which provides graphical blocks, dynamic layout, workspaces, and SSH connection management. It is cross platform and built on electron.

### Project Structure

It has a TypeScript/React frontend and a Go backend. They talk together over `wshrpc` a custom RPC protocol that is implemented over websocket (and domain sockets).

### Coding Guidelines

- **Go Conventions**:
  - Don't use custom enum types in Go. Instead, use string constants (e.g., `const StatusRunning = "running"` rather than creating a custom type like `type Status string`).
  - Use string constants for status values, packet types, and other string-based enumerations.
  - in Go code, prefer using Printf() vs Println()
  - use "Make" as opposed to "New" for struct initialization func names
  - in general const decls go at the top of the file (before types and functions)
  - NEVER run `go build` (especially in weird sub-package directories). we can tell if everything compiles by seeing there are no problems/errors.
- **Synchronization**:
  - Always prefer to use the `lock.Lock(); defer lock.Unlock()` pattern for synchronization if possible
  - Avoid inline lock/unlock pairs - instead create helper functions that use the defer pattern
  - When accessing shared data structures (maps, slices, etc.), ensure proper locking
  - Example: Instead of `gc.lock.Lock(); gc.map[key]++; gc.lock.Unlock()`, create a helper function like `getNextValue(key string) int { gc.lock.Lock(); defer gc.lock.Unlock(); gc.map[key]++; return gc.map[key] }`
- **TypeScript Imports**:
  - Use `@/...` for imports from different parts of the project (configured in `tsconfig.json` as `"@/*": ["frontend/*"]`).
  - Prefer relative imports (`"./name"`) only within the same directory.
  - Use named exports exclusively; avoid default exports. It's acceptable to export functions directly (e.g., React Components).
  - Our indent is 4 spaces
- **JSON Field Naming**: All fields must be lowercase, without underscores.
- **TypeScript Conventions**
  - **Type Handling**:
    - In TypeScript we have strict null checks off, so no need to add "| null" to all the types.
    - In TypeScript for Jotai atoms, if we want to write, we need to type the atom as a PrimitiveAtom<Type>
    - Jotai has a bug with strict null checks off where if you create a null atom, e.g. atom(null) it does not "type" correctly. That's no issue, just cast it to the proper PrimitiveAtom type (no "| null") and it will work fine.
    - Generally never use "=== undefined" or "!== undefined". This is bad style. Just use a "== null" or "!= null" unless it is a very specific case where we need to distinguish undefined from null.
  - **Coding Style**:
    - Use all lowercase filenames (except where case is actually important like Taskfile.yml)
    - Import the "cn" function from "@/util/util" to do classname / clsx class merge (it uses twMerge underneath)
    - Do NOT create private fields in classes (they are impossible to inspect)
    - Use PascalCase for global consts at the top of files
  - **Component Practices**:
    - Make sure to add cursor-pointer to buttons/links and clickable items
    - NEVER use cursor-help (it looks terrible)
    - useAtom() and useAtomValue() are react HOOKS, so they must be called at the component level not inline in JSX
    - If you use React.memo(), make sure to add a displayName for the component
  - Other
    - never use atob() or btoa() (not UTF-8 safe). use functions in frontend/util/util.ts for base64 decoding and encoding
- In general, when writing functions, we prefer _early returns_ rather than putting the majority of a function inside of an if block.

### Styling

- We use **Tailwind v4** to style. Custom stuff is defined in frontend/tailwindsetup.css
- _never_ use cursor-help, or cursor-not-allowed (it looks terrible)
- We have custom CSS setup as well, so it is a hybrid system. For new code we prefer tailwind, and are working to migrate code to all use tailwind.
- For accent buttons, use "bg-accent/80 text-primary rounded hover:bg-accent transition-colors cursor-pointer" (if you do "bg-accent hover:bg-accent/80" it looks weird as on hover the button gets darker instead of lighter)
  - **Moltenterm (MOLTENTERM-PATCH #145, #2639):** this replaces the line above. Every button of MoltenTerm's own surfaces is a `MoltenButton` (`frontend/moltenterm-shell/suite/button.tsx`, a component of the suite kit): `variant` is `primary` (the filled call to action), `warning`, `destructive`, `secondary`, `ghost`, `link` or `icon`, and `size` is `sm` or `md`. It adds the wave where the variant needs it and carries the colours, the hover, the focus ring and the disabled state: never write a `molten-btn` class, a bordered or hover-wash button in Tailwind, an icon button's hover or a local `PlainButton` constant, and `className` only adds layout (a width, a margin, an alignment) or the metrics a surface kept (`rounded-4`, `px-2`). The companion's tools are `BlockTool`. Wave's own `Button` (upstream files) maps its classes onto the same family (`moltenButtonClasses`). The style lives in `frontend/moltenterm-shell/suite/button.css` and reads the kit's `--df-btn-*` slots, which tokens.css maps. `frontend/moltenterm-shell/build/molten-button-guard.test.ts` guards it.

### Selected = the rounded liseré (Moltenterm, MOLTENTERM-PATCH #2189)

- The selected one among siblings (a tab, a segment of a track, a section's entry, a view's tile or row) carries the carpet strip's liseré: an inset line along its bottom edge, never a bar, a border or an underline (DS-SHELL-156). It is defined once, in `frontend/moltenterm-shell/moltenterm-shell.css`; write no inset line of your own.
- Add the class `mt-selected` (place colour: what stands for a place of the workspace, like the strip's tabs and the sidebar's views) or `mt-selected-action` (action colour: every other tab or segment) to the selected element, and keep its own fill. A surface with other shadow layers composes the token into its own `box-shadow` instead: `var(--mt-selected-line)` or `var(--mt-selected-line-action)`.
- A checkbox, switch, radio dot, swatch, pill chip or list cursor is another kind: it keeps its own mark. `frontend/moltenterm-shell/build/selected-line.test.ts` guards the rule and lists the surfaces.
- **Exception: a tab in a block's bar** (#2629). A tab in the bar of a block's line (`.df-bar-tab`, `BlockTabs` in `frontend/moltenterm-shell/suite/suite.tsx`) is chosen by its fill, the same fill as a hovered button (`color-mix(text 12%)`), with no liseré, and the other tabs are muted text, with a thin separator between two neighbours (hidden beside the chosen one). The guard is in `selected-line.test.ts` ("a tab in a block's bar is chosen by its fill").

### Section blocks (Moltenterm, MOLTENTERM-PATCH #2611)

- A titled group of controls or information is a `SectionBlock` (`frontend/moltenterm-shell/suite/suite.tsx`): the label chip on its top border, an icon tile on its corner, an optional scope pill. Never draw a card of your own for it.
- Its icon tile is the app's one brass tile (the companion's recipe: the heat scale's running colour over the surfaces, no new colour). It is written once, as the `--df-tile-edge`, `--df-tile-from`, `--df-tile-to` and `--df-tile-fg` slots in `frontend/moltenterm-shell/tokens.css`, in both themes; `.df-icon-tile` (every block's, the companion's included) and `.mt-icon-tile` paint from those slots and nothing else. Write no colour of your own on a tile, and give a new tile the slots. The label chips stay grey: orange marks actions only.
- The tile hangs out of its block's corner by `--df-tile-overhang` (derived from `--df-tile-offset`). The surface that hosts blocks (a popover, a dialog body, a page) takes the class `df-tile-room`, which pads its sides by that overhang plus `--df-tile-room` (its own breathing room, 12 px by default): never a bare `px-*` that happens to fit, which a bigger tile would bite through.
- On the line, no notch (#2625, the mockup validated on the ticket): the tile is 30 px (`--df-tile-size`, offset `--df-tile-offset` -13 px, icon 15 px, the panel radius); the label chip sits on the block's top line, centred on it, `--df-label-gap` (8 px) after the tile, at the same place on a block without a tile. The outline stays whole: no pocket notch, no U frame. A count or scope pill, a toolbar, a search button, a pager, the tabs and a footer action sit on a line the same way. A block needs no colour of its host (#2629): what sits on the line is opaque (the chip, the tile, and a bar or a pill on `--df-line-fill`, the page's surface), and the gutter round each item is a hole cut in the block's own surface and border, as the old halo ring was: the item's box plus 3 px for the tile and 4 px for the others (`--df-tile-halo-width`, `--df-label-halo-width`), with the item's radius plus that clearance. BlockLine measures the items from layout offsets and writes the holes into `--df-block-clip` (a clip path on `.df-block::before`, never a mask image: an image is scaled into the box snapped to the pixel grid and leaves a line of the border in the gutter at some widths); every hole edge sits on a whole device pixel, outward, and holes that meet are one hole: the union of their rounded shapes, never a box round them (#2636), so a chip and its pill each keep their own rounded gutter (`suite/line-geometry.ts`). The line's own piece of the border (`.df-pocket::before`) is cut with the same gaps (`--df-rule-clip`). `node scripts/moltenterm-block-line-sweep.mjs` proves it in pixels at every width. What is behind the block shows through the holes, so no colour is painted and no block sets or reads `--df-host`. The chip keeps a soft shadow, and the tile its own drop shadow.
- **The companion's block is the suite's block** (#2640): `CompanionBlock` draws a `.df-block` with the suite's `BlockTile`, `BlockChip`, `BlockCount` and `BlockLine`; what is the companion's own (the flow's place, the cap, the arranging mode, the grip, a block that waits) sits on top of it in `companion-*.css`, through the suite's `--df-*` slots (`--df-block-pad`, `--df-chip-pad`, `--df-chip-edge`, `--df-chip-shadow`, `--df-chip-under`, `--df-rule-color`). Never copy the block, tile, chip or count recipe into a surface's stylesheet: `frontend/moltenterm-shell/build/companion-suite-block.test.ts` fails when one does.
- The Project view's content is such a host (`df-tile-room`), and the cards of its row and its "In progress" band are blocks (#2613): `CardSlot` in `project-view.tsx` draws a framed card as one, with the `icon` the card names (`LayoutGrid` when it names none); a `bare` card frames itself.
- **One line for every block** (#2629, the mockup validated on the ticket). The line of a block is one component: `BlockLine` (`frontend/moltenterm-shell/suite/suite.tsx`), with its bar (`BlockBar`, `BlockBarButton`) and its tabs (`BlockTabs`). The suite's `SectionBlock` and the companion's `CompanionBlock` draw it; no block draws a line of its own (never `mt-cb-head`, `mt-cb-tools`, `mt-cb-notch`, `df-pocket-tabs` nor `df-chip-off`). Left is what the block is: the tile, the label chip, a count pill (`count`), `--df-tile-label-gap` (16 px) after the tile, `--df-label-gap` (8 px) between a label and its pill. Right is what the developer does, in one bar (`.df-bar`, 28 px, its right edge on the block's right border; its buttons are 20 px with 3 px all round to the bar's edge): actions (`actions`, the companion's `tools`), tabs (`tabs`), a pager. The bottom line holds the footer (`footer`) and the companion's "Show all · N more", on the right, in the same bar. A tab in a bar is chosen by its fill (see "Selected = the rounded liseré"). A milestone's tab and its header carry a state dot (`MilestoneDot`, `milestoneState` in `companion-milestone-model.ts`): late red, little time left orange (at most seven days, and under a fifth of the span), on time green, no date a grey ring, all from the heat scale.
- A block that stands for a state, the Project's "In progress" band, carries `data-tile-heat="running|waiting|blocked"`: its tile is the same recipe over that state of the heat scale (`--df-tile-heat`, set in `tokens.css`), never a colour of the block's own. Its line and its chip's text take the same heat through `--df-tile-heat`.
- `frontend/moltenterm-shell/build/section-block-tile.test.ts` guards the rule: it fails when a stylesheet recolours a tile, when the recipe is written twice, when a component draws a tile of its own, when a component other than the band carries a heat, and when a listed host loses its room.

### Small labels (Moltenterm, MOLTENTERM-PATCH #2645)

- A state mark, a count on an icon, a short label and a banner are the suite's components (`frontend/moltenterm-shell/suite/labels.tsx`, over `labels.css`), never a recipe written again in a surface:
  - **State mark: `StatusDot`** (in the app, `StateMark`, which puts the working beat on the running arc). One shape and one colour per state of the heat scale: a diamond blocked, a turning arc running, a filled dot ready, a hollow dot draft or off, a haloed dot waiting on the user. 8 px at least. Straw (warning) is never a dot. A call site picks the state by its meaning: connected is ready, reconnecting is running, needs approval is waiting, stopped or off is draft, failed is blocked. Wave's `bg-success`, `bg-warning` and `bg-error` do not draw a dot.
  - **Count on an icon: `CountBadge`** (the rail's badges), in a state's colour, with a bare-dot form. A count on a block's line is the one pill `.df-count` (`BlockCount`, 24 px, tabular digits); `BlockTag` and `BlockScopeTag` are that pill.
  - **Short label: `Tag`**, 18 px, the control radius, 11 px medium, sentence case, an optional icon. Tones: neutral, accent, success, warning, danger. Accent (orange) is only for what pushes a choice; a status ("latest", "prepared", a detected tool) is neutral or success, because orange marks actions only. Round is for dots and pills, never for a tag.
  - **Banner: `Callout`**, tones danger, warning and info (an orange tint that only informs is info), an icon, `busy` for the inline dominoes, `compact` for a margin line, `plain` for long content. A short message takes the tone's colour.
- The suite's components read only `--df-*` slots, mapped from the heat scale once in `tokens.css` (`--df-state-*`, `--df-text-secondary`, `--df-accent-text`, `--df-accent-wash`, `--df-badge-ring`).
- `frontend/moltenterm-shell/build/small-labels.test.ts` fails when a surface draws a dot, a count badge, a tag or a banner by hand again.

### Agent left, graphics right (Moltenterm, MOLTENTERM-PATCH #1165)

- A tab that holds an agent (its terminal or its AI panel) next to a graphical panel lays the agent out on the **left** and the graphical panel on the **right** (DS-REV-012). Example: the Review tab splits its AI panel before the review block (`aiPaneLayoutAction` in `pkg/molten/review/tab.go`).
- A tab laid out the other way by an earlier version keeps its layout while it runs: never move or close a live agent's pane to apply the rule; it applies the next time the pane or the tab opens.

### Interface languages (Moltenterm, MOLTENTERM-PATCH #623, #628)

- Every user-facing string goes through a key (FR-I18N-001, NFR-I18N-001): components call `const t = useT()`, models, menus and anything outside React call `t(key, vars)` (both from `frontend/moltenterm-shell/i18n/i18n.ts`), Electron main calls `mt(key, vars)` (`emain/moltenterm-i18n.ts`). Never a literal UI string in new code.
- Keys live in `frontend/moltenterm-shell/i18n/locales/en.json` (the reference) and `fr.json`, nested by surface (`settings.*`, `mc.*`, `review.*`, `wave.*`...). Add each key to both files with the same `{name}` placeholders: `npx vitest run frontend/moltenterm-shell/i18n` fails otherwise, and when the code asks for a key en.json lacks.
- Resolve at render or call time, never into a module-level constant: the language changes without a restart. Keep keys as data (`labelKey`) and translate where the text is shown.
- Interpolated values are text, never HTML. The output of `molten` and `wsh` stays English (agents parse it).
- UI text never names the machine or the OS (Mac, macOS, Finder, Windows Explorer): say "this computer", "Show in folder", "the system keychain". Shortcut glyphs adapt per platform (⌘ / Ctrl), and a feature that only exists on one platform may say so (allow-list in `frontend/moltenterm-shell/i18n/neutral-words.test.ts`).

### Tooltips (Moltenterm, MOLTENTERM-PATCH #2642)

- A hover text is `data-tip="…"` on the element, never a native `title` (a different look, delay and no description for assistive technology): one `TipHost`, mounted once at the root of the window (`frontend/moltenterm-shell/suite/tips.tsx`), draws the tip of every element of the page, in a portal or not. It opens after a pause on hover and on keyboard focus, and only when it adds something to what the element shows.
- `data-tip` names nothing: a button or a link that shows only an icon also takes an `aria-label`. `data-tip-accent` and `data-tip-accent-colour` colour a figure of the words, `data-tip-placement` asks for a side.
- A component that takes a title or a tip for its control passes it as `data-tip`; no `popovers ? data-tip : title` switch.
- A tip that holds a link or a button is `useInteractiveTip` and `InteractiveTip` (`suite/tips.tsx`). Never draw a tooltip of your own (`role="tooltip"`, a floating-ui hover).
- `frontend/moltenterm-shell/build/tooltips.test.ts` guards it.

### Licence headers (Moltenterm, MOLTENTERM-PATCH #1870)

- Moltenterm's own code is AGPL-3.0-only; the files that come from Wave Terminal stay Apache-2.0 (`NOTICE`, `UPSTREAM.md` "Licensing").
- A **new** source file starts with `Copyright 2026, DiamondForge` and `SPDX-License-Identifier: AGPL-3.0-only` (in the comment syntax of the language), as the files around it do.
- A file that comes from Wave keeps its header as it is, Command Line Inc.'s copyright line included, whatever MOLTENTERM-PATCH edits it gets. Never change that line or its identifier.
- `node scripts/moltenterm-check-license.mjs` checks both rules (CI runs it); `--apply` fixes a Moltenterm file's header.

### RPC System

To define a new RPC call, add the new definition to `pkg/wshrpc/wshrpctypes.go` including any input/output data that is required. After modifying wshrpctypes.go run `task generate` to generate the client APIs.

For normal "server" RPCs (where a frontend client is calling the main server) you should implement the RPC call in `pkg/wshrpc/wshserver.go`.

### Electron API

From within the FE to get the electron API (e.g. the preload functions):

```ts
import { getApi } from "@/store/global";

getApi().getIsDev();
```

The full API is defined in custom.d.ts as type ElectronApi.

### Code Generation

- **TypeScript Types**: TypeScript types are automatically generated from Go types. After modifying Go types in `pkg/wshrpc/wshrpctypes.go`, run `task generate` to update the TypeScript type definitions in `frontend/types/gotypes.d.ts`.
- **Manual Edits**: Do not manually edit generated files like `frontend/types/gotypes.d.ts` or `frontend/app/store/wshclientapi.ts`. Instead, modify the source Go types and run `task generate`.

### Frontend Architecture

- The application uses Jotai for state management.
- When working with Jotai atoms that need to be updated, define them as `PrimitiveAtom<Type>` rather than just `atom<Type>`.

### Notes

- **CRITICAL: Completion format MUST be: "Done: [one-line description]"**
- **Keep your Task Completed summaries VERY short**
- **No lengthy pre-completion summaries** - Do not provide detailed explanations of implementation before using attempt_completion
- **No recaps of changes** - Skip explaining what was done before completion
- **Go directly to completion** - After making changes, proceed directly to attempt_completion without summarizing
- The project is currently an un-released POC / MVP. Do not worry about backward compatibility when making changes
- With React hooks, always complete all hook calls at the top level before any conditional returns (including jotai hook calls useAtom and useAtomValue); when a user explicitly tells you a function handles null inputs, trust them and stop trying to "protect" it with unnecessary checks or workarounds.
- **Match response length to question complexity** - For simple, direct questions in Ask mode (especially those that can be answered in 1-2 sentences), provide equally brief answers. Save detailed explanations for complex topics or when explicitly requested.
- **CRITICAL** - useAtomValue and useAtom are React HOOKS. They cannot be used inline in JSX code, they must appear at the top of a component in the hooks area of the react code.
- for simple functions, we prefer `if (!cond) { return }; functionality;` pattern over `if (cond) { functionality }` because it produces less indentation and is easier to follow.
- It is now 2026, so if you write new files, or update files use 2026 for the copyright year
- React.MutableRefObject is deprecated, just use React.RefObject now (in React 19 RefObject is always mutable)

### Strict Comment Rules

- **NEVER add comments that merely describe what code is doing**:
  - ❌ `mutex.Lock() // Lock the mutex`
  - ❌ `counter++ // Increment the counter`
  - ❌ `buffer.Write(data) // Write data to buffer`
  - ❌ `// Header component for app run list` (above AppRunListHeader)
  - ❌ `// Updated function to include onClick parameter`
  - ❌ `// Changed padding calculation`
  - ❌ `// Removed unnecessary div`
  - ❌ `// Using the model's width value here`
- **Only use comments for**:
  - Explaining WHY a particular approach was chosen
  - Documenting non-obvious edge cases or side effects
  - Warning about potential pitfalls in usage
  - Explaining complex algorithms that can't be simplified
- **When in doubt, leave it out**. No comment is better than a redundant comment.
- **Never add comments explaining code changes** - The code should speak for itself, and version control tracks changes. The one exception to this rule is if it is a very unobvious implementation. Something that someone would typically implement in a different (wrong) way. Then the comment helps us remember WHY we changed it to a less obvious implementation.
- **Never remove existing comments** unless specifically directed by the user. Comments that are already defined in existing code have been vetted by the user.

### Jotai Model Pattern (our rules)

- **Atoms live on the model.**
- **Simple atoms:** define as **field initializers**.
- **Atoms that depend on values/other atoms:** create in the **constructor**.
- Models **never use React hooks**; they use `globalStore.get/set`.
- It's fine to call model methods from **event handlers** or **`useEffect`**.
- Models use the **singleton pattern** with a `private static instance` field, a `private constructor`, and a `static getInstance()` method.
- The constructor is `private`; callers always use `getInstance()`.

```ts
// model/MyModel.ts
import * as jotai from "jotai";
import { globalStore } from "@/app/store/jotaiStore";

export class MyModel {
  private static instance: MyModel | null = null;

  // simple atoms (field init)
  statusAtom = jotai.atom<"idle" | "running" | "error">("idle");
  outputAtom = jotai.atom("");

  // ctor-built atoms (need types)
  lengthAtom!: jotai.Atom<number>;
  thresholdedAtom!: jotai.Atom<boolean>;

  private constructor(initialThreshold = 20) {
    this.lengthAtom = jotai.atom((get) => get(this.outputAtom).length);
    this.thresholdedAtom = jotai.atom((get) => get(this.lengthAtom) > initialThreshold);
  }

  static getInstance(): MyModel {
    if (!MyModel.instance) {
      MyModel.instance = new MyModel();
    }
    return MyModel.instance;
  }

  static resetInstance(): void {
    MyModel.instance = null;
  }

  async doWork() {
    globalStore.set(this.statusAtom, "running");
    // ... do work ...
    globalStore.set(this.statusAtom, "idle");
  }
}
```

```tsx
// component usage (events & effects OK)
import { useAtomValue } from "jotai";

function Panel() {
  const model = MyModel.getInstance();
  const status = useAtomValue(model.statusAtom);
  const isBig = useAtomValue(model.thresholdedAtom);

  const onClick = () => model.doWork();

  return (
    <div>
      {status} • {String(isBig)}
    </div>
  );
}
```

**Remember:** singleton pattern with `getInstance()`, `private constructor`, atoms on the model, simple-as-fields, ctor for dependent/derived, updates via `globalStore.set/get`.
**Note** Older models may not use the singleton pattern

### Tool Use

Do NOT use write_to_file unless it is a new file or very short. Always prefer to use replace_in_file. Often your diffs fail when a file may be out of date in your cache vs the actual on-disk format. You should RE-READ the file and try to create diffs again if your diffs fail rather than fall back to write_to_file. If you feel like your ONLY option is to use write_to_file please ask first.

Also when adding content to the end of files prefer to use the new append_file tool rather than trying to create a diff (as your diffs are often not specific enough and end up inserting code in the middle of existing functions).

### Directory Awareness

- **ALWAYS verify the current working directory before executing commands**
- Either run "pwd" first to verify the directory, or do a "cd" to the correct absolute directory before running commands
- When running tests, do not "cd" to the pkg directory and then run the test. This screws up the cwd and you never recover. run the test from the project root instead.

### Testing / Compiling Go Code

No need to run a `go build` or a `go run` to just check if the Go code compiles. VSCode's errors/problems cover this well.
If there are no Go errors in VSCode you can assume the code compiles fine.

### Load-proof tests (Moltenterm, MOLTENTERM-PATCH #651)

Tests run in parallel on loaded machines (CI, full local runs): a test must pass however slow the machine is, and fail only when its behaviour breaks.

- **No wall-clock assertions.** Check what happened, not how long it took. Example: the fake `codex` writes `$FAKE_LOG.eof` once its stdin closes and the test checks that file, instead of `took < codexAppServerExitGrace`. When "does not wait" is the behaviour, make the wait longer than any bound, so a wrong wait shows as a hang (`TestRunCodexAppServerErrors`).
- **No fixed sleeps.** Wait for a signal, or poll a condition. A deadline only bounds a failing run: make it generous (30 s to 1 min). Example: `waitRun` polls the run's state with a 1 min deadline.
- **Wait for background work before cleanup.** A goroutine or process still writing in a `t.TempDir` makes its removal fail with "directory not empty". Register the wait with `t.Cleanup` after the temp folders, since cleanups run in reverse order. Example: `t.Cleanup(func() { waitRunsIdle(t, r) })` in the `pkg/molten/mission` fixtures.
- **Top-level imports in vitest.** A test's 5 s timeout must not pay for loading a module graph. Import statically: it loads while the file is collected, which has no timeout. When each test needs fresh modules (`vi.resetModules()`), still load the graph once first (a static import, or a `beforeAll` with a generous timeout when `vi.doMock` must run before). Example: `frontend/moltenterm-shell/busy-close-guard.test.ts`.
- **Prove it** before calling a test fixed: 50 Go runs (`go test -count=50 -run '^TestX$' ./pkg/...`) or 30 vitest runs while a loop keeps `go test -count=1 ./...` running, then break the guarded behaviour once and see the test fail.

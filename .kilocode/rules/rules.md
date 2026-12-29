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
  - **Moltenterm (MOLTENTERM-PATCH #145, #2639):** this replaces the line above. Every button of MoltenTerm's own surfaces is a `MoltenButton` (`frontend/moltenterm-shell/suite/button.tsx`): never a `molten-btn` class, a bordered or hover-wash button in Tailwind, or a local `PlainButton`; `className` only adds layout or a kept metric. Variants, sizes and the `--df-btn-*` slots: `frontend/moltenterm-shell/suite/suite-language.md`, "Buttons". `frontend/moltenterm-shell/build/molten-button-guard.test.ts` guards it.

### Selected = the rounded liseré (Moltenterm, MOLTENTERM-PATCH #2189)

- The selected one among siblings (a tab, a segment of a track, a section's entry, a view's tile or row) carries the carpet strip's liseré: an inset line along its bottom edge, never a bar, a border or an underline (DS-SHELL-156). It is defined once, in `frontend/moltenterm-shell/moltenterm-shell.css`; write no inset line of your own.
- Add the class `mt-selected` (place colour) or `mt-selected-action` (action colour) to the selected element, and keep its own fill; a surface with other shadow layers composes `var(--mt-selected-line)` or `var(--mt-selected-line-action)`. Which class is which, and the tab-in-a-bar exception: `frontend/moltenterm-shell/suite/suite-language.md`, "Selection".
- A checkbox, switch, radio dot, swatch, pill chip or list cursor is another kind: it keeps its own mark. `frontend/moltenterm-shell/build/selected-line.test.ts` guards the rule and lists the surfaces.
- **Exception: a tab in a block's bar** (#2629) is chosen by its fill, with no liseré (`.df-bar-tab`, `BlockTabs`). The guard is in `selected-line.test.ts` ("a tab in a block's bar is chosen by its fill").
- **Exception: an agent card of the side panel** (#2908, DS-SHELL-160) is a person, not a sibling view: the agent in front of the developer is chosen by its card raised (`--mt-shadow-e2` under a veil, never an opaque surface, #2920) and the ring round its portrait (`--mt-selected-ring`, the action colour), with no liseré. The views and the agents sit one above the other in the same panel, and the same mark made an agent read as one more view. The ring belongs to the agent card alone, and a view row never draws it. The guard is in `selected-line.test.ts` ("an agent card is chosen by its raised card and the ring").

### Section blocks (Moltenterm, MOLTENTERM-PATCH #2611)

- A titled group of controls or information is a `SectionBlock` (`frontend/moltenterm-shell/suite/suite.tsx`): the label chip on its top border, an icon tile on its corner, an optional scope pill. Never draw a card of your own for it.
- Its icon tile is the app's one brass tile (the companion's recipe: the heat scale's running colour over the surfaces, no new colour). It is written once, as the `--df-tile-edge`, `--df-tile-from`, `--df-tile-to` and `--df-tile-fg` slots in `frontend/moltenterm-shell/tokens.css`, in both themes; `.df-icon-tile` (every block's, the companion's included) and `.mt-icon-tile` paint from those slots and nothing else. Write no colour of your own on a tile, and give a new tile the slots. The label chips stay grey: orange marks actions only.
- The tile hangs out of its block's corner by `--df-tile-overhang` (derived from `--df-tile-offset`). The surface that hosts blocks (a popover, a dialog body, a page) takes the class `df-tile-room`, which pads its sides by that overhang plus `--df-tile-room` (its own breathing room, 12 px by default): never a bare `px-*` that happens to fit, which a bigger tile would bite through.
- The line is one component for every block: `BlockLine` draws it (with `BlockBar` and `BlockTabs`), and no block draws a line of its own. The tile, the chip and the holes that the line cuts round its items sit on a line with no notch; the companion's block (`CompanionBlock`) is the suite's block, so no surface copies the block, tile, chip or count recipe into its stylesheet (`build/companion-suite-block.test.ts`). Geometry, bar and companion detail: `frontend/moltenterm-shell/suite/suite-language.md`, "Block line, tiles, selection and buttons".
- A block that stands for a state, the Project's "In progress" band, carries `data-tile-heat="running|waiting|blocked"`: its tile is the same recipe over that state of the heat scale (`--df-tile-heat`, set in `tokens.css`), never a colour of the block's own. Its line and its chip's text take the same heat through `--df-tile-heat`.
- `frontend/moltenterm-shell/build/section-block-tile.test.ts` guards the rule: it fails when a stylesheet recolours a tile, when the recipe is written twice, when a component draws a tile of its own, when a component other than the band carries a heat, and when a listed host loses its room.
- A section that folds is `collapsible` (MOLTENTERM-PATCH #2641): `SectionBlock collapsible open onToggle`, the label chip is the toggle and a folded block keeps its line only. A list in a block is `BlockRows` (never `border-b last:border-b-0`), a sub-heading is a `GroupHeader` (`band` over a group of rows, `label` over cards), and a block whose body opens on rows or a band opens with a `summary` line, never rows or a band glued to the line. `frontend/moltenterm-shell/build/section-recipes.test.ts` guards it.

### Small labels (Moltenterm, MOLTENTERM-PATCH #2645)

- A state mark, a count on an icon, a short label and a banner are `StatusDot` (in the app `StateMark`), `CountBadge`, `Tag` and `Callout` (`frontend/moltenterm-shell/suite/labels.tsx`), never a recipe written again in a surface. `suite/suite-language.md` gives each one's states and tones; a call site picks the state by its meaning, and orange marks only what pushes a choice.
- `frontend/moltenterm-shell/build/small-labels.test.ts` fails when a surface draws a dot, a count badge, a tag or a banner by hand again.

### No frame inside a frame (Moltenterm, MOLTENTERM-PATCH #2753, #2760)

- A surface that is framed already (a `SectionBlock`, a dialog, a popover, a panel's card) holds flat content: rows divided by the block's hairlines (`BlockRows`), groups headed by `GroupHeader`, never another bordered, rounded box. A thing that needs a place in a block is a row of it (`px-4 py-2.5`, its state told by the rail on its left), not a card.
- A button, an input, a `Tag`, a `CountBadge`, a key, a swatch or tile of a fixed size, an image or a drawing, a code well (monospace) and a surface that floats keep their own outline: that is not a frame. A component that stands on a page's ground may be a card, and takes `inBlock` for the flat form.
- A `Callout` (a banner tinted by its state) is a box on a page's ground only: inside a block, a popover or a confirm it is a flat row with a rail (`suite/labels.css`), so a caller writes `<Callout>` and never a tinted box of its own.
- `frontend/moltenterm-shell/build/no-frame-in-frame.test.ts` fails when a component or a stylesheet draws a bordered, rounded box of its own, with the reasoned allow-lists (`Allowed`, `AllowedCss`). `suite/suite-language.md`, "No frame inside a frame", has the rest.

### Panel bars, group heads and tiles (Moltenterm, MOLTENTERM-PATCH #2656)

- `PanelToolbar`, `GroupHeader` and `OptionTile` (`suite/`) draw them; a chosen tile carries the liseré. See `suite/suite-language.md`; `build/panel-surfaces.test.ts` guards it.

### CI/CD kit pieces (Moltenterm, MOLTENTERM-PATCH #2694)

- A tool of a block's bar is a `BarTool` (the companion's `BlockTool` is one), a bar of tools fits its line by itself (`BlockBar`: place icons first, then labels from the right, then icons only), a run's steps are a `StepBar` (folded) and a `StepTimeline` (unfolded), a group of rows is headed by `GroupHeader form="band"`, a panel's tabs shrink to icons with `SegmentedControl compact`, and a job or an action row is a `FactRow`. Never drawn again in a surface; the kit reads only `--df-*` slots and takes its words through props. See `suite/suite-language.md`, "The CI/CD kit pieces"; `build/panel-surfaces.test.ts` and `build/section-block-tile.test.ts` guard it.

### No raw colours: veil, sink and weights (Moltenterm, MOLTENTERM-PATCH #2647)

- A hover, a selection, a chip, an inset, a fill or a fade over the app's own surfaces is the theme's veil (`--mt-veil`, raises) or sink (`--mt-sink`, lowers): `bg-veil/5`, `border-veil/10`, `bg-sink/30` in Tailwind, `color-mix(in srgb, var(--mt-veil) 10%, transparent)` in CSS. They turn around in the light theme. Never `bg-white/5`, `bg-black/30`, `rgb(0 0 0 / 0.4)` or `rgba(255, 255, 255, 0.2)`.
- A shadow (a drop shadow, a ring that outlines a dot, the fade on a pulled edge) is the shade (`--mt-shade`) or an elevation (`--mt-shadow-e*`), never the sink, which stays pale in light (#2703).
- White and black that never follow the theme (the end a tint is mixed towards, the light of a scene) are `--mt-white` and `--mt-black`. Brokk's workshop and screen are lit scenes, the same in every theme: they read the `--mt-scene-*` and `--mt-forge-*` tokens of `tokens.css`. A new colour is a token there first.
- A weight is a token: `--mt-weight-regular`, `--mt-weight-medium`, `--mt-weight-semibold` in CSS and in a style (`font-normal`, `font-medium`, `font-semibold` in Tailwind), never `font-weight: 600` or `font-[600]`.
- `frontend/moltenterm-shell/build/token-lint.test.ts` fails on a raw colour (`rgb()`, `rgba()`, `hsl()`, a bare `white` or `black`, a Tailwind white or black with an alpha) and on a literal weight outside a token definition in a theme scope (`:root`, `:where(.df-light)`). The few that cannot be tokens (a canvas, a 3D scene, a literal a test reads) are in `ColourDataFiles` and `ColourExceptions` of `build/token-lint.ts`, each with its reason: a new entry needs one as good.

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

- A hover text is `data-tip="…"` on the element, never a native `title` (a different look, delay and no description for assistive technology), and one `TipHost` draws it. `data-tip` names nothing: an icon-only control also takes an `aria-label`. A tip that holds a link or a button is `useInteractiveTip`, and no tooltip is drawn of your own. Accents, placement, anchor and the rest: `frontend/moltenterm-shell/suite/suite-language.md`, "Tips".
- `frontend/moltenterm-shell/build/tooltips.test.ts` guards it, Wave's own code (`frontend/app`, `builder`, `layout`) included: there is no Wave `Tooltip` element.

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

- No wall-clock assertions, no fixed sleeps, cleanup after background work, top-level vitest imports, and the proof before a test is called fixed: the rules are in `AGENTS.md`, "Load-proof tests" (the one copy, with its examples).

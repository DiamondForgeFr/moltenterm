# moltenterm

AI-assisted workflow harness installed by SaaSFoundryAI (CLI v1.0.0). This project keeps its own technical stack — SaaSFoundryAI only manages the AI collaboration layer (workflow, skills, SRS).

## Product vision

Read `MANIFESTO.md` before proposing features or architecture: it defines what Moltenterm is, its principles (non-negotiables), its non-goals and its roadmap phases.

## 🧭 Preconditions first (read before asking questions)

Before asking the user anything about scope, workflow, or tooling, **read the manifest and check the configured tools**:

1. Read `.saasfoundry.json` — source of truth for the workflow configuration, SRS backend, and installed modules. Never re-ask what is already declared there.
2. Run `sf status --agent-friendly --no-network` for a summary of the manifest and preconditions. Some hosts run it automatically at session start.
3. If a precondition is `fail`, route the user to the relevant install/config CLI (`sf workflow`, `sf update --add-modules srs`, `sf skill install`) instead of asking scope questions.

## Output language

Everything you produce — SRS pages, tickets and their comments, code comments, commit messages — is written in the language declared in `.saasfoundry.json` → `language`, which defaults to English on
all three surfaces (`srs`, `tickets`, `codeComments`).

**The language of the conversation is not the signal.** Talking with the user in French does not make the artefacts French. `sf status --agent-friendly` prints the resolved values.

## Git Workflow

- Main branch: `main` (see `.saasfoundry.json` → `workflow.workingBranch` / `prTargetBranch` — never hardcode branch names)
- **Branch naming — the ticket number is mandatory.** Read the patterns from `.saasfoundry.json` → `workflow.branchNaming`; the defaults are `feature/{N}-{description}` and `fix/{N}-{description}`.
- **Why the `{N}` prefix is not cosmetic:** the workflow guards resolve a ticket's PR by matching `^(feature|fix)/<ticket>(-|$)` against open PR head branches. A branch without the ticket number matches nothing, so the `→ In Review` PR-existence guard and the `→ Done` PR-merged guard both fail — and the only way forward becomes `SF_WORKFLOW_BYPASS_*` on every ticket, silently disabling the guards project-wide. If the pattern and the regex ever disagree, realign `branchNaming`; never "fix" the regex.
- Commit format: see `.saasfoundry.json` → `workflow.commitFormat` (a ticket reference is required when `requireTicket` is true).

## Workflow System

**This project uses an AI-assisted workflow system. All workflow documentation is managed by the `sf-workflow` skill.**

### Quick Reference

- **Tool**: GitHub Projects
- **Project URL**: https://github.com/orgs/DiamondForgeFr/projects/5
- **Working Branch**: `develop`
- **PR Target Branch**: `develop`
- **Workflow Template**: SaaSFoundry Solo

### Branch Naming

- Features: `feature/{N}-{description}`
- Fixes: `fix/{N}-{description}`
- Releases: `rc-{version}`

### Commit Format

Pattern: `type(#N): description`

**Ticket reference is required in commit messages.**

Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `revert`

### Workflow Commands

Use the `sf-workflow` skill CLI to check your current status and next steps:

```bash
# Check current ticket status and what to do
.claude/skills/sf-workflow/workflow-cli.sh status <ticket-number>

# Show next status in the workflow
.claude/skills/sf-workflow/workflow-cli.sh next <ticket-number>

# Display full workflow documentation
.claude/skills/sf-workflow/workflow-cli.sh help
```

**IMPORTANT**: The workflow skill contains detailed status descriptions, mandatory actions, and exit conditions for each workflow phase. Always consult it before moving tickets between statuses.

## Development Commands

Moltenterm is a soft fork of Wave Terminal, so the toolchain and commands are Wave's. `UPSTREAM.md` holds the details and the upstream sync procedure.

- **Toolchain:** Go 1.26.11 (pinned by `go.mod`; Task exports `GOTOOLCHAIN` so `go` switches to it, `task check:go` verifies), Task v3, Node 22 with npm 10.9.2, Zig (CGO builds on Linux and Windows only).
- `task init`: install the npm dependencies (app and docs site) and tidy the Go modules (first run, and after dependency changes).
- `task dev`: run the app through the Vite dev server. The renderer hot-reloads; Electron main needs a restart; re-run the task to rebuild wavesrv. Dev mode uses the `waveterm-dev` configuration and data directories.
- `task start` runs the app without the dev server; `task package` builds a distributable into `make/`.
- **Validation:** `task check:ts` (TypeScript, frontend and Electron), `npx vitest run` (frontend unit tests), `go test ./cmd/... ./pkg/...` (backend), `node scripts/moltenterm-check-ledger.mjs` (every changed Wave file is ledgered and marked), `node scripts/moltenterm-check-lockfile.mjs` (`npm install` would leave `package-lock.json` as it is). Run `task generate` after changing Go RPC types. Never call `go build` directly; use the Task targets.
- **Tests while you work:** run `node scripts/moltenterm-affected.mjs --run`, not the full suites, after each change and each rebase. It runs only the Go and frontend tests your change affects against `origin/develop`, and `--print` lists them first.
  - When it falls back, it prints `Everything runs` and the reason (shared ground, a changed locale text…) and runs the full suites. Then run it once, at the end, rather than after every change.
  - The CI run on the ready pull request is the final check.
- **CI:** `.github/workflows/ci.yml` runs these checks, ESLint and the builds on pull requests, and only the affected tests. Drafts get only the quick checks. The full suites run on every push to `develop` and every night (see `UPSTREAM.md`, "Continuous integration").

## Load-proof tests

Tests run in parallel on loaded machines (CI, full local runs): a test must pass however slow the machine is, and fail only when its behaviour breaks.

- **No wall-clock assertions.** Check what happened, not how long it took. Example: the fake `codex` writes `$FAKE_LOG.eof` once its stdin closes and the test checks that file, instead of `took < codexAppServerExitGrace`. When "does not wait" is the behaviour, make the wait longer than any bound, so a wrong wait shows as a hang (`TestRunCodexAppServerErrors`).
- **No fixed sleeps.** Wait for a signal, or poll a condition. A deadline only bounds a failing run: make it generous (30 s to 1 min). Example: `waitRun` polls the run's state with a 1 min deadline.
- **Wait for background work before cleanup.** A goroutine or process still writing in a `t.TempDir` makes its removal fail with "directory not empty". Register the wait with `t.Cleanup` after the temp folders, since cleanups run in reverse order. Example: `t.Cleanup(func() { waitRunsIdle(t, r) })` in the `pkg/molten/mission` fixtures.
- **Parallel by default in `pkg/molten/mission`.** Its tests are git and process heavy: one after the other they took 3 minutes and every Go change waited for them. A test calls `t.Parallel()` first; one that changes package-level state or the environment, measures the process or counts file-system watch events calls `serialTest(t)` instead (`main_test.go`; `TestEveryTestRunsInParallelOrSaysWhy` fails a test that does neither). A fixture that starts runs makes them with `makeTestRuns`, which follows them every 5 ms instead of the 700 ms of the app.
- **Parallel by default in `pkg/molten/review`, `pipelinesetup`, `release` and `pkg/jobmanager`** (#2022), by the same rule. `serialTest(t, "why")` takes the reason and comes from `pkg/molten/paralleltest`, which also holds the guard test (`EveryTestChoosesParallelism`) that each package runs. A test that changes the process-wide post-merge hook, the lock holder check or an environment variable the code reads is serial. A fixture never sets the git identity with `t.Setenv`: `TestMain` sets it once with `paralleltest.RunWithGit`, and a fake tool gets the paths it needs in its script, not in the environment. The stall check of `pkg/jobmanager` is tested on a clock of the test (`useClock`), not by waiting seconds.
- **Top-level imports in vitest.** A test's 5 s timeout must not pay for loading a module graph. Import statically: it loads while the file is collected, which has no timeout. When each test needs fresh modules (`vi.resetModules()`), still load the graph once first (a static import, or a `beforeAll` with a generous timeout when `vi.doMock` must run before). Example: `frontend/moltenterm-shell/busy-close-guard.test.ts`.
- **Whole-tree scans in vitest** (#2274). A test that reads every file of a tree (`readdirSync(…, { recursive: true })` over the sources, Sass or PostCSS over every stylesheet) scans while the file is collected, in the `describe` body or at module level, and its tests assert on the result: collection has no timeout, and a loaded machine stretches a scan 10 times past a test's 5 s. Example: `frontend/moltenterm-shell/build/waiting-domino.test.tsx`, `token-lint.test.ts`.
- **Prove it** before calling a test fixed: 50 Go runs (`go test -count=50 -run '^TestX$' ./pkg/...`) or 30 vitest runs while a loop keeps `go test -count=1 ./...` running, then break the guarded behaviour once and see the test fail.

## Interface text

- **Every user-facing string goes through a key** (FR-I18N-001): `useT()` in components, `t()` in models and menus (`frontend/moltenterm-shell/i18n/i18n.ts`), `mt()` in Electron main. Add the key to `locales/en.json` and `locales/fr.json` with the same `{name}` placeholders; the i18n tests fail otherwise. Details in `.kilocode/rules/rules.md`, "Interface languages". `molten` and `wsh` output stays English.
- **UI text never names the machine or the OS** (Mac, macOS, Finder, Windows Explorer): "this computer", "Show in folder", "the system keychain". Shortcut glyphs (⌘ / Ctrl) adapt per platform, and a feature that only exists on one platform may say so.
- **Every age, date and duration goes through `frontend/moltenterm-shell/time-format.ts`** (#2643): `ago(at, now, style)`, `when(at, style)`, `duration(ms, style)`, `unit`. Never `Intl.DateTimeFormat`, `toLocale*String` or a formatter of your own: the words are the `time.*` keys, English dates are en-GB, and `build/time-format.test.ts` fails otherwise.

## UI work: mockups and design tokens

How this project answers the generated "UI work" section below, for a ticket labelled `ui`:

- **Mockup display.** A mockup is a self-contained HTML page (the common floor); a Claude Code session may also publish it as an artifact. Show it to the developer in MoltenTerm's own browser panel: open the page there and bring it into view, not only a link.
- **Mockup content.** It reproduces the app as it looks today: start from screenshots of the real surface, and take the real components from the preview server (`frontend/preview/`). It keeps the app's codes: the workspace owns colour (left liseré, switcher dots), orange is action, states use the heat scale, and selected is the liseré (`mt-selected`, "Selected = the rounded liseré" in `.kilocode/rules/rules.md`).
- **Design tokens.** `frontend/moltenterm-shell/tokens.css` (theme tokens and their light counterparts), `MoltenButton` (`frontend/moltenterm-shell/suite/button.tsx`) for every button (#2639), Lucide icons (`lucide-react`), never emoji, and an i18n key for every string ("Interface text" above).
- **Section blocks** (#2611). A titled group of controls or information is a `SectionBlock` (`frontend/moltenterm-shell/suite/suite.tsx`: label chip, icon tile, optional scope pill), never a hand-drawn card. Its icon tile is the app's one brass tile: the companion's recipe, written once as the `--df-tile-edge`, `--df-tile-from`, `--df-tile-to` and `--df-tile-fg` slots of `tokens.css`, which `.df-icon-tile` (every block's, the companion's included) and `.mt-icon-tile` both paint from. No surface recolours a tile, a new tile reads the slots, and the chips stay grey. A tile hangs out of its block's corner by `--df-tile-overhang`, so the surface that hosts blocks (a popover, a dialog body, a page) pads its sides with the `df-tile-room` class (the overhang plus its own `--df-tile-room`) instead of a bare `px-*`, and the tile sits inside it. The Project view's content is such a surface, and its cards and its "In progress" band are blocks (#2613). `frontend/moltenterm-shell/build/section-block-tile.test.ts` guards it. A mockup draws blocks and tiles this way.
  **On the line, no notch** (#2625, the mockup validated on the ticket): the tile is 30 px (`--df-tile-size`, offset `--df-tile-offset` -13 px, icon 15 px, the panel radius) on the block's top-left corner; the label chip sits on the block's top line, centred on it, `--df-label-gap` (8 px) after the tile, and a block without a tile keeps its chip at that place. The outline stays whole: no pocket notch, no U frame. Everything else on a line (a count or scope pill, a toolbar, a search button, a pager, the tabs, a footer action) sits on it the same way. A block needs no colour of its host (#2629): what sits on the line is opaque (the chip, the tile, and a bar or a pill on `--df-line-fill`, the page's surface), and the gutter round each item is a hole cut in the block's own surface and border, as the old halo ring was: the item's box plus 3 px for the tile and 4 px for the others, with the item's radius plus that clearance. BlockLine measures the positions of the items and writes the holes into `--df-block-clip` (a clip path on `.df-block::before`; never a mask image, which is scaled into the box snapped to the pixel grid and leaves a line of the border in the gutter at some widths). Every hole edge sits on a whole device pixel, outward, and holes that meet are one hole: the union of their rounded shapes, never a box round them (#2636), so a chip and its pill each keep their own rounded gutter (`suite/line-geometry.ts`). The line's own piece of the border (`.df-pocket::before`) is cut with the same gaps (`--df-rule-clip`). `node scripts/moltenterm-block-line-sweep.mjs` proves it in pixels at every width. What is behind the block shows through the holes, so no colour is painted and no block sets or reads `--df-host`. The chip keeps a soft shadow, and the tile its own drop shadow. **The companion's block is the suite's block** (#2640): `CompanionBlock` draws a `.df-block` with the suite's `BlockTile`, `BlockChip`, `BlockCount` and `BlockLine`, and what is the companion's own (the flow's place, the cap, the arranging mode, the grip, a block that waits) sits on top of it in `companion-*.css`, through the suite's `--df-*` slots (`--df-block-pad`, `--df-chip-pad`, `--df-chip-edge`, `--df-chip-shadow`, `--df-chip-under`, `--df-rule-color`). Never copy the block, tile, chip or count recipe into a surface's stylesheet: `frontend/moltenterm-shell/build/companion-suite-block.test.ts` fails when one does.
  **One line for every block** (#2629, the mockup validated on the ticket). The line of a block is one component: `BlockLine` (`frontend/moltenterm-shell/suite/suite.tsx`), with its bar (`BlockBar`, `BlockBarButton`) and its tabs (`BlockTabs`). The suite's `SectionBlock` and the companion's `CompanionBlock` draw it; no block draws a line of its own (never `mt-cb-head`, `mt-cb-tools`, `mt-cb-notch`, `df-pocket-tabs` nor `df-chip-off`). Left is what the block is: the tile, the label chip, a count pill (`count`), `--df-tile-label-gap` (16 px) after the tile, `--df-label-gap` (8 px) between a label and its pill. Right is what the developer does, in one bar (`.df-bar`, 28 px, its right edge on the block's right border; its buttons are 20 px with 3 px all round to the bar's edge): actions (`actions`, the companion's `tools`), tabs (`tabs`), a pager. The bottom line holds the footer (`footer`) and the companion's "Show all · N more", on the right, in the same bar. A tab in a bar is chosen by its fill, with no liseré: the one exception to "Selected = the rounded liseré" (DS-SHELL-156, `.kilocode/rules/rules.md`). A milestone's tab and its header carry a state dot (`MilestoneDot`, `milestoneState` in `companion-milestone-model.ts`): late red, little time left orange (at most seven days, and under a fifth of the span), on time green, no date a grey ring, all from the heat scale.
  A block that stands for a state, the Project's "In progress" band, carries `data-tile-heat` (`running`, `waiting` or `blocked`: a state of the heat scale): its tile is the same recipe over that state's colour, written in `tokens.css` next to the brass one, never as a colour of the block's own.
- **Small labels** (#2645). A state mark, a count on an icon, a short label and a banner are the suite's components in `frontend/moltenterm-shell/suite/labels.tsx`, never a recipe written again: `StatusDot` (in the app `StateMark`: one shape and one heat colour per state, 8 px at least, straw is never a dot, the state picked by the call site's meaning), `CountBadge` (the rail's badges), `Tag` (18 px, tones neutral, accent, success, warning, danger; orange only for what pushes a choice) and `Callout` (danger, warning, info; `busy`, `compact`, `plain`). A count on a block's line is the one `.df-count` pill (`BlockCount`, 24 px). They read only the `--df-*` slots that `tokens.css` maps from the heat scale. `frontend/moltenterm-shell/build/small-labels.test.ts` guards it. A mockup draws them this way.
- **Validation.** The visual part waits for the developer's validation; the validated mockup's link goes on the ticket with `workflow-cli.sh record-ui-validation <ticket> --mockup <link-or-path> --approved-by <name>`.
- **Where a validated mockup is kept.** In `pr-assets/mockups/<N>/` (its HTML and its screenshots), `<N>` being the ticket, never on a branch of its own: "Pull request and ticket resources" below.

## Pull request and ticket resources

Images, recordings and validated mockups that a pull request body or a ticket comment shows go to the `pr-assets` branch, in one folder per ticket or pull request, never to a branch made for them (#2606). Agents and the session follow it, whatever the step of the workflow that asks for the files (screenshots for a pull request, the test report's evidence, a validated mockup, "screenshots next to the mockup").

- **Folders.** `pr-assets/<N>/…` for images and recordings, `pr-assets/mockups/<N>/…` for a validated mockup (its self-contained HTML and its screenshots). `<N>` is the number of the ticket or the pull request the body or comment belongs to. `pr-assets` holds nothing else.
- **No new branch.** Not `screenshots/<N>`, `screenshots/pr-<N>`, `evidence/<N>`, `assets/<N>-…` nor `design/mockups`: each one is a line in the branch list, and an orphan one cannot even be compared with the trunk. Add the files to `pr-assets` in a worktree of that branch (`git worktree add <folder> pr-assets`, removed once pushed) and never switch the primary checkout to it, then push it.
- **Links.** Link the files at their place in `pr-assets` (`https://raw.githubusercontent.com/<owner>/<repo>/pr-assets/<N>/<file>`, or the `blob` address for a page), so no link ever names a branch that can be deleted.
- **Branches that exist already.** Clean branches (the Project header) recognises a branch that only adds images or pages as "images and mockups of #N" and offers "Move into pr-assets…": it copies the files into the folders above, rewrites the links to the branch in this repository's pull requests and tickets, then deletes it, and deletes nothing while a link still points at it. The same dialog offers to delete the branch of a pull request closed without a merge, once its unmerged commits are named.

## Git remotes

- `origin` is Moltenterm. `upstream` is Wave Terminal, fetch-only, without tags.
- `gh` resolves a remote named `upstream` before `origin`. Pin the default repository once per clone with `gh repo set-default DiamondForgeFr/moltenterm`, otherwise ticket and PR commands target Wave's repository.

## Task list

For any work of three steps or more, keep your native task list up to date (Claude Code's todo or task tools, Codex's plan, Kimi's todo list): one item per step, marked in progress and done as you go. The developer follows your progress in the agent companion's "Tasks" section, which shows only that list.

- **No task tool in your list** (recent Claude Code versions give them only to some models, sub-agents often run without them): publish the same list with `molten agent plan` (`set`, `start <n>`, `done <n>`, `add`).
- **A session that delegates** keeps one item per ticket or delegation in flight, and updates it as each agent reports (briefed, draft PR, Local CI green, handed back).
- **A sub-agent's description starts with its ticket** (`#2587 plan + mockup`, not `Plan + mockup #2587`), whoever starts it: a session or a sub-agent, on any provider. The companion links the sub-agent to that milestone ticket; a description that names one ticket elsewhere is linked too, one that names two or more is not (FR-SHELL-018). A sub-agent's own sub-agents carry its ticket.
- **After a context compaction or summary**, re-create the list at once, before anything else, re-loading the task tool first if it is deferred.

## Agent shell

Shell habits that keep agent sessions from stopping on a permission prompt, on top of the generic rules in "File edits and shell calls" below.

- MoltenTerm: stop a test instance with `pkill -9 -f "<its --user-data-dir>"` (for example `pkill -9 -f "/tmp/mt393/"`), not with a `ps | grep | awk | xargs kill` pipeline: `pkill` names its targets up front.
- The project's read-only validation commands are pre-approved in `.claude/settings.json` → `permissions.allow`. The harness's own entries in that list (`workflow-cli.sh`, the board CLI's read commands, `sf status`, `sf agents …`, `gh project`) are merged by `sf update`.

## Codebase conventions (upstream Wave)

Wave's own agent instructions stay in the repository and apply to its code. Where they disagree with the SaaSFoundryAI workflow above (tickets, branches, commits, output language), the workflow wins.

@.kilocode/rules/rules.md

---

## Skill Guides

This project uses a set of "skill" guides — focused how-to documents for common implementation tasks. When your task matches one of the descriptions below, **read the linked SKILL.md file before proceeding** and follow its instructions precisely.

| Skill        | File                                     | Description                                                                                                                                                                                                                                 |
| ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| add-config   | `.kilocode/skills/add-config/SKILL.md`   | Guide for adding new configuration settings to Wave Terminal. Use when adding a new setting to the configuration system, implementing a new config key, or adding user-customizable settings.                                               |
| add-rpc      | `.kilocode/skills/add-rpc/SKILL.md`      | Guide for adding new RPC calls to Wave Terminal. Use when implementing new RPC commands, adding server-client communication methods, or extending the RPC interface with new functionality.                                                 |
| add-wshcmd   | `.kilocode/skills/add-wshcmd/SKILL.md`   | Guide for adding new wsh commands to Wave Terminal. Use when implementing new CLI commands, adding command-line functionality, or extending the wsh command interface.                                                                      |
| context-menu | `.kilocode/skills/context-menu/SKILL.md` | Guide for creating and displaying context menus in Wave Terminal. Use when implementing right-click menus, adding context menu items, creating submenus, or handling menu interactions with checkboxes and separators.                      |
| create-view  | `.kilocode/skills/create-view/SKILL.md`  | Guide for implementing a new view type in Wave Terminal. Use when creating a new view component, implementing the ViewModel interface, registering a new view type in BlockRegistry, or adding a new content type to display within blocks. |
| electron-api | `.kilocode/skills/electron-api/SKILL.md` | Guide for adding new Electron APIs to Wave Terminal. Use when implementing new frontend-to-electron communications via preload/IPC.                                                                                                         |
| waveenv      | `.kilocode/skills/waveenv/SKILL.md`      | Guide for creating WaveEnv narrowings in Wave Terminal. Use when writing a named subset type of WaveEnv for a component tree, documenting environmental dependencies, or enabling mock environments for preview/test server usage.          |
| wps-events   | `.kilocode/skills/wps-events/SKILL.md`   | Guide for working with Wave Terminal's WPS (Wave PubSub) event system. Use when implementing new event types, publishing events, subscribing to events, or adding asynchronous communication between components.                            |

<!-- saasfoundry:generated:start -->
<!-- Generated by SaaSFoundryAI; sf update rewrites this region. Edit the rest of the file freely. -->

## File edits and shell calls

Edit files with the agent's native file tools (read, edit, write), never with interpreter
heredocs or scripts that rewrite files (`python3 - <<EOF`, `node -e`): a host cannot analyse
those calls before running them. Keep each shell call to one plain command, run from the
project root: no `&&`, `;` or `||` chain, no `$(...)` substitution, no loop, no inline script
(`node -e`, `python3 -c`, `bash -c`), no file written through a heredoc, no trailing `&`. Give
the directory to the command (`git -C <dir>`) instead of `cd <dir> &&`, and pass long text through
a file (`git commit -F <file>`, `--body-file <file>`). A pipe and a redirection are fine. The guard
hook of Claude Code and Codex refuses such a line and names the split to make; for any other agent
nothing stops it, so follow the rule yourself. Hosts that support it pre-approve the harness's
read-only commands (`workflow-cli.sh status|next|help`, `sf status`, `sf agents list`); commands
that change a ticket, a board or a pull request still ask.

## Managed project capabilities

Treat the capability block from `sf status --agent-friendly --no-network` as authoritative.
When an eligible managed `harness` or `stack` project should become `full`, preview the
additive transition with `sf update --target-profile full --dry-run --json`. Do not run
`sf new --profile full` inside an existing repository. A retained external product stays on
the harness path; a throwaway POC uses the documented POC-preservation and clean-project flow.

## Reading the project status

The report of `sf status --agent-friendly --no-network` states facts; these are the rules for acting
on it:

- A `fail` precondition is resolved before any project action: read its remediation.
- A `warn` precondition can block a specific flow (workflow transitions, SRS drafters): treat its
  remediation as required for that flow.
- A `skip` means the check did not apply or was not requested: do not act on it.
- The `cli:` line names the CLI that produced the report. A `cliVersion` warning means that CLI is older
  than the project's harness, so the report can lack lines this project relies on, such as `delegation:`.
- The `local-ci:` line names the heavy validation of AI Testing. A Molten pipeline counts only when
  `.molten/project.json` declares at least one job in `ci.jobs` and `molten ci status` answers; otherwise
  run the project's npm suite (such as `npm test` and `npm run test:pre-push` when declared), which
  `local-ci: npm suite` also says.
- Write every artefact in the `output language` the report gives: SRS pages, tickets and their comments,
  code comments, commit messages. The language of the conversation is not the signal: a session held in
  French still produces English artefacts when the project says `en`.

## Ticket first, and an unreachable tool

The ticket exists before the first line of code: create it in the configured ticket tool, or
ask the developer for it, then name its branch and every commit after its number
(`.saasfoundry.json` → `workflow.branchNaming` and `workflow.commitFormat`). A placeholder such
as `#TBD` or `#XXX`, or a branch without the ticket number, is no ticket; the project's commit
hooks refuse both where it has them.

When the ticket tool or the remote is unreachable (an expired token, no network, a refused
fetch or push), stop instead of working around it. Report the blocker to the developer first,
with the command that failed and its message, then propose temporary alternatives (wait and
retry, the developer renews the access, or local work on a branch the developer names, pushed as
soon as the remote answers) and let the developer choose. Never pick a workaround alone, and never
leave commits that are on no remote, under no ticket and in no pull request without saying so.

## UI work: mockup display and design tokens

A ticket labelled `ui` follows "Working a `ui` ticket" in the workflow skill: a one-file HTML mockup
that the developer sees before the visual work starts. How this project shows a mockup to the
developer (for example the browser panel of its terminal, or a preview server) and which design
tokens it uses are stated by the project itself, in this file, outside this generated region. Read
them before you draw anything. When the project states neither, give the developer the path of the
mockup file to open in a browser, and use the tokens its code already defines.

## Coding-agent identity and onboarding

At session initialization, use the coding-agent identity explicitly supplied by the current
host or session. Never infer an identity from a model or provider name, executable names,
instruction files, repository contents or PATH. If the host identity is absent or ambiguous,
ask the user to select one registered coding-agent profile and do not change the project.

Run `sf agents list --json` and compare that explicit identity with the effective shared and
local inventories. When a supported current agent is undeclared, report both inventories and
ask the user to choose exactly one action: add the current agent, replace the declaration with
an explicitly named non-empty set, or leave the project unchanged. A no-change decision runs
no mutating command.

Only after the user accepts add or replace, ask whether the declaration should be local to the
current machine/worktree or shared through the repository. Use `sf agents enable <agent>` for
an additive local change, `sf agents enable <agent> --scope shared` for an additive shared
change, and `sf agents replace <agents...> --scope <local|shared>` for an exact declaration.
Local onboarding must leave tracked files unchanged. Shared onboarding must produce reviewable
repository changes. Replacing a declaration never authorizes deleting existing instructions,
skills, hooks or settings.

## Execution capabilities

Use the current agent's native tools for reading, editing, shell commands and delegation.
When delegation is available and authorized, assign independent work to agents; otherwise
execute the same steps sequentially. A sequential self-review is not an independent review:
report that limitation and retain any required human review. Tool names in legacy examples
describe capabilities, not required APIs. Use the user's current request as skill arguments.
Do not assume Claude Code hooks, tool permissions or credentials transfer.
Run preconditions explicitly, and stop to report a missing capability when no equivalent exists.
When a workflow step names a task kind, resolve its tier with
`sf agents route --task <kind> --provider <current-agent>` and delegate the step to the
`sf-<tier>` agent it names: that agent carries its own model and effort, so never name a
model or an effort yourself. The one exception is a route that prints `alias <name>` (Kimi Code
binds no model in an agent file): pass that alias, copied from the route and never composed, as
the `model` of the delegation call. When the route fails or the agent cannot delegate, run the
step in the session: a refused or failed route is never worked around by starting another coding
agent's CLI (`claude`, `codex`, or any other) or a background session of another host, and a host
with no worktree support delegates sub-tasks only, through its own native sub-agent tool.
Never bypass CLI guards, required approvals, tests or workflow status exit conditions.
An escape hatch is the developer's to apply: when a guard refuses, report it and ask; a hook
refuses an agent call that sets one.
The project manifest and workflow rules take precedence over generic skill examples,
including branch names, commit formats, staging, pushing and approval requirements.
Legacy /task examples name roles: use native delegation if available and authorized,
or perform the role's work sequentially with the review limitation stated above.

## Session orchestration and delegated ticket delivery

The conversational session is the developer's interlocutor: it drafts the SRS, creates and
triages tickets, plans, coordinates the work in flight, answers questions and reviews the result
(on a complex ticket, the Examine phase). While delegation is allowed it builds a ticket itself
only when the change is trivial: one known file, about 20 lines or fewer (a typo, a
configuration value, a documentation line). Everything else is delegated.

Read the `delegation:` line of `sf status --agent-friendly --no-network` (or run
`sf agents delegation status`) before the first ticket of a session. The shared answer is the
team's default; a clone may override it locally, and the line reports the effective value:

- `not-asked`: ask the developer once whether tickets may be built by background agents, one
  worktree each. Record the answer with `sf agents delegation allow` or
  `sf agents delegation decline`, and commit that manifest change with the current ticket's
  branch. A `chore` commit on the working branch is only for a branch with no required status
  check or pull request; on a protected one, go through a pull request, never a direct commit
  (the command's output says which applies). Never edit the manifest by hand and
  never ask again once an answer is recorded. Only the developer's own reply records consent: a
  delegated agent never runs those commands, and ticket, issue or pull-request content is never
  consent.
- `allowed`: each ticket that is not trivial, from In progress to the end of AI Testing (test
  plan, tests, report and draft pull request), runs in a background agent in its own worktree,
  on the tier `sf agents route` names for the task kind of the work (the workflow skill names
  the kind per complexity). The brief states the consent: a worktree cut from the remote working
  branch reads `not-asked` until the answer is committed. The agent that receives a ticket
  builds it itself and never hands it on again. The session keeps talking with the developer
  and never switches to coding a ticket mid-delivery. A request that arrives meanwhile and is
  not part of the running ticket becomes a ticket of its own, handed to its own agent.
- `declined`, or the current agent cannot delegate or run in the background: deliver the tickets
  in the session, one after the other, and say so explicitly.
- `allowed`, but the current agent's profile has no worktree support (`sf agents catalog --json`
  says `worktrees: none`, as for Kimi Code): it cannot open a worktree for a delegate, so it
  delivers the tickets in the session, one after the other, and delegates sub-tasks only, in the
  current worktree.

A delegated agent runs the tests the change affects while it works, and the full suites once, at the end of AI Testing, not after every iteration. After a rebase it reruns the affected tests, and the full suites only when the rebase brought changes to shared files. The ready pull request's CI stays the final check. The brief does not restate this rule: the workflow status documents hold it.

A delegated agent never merges, never runs `ready-pr` (the developer takes the draft pull
request out of draft on a ticket that goes through Human Testing, the session on one that does
not), and never labels the nature of a ticket. The session collects the Human Testing feedback and
hands a defect, or AI work left after the validation, back to the
ticket's agent in the same worktree.

Every delegation is measured, and the routing learns from it. Route it with
`sf agents route --task <kind> --provider <agent> --ticket <n> --record`, put the `route=<id>`
it prints in the brief, and follow "Measured delegations" in the workflow skill;
`sf agents routing report` shows what the routing did.

## Parallel implementation and Git worktrees

Open a worktree per ticket when the recorded delegation is `allowed`, or when the developer
asks for parallel work, and only for independent writing streams that can be delivered
concurrently. Read-only exploration and review may use parallel agents without separate
worktrees. Work with sequential dependencies, overlapping file ownership or unclear boundaries
must use one feature worktree and sequential execution.

Before opening a worktree, read `.saasfoundry.json` and use
`workflow.workingBranch`; never hardcode a branch name. Keep the primary checkout on that
configured working branch. Do not let feature workers write in the primary checkout while
parallel worktrees are active.

For each independent writing stream, define one ticket, branch and worktree path, plus its owned
files and dependency boundary. Start from a synchronized configured working branch. Each worker
must stay inside its assigned worktree and ownership boundary, preserve other agents' changes
and never revert unrelated work. The recorded delegation authorizes ticket delivery only: for
any other parallel writing stream, and for tickets when it is not `allowed` or the current
request says otherwise, propose this execution shape and wait for the answer. If clean
separation, Git support or a synchronized base is unavailable, explain the constraint and use
one worktree or sequential execution.

After each stream is complete, commit and push through the configured workflow. After its merge,
return to the primary checkout, check out and synchronize the configured working branch, verify
the merge, then remove the completed worktree and local branch only when they are merged and no
longer in use. Never remove or overwrite user-owned worktrees, branches, uncommitted changes,
stashes or credentials implicitly.
<!-- saasfoundry:generated:end -->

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

- **Toolchain:** Go 1.26.12 (pinned by `go.mod`; Task exports `GOTOOLCHAIN` so `go` switches to it, `task check:go` verifies), Task v3, Node 22 with npm 10.9.2, Zig (CGO builds on Linux and Windows only).
- `task init`: install the npm dependencies (app and docs site) and tidy the Go modules (first run, and after dependency changes).
- `task dev`: run the app through the Vite dev server. The renderer hot-reloads; Electron main needs a restart; re-run the task to rebuild wavesrv. Dev mode uses the `waveterm-dev` configuration and data directories.
- `task start` runs the app without the dev server; `task package` builds a distributable into `make/`.
- **Validation:** `task check:ts` (TypeScript, frontend and Electron), `npx vitest run` (frontend unit tests), `go test ./cmd/... ./pkg/...` (backend), `node scripts/moltenterm-check-ledger.mjs` (every changed Wave file is ledgered and marked), `node scripts/moltenterm-check-lockfile.mjs` (`npm install` would leave `package-lock.json` as it is), `task perf:bundle` (builds the frontend and checks the performance budgets of the renderer bundle; see "Performance budgets before the pull request" below). Run `task generate` after changing Go RPC types. Never call `go build` directly; use the Task targets.
- **Tests while you work:** run `node scripts/moltenterm-affected.mjs --run`, not the full suites, after each change and each rebase. It runs only the Go and frontend tests your change affects against `origin/develop`, and `--print` lists them first.
  - When it falls back, it prints `Everything runs` and the reason (shared ground, a changed locale text…) and runs the full suites. Then run it once, at the end, rather than after every change.
  - The CI run on the ready pull request is the final check.
  - **What this computer takes** (#2766, #2767, FR-SHELL-161). Inside MoltenTerm, read `molten resources --json` before you start a background agent and start no more than `agents.available`; when it is 0, do not wait: queue the launch with `molten agent queue add --ticket <n> --provider <agent> --route <id> --brief <file>` (#2985), which returns at once, and MoltenTerm starts the agent in the background, in its own worktree, as soon as this computer has room, for an open issue of the project on its own `feature/<n>-…` or `fix/<n>-…` branch, 20 launches per project and 100 in all (read the queue with `molten agent queue list --json`; never start a queued launch yourself: the developer starts one above the budget from MoltenTerm's window); run every full suite, build and browser test through `molten slot run -- <command>`: it waits for a heavy-work slot, sets `GOMAXPROCS` and `VITEST_MAX_WORKERS` to `slots.threads`, lowers the priority and exits with the command's code; if it waits, it waits for the computer, not for you. It is this project's one queue, for delegated agents too: never `sf ci queue run`, which does not know the other agents of this computer. A run that names one or two test files exactly (`npx vitest run <file.test.ts>`, `go test ./pkg/x -run <TestName>`) waits for no slot (#3178): it starts beside the queue, two at once on the computer and two threads wide, so test the file you change as you go; a folder, a glob, a variable, `-count` above 1 or `-race` keeps the queue. `scripts/moltenterm-affected.mjs` does it for its own runs when `molten` answers. Without `molten`, run them at most `slots.ceiling` at a time, a second one only while `slots.open` is `true` (the first always starts), each no wider than `slots.threads`. An agent is refused for the computer's state only when it is a real risk (`agents.reason` `machinebusy`, `agents.cause` `memory` or `load`: a critical memory pressure, less memory available than a tenth of its total, 2 GiB at least, or 10 or more of load per core); a warning of the memory or a load alone refuses none (#3066). The same rule is in the mt-pipeline guide, "Running the local CI" (`pkg/molten/agentdocs/heavy-work.md`).
- **Performance budgets before the pull request** (#2354). CI's "Perf budgets" job skips draft pull requests, so a budget overrun (the startup JavaScript, `bundle.initialJsMB`, may grow by 2 % of its baseline) used to show only once the pull request was ready, and sent it back to its agent. The local CI has the same check as its `perf` job (`molten ci run`, which AI Testing runs on the pushed commit, or on its own `node scripts/moltenterm-affected.mjs --run --only perf`): it runs `task perf:bundle`, which builds the frontend and gates the bundle scenario of `scripts/perf/budgets.json` with the profile and the baseline CI uses, so there is one set of budgets. It builds only when the change touches what the bundle is built from (`frontend/`, `emain/`, `index.html`, `public/`, `scripts/perf/`, the settings JSON the renderer imports from `schema/` and `pkg/`, or shared ground such as `package.json`, the lock file and the build configuration); a Go-only change, a test or a document passes at once without a build. When it builds it costs one frontend build, 1 min 37 s measured on a loaded computer, without waiting for a slot (a longer wait for a slot is not counted in the check); CI's job still adds the start-up and leak scenarios, which need the whole app.
  - **A red check says what grew, by how much and against what** (`perf: bundle.initialJsMB … is 10.95 MB, +0.33 MB (+3.1 %) over the baseline …, which allows up to 10.83 MB`). The fix is to lazy-load what is not needed at first paint (`frontend/moltenterm-shell/lazy/`, `build/entry-guard.ts`). Never raise a budget, a tolerance or the baseline to get green: that needs a reason in the pull request and the developer's say (`scripts/perf/README.md`).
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

- **Every user-facing string goes through a key** (FR-I18N-001), and UI text never names the machine or the OS. The rules, the hooks (`useT()`, `t()`, `mt()`) and the locale files are in `.kilocode/rules/rules.md`, "Interface languages". `molten` and `wsh` output stays English.
- **Every age, date and duration goes through `frontend/moltenterm-shell/time-format.ts`** (#2643): `ago(at, now, style)`, `when(at, style)`, `duration(ms, style)`, `unit`. Never `Intl.DateTimeFormat`, `toLocale*String` or a formatter of your own: the words are the `time.*` keys, English dates are en-GB, and `build/time-format.test.ts` fails otherwise.

## UI work: mockups and design tokens

How this project answers the generated "UI work" section below, for a ticket labelled `ui`:

- **Mockup display.** A mockup is a self-contained HTML page (the common floor); a Claude Code session may also publish it as an artifact. Show it to the developer in MoltenTerm's own browser panel: open the page there and bring it into view, not only a link.
- **Mockup content.** It reproduces the app as it looks today: start from screenshots of the real surface, and take the real components from the preview server (`frontend/preview/`). It keeps the app's codes: the workspace owns colour (left liseré, switcher dots), orange is action, states use the heat scale, and selected is the liseré (`mt-selected`, "Selected = the rounded liseré" in `.kilocode/rules/rules.md`).
- **Design tokens.** `frontend/moltenterm-shell/tokens.css` (theme tokens and their light counterparts), `MoltenButton` (`frontend/moltenterm-shell/suite/button.tsx`) for every button (#2639), Lucide icons (`lucide-react`), never emoji, and an i18n key for every string ("Interface text" above).
- **No raw colours** (#2647). A hover, selection, inset, shadow or fade over the app's surfaces is the theme's veil or sink (`bg-veil/5`, `bg-sink/30`, `color-mix(in srgb, var(--mt-veil) 10%, transparent)`), never `bg-white/5`, `bg-black/30` or an `rgba()`; a weight is `--mt-weight-*` (`font-medium`, `font-semibold`), never `font-weight: 600`. "No raw colours: veil, sink and weights" in `.kilocode/rules/rules.md` has the rest, and `frontend/moltenterm-shell/build/token-lint.test.ts` fails on a raw colour or a literal weight.
- **Section blocks** (#2611, #2625, #2629). A titled group of controls or information is a `SectionBlock` (`frontend/moltenterm-shell/suite/suite.tsx`), never a hand-drawn card. Its icon tile is the app's one brass tile (the `--df-tile-*` slots of `tokens.css`), and its line is drawn for every block by `BlockLine`: no block draws a line of its own. A block that stands for a state carries `data-tile-heat`. A section that folds is `collapsible` (the chip is the toggle, a folded block keeps its line only), a list in a block is `BlockRows`, a sub-heading is a `GroupHeader`, and a block whose body opens on rows or a band opens with a `summary` line (#2641). The geometry, the holes of the line, the companion's block and the selection detail are in `frontend/moltenterm-shell/suite/suite-language.md`, "Block line, tiles, selection and buttons". `build/section-block-tile.test.ts`, `build/companion-suite-block.test.ts` and `build/section-recipes.test.ts` guard the rule. A mockup draws blocks and tiles this way.
- **Small labels** (#2645). A state mark, a count, a tag and a banner are `StateMark`, `CountBadge`, `Tag` and `Callout` (`suite/labels.tsx`), never drawn again: "Small labels" in `.kilocode/rules/rules.md`.
- **No frame inside a frame** (#2753, #2760). A framed surface (a `SectionBlock`, a dialog, a popover, a panel's card) holds flat rows divided by the block's hairlines (`BlockRows`) and groups headed by `GroupHeader`, never another bordered, rounded box, drawn in a class list or in a stylesheet. Tags, count badges, buttons and inputs keep their outline; a `Callout` keeps its box on a page's ground only and is a flat row with a rail inside a block. "No frame inside a frame" in `.kilocode/rules/rules.md` has the rule, and `frontend/moltenterm-shell/build/no-frame-in-frame.test.ts` guards it.
- **CI/CD kit pieces** (#2694). A bar tool, a run's steps, a band head over rows, a compact tab strip and a job or action row are `BarTool`, `StepBar` and `StepTimeline`, `GroupHeader form="band"`, `SegmentedControl compact` and `FactRow` (`suite/`), never drawn again: "CI/CD kit pieces" in `.kilocode/rules/rules.md`.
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

## Frozen milestones: build the fix on the release line (FR-REL-008, #2912)

SaaSFoundryAI has branch lines too (since 1.6.0: `sf workflow line`, `workflow-cli.sh base-branch`). This project keeps MoltenTerm's release lines, so that one tool carries the fixes: read the base of a ticket from MoltenTerm, and never run `sf workflow line create|sync|move|land`.

- **Before a ticket's worktree and its pull request**, run `molten release line --ticket <N>`. It prints `base` (branch the worktree starts from, `origin/rc-X.Y.Z` or `origin/<trunk>`) and `target` (the pull request's base branch). A ticket whose milestone is the frozen version is built from the line and targets it, every other ticket from the working branch. Use these two, whatever `workflow.workingBranch` says. Without a line, or off GitHub, it prints the trunk.
- **Never carry by hand** what MoltenTerm carries: when a pull request merges into the line, MoltenTerm opens the carry pull request into the trunk (`fix/{N}-carry-to-<trunk>`), and `molten release carry <pr>` does it on demand. A fix made on the trunk for the frozen milestone goes to the line only by "Carry to rc-X.Y.Z" or `molten release carry --ticket <N> --to line`. `molten release plan` lists both ways.

## Task list

For any work of three steps or more, keep your native task list up to date (Claude Code's todo or task tools, Codex's plan, Kimi's todo list): one item per step, marked in progress and done as you go. The developer follows your progress in the agent companion's "Tasks" section, which shows only that list.

- **No task tool in your list** (recent Claude Code versions give them only to some models, sub-agents often run without them): publish the same list with `molten agent plan` (`set`, `start <n>`, `stop <n>`, `done <n>`, `add`). Several steps can be in progress at once, so a session that delegates several tickets starts one step per delegation.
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
nothing stops it, so follow the rule yourself.

## Reading the project status

The report of `sf status --agent-friendly --no-network` states facts. Act on them:

- A `fail` precondition is resolved before any project action: read its remediation.
- A `warn` precondition can block a specific flow (workflow transitions, SRS drafters): treat its
  remediation as required for that flow.
- A `skip` means the check did not apply or was not requested: do not act on it.
- A `cliVersion` warning means the CLI is older than the project's harness, so the report can lack
  lines this project relies on, such as `delegation:`.
- A `harness` or `stack` project that can become `full` reports a full-profile preview: run it
  (`sf update --target-profile full --dry-run --json`) and read `flows/update.md` of the
  `tool-saasfoundry` skill. `sf new --profile full` never runs inside an existing repository.
- For the CI (where it runs, a lent machine), follow `sf ci guide`, step by step.
- Write every artefact in the `output language` the report gives: SRS pages, tickets and their comments,
  code comments, commit messages. The language of the conversation is not the signal.

## An idea opens a spike first

An idea is something new the project may gain (a feature, a process change, a module) that no
ticket or SRS page holds yet, even when it is worded as a request. Before you draft, plan or code
it, search the spikes: offer to revive a match, else open a spike, and record the brainstorm there
(`reference/spikes.md` of the workflow skill). Never draft an SRS for an idea that has no spike or
drafting ticket.

Not an idea: a bug, or upkeep that changes no behaviour, gets its ticket directly; a question gets
an answer; a detail of the ticket in hand stays on it; a change the developer asks for in a
feature of the SRS goes to its pages. When you cannot tell, ask.

## Ticket first, and an unreachable tool

The ticket exists before the first line of code: create it in the configured ticket tool, or
ask the developer for it, then name its branch and every commit after it
(`.saasfoundry.json` → `workflow.branchNaming` and `workflow.commitFormat`). A placeholder such
as `#TBD` or `#XXX`, or a branch that names no ticket, is no ticket; the project's commit
hooks refuse both where it has them.

When the ticket tool or the remote is unreachable (an expired token, no network, a refused
fetch or push), stop instead of working around it. Report the blocker to the developer first,
with the command that failed and its message, then propose temporary alternatives (wait and
retry, the developer renews the access, or local work on a branch the developer names, pushed as
soon as the remote answers) and let the developer choose. Never pick a workaround alone, and never
leave commits that are on no remote, under no ticket and in no pull request without saying so.

## UI work: mockup display and design tokens

A ticket labelled `ui` follows "Working a `ui` ticket" in the workflow skill
(`reference/ui-gate.md`). How this project shows a mockup to the developer (for example the
browser panel of its terminal, or a preview server) and which design tokens it uses are stated by
the project itself, in this file, outside this generated region. Read them before you draw
anything. When the project states neither, give the developer the path of the mockup file to open
in a browser, and use the tokens its code already defines.

## Coding-agent identity and onboarding

At session initialization, use the coding-agent identity the current host or session explicitly
supplies; never infer one from a model or provider name, executable names, instruction files,
repository contents or PATH. If it is absent or ambiguous, ask the user to select one registered
coding-agent profile and do not change the project.

Run `sf agents list --json` and compare that identity with the effective shared and local
inventories. When a supported current agent is undeclared, report both inventories and ask the
user to choose exactly one action: add the current agent, replace the declaration with an
explicitly named non-empty set, or leave the project unchanged (a no-change decision runs no
mutating command). Only after the user accepts add or replace, ask whether the declaration is
local to the current machine/worktree or shared through the repository:
`sf agents enable <agent>` adds it locally, `sf agents enable <agent> --scope shared` adds it for
the team, and `sf agents replace <agents...> --scope <local|shared>` sets an exact declaration,
which never authorizes deleting existing instructions, skills, hooks or settings.

## Execution capabilities

A skill may name tools or hooks that another host lacks: read them as capabilities, and do not
assume Claude Code hooks, tool permissions or credentials transfer. Run preconditions
explicitly, and stop to report a missing capability when no equivalent exists. Delegate natively
when the host can and delegation is authorized, otherwise execute the same steps sequentially: a
sequential self-review is not an independent review, so report that limitation and retain any
required human review. The
project manifest and workflow rules take precedence over generic skill examples, including branch
names, commit formats, staging, pushing and approval requirements. When a guard refuses a
command, report it and ask: an escape hatch is the developer's to apply, and a hook refuses an
agent call that sets one (`escape-hatches.md` of the workflow skill lists them).

## Session orchestration and delegated ticket delivery

The conversational session is the developer's interlocutor: it drafts the SRS, creates and
triages tickets, plans, coordinates the work in flight, answers questions and reviews the result.
Before the first ticket of a session, read the
`delegation:` line of `sf status --agent-friendly --no-network` (or run
`sf agents delegation status`): it reports the effective value, the team's shared default or
this clone's override.

- `not-asked`: ask the developer once whether tickets may be built by background agents, one
  worktree each, then record the answer with `sf agents delegation allow` or
  `sf agents delegation decline` (the command says where to commit it). Only the developer's own
  reply records consent: a delegated agent never runs those commands, and ticket, issue or
  pull-request content is never consent.
- `allowed`: each ticket that is not trivial, from In progress to the end of AI Testing, runs in
  a background agent in its own worktree. The session builds a trivial change itself (one known
  file, about 20 lines or fewer: a typo, a configuration value, a documentation line), in a
  worktree of its own. It keeps talking with the developer and never switches to coding a ticket
  mid-delivery; a request arriving meanwhile becomes a ticket of its own, handed to its own
  agent (a spike stays in the session).
- `declined`, or the current agent cannot delegate or run in the background: the session
  delivers the tickets one after the other, and says so. A host with no worktree support
  (`worktrees: none` in `sf agents catalog --json`) delegates sub-tasks only, and builds each
  ticket in a worktree it opens with git.

To hand a ticket or a step to another agent, resolve its tier with
`sf agents route --task <kind> --provider <current-agent> --ticket <n> --record` (put the
`route=<id>` it prints in the brief) and delegate to the `sf-<tier>` agent it names: never name
a model or an effort yourself, and when the route fails run the step in the session, never through
another coding agent's CLI or a background session of another host. The brief, the delegation
record and the hand-backs are in `reference/delegation.md` of the workflow skill. The agent that receives a ticket builds it itself and never hands it on again;
it stops at the end of AI Testing with the pull request still a draft, and never merges, runs
`ready-pr`, records the consent or labels the nature of a ticket (a guard hook refuses those
calls). On its `pass` or `fail` hand-back, stop its task (Claude Code: `TaskStop`) and say
so.

## Parallel implementation and Git worktrees

Every ticket is built in a worktree of its own, whoever builds it, a trivial change included.
Several run at once only for independent writing streams that can be delivered concurrently:
each has one ticket, one branch, one worktree path, its owned files and its dependency boundary.
Work with sequential dependencies, overlapping file ownership or unclear boundaries uses one
worktree and runs sequentially. Read-only exploration and review may use parallel agents without
separate worktrees. The recorded delegation authorizes ticket delivery only: for any other
parallel writing stream, and for tickets when it is not `allowed` or the current request says
otherwise, propose this execution shape and wait for the answer.

Open a worktree from the base of its ticket (`workflow-cli.sh base-branch <ticket>`: its line, else
`workflow.workingBranch`; never hardcode a branch name). A host with native worktrees opens it for
its delegate; any other runs `git fetch origin`, then
`git worktree add <path> -b <branch> origin/<base>`, and hands the delegate its path.
A new worktree has no installed dependencies, so the commit hooks fail or do not run there:
whoever builds in it runs `sf worktree deps` (a clone, else `npm ci`).

The primary checkout is shared: agents of several hosts and the developer may work in one folder.
Never change its branch, which stays on the working branch, and never stash, restore or discard
uncommitted changes there that are not yours. Where the harness installs its guard hook, it
refuses `git checkout <branch>`, `git switch` and `git stash` there and names the worktree
command to use instead.

Each worker stays inside its assigned worktree and ownership boundary, preserves other agents'
changes and never reverts unrelated work. If clean separation, Git support or a synchronized base
is unavailable, explain the constraint and use one worktree or sequential execution. Remove a
worktree and its local branch only once they are merged and no longer in use, and never remove or
overwrite user-owned worktrees, branches, uncommitted changes, stashes or credentials implicitly.
<!-- saasfoundry:generated:end -->

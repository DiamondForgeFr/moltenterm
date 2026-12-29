# Performance harness

`scripts/perf/` measures MoltenTerm the way the performance audit (#445) did, but repeatably: it launches the built
app in throwaway directories, runs scenarios, writes a JSON and Markdown report, and compares every metric with the
budgets in `budgets.json` and with a stored baseline (FR-PERF-006, NFR-PERF-001 to NFR-PERF-007).

## Commands

| Command            | What it does                                                                                  | Time    |
| ------------------ | --------------------------------------------------------------------------------------------- | ------- |
| `task perf`        | Builds the app (`build:backend`, `npm run build:prod`) and runs every scenario, full sampling | ~21 min |
| `task perf:quick`  | Same scenarios, fewer samples and shorter settles; good for iterating, not for a PR report    | ~8 min  |
| `task perf:ci`     | The CI subset (bundle, JS evaluated, start-up smoke, leaks), gated like CI                    | ~2 min  |
| `task perf:bundle` | Builds the frontend and checks the bundle budgets only                                        | ~2 min  |

Arguments after `--` go to `perf.mjs run`, for example `task perf -- --scenarios startup,session --out /tmp/before`.
Without building first: `node scripts/perf/perf.mjs run --profile full`.

**Run it with the session unlocked, the screen on and nobody at the keyboard** (#2857). With the session locked or
the display asleep, macOS reports every window as hidden, the app rests its views and nothing on screen can be
measured. So on macOS `run` reads both before it launches anything (the console's lock from `ioreg`, the display's sleep
from CoreGraphics, neither needs a permission) and exits 1 at once with the reason; it reads them again before each
scenario that opens a window, and stops there when the session got locked, keeping the finished scenarios in the
report, which is then marked `meta.notBaseline` and refused by `perf.mjs baseline`, `--force` or not. A scenario that
fails with "no tab view on screen" on a locked session gives the lock as its reason. For the time of the run,
`caffeinate -d -i -w <harness pid>` keeps the display awake and ends with the harness, Ctrl-C and a kill included; it
never unlocks anything. A state that cannot be read is said in one line and the run goes on; elsewhere than macOS and
on CI nothing is checked, and the `bundle` scenario alone, which opens no window, runs on a locked session.

| Option             | Meaning                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `--profile`        | `full` (default), `quick`, `ci` or `audit` (the packaged baseline, see "The packaged baseline" below)     |
| `--scenarios a,b`  | Subset of `bundle`, `startup`, `session`, `leaks`, `load`, `mods`, `working`, `transcripts`, `hiddenviews`, `webviews`, `restart`, `windowstates` |
| `--out dir`        | Report folder (default `dist/perf/<timestamp>-<profile>/`): `report.json`, `report.md`, trace              |
| `--gate ci\|local` | Exit 1 when a gated metric fails (or a scenario fails); without it the run only reports                    |
| `--baseline file`  | Compare with another report instead of the stored baseline (a "before" run, for instance)                  |
| `--tmp dir`        | Where the throwaway roots are created (default `/tmp`; keep it short, wavesrv's socket path is limited)    |
| `--keep`           | Keep the roots (logs, data) after the run for debugging; processes are still stopped                       |
| `--id name`        | Report id (default: the short commit, or `packaged-<version>` with `--executable`)                         |
| `--app checkout`   | Measure the build of another checkout (built, with its `node_modules`), e.g. a worktree of the base commit |
| `--executable app` | Measure a packaged build: `MoltenTerm.app` or its executable. See "Packaged builds" below                  |
| `--foreground`     | Launch without the background test mode (#495): the window may take the focus                              |
| `--window-states a,b` | `windowstates` only: a subset of `focused`, `unfocused`, `hidden`, `minimised` (default: all four)      |
| `--ax-minimise`    | `windowstates` on a packaged build: minimise its window through the Accessibility API (needs the permission) |

Other commands:

- `perf.mjs check <report.json> [--scope ci|local] [--baseline file] [--md out.md]` re-evaluates a report.
- `perf.mjs compare <a.json> <b.json>` compares two runs of the same build and flags each metric whose medians differ
  by more than the noise threshold (FR-PERF-006-AC3).
- `perf.mjs baseline <report.json> --id <name>` stores a report under `baselines/` and points `budgets.json` at it.

## Isolation and clean-up

Each scenario creates its own root, `/tmp/mtperf-XXXXXX`, with `data/` and `config/` passed as `MOLTENTERM_DATA_HOME`
and `MOLTENTERM_CONFIG_HOME` (`MOLTENTERM_HOME` points at a path that never exists, so a legacy home cannot be picked
up), free ports for `--remote-debugging-port` and the main process `--inspect`, `WAVETERM_NOCONFIRMQUIT=1` and
`MOLTENTERM_SKIP_ONBOARDING=1`. The root holds a marker file naming it; the harness refuses to launch on or delete a
directory without its marker, so it never touches the user's data, the dev instance (`moltenterm-dev`) or a gold.

The harness drives the dev build (`node_modules/electron` running the checkout), whose fuses are Electron's defaults,
through the main process's `--inspect`. A packaged app has `--inspect` off (#1975): `run --executable` measures it
through its renderers instead (see "Packaged builds"), and `scripts/moltenterm-qualify-packaged.mjs` qualifies it (see
`UPSTREAM.md`, "Packaged builds and Electron fuses"), with the same isolated root.

It stops only what it started: the Electron pid it spawned (only while that child has not exited, so a reused pid is
never hit), the process tree captured under it (a pid is killed only while it still runs the same command), and the
processes that run a binary from its root or carry its data directory in their environment (the detached `wsh` job
managers) with their descendants (durable shells). A process that only mentions the root in its arguments, such as a
`tail -f` of its log, is left alone. The busy processes of the load scenario are its own children and exit by
themselves if the harness dies. All of this runs in `finally` blocks, on exit, on Ctrl-C/SIGTERM/SIGHUP and on a
crash, then the root is deleted. If the harness itself is killed outright, the next run finds the roots whose marker
names a harness that no longer runs, stops their processes and removes them. A failing scenario is recorded in the
report and the next one still runs.

## Scenarios

| Scenario      | Measures                                                                                                                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bundle`      | `dist/frontend`: JS raw and gzip, CSS, and the JS `index.html` loads up front (entry script + modulepreloads)                                                                                                                                                                                                                                       |
| `startup`     | Fresh (cold) and warm launches: launch → wavesrv ready, Init Bare, wave-ready, first tab view init (from `waveapp.log`), JS evaluated by the visible tab view (CDP `Debugger.scriptParsed`)                                                                                                                                                         |
| `session`     | One instance: idle at 1 workspace (visible, then minimised; CPU, memory, renderer metrics and a short trace over CDP; spawns per minute from wavesrv counter), 5 creates, idle at 3 workspaces, relaunch, switches to never-visited (warm spare) and visited workspaces, idle at 6 workspaces with memory per tab view, deletes, create/delete race |
| `leaks`       | 4 creates and 4 deletes, then create/delete loops (views counted after 5, memory over 20; the `ci` profile runs 5): tab views left for deleted workspaces, memory growth per loop                                                                                                                                                                   |
| `load`        | Launch with N busy processes (12 in `full`): time to the first tab, and whether the window is left without a tab view                                                                                                                                                                                                                               |
| `mods`        | Idle CPU and memory with the built-in mods on and off (`molten/mods.json` disables `copy-box`); then 10 small user mods (a command and a 1 s timer each) against none, both at 6 workspaces (FR-PERF-014-AC1)                                                                                                                                       |
| `working`     | CPU with 3, then 10 agents working on the focused tab: the starter panels replaced by terminals whose shell is a script that only sleeps, each set to `working` through `moltenagentstateset`; the window reports itself focused (it never takes the focus)                                                                                         |
| `transcripts` | Agents at work on a project (#2856): six terminals whose agents' transcripts grow by 2 KB a second, their companions open, Mission Control asking for the project, an agent that commits, a fake `gh`, a Codex tree. CPU, programs started, `gh` calls, snapshot writes and the counters, over a window. See "The transcripts scenario"             |
| `hiddenviews` | Memory per hidden tab view with 3, 2 and 0 of them at 6 workspaces (`moltenterm:hiddentabviews`, relaunched for each), then the GPU process with 20 terminals in one view, shown and 15 s after it was hidden. See "The packaged baseline"                                                                                                       |
| `webviews`    | A browser panel's page (a local page that draws every frame) shown, hidden and frozen, then discarded (`moltenterm:hiddenpagediscardmin` 1 min): its memory, the tree's, its timer runs a second, when it went. See "The packaged baseline"                                                                                                      |
| `restart`     | wavesrv stopped while the `transcripts` agents work: the app's exit, wave-ready after it is started again, every pane's shell running and every companion live again, from the stop. See "The packaged baseline"                                                                                                                                 |
| `windowstates` | Idle CPU, memory, running animations and frames with the window focused, unfocused, hidden and minimised, at 1 and 6 workspaces. Not in any profile: it is run apart. See "The packaged baseline"                                                                                                                                               |

Measurement protocol (DS-PERF-001): idle CPU is the whole process tree in % of one core, from cumulative CPU time
(`ps` on macOS, `/proc` on Linux) over consecutive 5 s intervals after a settle (60 s and 12 samples in `full`), the
median reported; memory is macOS `footprint` (phys_footprint) per process, Linux PSS, RSS elsewhere; each tab view's
renderer is attributed through the main process (`webContents.getOSProcessId()`). Workspace operations are timed from
the preload call to the expected tab view on screen, read by a 4 ms poll in the main process (stopped while idle CPU
is sampled); the create and delete samples of `session` and `leaks` are pooled for their p95, and an operation that
never reaches the screen within 30 s counts in `ws.failedOps` instead. When a page's JavaScript context is replaced
under an operation (#895), a read is made again on the page now on screen, and a preload call is made again only if
it never reached the app (CDP refused it, or the main process did not log receiving it), so it is never applied twice;
a context that keeps failing, or any other error, still fails the scenario. Memory is sampled 4 times per condition. The
instances run in the background test mode (`MOLTENTERM_BACKGROUND=1`, #495, see `UPSTREAM.md`, "Test instances"): they
never take the focus, their window is parked in a screen corner above the other windows and its focus is virtual, so
the focus state of every idle sample in the report is the app's own. `run --foreground` launches them as a user would
(the window may then take the focus; `meta.background` says which), and a build from before #495 measured through
`--app` ignores the variable.

## Packaged builds (`--executable`, #2856)

`perf.mjs run --executable <MoltenTerm.app | executable>` runs the scenarios above against a packaged build, so that
1.0.1 can be compared with v1.0.0 on the same scenario. It builds nothing and packages nothing: the app is the one it is
given.

```
node scripts/perf/perf.mjs run --executable make/mac-arm64/MoltenTerm.app --profile full --out /tmp/perf-v1.0.0 --id v1.0.0
node scripts/perf/perf.mjs run --executable <the 1.0.1 app> --profile full --out /tmp/perf-1.0.1 --baseline /tmp/perf-v1.0.0/report.json
```

- **Isolation**, as `scripts/moltenterm-qualify-packaged.mjs` does it: a marked root under `--tmp`, `MOLTENTERM_DATA_HOME`
  and `MOLTENTERM_CONFIG_HOME` inside it (a new profile, which the app marks as a test profile, so that it opens the page
  debugging port, #2057), the background test mode and the mock keychain. On top of it, the app's `HOME` is `<root>/home`,
  with `CLAUDE_CONFIG_DIR` and `CODEX_HOME` inside it: nothing of the developer's home (agent folders, hooks, credentials)
  is read or written. The report names the app (`meta.packaged`: its folder and version) and no commit.
- **Renderers instead of the main process.** There is no `--inspect`, so `lib/packaged.mjs` reads the pages through the
  debugging port. A tab view says its tab and whether it is shown (`moltenTabActivity.state()` is `active` or `visible`).
  Each page's operating-system process comes from CDP's `SystemInfo.getProcessInfo` (the processes with their cumulative
  CPU time) and the process tree (which of them are renderers): the page is made to burn 300 ms of its renderer, and the
  renderer whose CPU time moved is its own. A new page with a new renderer, alone, needs no burn, and a burn that does
  not single out one renderer attributes nothing (the page's memory is then left out, not guessed).
- **What differs.** Workspace operations (`ws.*`) are timed by a 20 ms poll of the tab views, where the dev build is
  timed by a 4 ms poll of Electron main, so a packaged run is compared with another packaged run only. The window cannot
  be minimised or given the focus from a page: the minimised idle states of `session` are not measured
  (`idle.cpu*MinimisedPct` are absent) and the window keeps the virtual focus of the background test mode; `windowstates`
  drives it from outside where the system allows it (see "The packaged baseline"). The `bundle` scenario reads a checkout's
  `dist/frontend` and is left out (asking for it with `--executable` is an error).
- **Baseline.** The stored baseline is a dev build's. A packaged run has none unless `--baseline <a packaged report>` is
  given, and `--gate` is refused without one. `perf.mjs baseline <report> --id v1.0.0` stores the packaged report like
  any other, with the reason in its pull request.
- **Proof.** The driver was written without a packaged build at hand: `packaged.test.mjs` runs it against fakes of the
  debugging port and of the process list. The first run against a packaged build the developer provides or approves is
  its proof; if a page does not answer or a process is not attributed, the report says so (`pid` null in the inventory,
  `__timeout` for a tab view that did not answer) rather than guessing.

## The transcripts scenario (#2856)

Phase 2 of the audit (#2829) needs a "working" scenario in which agents have transcripts: the `working` scenario's
agents only sleep. `transcripts` builds its data from nothing, inside the instance's root (`lib/working.mjs`):

- **A git project** made by one `git fast-import`: `main`, `develop` and `rc-1.0`; 40 feature and fix branches (the first
  half merged into develop); 8 annotated tags with release notes; 2 worktrees; the remote's branches as a fetch leaves
  them. Its origin looks like a GitHub project (`perf-fixture/project`), so that Mission Control asks `gh` about it, and
  reaches nothing: the repository's fetch is sent to a proxy that refuses, and git reads no global configuration.
- **A fake `gh`** first on the search path (`PATH` and `MOLTENTERM_LOGIN_PATH`, which wavesrv would otherwise ask the login
  shell for). It appends each call to `gh-calls.log` (folder and arguments), answers `[]` to a list, the invented
  repository to `repo view` and `{"data":{}}` to GraphQL, and exits 0.
- **A home folder** with `.claude/projects/<folder>/<session>.jsonl`, in the format `pkg/molten/companion/claude.go`
  reads: five transcripts of 256 KB (64 KB in `quick`), one for each of the project, its two worktrees and two of its
  folders, each with two sub-agents' folders, and one of 100 MB (8 MB in `quick`) for a folder of its own; and
  `.codex/sessions` with 2,000 rollouts (300 in `quick`), the four newest of 8 MB (1 MB), which is what the global Codex
  usage reads the tails of. Each transcript's folder is the working folder of one terminal.
- **Work while it runs**: each transcript and the newest Codex rollout grow by 2 KB a second, the agent commits to the
  project every 30 s (20 s in `quick`), and the harness does what open views do: it opens each companion and renews its
  lease every 20 s, and asks Mission Control for the project every 15 s. Nothing here is Brokk's, or the review,
  upcoming and milestones views': only the collector's asks are driven.

The window (`windowS`: 300 s in `full`, 60 s in `quick`) gives the metrics `transcripts.*` (all `info`): CPU of the whole
tree and of wavesrv, git and gh started by wavesrv (`moltenmissionspawns`), `gh` calls (the fake's log), snapshot files
rewritten and their bytes (seen from outside), and the counters below. `transcripts.companionsLive` says how many of the
six companions followed their agent's transcript: below 6, the panes were not linked (the report's `companions` lists each
status), and the numbers are not those of agents being followed. The panes are linked by discovery (each terminal's folder
holds its transcript, and its agent is set `working` through `moltenagentstateset`), because a window cannot report a
transcript for a terminal; a pane's script calling `molten agent session` is the other way. In `full`, wavesrv's CPU profile of the first 30 s of the
window (`debug:pprofport`) is saved as `pprof-transcripts.pb.gz` in the report folder: `go tool pprof -top <file>`.

## The packaged baseline (#2857)

Phase 2 of the audit (#2829) measures the packaged v1.0.0 as the baseline of 1.0.1. The `audit` profile is `full` with
the counts the ticket asks for: 3 cold and 5 warm launches (`full` makes 3 and 4) and 10 minutes of agents at work
(`full` watches 5), plus the scenarios `hiddenviews`, `webviews` and `restart` (`lib/audit.mjs`). The window states
are run apart, in the foreground. 1.0.1 is measured later with the same two commands and `--baseline` on the v1.0.0
reports.

```
# Everything but the window states: about 45 min, in the background test mode (never takes the focus).
node scripts/perf/perf.mjs run --executable <v1.0.0 MoltenTerm.app> --profile audit --out /tmp/perf-v1.0.0 --id v1.0.0
# The window states: about 14 min, in the foreground (takes the focus: run it when nobody uses the computer).
node scripts/perf/perf.mjs run --executable <v1.0.0 MoltenTerm.app> --profile audit --scenarios windowstates --foreground --ax-minimise --out /tmp/perf-v1.0.0-windows --id v1.0.0-windows
```

One scenario alone is `--scenarios <name>` on the first command. The times are worked out from the settings (settles,
samples, waits), not measured yet:

| Scenario       | Command                                            | Time    | Focus                                    |
| -------------- | -------------------------------------------------- | ------- | ---------------------------------------- |
| `startup`      | `--profile audit --scenarios startup`              | ~3 min  | never                                    |
| `transcripts`  | `--profile audit --scenarios transcripts`          | ~12 min | never                                    |
| `hiddenviews`  | `--profile audit --scenarios hiddenviews`          | ~7 min  | never                                    |
| `webviews`     | `--profile audit --scenarios webviews`             | ~4 min  | never                                    |
| `restart`      | `--profile audit --scenarios restart`              | ~4 min  | never                                    |
| `windowstates` | `--profile audit --scenarios windowstates --foreground --ax-minimise` | ~14 min | takes it (focused, then given back) |
| `windowstates` | `--profile audit --scenarios windowstates` (background)               | ~8 min  | never; unfocused and minimised not driven |

None of their metrics is in `budgets.json`: the report lists them under "Without a budget (reported only)", with a
section of details for each scenario, and nothing of them is gated. A budget for one of them is the developer's call.
Each scenario stops what it started in its `finally` block, on success and on failure: its instance and its tree, the
page server, the agents' timers and transcripts, a window it hid or minimised (shown again) and the focus (given back).
`audit.test.mjs` and `window-os.test.mjs` run them against a stand-in app and fakes of the pages and of the system.

- **`hiddenviews`.** One instance, 6 workspaces. For each count it writes `moltenterm:hiddentabviews` (3, then 2), starts
  the app again (clean views), shows every other workspace once and comes back to the first, waits until two reads of
  the views agree, settles 60 s and takes 4 memory snapshots. v1.0.0 keeps 1 to 10 hidden views (a 0 in the settings is
  1), so **0** is the app started again on its 6 workspaces and left on the first: the other workspaces have no view
  until they are shown. The report gives the count asked and the count seen (`views.hidden{3,2,0}Count`), the tree
  (`views.hidden*TotalMB`), a hidden view's share (`views.hidden*PerViewMB`), all hidden views (`views.hidden*SumMB`) and
  the GPU process (`views.hidden*GpuMB`). Then 20 terminals whose shell only sleeps open in the view on screen: the GPU
  process with them shown, and 15 s after another workspace hid them (`views.gpuTerminals{Shown,Hidden}MB`).
- **`webviews`.** `moltenterm:hiddenpagediscardmin` is 1 minute for the run. A page served by the harness on
  `127.0.0.1` (a canvas drawn every frame and a 16 ms timer that counts its runs) opens in a browser panel, as a page the
  user typed so that it asks nothing. Shown: its webview's memory (`webview.shownMB`), the tree's
  (`webview.totalShownMB`) and its timer runs a second (`webview.ticksShownPerS`). A new workspace then hides it; 10 s
  later (the app freezes a page 5 s after) the same, `webview.frozenMB` and `webview.ticksFrozenPerS` (0 when frozen; a
  page that is only hidden still runs about once a second). Then the wait for its webview to go (`webview.discardAfterS`,
  and whether the app logged its discard) and the tree once it went (`webview.totalDiscardedMB`). The server is closed at
  the end, whatever happened.
- **`restart`.** The world of `transcripts` (six agents at work, companions open, Mission Control asked), settled 30 s,
  then wavesrv is stopped (SIGTERM). v1.0.0 quits when wavesrv ends, so the harness starts it again on the same data, as
  the developer would, without killing what survived (durable shells reattach). Measured from the stop:
  `restart.appExitMs`, `restart.waveReadyMs`, `restart.terminalsLiveMs` (every pane's shell `running` again, from
  `GetControllerStatus`), `restart.companionsLiveMs` (as many companions live as before the stop) and
  `restart.viewsLiveMs` (both). A build that starts wavesrv again by itself is left to do it (`restart.inPlace` 1, no
  relaunch). Two minutes at most for the views to come back; past it, the report says which did not.
- **`windowstates`.** At 1 workspace, then at 6 (made, the app started again, each shown once), each state is driven,
  then checked against what the tab view on screen says of itself (`moltenTabActivity`: `active`, `visible`, `hidden`,
  `minimized`); only a state reached gets numbers, after a 10 s settle: the tree's idle CPU over 12 samples of 5 s,
  memory, the animations running (`document.getAnimations()`) and the frames over a 5 s trace
  (`window.{cpu,mem,animations,frames}<1ws|6ws><State>`). Each state is undone right after (shown again, not minimised),
  and the program that had the focus before the run gets it back at the end.

What cannot be measured from outside a packaged app, said plainly (the report gives each state's reason; no state is
ever faked in the page, which would make the activity model tell the page something the window is not):

- **The dev build's main process is not there.** A packaged app has no inspector (#1975), so its window is driven by the
  operating system: on macOS, NSRunningApplication activates or hides a program by its pid (no permission), and
  minimising needs the Accessibility API (System Events), which needs this terminal allowed in System Settings, Privacy &
  Security, Accessibility, and `--ax-minimise`. Elsewhere than macOS, only the focus the window opens with is measured.
- **Unfocused needs `--foreground`.** In the background test mode the window keeps a virtual focus whatever program is
  active. In the foreground, unfocused is the program that was active before the run made active again. Without one, the
  state is "not driven"; when macOS refuses the activation (macOS 14 and later may refuse it to a program that is not in
  front), it is "not reached", with what the view said.
- **Minimised needs `--foreground` and `--ax-minimise`.** In the background mode, a window brought back through the
  Accessibility API may make the instance active; without the permission, the state is "not driven".
- **The v1.0.0 numbers** are in `baselines/v1.0.0-measured.md`, with their reports next to it (2026-12-24).
- **Hidden** is the program hidden (its menu's Hide). macOS answers "no" to a request that does hide the window, so the
  answer is not read: what the views say decides. Its views say `minimized` (the window is not shown) or `hidden`:
  both count as hidden.
- **0 hidden views** cannot be asked of v1.0.0 (see `hiddenviews`), and the main process's own memory per window and its
  tab view cache (`window:maxtabcachesize`) cannot be read without the inspector: the renderers' processes are.
- **Frames** come from a trace of the tab view over the debugging port: a window that is not drawn shows no frames,
  which is what it does, not a failure.

## Counters (#2856)

wavesrv counts its own work for the harness (`pkg/molten/perfcounters`, read like the spawn counter): the command
`moltenperfcounters` on the route `molten:perf`, answered to the windows and Electron main only, gives `{since, at, sizes,
counts}`. A counter only grows; the harness reads it twice and divides the difference by the time between
(`lib/counters.mjs`, `counterRates`). A build that does not have a counter has no metric for it, and the report leaves it
out.

| Counter                                          | Counts                                                    | Source                                                                                                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mission.publishes`, `mission.publishbytes`      | Mission Control snapshots published to the windows, bytes | `perfcounters.CountPublish` in the collector's `publishSnapshot`; bytes only with `MOLTENTERM_PERF_SIZES=1` (the harness sets it): measuring them encodes each snapshot a second time |
| `proctree.reads`                                 | Reads of the process table                                | `proctree.Stats()` of the shared read (#2845), handed over with `perfcounters.UseProvider` once it lands                                                                              |
| `transcript.bytes`, `.reads`, `.opens`, `.stats` | What the transcript readers asked of the file system      | `companion.SharedTranscriptStats()` (#2841), handed over with `perfcounters.UseProvider` once it lands                                                                                |

Their metrics are `idle.procTableReads1wsPerMin` and `...6wsPerMin` (session), `transcripts.procTableReadsPerMin`,
`transcripts.transcriptMBReadPerMin`, `transcripts.snapshotPublishesPerMin` and `transcripts.snapshotPublishedKBPerMin`.
A part that keeps counts of its own hands them over from `pkg/blockcontroller/moltenterm_perfcounters.go`, where the
packages they count can all be imported (the route itself starts there too).

What is seen from outside works on every build, v1.0.0's included, which is why it is the comparison's common ground:

- `gh` calls: the fake gh's log (`transcripts.ghCallsPerMin`), exact. `moltenmissionspawns` counts from inside the programs
  wavesrv starts for its own work, `gh` and `git` among them (`transcripts.spawnsPerMin`).
- Snapshot files rewritten and their bytes (`transcripts.snapshotWritesPerMin`, `...WrittenKBPerMin`): a look every 100 ms
  at `data/molten/mission/*.json`, which wavesrv replaces by renaming a temporary file over it. Two rewrites inside one
  look count once.
- CPU of wavesrv, and its profile through `debug:pprofport`: where the process-table reads and the transcript reads of a
  v1.0.0 build show, as functions, since it has no counter for them.

## Budgets and the gate

`budgets.json` is the one place budgets live. Each metric has its NFR, a budget (or `null`), a tolerance (10 % by
default), a noise floor, and a gate:

- `ci`: machine-independent (bundle, JS evaluated, failed launches, views left after 4 deletes). Gated in CI and
  locally.
- `local`: measured on a machine (CPU, memory, latencies). Gated only by `--gate local`, against a baseline taken on
  the same machine.
- `info`: reported only.

A gated metric fails when it regresses from the baseline by more than its tolerance (and its noise floor), or when it
exceeds its budget, unless the baseline was already over the budget and it did not regress: a target not met yet is
grandfathered until the story that meets it stores a new baseline, and from then on the budget holds. A metric marked
`"absolute": true` is never grandfathered: the leaked-view counts, whose budget of 0 is met since #448 although the
stored baseline still has 4 and 5 (#895). A metric whose
samples disagree (the split-half statistics more than 10 % and more than the floor apart) is flagged **noisy**: it then
fails only when its regression also exceeds twice that gap, and a rerun is in order. A gated metric that the baseline
has but that a scenario which ran did not produce fails as "missing", and so does a run whose scenarios failed.
Changing a budget, a tolerance or the baseline needs a reason in the pull request.

The first baseline, `baselines/75f1354a.json`, is a full run of origin/develop 75f1354a (the audit's commit), built
from a clean export and measured with this harness through `--app`, on an Apple M1 Max, 64 GB, while other workloads
were running (load average 4 to 6). A second full run of the same build is compared with it in the pull request of
#452. Local metrics are only comparable to it on that machine; on another machine, take your own "before" report and
pass it with `--baseline`. `baselines/fdc30e40.json` kept those machine-dependent values and replaced the bundle
scenario with a run on origin/develop fdc30e40 (#1050), once the features merged since had used the raw bundle's whole
tolerance. `baselines/96cfeb72.json` did the same on origin/develop 96cfeb72 (#1105), once they had used the up-front
JavaScript's whole 2 % tolerance. `baselines/0215ba07.json` did it again on origin/develop 0215ba07 (#1184), for the
same reason, `baselines/d7cfa5e0.json` did it on origin/develop d7cfa5e0 (#1866), `baselines/308356c1.json` on
origin/develop 308356c1 (#1904), `baselines/6f59130c.json` on origin/develop 6f59130c (#1978), and
`baselines/37baf0c4.json` on origin/develop 37baf0c4 (#2484). The current baseline, `baselines/f100703b.json`, is the
first that moves the up-front JavaScript down (#2846): it takes `bundle.initialJsMB` from the branch of the ticket, 6.65 MB
where it was 10.62 MB, once the Markdown renderer, css-tree and the views' components load on demand
(`frontend/moltenterm-shell/lazy/`), and keeps every other value of `37baf0c4.json`, the other bundle metrics included
(the total JavaScript and the CSS grew since, and a baseline is never raised).

## CI

The `Perf budgets` job of `.github/workflows/ci.yml` (ready pull requests and pushes) builds the app, runs
`perf.mjs run --profile ci --gate ci` under Xvfb, writes the report to the job summary and posts it on the pull request
as one comment it keeps up to date. It fails when a `ci` metric breaks its budget or regresses, or when the app does
not start. Times appear in the report but are not gated there.

## Local CI (#2354)

CI's job skips draft pull requests, so the project's local CI (`.molten/project.json`, `ci.jobs`, the `perf` job) runs
the bundle part of the same check before the pull request is ready: `node scripts/moltenterm-affected.mjs --run --only
perf`, which runs `task perf:bundle` (`npm run build:prod`, then `perf.mjs run --profile ci --scenarios bundle --gate
ci`) against the same `budgets.json` and baseline. It builds only when the change touches what the renderer bundle is
built from or shared ground (`BundlePaths` in `scripts/moltenterm-affected.mjs`), so a Go-only change, a test or a
document costs nothing. The start-up and leak scenarios need the whole app and stay in CI.

A failed gate prints one line per metric (and puts them at the top of `report.md`, which CI posts on the pull request):
which metric, its value, how much it grew over the baseline and what the tolerance allows, or by how much it crosses
its budget. A metric that counts JavaScript loaded at first paint says to lazy-load what is not needed then
(`frontend/moltenterm-shell/lazy/`, `build/entry-guard.ts`). Never raise a budget, a tolerance or the baseline to get
green.

## Performance pull requests (FR-PERF-007 and later)

Every FR-PERF story attaches a before and an after report (NFR-PERF-007):

1. Build the base commit in a worktree (`git worktree add /tmp/base origin/develop`, then `npm ci`,
   `task build:backend` and `npm run build:prod` there) and measure it with the branch's harness:
   `node scripts/perf/perf.mjs run --app /tmp/base --out /tmp/perf-before --id before`.
2. On the branch: `task perf -- --out /tmp/perf-after --id after --baseline /tmp/perf-before/report.json`.
3. Paste both `report.md` (or the after report, which shows the delta from before) in the pull request.
4. When the story meets a target or moves a metric for good, store the after run as the new baseline
   (`perf.mjs baseline /tmp/perf-after/report.json --id <short commit>`) in the same pull request, with the reason.

Run on an otherwise quiet machine and compare runs made under the same conditions; `compare` tells which metrics a
rerun would move by more than 10 %.

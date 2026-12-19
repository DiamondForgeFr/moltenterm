In a project with a `.molten/project.json` that declares `ci.jobs`, run the local CI through MoltenTerm, not by typing
the declared commands in your shell: `molten ci run [branch] [--only <job,job>] [--force]` starts it in Mission
Control (the run shows in the CI/CD panel), waits for the verdict and exits 0 when green and 1 when red. On code
already green (a rebase that kept it) of a pipeline that posts statuses, no job runs: it publishes the `local-*`
statuses on the commit and exits 0. Read the
verdict of a revision with `molten ci status [rev]` (exit 0 green, 1 red, 2 not run yet; `--json` for a script).
Do this for every test run before you push or ask for a human test. With no branch, both test the commit checked out
in the worktree of your current folder (the output names its branch and commit); a branch checked out in another
worktree works: name it. A named branch whose local ref is behind its remote one (pushed from another worktree) tests
the remote head, and says so; one diverged from it is refused, naming both commits. That run executes the test code
fetched from the remote, not the code in your worktree. A job may complete on the project's remote CI, by its placement
or the project's default (`molten ci placement` says where each job goes): while this computer is loaded, or always (it
says `running remote: computer loaded`, or why, then `ran on github-actions run <id>`): the command still
waits for the verdict, wherever it ran (`--here` keeps every job here). A run whose branch gets a new head (a push, a
rebase) is cancelled and frees its heavy-work slot: run it again on the new head. A new head with the same code tree (a
rebase or a re-push that changed no file) keeps the run: `molten ci run` on the new head says `waiting for local CI <id>
… same tree`, waits for that run to end, then reuses its green jobs (`reused from <sha>, same tree`) instead of running
them again. `molten ci cancel [branch|run-id]`
cancels one by hand (exit 0 cancelled, 1 nothing to cancel).
Fall back to the declared commands only when `molten` is not available.

{{HEAVY_WORK_RULE}}

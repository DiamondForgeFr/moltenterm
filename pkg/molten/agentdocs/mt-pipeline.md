# mt-pipeline: connect a project to Mission Control

The user asked you to connect the project in the current folder to MoltenTerm's Mission Control:

{{REQUEST}}

Mission Control shows a project's timeline, CI and releases, and runs the project's own pipeline: local CI, local
builds (the "gold" build the user keeps), release candidates and public releases. It learns the pipeline from one
file, `.molten/project.json`, which you write. You **connect** what the project already has; you **create** only
what is missing, and only after the user agreed.

{{SANDBOX_RULE}}

{{SF_IDENTITY_RULE}}

{{WORK_FOLDER_RULE}}

## Steps

1. Check that you run inside MoltenTerm: `molten help` must work. If `molten` is not found, tell the user to run
   this request from a MoltenTerm terminal, and stop.
2. Read the format: run `molten docs`, then read `pipeline-format.md` in the folder it prints. The `release` and
   `versions` blocks can also be set up by the user in MoltenTerm's pipeline setup ("Setting the release up" there):
   when `.molten/release-setup.json` exists, those blocks were written by it; tell the user that "Update the release
   setup" in the Release menu changes them, and leave them as they are unless the user asks you to change them.
3. Link the workspace if it is not: `molten project show --json`; when it says the workspace is not linked, run
   `molten project link` from the project's folder.
4. Detect the project's harness and follow it for everything you change:
   - `.saasfoundry.json` (SaaSFoundryAI): its `workflow` gives the working branch, the pull request target, the
     branch naming (`feature/{N}-…`) and the commit format (`type(#N): …`, ticket required). Changes go through a
     ticket, a branch and a pull request as that workflow says; read the project's own skills and `AGENTS.md`
     (`CLAUDE.md` only as Claude Code's fallback) before acting.
   - Otherwise `AGENTS.md` (`CLAUDE.md` only as Claude Code's fallback), `CONTRIBUTING.md`: follow what they ask.
5. Inventory what exists, before proposing anything:
   - scripts: `package.json` scripts, `Taskfile.yml`, `Makefile`, `justfile`, `scripts/`;
   - CI: `.github/workflows/*.yml` (what runs on pull requests, on tags, on a schedule);
   - builds and releases: build scripts, where the build puts its result, release or version-bump scripts, tags
     (`git tag -l`), release notes (`releases/`, `CHANGELOG.md`).
6. Map it onto the pipeline (see `pipeline-format.md`):
   - `ci.jobs`: the checks a developer runs before pushing (typecheck, lint, tests, build), reusing the commands
     the GitHub workflows already run, split into lanes that may run side by side;
   - `builds`: the local builds the user installs (`gold` at least when the project ships an app), with where the
     result lands (`artifact`);
   - `release.rc` and `release.public`: the steps that cut, build and publish a version, in order, each with its
     `phase`, and `confirm` on the step that pushes the tag (see "The release contract" in `pipeline-format.md`).
     The project's own release scripts come first; a project that releases from a trunk and a release branch, with
     its version in files `versions.files` can declare, can use the `molten release` commands instead
     ("Generic release commands" in `pipeline-format.md`);
   - `steps`: anything else project-specific the user wants in a panel; a `cd` step that deploys names its target
     with `environment` (`dev`, `staging`, `prod`, …), so the Project tab offers "Deploy to <environment>".
   - `icon`: the project's square app icon (not a wide logo), relative to the project folder, when it is not at a
     usual place such as `icon.svg` or `build/icon.png`.
   - `group`: ask the user whether this repository belongs to a product made of several repositories (an app, its
     website, its release repository). If it does, propose the group name: the product's name, the same in every
     repository of the product (an existing `group` in a sibling's `.molten/project.json` gives it).
   - `dependson`: look for scripts that read a sibling repository (a path such as `../<repo>/`, e.g.
     `../Notulia/features/*.json`) and propose one entry per source: `project` from the sibling's pipeline `name`,
     `paths` from what the script reads, `output` from the files it writes, `sync` from the command that runs it. Suggest
     that the script read `MOLTEN_DEP_SOURCE_DIR` first and keep its relative path as a fallback (see "Groups and
     dependencies" in `pipeline-format.md`).
7. Show the user the mapping and what is missing. Propose the smallest additions (for example a `scripts/ci-local.sh`
   running the same checks as the GitHub workflow), and ask before creating anything. Never invent a release
   process: when the project has none, leave `release` out and say so.
8. Make the agreed changes the way the harness asks (ticket, branch, commits, pull request when it says so).
9. Write `.molten/project.json` last, then run `molten project validate --strict`. Fix every error it names until it says
   the pipeline is valid. Do not run the declared commands to "test" them: Mission Control runs them, through the
   user's trust prompt (see "Running the local CI" below).
10. Report: what you connected, what you created, what is still missing, and tell the user that Mission Control's
    Project tab and CI/CD panel now show the pipeline (CI/CD opens from the Project tab or the "+" button).

## Running the local CI

{{LOCAL_CI_RULE}}

The first run of a pipeline (or of a changed one) asks the user to trust its commands: `molten ci run` then says so
and exits; ask the user to start the CI once from Mission Control (CI/CD › CI local), then run it again.

A run may complete remotely. Where a job runs is its `placement` in `.molten/project.json` (`local`, `remote`, `loaded`),
or the project's default when it has none: in a SaaSFoundryAI project `ci.overflow` in `.saasfoundry.json` on the working
branch on origin (a job with `remotejobs` goes remote while this computer is loaded; none does without it), in any other
project the repository's visibility (a job with `remotejobs` goes remote when the repository is public, while this computer
is loaded when it is not, and stays here when `gh` cannot say). A job with `"needscomputer": true` always runs here.
`molten ci placement` lists where each job goes and why; `molten ci placement <job> local|remote|loaded|default` sets one in
the file, which asks the user to trust the commands again. When a job goes remote (a `loaded` one while this computer is
loaded), it runs nothing here: the project's GitHub Actions run of the same commit gives its verdict. `molten ci run` still returns once
the verdict is known, wherever each job ran: it prints `running remote: computer loaded` and what the job waits for (the
push, the remote run), then the result with `ran on github-actions run <id>`, and exits 0 green, 1 red, as for a run
here. Push the commit first: a remote run only comes for a pushed commit. A job that cannot get a remote run runs here
and says why, and so does every job of a commit whose `.github` folder differs from the working branch's (the working
branch is git's: origin's default branch, or a branch under a usual trunk name), and a job whose workflow runs an
action of the repository outside `.github` (`uses: ./tools/…`). A project may run its remote CI on a machine of its own, named
by its label (`ci.runner`, or `ci.resources.machines[].label` of `.saasfoundry.json`): a job whose remote jobs run on it
(`runs-on`) is handed to it only while GitHub says it is online or busy; offline or unknown, it runs here and says why, and
nothing waits for the machine: a job handed to it that it has not started when it reads offline is taken back and runs
here. One that ran there says `ran on self-hosted <label> run <id>`. Never register the machine,
ask for its token or write an address or a key in a project file: the developer does, on the machine (`ci-runner.md`, in
`molten docs`). `molten ci run --here` runs every job here; a run inside
`molten slot run` and a build's verification never overflow. Only the newest run of a workflow for each event (`push`,
`pull_request`) speaks for the commit: a run it superseded (cancelled by the workflow's concurrency) is no verdict.
When you map `ci.jobs`, name in `remotejobs` only the GitHub jobs that run the job's own commands, in full, on every
commit you test, each as `<workflow file> / <job>` (`.github/workflows/ci.yml / Backend`), since their result stands for
the job. MoltenTerm checks that they ran on this commit with trusted workflows, not what they ran: a job that runs only
the tests a change affects, or whose steps skip themselves, still counts, so it is no job to name. A pull request's run
tests the merge of the commit into its base: its verdict holds for that commit only.

## Reporting your tests

When you have tested a change (the harness's AI Testing step, or any test run you report before a review), post the
report as a comment on the pull request or its ticket whose first line is exactly `## Test report` (details after it,
for example `## Test report (PR #12)`). MoltenTerm's Integration panel and review sessions find the report by that heading;
other wordings ("AI Testing report", "Rapport de test") are recognised too, but `## Test report` is the one to write.
Only the heading counts: a plan that says the report will follow is not a report.

## Rules

- `.molten/project.json` describes commands; it never holds a secret, a token or a password. Commands use the
  user's own tools (`gh`, the package manager) already signed in.
- Keep `branches` out of the file when `.saasfoundry.json` declares them, or when git gives the right ones: Mission
  Control reads them from there. `molten project show` prints the trunk and the release branch it uses and where each
  was read; declare `branches` only to correct them, never by assuming `develop` and `main`.
- Write only this repository's own `.molten/project.json`, at its root: never a sibling's file, never a nested one. Each
  repository of a product declares its `group` itself, from its own session.
- Commands run from the project's root unless `cwd` says otherwise; keep `cwd` inside the project.
- Prefer the project's existing entry points (`bun run check`, `task build`, `./scripts/release.sh`) over long
  inline shell lines.
- Steps that push, tag or publish are fine to declare: apart from the preparation, which runs when the user starts
  the release, a release step runs only on the user's click.
- Read `molten` output with `--json`.

# The pipeline file: `.molten/project.json`

A project's pipeline tells MoltenTerm's Mission Control which commands make up the project's local CI, local builds
and releases. It lives at `.molten/project.json` in the project's root, is written by the user's coding agent (the
`mt-pipeline` guide), and is checked with `molten project validate`, which runs nothing.

MoltenTerm never runs a declared command on its own: the user starts it from a panel, the first run of a project's
commands (and every change to them) asks the user to trust them, and every release step waits for the user's click.
A run started from a terminal (`molten ci run`, `molten project sync`) on commands not trusted yet runs nothing: MoltenTerm
asks the user by a notification, and tells you in your prompt once they trusted them; then run the command again.

## Example

```json
{
    "schema": 1,
    "name": "Notulia",
    "versions": {
        "tagprefix": "v",
        "notes": "releases/{tag}.md",
        "firstpublic": "1.0.0",
        "files": [
            { "path": "package.json", "format": "json", "keys": [["version"]] },
            { "path": "src-tauri/Cargo.toml", "format": "regex", "pattern": "(?m)^version = \"([^\"]+)\"" }
        ]
    },
    "ci": {
        "jobs": [
            { "name": "check", "title": "Checks", "lane": "web", "run": "bun run check" },
            { "name": "e2e", "title": "End-to-end", "lane": "web", "run": "bun run test:e2e" },
            { "name": "rust", "title": "Rust", "lane": "rust", "run": "cargo clippy -- -D warnings", "cwd": "src-tauri" }
        ]
    },
    "builds": [
        {
            "id": "gold",
            "title": "Gold",
            "run": "./scripts/build-local.sh gold",
            "artifact": "~/Library/Application Support/Notulia Local Builds/gold/Notulia.app"
        }
    ],
    "release": {
        "rc": [
            { "id": "promote", "title": "Promote develop", "phase": "prepare", "run": "bun scripts/promote.mjs --yes" },
            { "id": "cut", "title": "Cut the release candidate", "phase": "cut", "confirm": "{tag} is public once pushed.", "run": "./scripts/release.sh {version} --internal" },
            { "id": "sync-back", "title": "Carry the release commit back", "phase": "back", "run": "./scripts/sync-back.sh {tag}" }
        ],
        "public": [
            { "id": "promote", "title": "Promote develop", "phase": "prepare", "run": "bun scripts/promote.mjs --yes" },
            { "id": "cut", "title": "Cut the release", "phase": "cut", "confirm": "{tag} goes to every user once pushed.", "run": "./scripts/release.sh {version} --public" },
            { "id": "sync-back", "title": "Carry the release commit back", "phase": "back", "run": "./scripts/sync-back.sh {tag}" }
        ]
    },
    "steps": [
        { "id": "verify-updater", "title": "Verify the updater", "section": "cd", "description": "Checks that the published version offers itself as an update to the previous one.", "run": "bun scripts/verify.mjs --expect {tag}" },
        { "id": "deploy-staging", "title": "Deploy the website to staging", "section": "cd", "environment": "staging", "run": "./scripts/deploy.sh staging" },
        { "id": "deploy-prod", "title": "Deploy the website", "section": "cd", "environment": "prod", "run": "./scripts/deploy.sh prod" }
    ]
}
```

## Fields

All fields are lowercase. A field MoltenTerm does not know is ignored with a warning that names it ("it needs a newer
MoltenTerm"), never refused: a file written for a newer version keeps every known job, build and release step working in
an older one. `molten project validate --strict` refuses unknown fields instead, so a typo does not go unnoticed: run it
after writing the file.

| Field | Required | What it is |
| --- | --- | --- |
| `schema` | yes | Always `1`. |
| `name` | yes | The project's name, as Mission Control shows it. |
| `group` | no | The product the repository belongs to, 1 to 64 characters, e.g. `"Notulia"` in the app and in its website. The projects linked to MoltenTerm workspaces that declare the same group (matched after trimming, ignoring case) form one group, shown together in Mission Control; see "Groups and dependencies". |
| `dependson` | no | What this repository reads from another member of its group: `[{ "project", "paths", "branch", "sync", "output" }]`; see "Groups and dependencies". |
| `icon` | no | The project's own icon, relative to the project folder (svg, png, ico, jpg, webp or gif): offered first for the workspace, the status bar and Mission Control, before any icon MoltenTerm would guess. Use the square app icon, not a wide logo. |
| `branches` | no | `{ "trunk": "develop", "release": "main" }`: where work is merged, and where releases are cut. Leave it out when `.saasfoundry.json` declares them: the trunk from `workflow.workingBranch`, the release branch from `workflow.releaseBranch`, else `mainBranch`. Without either, MoltenTerm reads them from git: the trunk is origin's default branch (or, beside `main`/`master`, a `develop`, `development` or `dev` branch), else the first branch named `develop`, `development`, `dev`, `main` or `master`, else the branch checked out; the release branch is `main` or `master` beside another trunk, else the trunk itself. Declare `branches` only when git gets them wrong. `molten project show` prints both and where each name was read: run it rather than assume a name. |
| `versions` | no | `tagprefix` (default `v`): the release tags start with it, and only those are read as releases: `X.Y.Z` for a public release, `X.Y.Z-N` or `X.Y.Z-rc.N` (N from 1) for a release candidate, e.g. `release-1.2.0-3` or `v1.2.0-rc.3`; any other form is not a release. `rcformat`: how the next release candidates are numbered, `"numeric"` (`X.Y.Z-N`, the default) or `"rcdot"` (`X.Y.Z-rc.N`, e.g. for an npm package); keep `numeric` when the project builds a Windows installer (MSI), which only takes a number after the dash. Both forms are always read, so a project that switches keeps its old tags: candidates sort before their public version, in semver order (`1.2.0-2` < `1.2.0-rc.1` < `1.2.0`), and the numbering goes on across the switch (after `v1.2.0-2`, `v1.2.0-rc.3`); a version that already has an `rc.N` candidate keeps that form until it is public. A candidate is published to npm under the `next` dist-tag in both forms. `notes`: where a version's release notes are, with `{tag}` (default `releases/{tag}.md`); internal notes sit beside them (`releases/{tag}.internal.md`); the public file may start with a front matter (`---`, `date: YYYY-MM-DD`, `draft: true`, `---`), and `draft: true` marks notes that are not ready, which `molten release finalize` refuses. `notesagent`: the coding agent CLI that writes the public notes, as argv (e.g. `["claude", "-p"]` or `["codex", "exec", "-"]`): the prompt goes to its standard input and the notes come back on its standard output; without it, the notes are the commit subjects. `notelanguages`: the languages of the public notes besides English, e.g. `["fr"]` (lowercase codes, never `en`); each has a file beside the English one, named like it with the language before its extension (`releases/v1.2.0.fr.md`), which the agent translates from the English notes, which the audit checks like the English ones, and which `molten release finalize` refuses when it is missing or `draft: true`. `firstpublic` (`X.Y.Z`): the number proposed for the first public release, which is a choice, not a calculation (default: the version the release candidates lead to, else `1.0.0`); tags below its first candidate are not the project's releases (a fork's upstream tags). `changelogs`: files of the project a release may change beside the version files and the notes (changelogs written by hand before the cut, e.g. `["docs/changelog.md", "docs/fr/changelog.md"]`): `molten release finalize` commits them with the release. `format`: the project's formatter command for the files a release writes, the files appended as arguments (e.g. `"npx prettier --write"`); a command to trust like the others. Without it, the release chain uses the project's prettier when it has one, else formats nothing and says so (see the release contract). `files`: the files that carry the version, the first one holding the project's current version; each is `{ "path", "format": "json", "keys": [["version"], ["packages", "", "version"]] }` (each key path names a string; the empty key is a key) or `{ "path", "format": "regex", "pattern" }` (exactly one capture group, matching exactly once) or, for a version label in a text file, `{ "path", "format": "text", "pattern" }` (a regular expression where `{version}` stands for the version, once, with no capture group of its own, matching exactly once; e.g. `{ "path": "README.md", "format": "text", "pattern": "\\*\\*v{version}\\*\\*" }`). Several entries may name the same file. `notlabels`: lines the release setup found as version labels and the developer dismissed as "Not a version label", each `{ "path", "text" }` (the file, and the line as it reads, trimmed), e.g. `{ "path": "MANIFESTO.md", "text": "version: 0.1.0" }`; the setup never offers them again, so they keep no update offered. The setup never reads a label inside a Markdown fenced code block, nor in another package's manifest (a `package.json` that is not a version file) unless it holds the current version. After the last public release, the next number is read from the conventional commits since it: a breaking change (`feat!:` or `BREAKING CHANGE:`) makes a major release, a `feat` a minor one, anything else a user sees a patch; only `chore`, `ci`, `docs`, `test`, `style`, `build` or `refactor` commits justify no release unless a version is given explicitly. |
| `ci.jobs` | no | The local CI: each job has a `name` (id), a `title`, a `lane` and a command, and optionally a `description` (one sentence saying what the job checks, shown in the CI/CD panel's Jobs tab). Jobs of the same lane run in order (a failed job stops the rest of its lane); lanes run side by side. MoltenTerm runs them in a worktree of its own and keeps each job's verdict per code tree: a run reruns only what is not green yet, whichever jobs `--only` limits it to (`--force` runs green jobs again). A lane green on the same tree (`<sha>^{tree}`, after a rebase or a re-push that changed no file), with the same `ci.prepare` and the same `{branch}`, is not run again: the run lists its jobs as reused from the commit they passed on, and, with `"statuses": "github"`, posts their `local-<job>` statuses on the new commit with a description that names that commit. A lane with any job to run runs from its first job, since a job runs on what the earlier ones left; a red or cancelled job always runs again. A coding agent starts it with `molten ci run [branch] [--only <jobs>]` (it waits for the verdict) and reads it with `molten ci status`, instead of running the commands itself: see mt-pipeline.md. A job may also name `remotejobs`: the jobs of the project's GitHub Actions workflows that run the same commands, each pinned by its workflow file and its name, `<workflow file> / <job>` (e.g. `[".github/workflows/ci.yml / Backend"]` for a job that runs the Go tests the Backend job of `ci.yml` runs; at most 20, each at most 200 characters, with no control or invisible format character). Name only jobs that run the job's commands in full. A job says where it runs with `placement`: `local` (here only), `remote` (on its remote jobs, whether or not this computer is loaded) or `loaded` (on them only while this computer is loaded); `remote` and `loaded` need `remotejobs`. A job with no `placement` takes the project's default. In a SaaSFoundryAI project (a `.saasfoundry.json` on the working branch on origin) `ci.overflow` decides, read there and never in the checkout, and the repository's visibility is never read: declared (`{ "to": "github", "when": "loaded" }`), a job with `remotejobs` goes remote while this computer is loaded; absent, every job stays here, a job placed `remote` or `loaded` included (it says so). In any other project the repository's visibility, read through `gh`, decides: a job with `remotejobs` goes remote when the repository is public, while this computer is loaded when it is private or internal, and stays here when `gh` cannot say. `"needscomputer": true` keeps a job here whatever its placement or the default says, and the run says so. `molten ci placement` lists where each job goes; `molten ci placement <job> local|remote|loaded|default` writes its `placement` in this file (`default` takes it away) and nothing else, and the commands are trusted again. `molten project validate` warns about a job placed remote in a SaaSFoundryAI project whose `ci.overflow` is absent, and about a remote job that the repository's workflows do not define. When a job goes remote (for `loaded`, a run that starts while this computer has no heavy-work slot open), the run does nothing here for it: the result of the remote jobs on the exact commit under test, from its `push` and `pull_request` runs, is its verdict (green when every matching job is green, red with the remote job's page when one ends in anything else, red when one is still going after 60 minutes), and its `local-<job>` status says `ran on github-actions run <id>`. A pull request's run tests the merge of the commit into its base, so its verdict holds for that commit only and is never carried to another commit with the same code. A job without `remotejobs`, one whose remote jobs did not run on that commit (skipped, or absent from every run, after 60 minutes too), and one whose commit cannot get a remote run (on no branch, not pushed within 10 minutes, no run 5 minutes after its push, `gh` missing or signed out) runs here, and says why; so does every job of a commit whose `.github` folder differs from the working branch's on origin (the working branch is git's: origin's default branch, or a branch under a usual trunk name), a job whose workflow runs an action of the repository outside `.github` (`uses: ./tools/…`), and every job while the switch on origin cannot be read. Only the newest run of a workflow for each event speaks for the commit: a run it superseded is no verdict, and a job no run ran waits only for a run of its own workflow still going. With a slot open, with `molten ci run --here`, inside `molten slot run` and in a build's verification, every job runs here. Jobs of one lane never overlap, wherever they started: one the remote CI gives back waits for its lane's job still running here. `molten ci status --json` gives each job's `place`, `where`, `url` and `why`. The remote jobs and the overflow (with its working branch) are trusted with the commands: changing them asks for the user's trust again. |
| `ci.prepare` | no | A command run once in the CI worktree before the jobs, e.g. `bun install --frozen-lockfile`. |
| `ci.statuses` | no | `"github"`: each job's verdict is published as the commit status `local-<job>` through the user's `gh`, so pull requests show it. In a project whose `.saasfoundry.json` lists `workflow.localCi.requiredStatuses`, the jobs whose `local-<job>` it lists publish theirs too. A pre-push hook can call `wsh molten ci status` (exit 0 green, 1 red, 2 not run yet) to warn before pushing. |
| `ci.runner` | no | The label of a machine of the project's own (a server, a spare computer) that runs its remote CI as a GitHub self-hosted runner: `"vps-atelier"`. Letters, digits, `-` and `_`, at most 32 characters, not only digits, and not `github`, `local` or one of GitHub's own runner labels. It names the machine and nothing else: **never an address, a user, a key or a token**, here or anywhere in a project file (`molten project validate` refuses a `ci` field named like one). The machine is registered on itself, by the developer, with their own `gh`; the guide is ci-runner.md (`molten docs`). `molten project validate` warns when no workflow of the repository runs on the label (`runs-on`), and when a job on it can be started by a pull request: on a public repository a fork's pull request would run its code on the machine, and no `if:` in a workflow stops it (the pull request carries its own copy of the workflow file), so use no self-hosted runner on a public repository or set "Require approval for all outside collaborators". MoltenTerm reads the label's state (online, busy, offline, unknown) through the developer's `gh`: a job whose remote jobs run on the machine goes to the remote CI only while it is online or busy, otherwise it runs here and says why. A SaaSFoundryAI project may name its machines in `.saasfoundry.json` (`ci.resources.machines[].label`), which MoltenTerm only reads. |
| `ci.security` | no | The project's dependency or security scan among its GitHub checks (a GitHub Actions job such as `Dependency security / Scan dependencies`), so Moltenterm can read the advisories a failed scan names and tell a pull request that brought them from a scan that fails on every pull request because of the trunk. Declaring it needs no local job. `checks`: the check or checks that are the scan, each as the check's name or `workflow / job` as a pull request shows it (case ignored, `*` stands for any text). `report` (optional): where the scan leaves its report, `{ "artifact", "file", "format" }`: the CI artifact of the failed run (a name, or a glob when the run number is in it, e.g. `dependency-security-*`), the file inside it (default `report.json`, relative) and its format, `moltenterm` (a report with `findings[]` of `id`, `package`, `version`, `fixedVersion`, `severity`, `title` and `verdict`, where `blocked` is what failed the check), `govulncheck` (`govulncheck -json`), `npm-audit` (`npm audit --json`) or `osv` (`osv-scanner --format json`); the format is found from the file when left out. Without `report`, or when it cannot be read, the advisory ids (`GO-…`, `GHSA-…`, `CVE-…`) are read from the failed job's log. `dependencyfiles` (optional): files, beside the usual manifests and lockfiles (`go.mod`, `package.json`, `Cargo.lock`, …), whose change counts as a dependency change: a path or a glob, e.g. `["security/dependencies.json"]`. Moltenterm reads only, and a check named here is the one kind of scan it may act on without asking: when `ci.security` names no check, a check whose name looks like a scan (audit, vuln, security, dependenc, osv, govulncheck, snyk, trivy) is only offered to the developer, who confirms it once per project (kept in Moltenterm's own data, never in the repository). |
| `builds` | no | Local builds, made by MoltenTerm from the trunk as it is on the remote, in a worktree of its own: `id` (`gold`, `rc`, …), `title`, a command, `artifact` (the file or folder the build produces, `~` allowed), and optionally `kind` (`gold` or `rc`), `description` (one line shown in the Build local menu), `phases` (`[{ "id", "title", "text" }]`, the phases the command announces with `▶ phase: <id>`, shown from the start with their text), `verify` (the build stops unless its commit is green: `"ci"` accepts a green run of the project's full suites on GitHub for that exact commit, when the trunk's rulesets require checks and every required job succeeded, and otherwise runs the local CI on it, reusing the jobs already green on that code; `"ci-local"` always runs the local CI, for a project whose GitHub CI does not match its local one), `prepare` (a command run in the worktree first, e.g. installing dependencies) and `manifest` (the delivered build's manifest, default `manifest.json` beside the artifact: `productName`, `version`, `buildId`, `builtAt`, `commit`, `notes`). The command gets `MOLTEN_BUILD_COMMIT`. |
| `release.rc`, `release.public` | no | The ordered steps that make a release candidate or a public release. Each step has an `id`, a `title`, a command and, preferably, a `phase`: `prepare`, `cut`, `build`, `publish` or `back` (back to the trunk). It may add `confirm` (a warning shown, and confirmed, `{tag}` and `{version}` allowed, before a step that cannot be taken back, e.g. the cut that pushes the tag) and `notes: true` (the step rewrites the public notes: the Project tab offers it as "Rewrite" beside them instead of running it in order). A step the developer does by hand is `manual`: its instructions instead of a command (no `run`, `cwd` or `env`), e.g. a one-time `git merge -s ours origin/main` before the first promotion, or a changelog section to write; the release panel shows the instructions and waits until the developer marks it done, running nothing. A manual step cannot be in the `prepare` phase (it runs at once) nor rewrite the notes, and it is no command to trust. Declare what proves it done whenever a file shows it: `check: { "path", "contains" }` (`{tag}` and `{version}` allowed), e.g. `{ "path": "docs/changelog.md", "contains": "## [{version}]" }` for a changelog section, `{ "path": "AGENTS.md", "contains": "- Current version: {version}" }` for a version line. "Mark as done" reads the file in the release worktree (in the project when there is none) and, when it is missing or lacks the text, records nothing and says what is missing; the developer may confirm it anyway. Only a manual step declares a check. A manual step whose check, title or instructions name one of `versions.changelogs` writes that changelog's section, and its instructions say the section's scope: for a public version, everything that changed since the last public release, release candidates included (public users never saw them; the public notes draft has that scope); for a candidate, what changed since the previous release of either channel. The release panel names that release, and before a public section is marked done it lists the tickets of the range's `feat`/`fix`/`perf`/`revert` commits the section does not mention (as `#N` or an issue or pull request link; commits claiming no ticket are compared by subject in an English section only), to be confirmed. How the steps are run is the release contract, below. |
| `release.preflight` | no | The checks a release runs before it creates or pushes a tag: `[{ "id", "title", "run", "cwd", "fix" }]`. Each `run` is a non-interactive command, as for the steps (`{tag}`, `{version}` and `{branch}` allowed, `cwd` relative to the release worktree), run in that worktree on the tree about to be tagged by `molten release finalize`, `molten release tag` and `molten release tag --rc-branch`. Exit code 0 passes. Anything else, or a command that cannot run, refuses the release before anything is committed, tagged or pushed, and says which check failed, why (the lines it printed as `::error::` annotations, or its last lines, and its last error line) and its `fix`: the advice for the developer, such as a document to read or a command to run (it never offers an exception, which only the developer records). Use it for what a later workflow would refuse once the tag is public: a dependency scan, a freshness rule, a signing key that expires. A check leaves the worktree as it found it, may take minutes, and is a command to trust like the others: declaring or changing it asks again. |
| `steps` | no | Project-specific actions shown in a panel: `id`, `title`, `section` (`timeline`, `cilocal`, `ciremote` or `cd`), a command and, preferably, a `description`: one sentence in plain words saying what the step does and when it is useful (e.g. "Explains which version comes next, and why, from the commits since the last public release."), shown under its title. `timeline` steps show in the Project tab's Project steps card, the others in the CI/CD panel's CI local, CI remote and CD tabs. Each section lists its steps with a Run button, the last run's state and its log; they run through the trust rule, one at a time. A step that fails shows the last meaningful line it printed as the reason, so a step's command ends a failure with one line that says why. Exit code 0 means the step did its job, including "nothing to do" (say so in the last line and exit 0): any other exit code shows as a failure. A `cd` step that deploys may name its target with `environment` (e.g. `"dev"`, `"staging"`, `"prod"`; lowercase, one step per environment): the Project tab's header then offers it beside Release, as "Deploy to dev" for a single environment or a "Deploy to…" menu listing each environment with its step's title and last run; it runs the step exactly as the CD tab's Run button does. A deploy to an environment named like production (`prod`, `production` or `live`, alone or as a word of the name such as `prod-eu`) asks first, naming the environment and the branch and commit checked out in the project; `confirm: true` asks the same for any other environment. `environment` is not `env`: `env` stays the variables added to the command. |
| `techdoc` | no | Where the pipeline setup writes the technical documentation (a relative path to a `.md` file inside the project). Default `.molten/release-pipeline.md`, outside any docs site: a site that builds all of `docs/` would publish the page. A generated document found at the former default `docs/engineering/release-pipeline.md` is moved to this path by the setup's pull request. |
| `launch` | no | How the Integration panel's Launch serves a version of the project (a pull request or a branch) on this computer: `kind` (`web`: the version serves pages, and `url` opens in a MoltenTerm browser panel, never the system browser; `app`: a desktop app such as an Electron one, started as a temporary instance whose throw-away data folder is in `$MOLTEN_LAUNCH_APP_DIR` for its server commands to point the app at, and which Stop or closing the app ends and removes; `kind` alone, without `servers`, only tells what the project is and the recipe is detected), `where` (`main`, the default: the main checkout, detached at the version's head; `worktree`: the branch's worktree when it has one), `prepare` (`[{ "id", "title", "run", "cwd" }]`, run in order in the served folder, e.g. installing and migrating the dev database), `servers` (`[{ "id", "title", "run", "cwd", "port" }]`, each started in a session of its own and ready once its port accepts a connection) and `url` (opened in a MoltenTerm browser panel once every server is ready; a web launch only). MoltenTerm only proposes it: the developer confirms or edits the recipe in the launch recipe dialog, MoltenTerm keeps that copy in its own data folder, and Launch runs only that copy. Without `launch`, the recipe is proposed from the package.json scripts (an Electron project as an app); when MoltenTerm cannot tell the kind, the recipe dialog asks it once and keeps the answer with the confirmed recipe. |

### Commands

Every job, build and step has:

- `run`: the shell command, run with the user's login shell environment;
- `cwd` (optional): the folder to run in, relative to the project's root, inside the project;
- `env` (optional): variables added to the environment, never secrets.

`run` may use `{version}` (the release's number without its candidate suffix, e.g. `1.4.0`), `{tag}` (the full tag with the project's `tagprefix`, e.g. `v1.4.0-2`) and `{branch}` (the trunk for a build, the branch under test for a CI job, the branch checked out in the project for release and adapter steps); other `{…}` words are refused.
A script the command starts (`./scripts/x.sh`, `scripts/x.mjs`) must exist.

A long step may print `▶ phase: <name>` lines; Mission Control shows the current phase. A release step that drafts
the public notes prints `▶ notes: <path>` (absolute, or relative to its folder): the Project tab edits that file before the
cut, which waits until the notes are saved; without it, `versions.notes` in the project is used. The exit code decides
success.

## Groups and dependencies

A product made of several repositories (an app, its website, its release repository) is one **group**: each
repository declares `"group": "<product>"` in its own `.molten/project.json`. There is no group file, and MoltenTerm
writes nothing in any repository: a repository leaves the group by removing the field.

- Each repository keeps one `.molten/project.json` at its root, never nested, with its own CI, builds and releases: the
  website keeps its build and deploy, the app its release candidates, gold and release steps. A file below another
  repository's root is never read as a member.
- Only repositories linked to a MoltenTerm workspace are members; one that declares the group but no workspace links
  is not shown. A workspace stays linked to one repository: Mission Control shows the group around it.
- The group's name is the spelling of its first member in the workspace rail's order.
- `molten project group` lists the group of this workspace's project: each member with its workspace, folder and
  state (trunk CI, last build, last release).
- The Project tab of a member shows the group strip above its next station: every member in rail order with its trunk
  CI (local and GitHub), last build, last release tag and stale dependencies, the linked one marked. A click on
  another member switches to its workspace. The strip offers only Sync on a stale dependency: each member's Run CI,
  Build local, Release and Clean branches stay in its own workspace. A project in no group has no strip.
- The workspace rail shows a group of two members or more as one product: its icon is the member named like the
  group (else the first member's), with a red badge when a member's trunk CI or last build failed and an amber one for
  a stale dependency. A click expands or collapses it; MoltenTerm remembers that on this machine. Its members' workspaces
  stay together: a member moves within its product, and the product moves as a block.

A repository that reads another member's files (a website reading the app's feature registry) declares it, as the
dependent, in `dependson`:

```json
{
    "schema": 1,
    "name": "notulia-website",
    "group": "Notulia",
    "dependson": [
        {
            "project": "Notulia",
            "paths": ["features/*.json"],
            "branch": "develop",
            "sync": "node scripts/sync-features.mjs",
            "output": ["src/data/features.json"]
        }
    ]
}
```

| Field | Required | What it is |
| --- | --- | --- |
| `project` | yes | The source's `name`, a member of the same group (matched ignoring case). Not the project itself. |
| `paths` | yes | Globs relative to the source's root (`*` within a folder, `**` across folders), without `..`: the files this repository reads. |
| `branch` | no | The source's branch to watch; default the source's trunk. |
| `sync` | no | The command that brings this repository up to date, run in its root with the user's login shell environment, through the trust rule like every declared command. While it runs, `MOLTEN_DEP_SOURCE_DIR` points at a clean worktree of the source's watched branch: read the source from there first, and keep a relative path (`../Notulia/`) as a fallback. |
| `output` | yes | Globs relative to this repository's root, without `..`: the files the sync writes. Their last commit tells when the dependency was last synced. |

The dependency is stale when the source's last commit touching `paths` on the watched branch is newer than this
repository's last commit touching `output` on its trunk (or when `output` was never committed there). `molten project
validate` checks the shape only: whether `project` names a member depends on the workspace links, so it is shown at
run time.

How Mission Control reads it, on each refresh of a project, from the local git only (no fetch, nothing written):

- The source's watched branch is read on `origin` when it exists there, else locally. A change counts from when it
  landed on that branch: a commit made on a feature branch before the last sync and merged after it makes the
  dependency stale.
- This repository's last sync is its newest commit touching `output` on its trunk, local or on `origin`, whichever is
  newer. A sync committed on a feature branch counts once it reaches the trunk.
- While stale, the files of `output` changed and not committed read **synced, not committed**: the flag stays until
  the commit lands.
- A stale dependency turns the member amber and raises one notification (subject Dependencies) naming the source, the
  branch, the changed paths and the commits since the last sync with their tickets; it resolves itself once the flag
  clears. A `project` that names no linked member of the group reads **source not found**, a `branch` that exists
  neither on `origin` nor locally **branch not found**: neither is ever stale.
- `molten project deps [--json]` prints each dependency of this workspace's project with its state: in sync, stale,
  synced not committed, source not found or branch not found.

Sync brings a stale dependency up to date. It is offered on the stale flag in Mission Control, as the notification's
action and as `molten project sync [source]`; it never starts on its own, and MoltenTerm commits nothing:

- The first sync of a project, and any change to its `sync`, asks the user to trust the project's commands, like every
  declared command. From a terminal, `molten project sync` cannot trust: it asks the user by a notification and runs nothing.
- MoltenTerm checks the source's watched branch tip out in a worktree of its own (in MoltenTerm's data folder, the
  source's hooks off), then runs `sync` in this repository's root, with:
  - `MOLTEN_DEP_SOURCE_DIR`: that worktree. The user's own checkout of the source may be on another branch, or dirty;
    the worktree is exactly the watched branch's tip. A script that ignores it still runs (reading `../Notulia/`).
  - `MOLTEN_DEP_SOURCE_COMMIT`: the commit checked out there; `MOLTEN_DEP_PROJECT`: the source's name.
- The worktree is removed when the sync ends. One sync runs at a time per repository; each keeps its log and exit code
  in the project's run history.
- Exit 0 with `output` changed: **synced, not committed**, with the changed files; review and commit them, and the flag
  clears once the commit reaches the trunk. Exit 0 with nothing changed: **in sync, no change**: MoltenTerm records it
  in its own data folder and the flag clears for that source commit, without an empty commit (a later change to the
  source's `paths` makes it stale again). Non-zero: the flag stays stale and shows the log and the exit code.
- Without `sync`, the flag says that no sync command is declared, and offers no button.

## Setting the release up: the pipeline setup

The user can also set the `release` and `versions` blocks up from MoltenTerm itself: the Release menu's "Set up the
release" (or "Update the release setup", or "Open the pipeline setup" once it is up to date) opens the pipeline
setup, a stepper of four steps. It never writes the folder opened: everything it changes reaches the repository
through a draft pull request it opens from a worktree of its own (or a patch to copy when `origin` is not on GitHub),
and the Release menu uses the pipeline once that pull request is merged.

1. **Detect.** The app type (desktop app, command-line tool / npm package, web app / SaaS, library, something else)
   from the build files, and whether the project already ships: version tags, GitHub releases, workflows publishing on
   a tag, changelogs with dated sections, this file. It recommends 2a when the project ships, 2b otherwise.
2. **Understand.**
   - 2a, analyse: the existing pipeline drawn, with numbered points ("what we understood"), each with its source,
     confirmed or adjusted; the points marked "to confirm" must be answered before step 3. For a project already set
     up, 2a is the update: the declared pipeline drawn with a badge on each change this version of MoltenTerm proposes,
     each change taken or kept.
   - 2b, describe: start from a saved template, another linked project as a model, MoltenTerm's standard pipeline or
     the user's own words; then the questions (the trunk, the published branch, where versions are published, a release
     candidate: none, published under a pre-release tag, or internal). A missing publish workflow is proposed as a file
     of the same pull request.
3. **Prepare and validate.** The result drawn (steps added marked `+`, changed `~`), the exact changes file by file
   (one row per release step added, changed or removed, each `versions` field; every other key of this file stays byte
   for byte), `.molten/release-setup.json` (the steps MoltenTerm wrote, so a later update tells them from the user's),
   the technical documentation, the commands that will ask for trust once merged, and the pull request followed until
   it is merged. The coding agent may be asked for a proposal here (below).
4. **Template** (optional): save the pipeline on this computer, to set it up on the user's other projects of the same
   type.

**Agent proposals.** "Ask the agent for a proposal" (step 3, for a new setup and for an update) sends the project's
coding agent, read-only, a request for step changes: answer with a JSON object `{"changes": [...]}`, each change
`{"op": "add" | "change" | "remove" | "versions", "channel": "rc" | "public", "id": "<step id>", "after" | "before":
"<step id>", "step": {...}, "versions": {...}, "why": "..."}`, never a whole file. Only `release` steps and the
`versions` block can change; a change outside them, or one that would make the file invalid, is dropped and listed.
Each kept change is a card the user ticks. Any other agent can answer the same request: the user copies it and pastes
the answer back. With no coding agent installed, the setup says so at step 3 and the copy and paste stays offered.

**The technical documentation** (`.molten/release-pipeline.md` by default, or the `techdoc` path, or the page of the
project's documentation backend) is generated from the pipeline with each setup or update, never by hand. It is one
short source (about 60 lines): the diagram, one table per flow (step number, phase, step, who, confirmation, every
step with a phase) and the change history, whose row links the pull request itself. It never copies what
`.molten/project.json` says (commands, manual instructions, CI jobs, version files) nor describes what GitHub shows
(workflows, branch protection): it links to the file. It is written in the project's documentation language,
`.saasfoundry.json` → `language.srs` (English and French; any other language, or none declared, writes English).

**When something is missing,** the setup says what happened, what still works and what to do next, and only blocks
what the system refuses:

- nothing to read (no build file, workflow or tag): describe the pipeline, or start from a saved template;
- GitHub not reachable (`gh` not installed, signed out, or failing): the published branch's protection is assumed to
  require a pull request and marked to confirm; `gh auth login` in a terminal, then "Read again", or go on;
- not a git repository, or no `origin`: the pipeline is still prepared; the pull request needs both, the patch only a
  commit;
- this file not valid: its validation errors, to fix first (`molten project validate`); the setup reads the committed
  file and builds nothing on an invalid one;
- uncommitted edits of this file: the setup reads the committed file, never overwrites the edits, and can include
  them as changes to check;
- the base moved since the draft (`origin` changed this file), or a branch of the same name already exists on `origin`:
  nothing is pushed; prepare again, or use another ticket.

## The release contract

A release is started from the Project tab's Release menu (a release candidate `X.Y.Z-N` or `X.Y.Z-rc.N`, or a public release `X.Y.Z`)
and followed in the Project tab through five phases. Every declared step runs, in its declared order within its phase,
one at a time, whatever its id: the ids are the project's own (`prepare`, `cut`, `finalize`… are fine).

**Phases.**

- With phases (recommended): each step runs in the phase it declares. A step without a `phase` in a list that
  declares phases joins the phase of the step before it (the first step: `prepare`). Phases run in the order
  `prepare`, `cut`, `build`, `publish`, `back`, so declare the steps in that order.
- Without any phase: the first step is the preparation; the next ones run in order, each on its click, until the tag
  is on origin; the steps that had not run by then come after the release, in `back`. This is how a pipeline such as
  `warm-cache`, `promote`, `prepare`, `finalize`, `sync-back` runs: warm-cache at the start, then promote, prepare
  and finalize on their clicks, sync-back once the release is published.

**When each step runs.**

- `prepare`: its steps run as soon as the release starts, chained in one run (the first failure stops the rest); a
  failure offers to run them all again. A list with no preparation starts nothing.
- Every later step waits for the user's click in the Project tab. Only the next step of the current phase is offered;
  after a failure, the failed step is offered again, and the step before it in the phase too (for a cut that must be
  prepared again before it can be finalized again).
- A step with `confirm` asks for it before it runs. A cut step that waits after a step of this release drafted the
  notes is read as the cut when no step declares `confirm`: the notes are offered for editing and the click is
  confirmed. Declare `confirm` on the step that pushes the tag rather than relying on this.

**When each phase is done.**

- `prepare`: the preparation succeeded.
- `cut`: the tag is on origin (`git ls-remote`). A tag that only exists locally, left by a push that failed, is not a
  cut; a project without an origin is read from its local tags.
- `build`: the `build` steps succeeded; without any, the GitHub runs the tag started are green; a project that is not
  on GitHub, with no `build` step, has nothing to wait for.
- `publish`: the GitHub release is published (a draft waits for its promotion on GitHub), then the `publish` steps;
  without a GitHub release, the `publish` steps alone; not on GitHub and no `publish` step: nothing to wait for.
- `back`: the release commit is on the trunk (merged or cherry-picked). Its steps are offered from the tag on, and
  become the next thing to do once the release is published. An open pull request carrying the release back is
  waited for.

**Notes.** The public notes edited before the cut are, in order: the file a step of this release announced with
`▶ notes: <path>`; `versions.notes` in the project; or `versions.notes` in another worktree of the project's
repository (a release worktree beside it, made with `git worktree add`) written since the release started.

**Abandoning.** "Abandon this release" stops following it; nothing pushed is undone. Starting the same tag again starts
from scratch: the runs of the abandoned attempt are not read. The runs of the release on its way are kept until it
ends, whatever else runs meanwhile.

**Writing the steps.**

- Each step is a non-interactive command (no input is given), run from the project's root unless `cwd` says
  otherwise, with `{version}`, `{tag}` and `{branch}` expanded. Its exit code decides: 0 is done, anything else
  failed. Its last lines are shown when it fails: make the last line say why.
- A step may be run again after a failure: make it start from a clean state (reset its worktree, refuse what is
  already done), as a retry must not fail the same way because of what the failed run left.
- Steps that work beside the checkout (a release worktree) keep the checkout untouched; the cut pushes the tag to
  `origin` atomically with its commit (`git push --atomic origin main <tag>`).
- `molten project validate` warns about what would make a step run where it is not expected: a step without a phase
  among phased ones, a step declared after a step of a later phase, a list without phases (how it is read), and a
  list without any `confirm`.

### Generic release commands

A project without release scripts of its own can call `molten release`, which reads everything from
`.molten/project.json`: `branches` (trunk and release branch), `versions.files` (where the version is written),
`versions.tagprefix` and `versions.notes`. Each command follows the rules above: non-interactive, safe to run again,
and the cut is prepared in a release worktree beside the main checkout (`../<repo>-release`), never in the checkout.

| Command | Phase | What it does |
| --- | --- | --- |
| `molten release promote --workflow <file> [--tag {tag}]` | `prepare` | Brings the trunk onto the release branch: a fast-forward, else a merge commit, refused when the result's tree differs from the trunk's (a release commit not carried back). The named GitHub workflows must be green on the trunk's commit: a missing run is started and waited for (up to 90 minutes), a red one stops the promotion. Pushed without force. `--dry-run` pushes and starts nothing. `--tag {tag}` (a template step passes it, so a project's steps need no other change) makes the release read the version's release line (FR-REL-007, "Releasing from a release line" below): a release candidate of a version frozen on its line promotes nothing but requires the line's CI green on its head, a public release promotes the line instead of the trunk, and another version's line open refuses the step. Without a freeze for the version nothing differs. |
| `molten release ready {tag} [--pr]` | `prepare`, first | Checks, before anything is written, everything known to stop the release later, and lists it in one report (`ok`, `fixed`, `warning` or `problem` per line): the version files, origin, the tag and its number, the release branch and the release commits it has not given back to the trunk, the RC branch's trunk with `--pr`, then GitHub: it answers (`gh` is signed in), the version's milestone is there (open issues are a warning, a missing milestone is one too unless the commits name a ticket), and the release ticket, which it creates when the milestone holds none. It blocks only on what GitHub or the system would refuse anyway, and writes nothing but that ticket. Mission Control runs it as the first phase of the preparation of a release cut by `molten release prepare` (the card shows it as "Checking the release is ready"); `prepare` makes the same checks again before it writes, and `finalize`, `open-pr` and `tag --rc-branch` check the prepared tree and the ticket the same way, in one report, before they commit, whoever starts them. |
| `molten release prepare {tag}` | `prepare` | Checks the tag (a release of the project, the next candidate number, above the last public release, not taken here or on origin, and everything `ready` lists), writes the version in every `versions.files` place (read back), writes the engineering record (`.internal.md`: the tickets the commits since the previous release claim, with their titles, the milestone's closed issues, the commits claiming no ticket) and the public notes, unless the release branch already has them (then it only stamps their `date`): written by `versions.notesagent` from the record and audited, else (no agent, two refused attempts, or `MOLTEN_RELEASE_NOTES_AI=off`) the conventional commit subjects (`feat` under New; `fix`, `perf`, `revert` under Fixed; no scope, no ticket number). Then, for each `versions.notelanguages` language, the agent translates the English notes into its file (`releases/{tag}.fr.md`), which is the English text marked `draft: true` when there is no agent or its translation is refused. Announces the English notes with `▶ notes:`. Commits nothing. |
| `molten release notes {tag}` | none, `notes: true` | Rewrites the record and the public notes of the prepared release (`--plain`: from the commit subjects), then translates them into each `versions.notelanguages` language. `--translate` keeps the English notes as they are and translates them again. `--check` only audits the notes of every language as finalize does. In a terminal, it then offers accept, edit, redo, plain, translate again or quit. |
| `molten release finalize {tag}` | `cut`, with `confirm` | Checks the prepared tree again (the version read back, only the release files changed, the release branch not moved, the notes present, not a draft and accepted by the audit: no ticket reference, no link into the repository, no commit or ticket count, at most 25 non-empty lines), runs the `release.preflight` checks of the project, in the same report (a failed check refuses the release before anything is committed), commits `chore(release): {tag} (rc\|public)`, tags it and pushes the release branch and the tag atomically. A refused push undoes the local commit and tag, so the step can be run again. |
| `molten release prepare {tag} --pr` | `prepare` | For a release branch that takes pull requests only (a ruleset or a branch protection requiring a pull request or checks, nobody able to bypass it): the same checks, bump and notes, on the RC branch (`.saasfoundry.json` `workflow.branchNaming.release`, else `rc-{version}`, `{version}` being X.Y.Z) made from the trunk as origin has it. When the release branch is not in the RC branch's history, it is merged in first if that merge is clean and changes no file of the trunk (after a release by pull request: the same release commit on both sides); else it says so, for the reconciliation. |
| `molten release reconcile {tag}` | `prepare`, after `prepare --pr` | When the release branch and the trunk diverged although every commit of the release branch has its equivalent on the trunk (`git cherry`), merges the release branch into the RC branch with `-s ours`: the tree stays the trunk's and the pull request merges. Refused, naming them, when a commit of the release branch has no equivalent on the trunk. Nothing when the release branch is already in the RC branch's history (the usual case once releases come back by merge commit), so the step stays in the pipeline for good. |
| `molten release open-pr {tag}` | `cut`, with `confirm` | Checks the prepared tree as finalize does, commits `chore(release): {tag} (rc\|public)` on the RC branch, refuses (undoing the commit) when the RC branch does not hold the release branch, which GitHub's strict checks require, pushes the RC branch (`--force-with-lease`) and opens its pull request to the release branch, titled like the commit (or updates the open one); when the commits name the release's ticket, the body holds one `Closes #ticket` line, alone. `merge-pr` keeps GitHub's own merge message. |
| `molten release merge-pr {tag} [--method merge\|squash\|rebase]` | `cut`, with `confirm` | Waits for the pull request's required checks (`gh pr checks --required`, up to 90 minutes) and for GitHub to let it merge, then merges it (`--merge` by default, `--match-head-commit`). A failed check, a branch behind its base or a conflict stops it; an already merged pull request is reported as merged. The `confirm` is the developer's approval of the merge. |
| `molten release tag {tag}` | `cut`, with `confirm` | Finds the commit the merged pull request left on the release branch (the merge commit), reads the version back from it, runs the `release.preflight` checks on it, tags it and pushes the tag only. |
| `molten release tag {tag} --rc-branch` | `cut`, with `confirm` | For a release candidate nothing publishes (no publish workflow starts on its tag; tests may still run on it): runs the `release.preflight` checks, commits the prepared release on the RC branch and pushes the branch and the tag on its head together. Nothing reaches the release branch or the trunk; the labels bumped to the candidate's version stay on the RC branch, and the public release sets them to its own. |
| `molten release sync-back {tag} --merge` | `back`, with `confirm` | Opens the pull request of the release branch itself into the trunk (no intermediate branch, no closing keyword) and merges it with a merge commit once its required checks are green, never squash or rebase: the merge's second parent is the release's own merge commit, and the release branch becomes part of the trunk's history. Stops, saying why, when the release branch moved past the tag, or when the trunk's strict checks want the release branch brought up to date (its rules take pull requests only). Nothing when the trunk already holds the tag. |

Commits the chain makes follow the project's commit convention: when `.saasfoundry.json` `workflow.commitFormat.requireTicket` is set, or a commitlint config wants a `(#N)` scope, they read `chore(#N): release v1.2.0`, `chore(#N): sync release candidate with master`, within commitlint's header length. The ticket is `--ticket N`, else `MOLTEN_RELEASE_TICKET`, else the issue of the version's milestone titled "Release vX.Y.Z" (looked up among every issue of the milestone, closed ones included, by that title alone), which the release creates there when the milestone holds none: through the project's ticket tool when its workflow has one (on its board, a task of low complexity, nature internal), else as a plain issue. It never creates a second one, and stops with `--ticket N` as the way out when the project is not on GitHub or the version has no milestone. Every release commit carries a `Molten-Release: {tag}` trailer. When the project's git hooks need its dependencies (husky, lefthook, commitlint, lint-staged), `prepare` installs them in the release worktree first: `ci.prepare`, else the package manager's clean install read from the lockfile. `close-milestone` waits until every run the tag started ended green (an environment approval keeps it waiting) and the GitHub release, if any, is published. The files the chain writes or commits (the notes, the engineering record, `versions.changelogs`, the version files) go through the project's formatter in the release worktree, after `prepare` and `notes` wrote them and again before the `finalize`, `open-pr` and `tag --rc-branch` commit, so a CI that checks the formatting stays green: `versions.format` when declared, else the project's prettier (a prettier config, or prettier in package.json) from its `node_modules` (installed as for the git hooks when missing). Each pass prints `▶ format: formatted <formatter>`, `▶ format: none` or `▶ format: failed <command>`; the release panel says, before the commit, when no formatter was found or it failed. A missing or failing formatter never stops the chain.
| `molten release close-milestone {tag}` | `publish` | For a public release whose GitHub release is published: closes the open milestone named after its version (or its line, `v1` for 1.x.y), listing its open issues as a warning. A release candidate leaves the milestone open. |
| `molten release sync-back {tag}` | `back` | Cherry-picks the release commit (for a tag on a pull request's merge commit, the release commit it merged) onto the trunk in `chore/sync-back-{tag}`, pushes it and opens the pull request (or reuses the open one); nothing when the trunk already has it. |
| `molten release dispatch <file> [--ref <branch or tag>] [--field key=value]` | `publish`, or a `cd` step | Starts a GitHub workflow by `workflow_dispatch` on the trunk (or `--ref`, e.g. `{tag}` for a docs deploy at the release), follows the run it started to its end (up to 90 minutes) and fails when it fails. While a job waits for an environment's approval it prints `▶ approval: <environment> <run url>` (then `▶ approved: <environment>`): the release panel shows "Waiting for approval of <environment>" with the link. |
| `molten release rehearse --workflow <file> [--ref <branch>] [--field key=value] [--download <folder>]` | a `cd` step, outside the release | Builds the release files without a tag, to install and check them before a release: starts the project's release workflow by `workflow_dispatch` on the trunk (or `--ref`), waits for it (up to 90 minutes), then lists the run's artifacts and their expiry, and with `--download` fetches them into `<folder>/<short commit>/`. The workflow must publish nothing when dispatched. Run again on the same commit, it follows the rehearsal still running, or reuses the green one whose artifacts are still there; a run with `--field` is always a new one. |
| `molten release freeze <X.Y.Z> [--at <commit>] [--no-milestone] [--allow-open]` | a `cd` step, before the release | Cuts the release line of a milestone (FR-REL-006): the branch named by `.saasfoundry.json` `workflow.branchNaming.release`, else `rc-{version}`, created on origin from one commit of origin's trunk, with an atomic push that also records the freeze (`refs/molten/freeze/X.Y.Z`, which the release chain reads a line by; the branch is never forced, the trunk and the release branch are never touched, nor the checkout). The commit is the one the installed gold was built from (read in the manifest of the pipeline's `gold` build) when it is on the trunk and after the last public release, else the trunk's head; `--at` names another commit of the trunk (a full or short hexadecimal id). A patch version (`X.Y.Z`, Z above 0) is cut from the last public tag of its X.Y by default, and `--at` must be after that tag. Refused, nothing pushed, with the reason, when the version is not a public one above the last public release, is already tagged, its line exists (the log says where it points) or another release line is open, the commit is not on the trunk, or origin cannot be reached. The open milestone titled with the version is required (`--no-milestone` skips it, and off GitHub it is skipped): its open issues block the freeze (`move, cancel or finish them`, each named), `--allow-open` freezes anyway and the log says so. In a project that SaaSFoundry manages the release ticket is found or created and moved to In progress before the push, and a refusal of the workflow's guards stops the freeze with their message. The log names the line, the commit and where it came from, and the tickets since the last public release by milestone. |
| `molten release unfreeze <X.Y.Z>` | none | Abandons the release line: refused, with the list, while a commit of the line has no equivalent on the trunk (a cherry-pick counts), else deletes the line and the record of its freeze on origin. The tags cut on it stay. |
| `molten release line [--ticket N] [--json]` | none | With `--ticket N`: prints `base` (the branch a worktree for the ticket is cut from) and `target` (the branch its pull request goes into), then why. A ticket whose milestone is the frozen version is built from the release line (`origin/rc-X.Y.Z`) and targets it; any other ticket, a project without a line and a project off GitHub are built from the trunk. Use it, until the project's workflow knows release lines, in place of the base and target the workflow names (FR-REL-008). Without `--ticket`: the open release line, the changes of the line the trunk has no equivalent of (`not on develop yet`, with the state of their carry pull request) and the tickets of the line's milestone closed after the freeze whose change is on the trunk and not on the line (offered, never carried unasked). |
| `molten release carry [<pr\|commit>] [--ticket N] [--to <trunk\|line>] [--json]` | none | Carries a fix between the release line and the trunk by a pull request of its own (FR-REL-008): a merged pull request (`123`, `#123` or its URL) or a commit of the line goes to the trunk, one of the trunk's to the line (`--to` says the side). The change is cherry-picked with `-x` (`-m 1` for a merge commit) onto `fix/{N}-carry-to-<target>` (the project's `fix` branch pattern, `-2`, `-3` when the name is taken) cut from the target in a worktree of its own inside the git folder, with git's hooks off, pushed plainly (never forced) and opened as a pull request into the target, titled with the ticket and `carry to <target>`, its body linking the source and holding a `<!-- molten-carry … -->` marker per source. Run again it updates the open carry pull request, never opens a second, and opens nothing when the target holds the change already (patch equivalence, a cherry-pick reference, or a merged carry pull request, never the commit id alone: the line may be rebased). `--ticket N --to <side>` carries every commit of the ticket the target lacks; to the line, the ticket must be closed and in the frozen version's milestone (the tickets `molten release line` offers), and a carry pull request merged into a side is never read as a fix of that side, so it is never carried back. A conflict opens nothing, pushes nothing and names the files. Off GitHub the branch is pushed and the log says to open its pull request there. While MoltenTerm runs it does this once a minute for every pull request merged into the line, and tells the developer of a conflict (with an action that hands it to the project's coding agent in a worktree of its own), of a carry opened, and that the installed gold is out of date once the line moved. |

**The release ticket's status.** In a project that SaaSFoundry manages (a `.saasfoundry.json` that declares `workflow.tool` and `workflow.statuses`, and the workflow skill's `workflow-cli.sh` under `.claude/skills/sf-workflow/` or `.agents/skills/sf-workflow/`), the chain moves the release ticket through the workflow as the release advances, with `workflow-cli.sh update-status` so that the workflow's guards run: `prepare` moves it to In progress (before it writes anything), pushing the RC branch (`open-pr`, `tag --rc-branch`) to AI testing, opening the RC pull request to In review, and a public release back on the trunk (`sync-back --merge`, or `sync-back` once the trunk holds the tag) to Done. A release candidate that comes back leaves the version's ticket open. The names come from the manifest, as it spells them; a moment the workflow has no status for is skipped, a ticket already at or past a status (the order of the manifest's list) is never moved back, and each move or reason not to move is printed (`Release ticket #N moved from X to Y`). A refusal of the guards stops the step with their message as its last line and changes nothing else: fix the cause, or move the ticket by hand (the developer's call), and run the step again, which finishes the move. The chain sets no escape hatch and passes none its environment carries. Without a manifest, a workflow, its CLI, or a commit format that names a ticket, nothing is called.

`molten release plan [--rc|--public] [--version X.Y.Z] [--json]` shows what the Release menu would start: the tag,
the milestone it ships and the milestone's open issues. A finished milestone comes first: an open milestone naming a
version above the last public release, with every issue closed and no tag yet, is the release proposed (the lowest of
them), and the version the commits suggest is shown beside it as a note when it differs, never in its place; a
milestone with open issues is never proposed over the commits. `--version` always wins. Off GitHub, nothing waits for CI, opens a pull request or
closes a milestone. While a release line is open, `plan` also reports it (`line` in the JSON, as `molten release line` prints it): the changes
of the line the trunk lacks, which block closing the line while one remains (FR-REL-007), and the tickets offered to it. Steps run by Mission
Control find `molten` first on their PATH: it is the running app's own.

### Releasing from a release line (FR-REL-007)

A version frozen by `molten release freeze` is released from its line `rc-X.Y.Z`, never from the trunk: the trunk's later commits are in no
candidate and no public release unless a carry took them to the line. The steps are the same; they read the line from the tag.

What makes a version frozen is the freeze's own record on origin, `refs/molten/freeze/X.Y.Z` (at the commit the line was cut at, pushed with
the line in one atomic push, deleted with it by `unfreeze` and by the close of the line; it is no branch or tag, so no workflow starts on it).
Never the shape of a branch: the pull-request flow leaves an `rc-X.Y.Z` branch of its own on origin, at its tag after a candidate, which looks
like a line and is not one. A project that never froze takes every step as it always did: its `rc-X.Y.Z` branch is made again from the trunk
and replaced, `promote` needs no tag, no other version is refused, and no milestone is read for it. A line cut before the record existed has
none, and `ready` and `prepare` without `--pr` warn of an `rc-X.Y.Z` on origin with no record of its freeze, since it looks like the
pull-request flow's own branch (which that flow expects, so `--pr` is never warned): record its freeze in place, at the commit it was cut from, which touches neither the line nor its fixes
(`git merge-base origin/rc-X.Y.Z origin/develop` prints the commit, then `git push origin <commit>:refs/molten/freeze/X.Y.Z`). `unfreeze`
and freezing again is the way only for a line that holds nothing the trunk lacks: `unfreeze` refuses a line holding a fix the trunk has no
equivalent of, until `molten release carry` has carried it. A freeze whose line is gone from origin is an error for the chain, never a line
made again from the trunk; `unfreeze` clears the record.

- **Candidate** (`promote`, `prepare`, `notes`, `finalize` of `X.Y.Z-N`): `promote --tag` requires the line's own workflows green on its head (one
  run is dispatched on the line when none qualifies) and notes that commit; the candidate is then prepared in the release worktree from
  `origin/<line>`, committed and tagged on the line, and the line and the tag pushed together (`--atomic`, the line by `--force-with-lease` on
  the head read at the preparation, so a line that moved since says to prepare again). A candidate is cut only on the commit its promotion
  verified: a fix merged on the line since is refused ("promote again"), at `finalize` and at `tag --rc-branch`. A cut whose tag was not
  promoted (a pipeline with no promote step) is gated by what its pipeline holds. The release branch and the trunk are not touched.
  `sync-back` of the candidate says there is nothing to do and succeeds; the next candidate goes on from the line. The release ticket moves
  to AI Testing. The release workflow admits a candidate tag on the line (`origin/rc-X.Y.Z`) as on `main`; a public tag is on `main` only.
- **Public release**: `promote --tag X.Y.Z` brings the line onto the release branch (a fast-forward, else a merge commit whose tree is exactly the
  line's) once the workflows are green on the line's own head (the line's branch carries the runs, one is dispatched on it when none
  qualifies). Refused, nothing pushed, when the release branch holds a change the line lacks, and when the line holds commits past its last
  candidate (a fix merged since is cut into another candidate first, as the pull-request flow requires). `prepare`, `notes` and `finalize` then run on the
  release branch as without a line, after checking that its tree is the line's (`promote` again when it is not). `promote` without `--tag`
  refuses while a line the freeze recorded is open: it would release the trunk.
- **Pull-request flow** (`prepare --pr`): the RC branch is the line itself: it is continued from its head, never made again from the trunk
  (a candidate merged into the release branch and tagged there leaves the line behind its tag, and it is still the line), and the pushes
  (`open-pr`, `tag --rc-branch`) lease on the head read. The pull request `rc-X.Y.Z` into the release branch carries the line and the release
  commit only. A release commit pushed for a pull request that is then abandoned stays on the line: the next candidate goes on from it and bumps
  over it. A candidate merged by its pull request reaches the release branch (that is how this flow publishes it); one cut with
  `tag --rc-branch` does not. A stable version is refused when the line moved past its last candidate, tagged on the line or on the merge
  commit of its pull request (the commits are listed): cut another candidate first.
- **Sync-back** of the public release brings the line back by a merge commit, never a cherry-pick. The plain step, like every other sync-back,
  opens the pull request of the release branch into the trunk and leaves it to the developer, saying how to merge it; `sync-back --merge` is the
  consent to merge it once its checks are green. A conflict stops the step naming the files and merges nothing. Once the tag is in the trunk's
  history (merged by `--merge`, or by the developer and the step run again), the line and its record are deleted on origin (the tags stay) and
  the log says so, but only when nothing of the line would be lost: its head is in the trunk's history, or each of its commits that is not a
  merge has its patch there. Otherwise the line is kept and the commits are listed. The release ticket moves to Done once the public release is
  back on the trunk.
- **Another version** is refused while a line is open (`promote`, `prepare`, `ready`), naming the line: release it, or abandon it with
  `molten release unfreeze`. `molten release plan` proposes the line's version for both channels.

## Ids

Ids (`name` of a job, `id` of a build or step) are lowercase letters, digits, `.`, `_` and `-`, unique in their list.

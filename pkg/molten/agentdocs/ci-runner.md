# A machine of the project's own as a runner of its remote CI

A server or a spare computer can run the project's remote CI (its GitHub Actions jobs) instead of GitHub's hosted runners, on minutes the developer does not pay for. MoltenTerm does not install, register or reach that machine: it is a GitHub self-hosted runner that the developer sets up on the machine itself. MoltenTerm only **names it by its label**, **reads its state** and **says where a job ran**.

Read the security notes first. A self-hosted runner executes the code of the workflows that target it.

## Security notes

- **A dedicated user, without admin rights.** The runner runs as a user made for it: no `sudo`, no access to another user's files. `config.sh` is run as that user (`sudo -u <dedicated user> ./config.sh ...`), and the service is installed from an administrator account.
- **Never on pull requests from forks of a public repository.** Anyone can open one, and its workflow would run their code on the machine. GitHub advises against self-hosted runners on public repositories altogether. A job on the runner either starts only on `push`, or guards itself: `if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository`.
  - Only two comparisons guard: the pull request's head repository against `github.repository` (in either order), and `github.event_name == 'push'`, alone or joined by `||` and `&&` as long as each way a pull request can get in is kept out. `github.repository == 'owner/repo'` does not guard: on a fork's pull request `github.repository` is the base repository, so the condition is true. Neither does a `!=` on the head repository or on the event name.
  - A job in a reusable workflow (`on: workflow_call`) is reached by the pull requests of every workflow that calls it with `uses: ./.github/workflows/...`: the guard is on the calling job's `if` or on the job itself.
  - `molten project validate` warns about a job on the runner that a pull request can start without such a guard, through a reusable workflow included.
- **Require approval for workflows from outside collaborators.** In the repository's settings, under Actions, so that a stranger's pull request never starts a job by itself.
- **Prefer an ephemeral runner** when the machine can be registered again for each job (`config.sh --ephemeral`): it takes one job and removes itself, so what a job leaves behind never reaches the next one.
- **Nothing personal on the machine.** No personal keys, no password manager, no other project's secrets. Keep the machine and the runner up to date.

## What MoltenTerm never does

MoltenTerm never asks for, stores or writes a runner token, an SSH key, an address or a user name. No file of the project (`.molten/project.json`, `.saasfoundry.json`) holds one: `molten project validate` refuses a field of `ci` that names an address or a credential (`host`, `ssh`, `token`, `password`...). The registration token is requested by the developer, with the developer's own `gh`, and given to `config.sh` on the machine when it asks for it. There is no field for it and no "Register" button.

The token is a secret that opens the machine to the repository, so it never goes where MoltenTerm or an agent can read it: not on a command line (`config.sh` asks for it, which also keeps it out of the shell's history), and not on the screen of a MoltenTerm terminal, whose scrollback MoltenTerm and the agents of the workspace can read.

## 1. Register the runner on the machine

In a terminal that is **not one of MoltenTerm's**, on the developer's computer (needs the admin role on the repository), ask for the registration token and send it to the clipboard instead of the screen. Use the clipboard tool of the computer where `<clipboard tool>` stands (`pbcopy`, `xclip -selection clipboard`, `clip`...):

```
gh api -X POST repos/<owner>/<repo>/actions/runners/registration-token --jq .token | <clipboard tool>
```

Then, on the machine, from an administrator account and in the runner's folder (GitHub's "Add runner" page for the repository gives the download), register the runner as the dedicated user. `config.sh` asks for the token: paste it there.

```
sudo -u <dedicated user> ./config.sh --url https://github.com/<owner>/<repo> --labels <label>
```

Then install the runner as a service, still from the administrator account:

```
sudo ./svc.sh install <dedicated user>
sudo ./svc.sh start
```

The user that `svc.sh` takes is read on Linux only. On another system the service runs as the account that installs it: sign in as the dedicated user to install it.

`<label>` is the name the project uses for the machine. It is made of letters, digits, `-` and `_`, at most 32 characters, is not only digits, and is not `github`, `local` or one of GitHub's own runner labels (`self-hosted`, `linux`, `macos`, `windows`, `x64`, `arm64`...). The token stays in the developer's hands: an agent never requests it and never runs these commands.

## 2. Run the jobs there

In the workflow, the job asks for the machine by its label (and guards against forks when the repository is public):

```yaml
jobs:
  backend:
    name: Backend
    if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on: [self-hosted, <label>]
```

## 3. Name it in the project

Without SaaSFoundryAI, in `.molten/project.json`:

```json
{ "ci": { "runner": "<label>" } }
```

With SaaSFoundryAI, the machine is one of `ci.resources.machines[]` of `.saasfoundry.json` (its `label`), which MoltenTerm reads and never writes. SaaSFoundryAI's `ci.overflow.to` accepts `github` only for now in MoltenTerm: until MoltenTerm sends the overflow to a machine of the manifest, the jobs overflow to GitHub's runners, and the workflows' `runs-on` is what puts them on the machine.

## 4. Check

```
molten project validate
```

It warns when no workflow of the repository runs on the label (the project's remote jobs still run on GitHub's hosted runners), and when a job on the label can be started by a pull request from a fork, directly or through a reusable workflow.

## What the state does

MoltenTerm reads the state of the label with the developer's own `gh` (`repos/<owner>/<repo>/actions/runners`), from the backend only, once per few seconds at most and cached for a while: `online`, `busy`, `offline`, or `unknown` when GitHub does not list the runners to the developer's account (it needs the admin role), when `gh` is signed out or when GitHub cannot be reached.

- A job of the local CI whose remote jobs run on the machine goes to the remote CI only while the machine is `online` or `busy`.
- When it is `offline`, or `unknown` (which counts as offline), the job runs on this computer and its status says why: `local: the project's runner <label> is offline`. Nothing waits for the machine.
- A job handed to the machine that is still queued (the machine has not started it) when the machine reads `offline` is taken back: it runs on this computer and says `local: the project's runner <label> went offline before it started the job`, instead of waiting in GitHub's queue until the run's limit and ending red. The state is read again on each poll of the run, from the same read the panel uses, so GitHub is asked no more often than the cache allows. A job the machine has started stays with it, and a state that is `unknown` takes nothing back.
- A job that ran on the machine says so: `ran on self-hosted <label> run <id>`, in `molten ci status` (`where`, `runner`), in the log of the job and in its `local-<job>` commit status.

`molten ci status --json` gives each job's `place`, `where`, `runner`, `url` and `why`.

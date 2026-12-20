# A machine of the project's own as a runner of its remote CI

A server or a spare computer can run the project's remote CI (its GitHub Actions jobs) instead of GitHub's hosted runners, on minutes the developer does not pay for. MoltenTerm does not install, register or reach that machine: it is a GitHub self-hosted runner that the developer sets up on the machine itself. MoltenTerm only **names it by its label**, **reads its state** and **says where a job ran**.

Read the security notes first. A self-hosted runner executes the code of the workflows that target it.

## Security notes

- **A dedicated user, without admin rights.** The runner's service runs as a user made for it: no `sudo`, no access to another user's files.
- **Never on pull requests from forks of a public repository.** Anyone can open one, and its workflow would run their code on the machine. A job on the runner either starts only on `push`, or guards itself: `if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository`. `molten project validate` warns about a job on the runner that a pull request can start without such a guard.
- **Nothing personal on the machine.** No personal keys, no password manager, no other project's secrets. Keep the machine and the runner up to date.

## What MoltenTerm never does

MoltenTerm never asks for, stores or writes a runner token, an SSH key, an address or a user name. No file of the project (`.molten/project.json`, `.saasfoundry.json`) holds one: `molten project validate` refuses a field of `ci` that names an address or a credential (`host`, `ssh`, `token`, `password`...). The registration token is requested by the developer, with the developer's own `gh`, in a terminal, and typed on the machine by hand. There is no field for it and no "Register" button.

## 1. Register the runner on the machine

In a terminal of the developer's computer (needs the admin role on the repository):

```
gh api -X POST repos/<owner>/<repo>/actions/runners/registration-token --jq .token
```

Then, on the machine, in the runner's folder (GitHub's "Add runner" page for the repository gives the download):

```
./config.sh --url https://github.com/<owner>/<repo> --labels <label> --token <token>
sudo ./svc.sh install <dedicated user>
sudo ./svc.sh start
```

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

It warns when no workflow of the repository runs on the label (the project's remote jobs still run on GitHub's hosted runners), and when a job on the label can be started by a pull request from a fork.

## What the state does

MoltenTerm reads the state of the label with the developer's own `gh` (`repos/<owner>/<repo>/actions/runners`), from the backend only, once per few seconds at most and cached for a while: `online`, `busy`, `offline`, or `unknown` when GitHub does not list the runners to the developer's account (it needs the admin role), when `gh` is signed out or when GitHub cannot be reached.

- A job of the local CI whose remote jobs run on the machine goes to the remote CI only while the machine is `online` or `busy`.
- When it is `offline`, or `unknown` (which counts as offline), the job runs on this computer and its status says why: `local: the project's runner <label> is offline`. Nothing waits for the machine.
- A job that ran on the machine says so: `ran on self-hosted <label> run <id>`, in `molten ci status` (`where`, `runner`), in the log of the job and in its `local-<job>` commit status.

`molten ci status --json` gives each job's `place`, `where`, `runner`, `url` and `why`.

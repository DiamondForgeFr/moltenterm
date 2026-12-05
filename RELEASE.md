# Releasing MoltenTerm

How a MoltenTerm build reaches people, and the checklist to walk before it does. The process is generic and works for
any standalone app: Mission Control runs it from the project's `.molten/project.json` (Project tab › Release, and
CI/CD › CD for the rehearsal), through the `molten release` commands (`pkg/molten/agentdocs/pipeline-format.md`,
"Generic release commands"). MoltenTerm is its first user. `UPSTREAM.md`, "Releases", has the details of each step.
Wave's `RELEASES.md` describes Wave's own process and does not apply.

## Who gets what

| Build | Made by | Who gets it | Identity |
| --- | --- | --- | --- |
| Dev | `task dev` | the developer, from the checkout | `moltenterm-dev` folders |
| Gold | Mission Control › Build local › Gold (`scripts/moltenterm-build-gold.sh`) | the developer's daily app, updated from the local builds folder (#64) | `fr.diamondforge.moltenterm.gold`, `moltenterm-gold` folders, signed "MoltenTerm Local" |
| Rehearsal | CI/CD › CD › Rehearse (`molten release rehearse`, `release.yml` dispatched) | nobody: 14-day artifacts of the run, to install and check | the release's |
| Release candidate `vX.Y.Z-N` | Release › Release candidate | whoever installs it from its GitHub prerelease, and anyone with "Also get release candidates" on (off by default: a candidate install then moves to the next public release); never the latest release | `fr.diamondforge.moltenterm`, `moltenterm` folders |
| Public `vX.Y.Z` | Release › Public | everyone, once the developer publishes its draft on GitHub | the same |

Nothing of this is published by an agent: the tag is pushed on the developer's confirmed click (finalize), and a
public release goes to people only when the developer publishes its draft on GitHub.

## The gold and releases on one Mac

The gold and a release can be installed and run side by side. The gold has its own bundle identifier, data and
configuration folders, and single-instance lock. A release never reads the gold's workspaces, and the gold never reads
the release's. The privacy grants given to one never replace the other's: macOS keeps one entry per bundle
identifier, and the gold's stays tied to its "MoltenTerm Local" certificate (#224). Their names and icons differ
(MoltenTerm, MoltenTerm Gold). Two things are shared:

- `~/Library/Caches/moltenterm`, which holds caches only;
- the durable job sockets under `/tmp/waveterm-<uid>`, which are keyed by job id.

Test a release on a **separate macOS user** anyway: it is the only way to see what a new user sees (first run,
onboarding, permission prompts). Never give Full Disk Access to a build whose bundle identifier is the gold's.

## Before the first release (once)

- `release.yml` is on `develop` and reaches `main` with the first promotion. GitHub already knows it, so the
  rehearsal can be dispatched from `develop` before that.
- macOS Developer ID signing and notarization (#507) come before the first public release: the `release` environment
  and its seven secrets exist (below, "macOS signing"). A public tag fails before packaging when they are missing;
  rehearsals remain ad hoc and candidates retain optional signing.
- The milestone of the release is triaged: `molten release plan` lists its open issues. They are reported, never
  blocking.
- The release key exists, its public key is committed and its two secrets are set (below, "The release key"). Public
  tags require these inputs; candidates and rehearsals may be unsigned only when all signing material is absent.

## The release key

Every release is signed with the DiamondForge release key (#576), the same GPG key as Notulia's Linux packages
(DiamondForgeFr/Notulia#1110): a company key, not a product key. `release.yml` signs `SHA256SUMS.txt` into
`SHA256SUMS.txt.asc` (`scripts/moltenterm-release-sign.sh`), so one signature covers every file, and adds a detached
`.asc` beside each AppImage and deb. Linux has no Gatekeeper or SmartScreen: this is provenance, not a condition to
open the app, and it prepares a future apt repository. The rehearsal signs too.

- **Fingerprint:** `A2E8 049B B69F 4662 0E99  C304 B003 BEB5 DC25 CABA` ("DiamondForge Releases", ed25519,
  created 2026-10-13, expires 2031-10-12). Also in `UPSTREAM.md` ("Releases"), and on the website once it exists.
- **Public key:** `release-signing-key.asc` at the root of the repository.
- **Secrets:** `RELEASE_GPG_PRIVATE_KEY` (the armoured private key) and `RELEASE_GPG_PASSPHRASE`.

The switch is the committed public key together with the secrets, as in Notulia:

| Committed public key | Secrets | Result |
| --- | --- | --- |
| no | no | public tags fail; candidates and rehearsals continue unsigned with an explicit notice |
| yes | yes, the same key | every signature is made, verified against the committed key alone (`gpgv`), then published |
| one without the other, another key, or a wrong passphrase | | **the run fails** before anything is published |

The key is created by the developer, on their Mac, never by an agent or the CI.

### Create it (once, for every DiamondForge product)

If it was already created for Notulia, skip to "Set it": the same key signs both. Otherwise, in a throwaway GnuPG
folder so that it never enters the machine's keyring (a short path: gpg-agent's socket lives in it):

```bash
brew install gnupg
export GNUPGHOME="$(mktemp -d /tmp/release-key.XXXXXX)"
cd "$GNUPGHOME"
gpg --quick-generate-key "DiamondForge Releases <releases@diamondforge.fr>" ed25519 sign 5y
# asks for a passphrase: generate it in the password manager
gpg --armor --export-secret-keys > release-signing-private.asc   # asks for the passphrase again
gpg --armor --export > release-signing-key.asc
gpg --fingerprint
```

**Back up offline**, in the password manager: `release-signing-private.asc`, the passphrase, and the revocation
certificate GnuPG wrote in `$GNUPGHOME/openpgp-revocs.d/`. The private key never goes into a repository.

### Set it

From the same folder:

```bash
gh secret set RELEASE_GPG_PRIVATE_KEY --repo DiamondForgeFr/moltenterm < release-signing-private.asc
gh secret set RELEASE_GPG_PASSPHRASE --repo DiamondForgeFr/moltenterm   # asks for the value, keeps it out of the history
gh secret list --repo DiamondForgeFr/moltenterm                        # both appear
cp release-signing-key.asc <checkout>/release-signing-key.asc            # then commit it on a ticket branch, with its PR
```

Write the fingerprint above in the same pull request, then move `$GNUPGHOME` to the trash. The secrets and the public
key arrive **together**: a release or a rehearsal run with only one of them fails, on purpose. Run a rehearsal once
the pull request is merged: its summary names the fingerprint.

### Extend, rotate, revoke

- **Expiry** (five years): before it, import the backup in a throwaway `GNUPGHOME`, run
  `gpg --quick-set-expire <fingerprint> 5y`, export both files again, set `RELEASE_GPG_PRIVATE_KEY` again and commit
  the new `release-signing-key.asc`. The fingerprint does not change. An expired key fails the run.
- **Rotation**: create a new key as above, then replace the two secrets and the committed public key in one pull
  request, and publish the new fingerprint. Older releases stay verifiable with the old public key: keep its
  fingerprint listed here as retired.
- **Compromise**: import the revocation certificate (`gpg --import <fingerprint>.rev`, once the colon GnuPG puts
  before its `-----BEGIN` line is removed), export the revoked public key, publish it in place of the old one with a
  new key, and say so in the next release notes.

### What a user does

```bash
curl -fsSL https://raw.githubusercontent.com/DiamondForgeFr/moltenterm/main/release-signing-key.asc | gpg --import
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt   # names the fingerprint above
sha256sum --ignore-missing -c SHA256SUMS.txt     # shasum -a 256 --ignore-missing -c on macOS
```

The release text carries these commands, with the fingerprint once the release is signed.

## macOS signing

A release's macOS builds are signed with the DiamondForge **Developer ID Application** certificate, notarized by Apple
and stapled (#507), so a downloaded MoltenTerm opens without a Gatekeeper override and keeps its privacy grants from one
release to the next. `release.yml` does it when the seven secrets below exist, and stays ad hoc while none does; a
partial set fails the run. Public tags require all seven inputs. A rehearsal is always ad hoc, even on the public
channel. The mechanics are in `scripts/macos-signing/README.md`.

### Public release gates (#976)

Public tags require verification of both architectures' final ZIP contents and read-only mounted DMG contents,
including the app, embedded helpers, Developer ID/team, notarization, stapling and Gatekeeper. The successful job
writes `macos-verification.json`, binding the final payload hashes to the commit, version and workflow run. This is
workflow evidence, not a replacement for Apple's signature or the clean-computer acceptance checks in #880.

The publication job validates exact filenames, versions, architectures, feeds and all four macOS blockmaps. Signed
checksums cover these files and the verification record. Missing or extra files, stale metadata, invalid signatures
or mismatched evidence fail before any GitHub release mutation. Public releases still start as drafts for a human to
publish. Rerunning any existing release, including a draft, never changes its assets: missing or different bytes
require explicit human repair. This avoids replacing a draft's assets while a human publishes it.
Since signatures and run evidence can differ on a rebuild, a new build may be refused even for the same commit.

### Get the credentials (once)

1. Enroll DiamondForge (the SASU) in the Apple Developer Program as an organization: it needs the company's D-U-N-S
   number and the legal entity's name exactly as Dun & Bradstreet has it. Apple confirms in a few days.
2. On a Mac logged in to the developer account, create a **Developer ID Application** certificate (Xcode › Settings ›
   Accounts › Manage Certificates › +, or developer.apple.com › Certificates with a CSR from Keychain Access). Only the
   Account Holder can create one. Export it **with its private key** from Keychain Access as a `.p12`, with a strong
   password generated in the password manager. Store the `.p12` and its password there too, then delete the exported
   file.
3. Read its fingerprint: `security find-identity -v -p codesigning` lists `<40 hex> "Developer ID Application: … (TEAMID)"`.
   The 40 hex characters are the fingerprint, the 10 characters in brackets are the team ID.
4. App Store Connect › Users and Access › Integrations › **Team Keys**: generate a key with the Developer role. Note its
   key ID and the issuer ID shown above the list, download the `.p8` (only once), store it in the password manager.

### Set them (once, and at each renewal)

Settings › Environments › New environment `release`:

- Deployment branches and tags: **Selected branches and tags**, add the tag rule `v*` and the branch rule
  `macos-signing-probe`. Only a release tag's run and the Developer ID probe (`macos-signing-probe.yml`, #880, publishes
  nothing) can then read the secrets; a rehearsal, a pull request or any other branch cannot.
- Optionally, Required reviewers: the developer, to approve each release's signing job.
- Environment secrets (never repository secrets: those would reach every job):

| Secret | Value |
| --- | --- |
| `MACOS_CERTIFICATE_P12_BASE64` | `base64 -i DeveloperID.p12 \| tr -d '\n'` |
| `MACOS_CERTIFICATE_PASSWORD` | the `.p12` export password |
| `MACOS_SIGNING_IDENTITY` | the 40-character fingerprint |
| `APPLE_TEAM_ID` | the 10-character team ID |
| `APPLE_API_KEY_BASE64` | `base64 -i AuthKey_<KEYID>.p8 \| tr -d '\n'` |
| `APPLE_API_KEY_ID` | the key ID |
| `APPLE_API_ISSUER` | the issuer ID (a UUID) |

Paste each value with `gh secret set <NAME> --env release` (it reads stdin) rather than on a command line. The next
release candidate is the first signed build: walk the macOS checklist on a separate user, and record it on #880.

The certificate is valid five years; signatures made before it expires stay valid, since they carry a secure
timestamp. Renew it before then and replace the three certificate secrets. Revoke it at Apple only if its key leaks:
revocation also breaks the releases already signed with it.

### Local fallback

When the CI signing fails for a reason that only the builder's own output would explain (CI shows only the stage), or
GitHub is unavailable, sign on the developer's Mac and upload to the draft release:

```bash
git checkout vX.Y.Z && npm ci && task clean && task build:backend && task build:tsunamiscaffold
MOLTENTERM_BUILD_CHANNEL=public npm run build:prod   # rc for a release candidate
node scripts/moltenterm-notices.mjs                  # the third-party notices; the package is refused without them
# the seven variables of the table above, read from the password manager into this shell only
node scripts/macos-signing/package.mjs package -c.publish.provider=github -c.publish.owner=DiamondForgeFr -c.publish.repo=moltenterm
```

It uses its own temporary keychain, never the login keychain, puts the search list back afterwards and deletes the
keychain. Then replace the draft's macOS files (`make/*.dmg`, `make/*.zip`, `make/*.blockmap`, `make/latest-mac.yml`)
with `gh release upload vX.Y.Z <files> --clobber`, and regenerate `SHA256SUMS.txt` and its signature from the full
set of final files (`scripts/moltenterm-release-files.sh`, `scripts/moltenterm-release-sign.sh`) before publishing.

## The steps

1. **Rehearse.** CI/CD › CD › "Rehearse the release build". It builds macOS (arm64, x64: dmg, zip) and Linux (x64,
   arm64: AppImage, deb) from `develop`, with no tag and no release, and downloads them into
   `~/Downloads/MoltenTerm-rehearsal/<short sha>/`. Walk the checklist below on these files.
2. **Release candidate.** Release › Release candidate:
   - promote (`develop` onto `main` once CI is green);
   - prepare (bump and notes in `../MoltenTerm-release`): review the notes;
   - finalize (confirm): runs the preflight checks (below), then `release.yml` builds and publishes the prerelease.

   Walk the checklist on the prerelease's files, then merge the sync-back pull request.
3. **Public release.** Release › Public: the same steps, then publish the draft on GitHub, close the milestone, and
   merge the sync-back.

A point that fails: open a ticket, fix it on `develop`, rehearse again, and cut the next candidate (`-N+1`). Never
re-tag a published candidate.

### The release ticket's status (#2563)

The release moves its ticket ("Release vX.Y.Z") through the project's SaaSFoundry workflow, with
`workflow-cli.sh update-status`, so that the workflow's guards run. The names are the ones `.saasfoundry.json` declares
(`workflow.statuses`); on the Solo preset:

| Moment | Status |
| --- | --- |
| `prepare` | In progress |
| The RC branch is pushed (`open-pr`, `tag --rc-branch`) | AI testing |
| The RC pull request is open for review (`open-pr`) | In review |
| A public release is back on `develop` (`sync-back --merge`, or `sync-back` once `develop` holds the tag) | Done |

Each move is printed in the step's log (`Release ticket #N moved from X to Y`). A release candidate that comes back
leaves the version's ticket open: it is Done once the public release is back. A ticket already at or past a status is
never moved back, and a moment the workflow has no status for is skipped.

When the workflow's guards refuse a move, the step stops and its last line is the guard's message. The release sets no
escape hatch: fix the cause, or move the ticket by hand (an escape hatch is the developer's to apply, see
`.claude/skills/sf-workflow/escape-hatches.md`), then run the step again, which finishes the move. Known limits on
SaaSFoundry's side: the Done guard wants the version's release pull request and its synchronization pull request
(`main` into `develop`, merged with a merge commit) to be unambiguous, so several `rc-*` branches or release pull
requests on one ticket can refuse it; a Team-preset ticket created late needs `nature:internal`.

### The preflight, before the tag (#2365)

`release.yml` runs the dependency scan once the tag is pushed, so a refusal there leaves a public tag and a burnt
candidate number (v1.0.0-12: the Electron freshness rule refused Electron 45.2.3, and the tag had to be deleted). The
same two checks therefore run first, in the release worktree, on the tree about to be tagged. They are declared in
`.molten/project.json` (`release.preflight`), and `molten release finalize` runs them, as `molten release tag` and
`molten release tag --rc-branch` do for a release that goes through a pull request:

| Check | Command | Refused when |
| --- | --- | --- |
| Dependency scan | `node scripts/security/scan.mjs` | a finding is not covered by a review, or the scan could not complete (it needs the network) |
| Electron freshness | `node scripts/security/electron-staleness.mjs --enforce` | a newer Electron patch has waited more than 7 days, an advisory holds the pin, or the support of its major ends within 30 days (`security/ELECTRON.md`) |

A failed check stops the release before anything is committed, tagged or pushed. The step's last line names the
check, its finding and its fix: a dependency finding is read in the report it names and triaged by
`security/TRIAGE.md`; Electron is bumped as `security/ELECTRON.md` says. Merge the fix on `develop`, then promote and
prepare the release again. Only the developer records an exception (`security/dependencies.json`), never a step of the
release. The scan takes a few minutes. `release.yml` keeps its own scan as the last net, and the nightly CI
(`ci-nightly.yml`) warns about the Electron deadline of develop's pin days ahead.

## The checklist

Walk it on every rehearsal and every release candidate, before cutting the next step. Note the build and the machines
on the ticket of the release.

### 0. The run

- [ ] The run is green: `release.yml` for a candidate, the rehearsal run for a rehearsal.
- [ ] Every file is there: 2 dmg, 2 zip, 2 AppImage, 2 deb, `latest-mac.yml`, `latest-linux.yml`,
      `latest-linux-arm64.yml`, four macOS `.blockmap` files and `SHA256SUMS.txt`. Public output also includes
      `macos-verification.json`. `scripts/moltenterm-release-files.sh` refuses an inconsistent inventory.
- [ ] Agent profiles refreshed (FR-ONB-008): every vendor page of the agent catalog (`pkg/molten/onboarding/agentfacts.go`)
      re-read; prices, free tiers, plans, models and region limits updated; checked date set. Then
      `MOLTENTERM_RC_DATE=<the candidate's date, YYYY-MM-DD> go test -run '^TestAgentProfilesFreshForRelease$' ./pkg/molten/onboarding/`
      lists every entry checked more than 30 days before the candidate. Tick this item only when it lists nothing.
- [ ] Electron fuses (#1975): the run's "Check the signatures" (macOS) and "Check the fuses" (Linux) steps are green, so
      every packaged app has run-as-node, `NODE_OPTIONS` and `--inspect` off and checks its `app.asar`. On a downloaded
      app: `node scripts/moltenterm-check-fuses.mjs /Applications/MoltenTerm.app`, and
      `node scripts/moltenterm-qualify-packaged.mjs /Applications/MoltenTerm.app` to start it in a test instance (own
      folders under /tmp, never the installed app's data). An Electron upgrade or a change to
      `build/moltenterm/electron-fuses.cjs` is qualified this way before it ships.
- [ ] `sha256sum --ignore-missing -c SHA256SUMS.txt` (`shasum -a 256 -c` on macOS) passes on the downloaded files.
- [ ] Once the release key exists: `SHA256SUMS.txt.asc` and a `.asc` per AppImage and deb are there, and
      `gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt` says "Good signature" and names the fingerprint of "The release
      key". Public tags always require these signatures; only candidates/rehearsals may be unsigned before the key exists.

### 1. macOS (arm64; x64 when an Intel Mac is at hand)

On a separate macOS user that never ran MoltenTerm:

- [ ] Open the `.dmg` and drag MoltenTerm to Applications. A Developer ID build (the run's "Signing mode" says
      `developer-id`) opens at once, after the usual "downloaded from the Internet" confirmation; `spctl --assess -vv
      /Applications/MoltenTerm.app` says "accepted, source=Notarized Developer ID". An ad-hoc build (a rehearsal, or
      before the secrets exist) is refused the first time: right-click › Open (or System Settings › Privacy & Security
      › Open Anyway). Afterwards, MoltenTerm opens normally.
- [ ] About MoltenTerm shows the version (the candidate's `X.Y.Z-N`, or `package.json`'s for a rehearsal) and the
      channel. The status bar badge shows the version.
- [ ] The version history (from the status bar badge or About) shows this version's notes (#187), in French with the
      interface in French and in English with it in English (#2834).
- [ ] The first run shows the onboarding; finish it.
- [ ] A terminal works: `wsh version` and `molten version` answer and name this build.
- [ ] An agent session (Claude Code or Codex) starts in a block. Its attention state shows in the tab and in Mission
      Control.
- [ ] A workspace with a durable session: run `sleep 600; echo done` in it, quit MoltenTerm, and reopen it. The
      session is still there and its output continues.
- [ ] Open a file under `~/Documents` from a terminal: macOS asks once for Files and Folders, and the prompt names
      MoltenTerm.
- [ ] Uninstall: quit, then move MoltenTerm.app to the Trash. Its folders stay
      (`~/Library/Application Support/moltenterm`, `~/.config/moltenterm`) and are reused by a reinstall.

### 2. Linux (x64; arm64 when an ARM machine is at hand)

On a machine or VM with a desktop session:

- [ ] AppImage: `chmod +x moltenterm-linux-*.AppImage`, then run it (the files are `moltenterm-linux-x86_64-<version>.AppImage`
      and `moltenterm-linux-arm64-<version>.AppImage`). The same points as macOS, from the first run to the durable
      session.
- [ ] deb: `sudo apt install ./moltenterm-linux-*.deb` (dependencies resolve; the files are
      `moltenterm-linux-amd64-<version>.deb` and `moltenterm-linux-arm64-<version>.deb`), then start it from the menu.
      The same points. Uninstall with `sudo apt remove moltenterm`.
- [ ] Ubuntu 23.10 or later (once per release): the README tells those users to install the `.deb`, because AppArmor
      restricts unprivileged user namespaces there (`kernel.apparmor_restrict_unprivileged_userns`) and an AppImage
      cannot carry the setuid `chrome-sandbox` that the deb sets (`build/moltenterm/deb-postinstall.tpl`). That is
      expected, not tested yet. Run the AppImage on such a machine and note on the release ticket whether it starts;
      change the README's Linux note if it does.

### 3. Next to the gold (the developer's Mac)

- [ ] With MoltenTerm Gold open, start the release (from the other macOS user, or from this one for this check only).
      Both run at once: neither quits because of the other.
- [ ] The release starts on its own folders: no gold workspace or setting shows in it.
- [ ] Afterwards, the gold still has its Files and Folders and Full Disk Access grants (open a protected folder from
      a gold terminal).

### 4. Update notification (#188)

What is offered follows Settings › General › Updates › "Also get release candidates" (off by default, #948), never
the build installed: off, public releases only (a candidate install is offered the next public release newer than
itself, never an older one); on, candidates too. Needs two successive candidates, the earlier one installed:

- [ ] With the option off (the default, also on a fresh candidate install), the earlier candidate shows nothing for the
      later candidate; it shows the public release once one newer than it is out.
- [ ] Turn "Also get release candidates" on: at the next check (a window getting the focus, no restart), the earlier
      candidate shows "MoltenTerm X is available" with the notes (in the interface language, #2834) and a download link
      to the release page. The link opens the right release. Turning it off again withdraws the candidate's notification.
- [ ] Turning the notification off in the settings stops it. A gold and a dev build never show it.

Install from the app (#1860), with the earlier candidate installed from its zip (macOS) or AppImage (Linux) in a folder
the user can write, and the later one published and signed (`SHA256SUMS.txt.asc` among its files):

- [ ] Settings › About shows the installed version and the last check; "Check for updates" finds the later release, and
      its Update button downloads it (progress), checks it, and offers "Restart now"; "Later" keeps it for the quit.
- [ ] Restart now: the app quits, the later version opens in the same place, About shows it as installed and a
      notification says what is new. Configuration, workspaces and mods are as they were.
- [ ] Quitting instead of restarting installs the update too, and the next start is the later version.
- [ ] A release published without `SHA256SUMS.txt.asc` is offered but refused by the app, with its reason and a link to
      the release page. A copy in a read-only place downloads and checks the file, and shows it in its folder.
- [ ] macOS: the update never asks for an administrator password and the app keeps its privacy grants (the Developer ID
      requirement is the same from one release to the next).

### 5. The release page

- [ ] The title, the notes (plain words, no ticket numbers; English first, then each other language under its
      heading, #2834), the install text and the Verify section (its fingerprint once the release is signed) are right. A candidate is a
      prerelease and not the latest release; a public release waits as a draft until it is published.

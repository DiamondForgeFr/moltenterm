# MoltenTerm — Manifesto

> **The terminal that takes your shape.**
> An open-source terminal workspace you reshape by talking to the AI you already use.

---

## Why

Coding agents live in the terminal. The tools around them do not fit the people using them:

- **Agent apps are locked to a vendor.** The best agent workspace of the moment only runs one company's models.
  Everyone else gets a CLI and a blank terminal.
- **Orchestrators are rigid.** They decide for you what a project is (a git repository), how work is split
  (one worktree per task) and how it ships (one pull request per task). Anything else does not fit.
- **Agent terminals are noisy.** They add panels, badges, helpers and model information that nobody asked for,
  and the only way to remove them is to wait for the maintainers.

Every developer's ideal workspace is different. Today the developer adapts to the tool.
**MoltenTerm turns this around: the tool adapts to the developer.**

## Mission: the terminal is to AI what the browser is to the web

When the web arrived, every company built its own closed door to it: Netscape, Internet Explorer, portals that
wanted people to stay inside. Firefox, open source and free, helped turn browsing into a standard that nobody
owns.

AI is in the same phase. Each lab builds the best interface it can to keep developers at home: its own app, its own
CLI, its own IDE. Developers, meanwhile, use several agents and will keep switching as models, prices and quality
change. They need a client that belongs to none of the labs.

**MoltenTerm wants to be that client: the open, neutral home for every AI agent.** DiamondForge wants to play, for
AI, the part Mozilla played for the web.

- **Standards over lock-in.** MoltenTerm follows the open agent standards as they emerge (MCP for tools and
  context, the Agent Client Protocol for agents in a client, `AGENTS.md` for project instructions) and helps them
  grow. An agent that speaks the standard works in MoltenTerm without special treatment.
- **Win the standard, not only the market.** Firefox made the web open and later lost most of its market share.
  MoltenTerm's success is measured by how open working with AI agents becomes, and its sustainability never
  depends on a single payer.
- **Part of the DiamondForge suite**, and mostly free (see "How MoltenTerm stays free").

## Three fights

AI makes developers faster. It also brings new problems that no lab has a reason to solve. MoltenTerm takes
them on.

1. **Keep technical knowledge alive.** When agents write most of the code, people stop reading it and skills fade.
   MoltenTerm makes code review the most engaging part of the day: a game with grades, progress and things to
   learn in every pull request, so there is always a reason to review
   ([#788](https://github.com/DiamondForgeFr/moltenterm/issues/788)).
2. **A healthy use of AI.** AI is becoming what screens became with smartphones: hard to stop. Phones now measure
   screen time and let people set limits; MoltenTerm does the same for AI: time with agents measured honestly,
   limits and quiet hours the developer chooses, reminders that never block without consent
   ([#832](https://github.com/DiamondForgeFr/moltenterm/issues/832)).
3. **The most out of every subscription.** Developers pay for plans they do not fully use, or hit a limit and
   are blocked for hours. MoltenTerm shows the pace, warns before a limit, suggests what to do with a budget about
   to reset, and hands work to another agent instead of stopping
   ([#833](https://github.com/DiamondForgeFr/moltenterm/issues/833),
   [#556](https://github.com/DiamondForgeFr/moltenterm/issues/556)).

## The idea

MoltenTerm is a terminal workspace (terminals, a built-in browser, dashboards) that can **change shape**.

You ask the coding agent running inside it for a feature, a panel or a layout. The agent writes a **mod**,
MoltenTerm reloads, and the workspace has changed. Mods combine into a **morph pack**: *your* version of MoltenTerm.
You can keep it, fork someone else's, or publish yours for the community, the way players share mods and
modpacks for a game.

MoltenTerm does not ship an AI. **Any CLI coding agent can morph it, as long as it can write good code.**

## Principles

These are the non-negotiables. A feature that breaks one of them does not ship in the core.

1. **Bring your own agent.** No built-in model, no API keys, no token proxying. MoltenTerm runs Claude Code, Codex,
   Gemini CLI, OpenCode or anything else exactly as they run in any terminal, so every subscription keeps working
   as it does today.
2. **Terminal first, CLI friendly.** Anything the interface can do, a command can do. The `molten` CLI is how agents
   (and people) drive MoltenTerm, and `/mt-morph` is how you ask your agent for a change.
3. **Lean by default.** The core ships the essentials: terminals, a browser, dashboards and workspaces.
   Everything else is a mod, including what other tools force on you.
4. **Projects, not repositories.** A workspace can hold one repository, several, or none at all:
   a notes vault, a docs folder, an ops runbook.
5. **Everything is reversible.** Every morph is versioned. Undo is one command away. Safe mode always boots,
   even when a mod broke everything.
6. **Open by design.** Open source code, an open mod format and an open registry. Your version of MoltenTerm is
   something you can share, not a local configuration that nobody else can use.
7. **Safe to share.** Mods declare what they touch. Declarative mods are safe by construction.
   Mods that run code ask for explicit trust.
8. **A complex workflow opens its own view.** When a complex workflow starts, such as a pipeline setup
   ([#1149](https://github.com/DiamondForgeFr/moltenterm/issues/1149)) or the mod design that `/mt-morph` opens, MoltenTerm
   opens a view set up for that task. The guiding panel sits on the right: plain-word steps, clickable choices, a live
   preview, the app's real components. The agent's terminal sits on the left, beside it, as the free path for any
   precision the panel does not cover. The panel never blocks: every step can be skipped or done in the terminal, both
   stay in sync through `molten`, so the user never types twice, and the flow is the same for every agent CLI.
9. **The app learns from the user.** The adjustments a user makes during a workflow (answers, skipped steps,
   corrections, preferred choices) are remembered, so the next run asks less. What was learned stays visible, editable
   and resettable, and it stays on the user's computer unless they choose otherwise. MoltenTerm grows with the person
   using it, and never without their knowledge.

## What is in the box

The core provides four surfaces. Mods extend, rearrange or replace them.

| Surface       | What it is |
| ------------- | ---------- |
| **Terminal**  | The heart of MoltenTerm. Agents run here, in any folder, with any shell. |
| **Browser**   | An embedded Chromium browser. Ad and tracker blocking with Brave's open-source engine is planned ([#426](https://github.com/DiamondForgeFr/moltenterm/issues/426)) and not in 1.0.0. Agents open pages from the CLI and use them to check their own work. An optional bridge drives your installed Brave, with your real sessions, through the DevTools protocol. |
| **Dashboard** | A new kind of tab: the state of a project at a glance, with the actions next to it (see below). |
| **Workspace** | A named set of tabs and layouts for one project, restored exactly as you left it. |

### The Dashboard ("Mission Control")

Terminals show what is happening now. Browsers show a page. Neither shows **where a project stands**.
The Dashboard does:

- **Branches as a living graph**: what exists, what diverged, what is merged, what is stale (the GitKraken view,
  without leaving the workspace).
- **CI, local and remote**: local runs with live logs next to pull requests, checks and scheduled jobs.
- **What is deployed where**: every environment, the version it runs, what is waiting to be delivered.
- **Releases**: the last public release, the last candidate, and what the next one would contain, with a
  summary of the release notes.
- **Actions**: buttons bound to commands ("run CI", "cut a release candidate", "clean merged branches").
  They are written by hand or generated by your agent. A destructive action always shows its plan before it runs.

Every card and every action is a mod, so each project gets the Dashboard it needs.
*Inspiration: the developer page built for Notulia (branch tree, local CI, release state), which proved how much
a project gains from having its state and its actions in one place.*

## Mods

A **mod** is a folder with a manifest. What it can contribute grows with the mod API.

**Today (mod API version 1):**

- **Commands**: `molten <command>`, run from a terminal by you or your agent.
- **Boxes and notifications**: a box next to a terminal, with buttons; a notification in the tab.
- **Interface texts**: a language pack adds a language or changes any text of the interface.
- **Agent parts**: for Claude Code, a band above the prompt, a status line, slash commands and hooks inside its
  sessions.

**Planned** (the stories of [#718](https://github.com/DiamondForgeFr/moltenterm/issues/718)):

- **Theme**: colours, typography, density
  ([#721](https://github.com/DiamondForgeFr/moltenterm/issues/721)).
- **Hide or replace** any part of the interface
  ([#722](https://github.com/DiamondForgeFr/moltenterm/issues/722)).
- **Settings, rail tools, agent presets and terminal themes** carried by the mod
  ([#723](https://github.com/DiamondForgeFr/moltenterm/issues/723)).
- **Commands and keybindings** in the palette and the command panel
  ([#724](https://github.com/DiamondForgeFr/moltenterm/issues/724)).
- **Hooks**: code that reacts to events, for example "an agent finished" or "a tab opened", and reads the
  workspace's state ([#725](https://github.com/DiamondForgeFr/moltenterm/issues/725)).
- **Dashboard cards and status bar items**
  ([#726](https://github.com/DiamondForgeFr/moltenterm/issues/726)).
- **Layout**: workspaces, tabs, panes and their sizes.
- **Panels**: interface components shown in a pane (sandboxing is an open question, below).

Whatever a mod adds through the API, the host owns it: it goes when the mod stops or on `molten undo`. What a mod
changes in the page outside the API is not undone yet
([#719](https://github.com/DiamondForgeFr/moltenterm/issues/719)).

Mods come in two tiers:

- **Declarative** (language packs today; themes, layouts, cards bound to commands as they land): data only, safe to
  install from anyone.
- **Code** (commands and boxes today; panels, hooks): they declare permissions (files, shell, network, browser) and
  require explicit trust.

A **morph pack** is a pinned set of mods plus settings and layouts. It is a complete version of MoltenTerm that
someone can install, fork and publish again.

```yaml
# Illustrative only. The mod format is not designed yet.
name: release-radar
version: 0.1.0
moltenterm: ">=0.1"
permissions:
  shell: [git, gh]
  network: [api.github.com]
contributes:
  cards:
    - cards/release-state.tsx
  actions:
    - id: cut-rc
      label: Cut a release candidate
      run: ./scripts/cut-rc.sh
      confirm: plan-first
```

## How a morph happens

1. In a MoltenTerm terminal, you ask your agent: *"/mt-morph add a card that shows which branches are deployed to
   staging."*
2. The agent reads the mod API documentation that ships with MoltenTerm, creates a mod with `molten mod new`,
   writes it and checks it with `molten mod validate`.
3. MoltenTerm reloads the mod. The change is recorded in your morph history.
4. You don't like it: `molten undo`. It broke something: restart in safe mode.
5. You like it: `molten publish` *(planned)*.

## How MoltenTerm stays free

MoltenTerm is mostly free, and its core is never put behind a paywall: terminals, agents, the Dashboard, code
review, mods and the three fights above are free for every developer.

DiamondForge funds it the way an open project can, without breaking the principles:

- **Optional paid services** around the free core: teams (shared settings, review leagues, organisation budgets),
  cloud agents, sync and history, enterprise policies and audit
  ([#783](https://github.com/DiamondForgeFr/moltenterm/issues/783)).
- **Transparent partnerships**, the way Firefox proposes a default search engine: MoltenTerm may propose a provider
  when a developer sets up an agent, always visible, always changeable, never a condition.
- **Public funding for open-source infrastructure**, where it fits.

What it will not do: resell model access or proxy tokens (Principle 1), sell usage data, or make the free version
worse to push the paid one.

## Licence

*Decided on 2026-11-04.* MoltenTerm's own code is licensed **AGPL-3.0-only**. The code inherited from Wave Terminal
stays **Apache-2.0**, with its authors' copyright, and each file says which licence applies to it.

- **Free forever.** The AGPL lets anyone use, study, change and share MoltenTerm, and requires whoever distributes or
  runs a modified version for others to share their changes under the same licence. Nobody else can ship a closed,
  proprietary copy of MoltenTerm and sell it. A permissive licence would have allowed that.
- **The Mozilla model.** The code is free, the name and the logo are protected by a trademark and a policy
  ([TRADEMARKS.md](TRADEMARKS.md)), and contributions come with a contributor agreement ([CLA.md](CLA.md)). A fork is
  welcome; it is called something else.
- **Mods stay free to license.** A mod or an agent part that uses only the public mod interface is not a covered work
  ([LICENSE-EXCEPTION](LICENSE-EXCEPTION), an AGPL section 7 additional permission). Its author licenses it as they
  wish, paid mods included: a shared mod library can have both free and paid mods.
- **DiamondForge's own paid services stay possible.** Contributors keep their copyright and give DiamondForge the right
  to relicense (the CLA), which is what lets it offer teams and cost-governance services around the free core without
  ever putting the core behind a paywall.
- **What this does not change.** Releases published before this decision keep the Apache licence they were published
  under. Wave Terminal's releases keep being merged, and what comes from Wave stays Apache-2.0.

## Foundation

*This is the current technical direction. It is not frozen.*

- **Built on [Wave Terminal](https://github.com/wavetermdev/waveterm)** (Apache-2.0): an Electron app with a
  React/TypeScript interface and a Go backend, with terminals, a web view, workspaces and a CLI already in place.
  Its interface uses web technologies, which is what makes reshaping it at runtime possible.
- **A thin mod host rather than deep patches.** MoltenTerm should keep following upstream Wave, and should contribute
  back to it whenever that makes sense.
- **Why not a native base.** A native interface (such as cmux, built in Swift) cannot be reshaped at runtime
  without recompiling.

## Roadmap

These phases have no dates. Each one validates the next.

- **Phase 0: prove the idea.** Build a "morph" skill for CLI agents on stock Wave, with no fork. It edits settings,
  widgets, layouts and custom widgets, and every change is versioned in git.
  *Question to answer: is AI morphing useful day to day?*
- **Phase 1: mod host.** Fork Wave and add the first version of the mod API (themes, layouts, panels), hot reload,
  the `molten` CLI and `/mt-morph`, safe mode and undo.
- **Phase 2: Dashboard and browser.** Add the Mission Control tab (branches, local and remote CI, deployments,
  releases, actions), the embedded browser and the Brave bridge.
- **Phase 3: community.** Add morph packs, a registry, permissions and signing, and an in-app gallery.

## Non-goals

- **Not an AI provider, and not an agent.** MoltenTerm ships no model, proxies no tokens and never touches your
  credentials.
- **Not an IDE.** It can show and edit files, but it does not compete with your editor.
- **Not a workflow enforcer.** Worktrees, one-PR-per-task flows and review queues are fine as mods, never as
  requirements.
- **Not a Brave fork.** The real Brave cannot be embedded in another application. MoltenTerm uses Brave's open
  blocking engine and connects to your installed Brave.

## Open questions

- **Sandboxing.** How do code mods render? An isolated web view with a message API, or in-process components
  restricted by permissions?
- **Registry.** A GitHub topic plus an index repository (as Obsidian does for community plugins), or a dedicated
  service?
- **Fork strategy.** How much can go upstream? Wave's roadmap already plans an AI widget builder and the import and
  export of layouts.
- **Name.** A trademark search is required before any public launch.

## The name

**MoltenTerm**: *molten* + *terminal*. In the forge, molten metal is the moment when it can still take any shape
before it is cast. MoltenTerm is a terminal kept in that state: it changes shape to fit the person using it.

The name belongs to the same forge as the other DiamondForge products, such as SaaSFoundry.

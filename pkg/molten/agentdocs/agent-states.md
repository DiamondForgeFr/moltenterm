# Agent states: let MoltenTerm know when your agent waits for you

MoltenTerm shows, in the header of a terminal running a coding agent, the agent, its project and its branch, and a
dot with the agent's state: **working**, **waiting** for you, **done**, **error**. The tab and the workspace icon in
the rail show the most urgent state of their panes (waiting, then error, then working, then done). An agent that
waits or is done while you look elsewhere raises a notification; opening it brings you to the pane. **Done** means
finished and not seen yet: once you look at the pane (it is focused, or shown in the active tab of the window you
use for a moment), its green dot and the marks of its tab and workspace clear, and its "is done" notification is
read. Waiting only clears when the agent moves on.

MoltenTerm recognises Claude Code (`claude`), Codex (`codex`), Kimi Code (`kimi`), Gemini CLI (`gemini`) and OpenCode (`opencode`) in a
MoltenTerm terminal. It never reads the screen to guess what an agent does: without hooks it only looks at when the
pane's output comes, never at what it says.

## How MoltenTerm finds the agent

- **The command line**: `claude`, `clear; claude`, `cd app && codex`, `FOO=1 npx @openai/codex`.
- **The terminal's processes** (macOS and Linux): MoltenTerm looks at what runs in the foreground of each local
  terminal and recognises the agent by its executable (Claude Code's native binary, named after its version, and
  agents running in Node.js included). This finds an agent started by a script or an alias, an agent run as a
  block's command, and, after MoltenTerm restarts, every agent still running in a terminal that survived it: the
  header, the dots, clean copy and the companion find it again within a couple of seconds. An agent found this way
  after a restart shows **idle** until its next signal (a bell, a hook, its output activity, or Enter in the pane). The processes are
  only looked at while a command runs, and once at startup: a terminal at its prompt costs nothing.
- **The agent's hooks** (below), which name the agent with `--agent`.

Not covered: an agent inside tmux or screen running in the terminal (it runs under the tmux server, not under the
terminal), agents in remote (SSH) and WSL terminals unless their command line or hooks name them, and the process
view on Windows (the command line and hooks still work there).

## The state

MoltenTerm learns the state from four sources:

1. **The command itself** (always): the agent runs (idle), or it exited with a failure (error). An agent that
   starts, or that you just answered, may as well sit at its prompt: it shows idle. Enter in a pane whose agent
   waits or is done means you answered: the dot goes back to idle.
2. **The agent's notifications** (no setup in MoltenTerm): the terminal bell, OSC 9 and OSC 777 mean the agent
   waits for you; a notification saying the turn is complete or finished means done.
3. **The pane's output activity** (no setup, for an agent whose hooks never reported in the pane): while the agent
   works, its spinner and its streamed text keep coming; output that keeps coming for about two seconds shows
   **working**, and once it has stayed quiet for about four seconds the dot goes back to idle by itself. Only the
   timing of the output counts, never its content. The echo of what you type and the redraw after a resize do not
   count, nor does a single redraw. Output never ends **waiting** or **done**: answer with Enter first.
4. **The agent's hooks** (most precise): Claude Code, Codex and Kimi Code run `molten agent hook` at each event, other agents
   `molten agent state <state>`. As soon as a hook reports in a pane (a session start counts), its output activity is
   ignored there, for this agent, until the pane is closed: the hooks alone say when it works, and once its `Stop`
   hook reported a done there, a turn end reported by Codex's notify wrapper adds nothing. One exception: a turn the
   hooks do not announce. Claude Code starts a turn by itself when a background command or a background sub-agent
   ends, without `UserPromptSubmit`, and its first hook comes when its first tool ends. After the hooks said done (or
   idle), output that keeps coming for about eight seconds shows **working**, which ends as above (quiet output, or
   the next hook). A pane whose sub-agents or background commands still work is left as it is: it already shows that
   work, and its prompt stays free.

An agent's state ends with its run, whatever its hooks said last: when the agent exits, when the pane's shell ends
(`molten session end`, the Sessions view, the shell exiting) or when the pane is closed, the agent leaves every list
and count at once.

MoltenTerm never changes your agent's configuration by itself: only when you click Apply in the hooks dialog, on the
change it shows you.

**Started in a local MoltenTerm terminal, `claude` and `codex` need none of the settings below**: MoltenTerm's
launcher adds the state hooks, the session link and the rest for that run only, without editing your files (see
`agent-integrations.md`: what is added, how to see it with `molten agent integration status`, and how to turn it
off). The settings below are for the other cases: Gemini CLI, OpenCode and other agents, an agent started by its
full path or by another program, or with the integration turned off. They are yours to add.

### The offer in the pane header

While Claude Code, Codex or Kimi Code runs in a local terminal without these hooks and without MoltenTerm's launcher
integration, the command panel can offer **Set up hooks**. Every agent gets the same dialog (#2595): it names the
user file it would change (Claude Code: `~/.claude/settings.json` or `$CLAUDE_CONFIG_DIR/settings.json`; Codex:
`~/.codex/hooks.json` or `$CODEX_HOME/hooks.json`; Kimi Code: its `config.toml`), lists what changes, and offers
**Apply** and **Copy**. Apply backs the file up, then writes MoltenTerm's hooks into it: every hook and setting that
is not MoltenTerm's stays as it was, and the dialog shows where the backup is. A file you changed after the dialog
read it is not written: the dialog reads it again and shows the new difference. Copy keeps the snippet below for
those who prefer to add it by hand. The same dialog opens from the companion's Integration badge, with Remove, which
takes MoltenTerm's hooks out of the file the same way. To know whether the hooks are already there, MoltenTerm also
reads, without writing them, Claude Code's `settings.local.json`, the managed settings and the `.claude/settings.json`
and `.claude/settings.local.json` of the pane's folder and its parents up to the repository's root, and Codex's older
notify line running `molten agent state` in its `config.toml`. When the user file holds MoltenTerm hooks that differ
from this snippet, the command panel offers **Update hooks** instead: the dialog lists the events added, removed or
changed, and Apply replaces the older MoltenTerm hooks with the current ones. Codex then runs the new hooks once you
trust them in its `/hooks`, which MoltenTerm never answers for you.

A `claude` or `codex` started by MoltenTerm's launcher gets the current hooks for its run. Older MoltenTerm hooks
still in the user file run as well: on Claude Code's `PostToolUse` and `Stop` an older `molten agent state` runs next
to the launcher's `molten agent hook`, and on the other events the older one runs instead of it. The update stays
offered on such a run and says so; applying it leaves one current handler per event.

For Kimi Code, the same offer names `$KIMI_CODE_HOME/config.toml` (else `~/.kimi-code/config.toml`) and provides
an explicit **Install MoltenTerm hooks** action. Copying the TOML remains a manual fallback; copying never marks the
hooks installed or active. An installed block asks you to restart Kimi Code until hooks report, after which the
ordinary setup proposal disappears. Definition updates, managed-block repair and compatibility review can still
appear after reports. Integration retains the management status and safe Remove action even when no proposal shows.

Ordinary setup is also hidden once your own hooks have reported, in this run or an earlier one (the hooks
MoltenTerm's launcher adds do not count), or for an agent whose initial offer you declined. **Don't offer again** on
an update suppresses only that reviewed revision; a new definition, compatibility state or drift can offer again.
The choices are kept in `agent-guides.json`, in MoltenTerm's data folder under `molten/`.

## The commands

```
molten agent hook [--agent <name>]
```

The hook handler of Claude Code, Codex and Kimi Code, which give their hooks JSON input on standard input. It reads
the event (`hook_event_name`) and reports what it means, printing nothing except where the table says:

| Event | Reported |
| --- | --- |
| `SessionStart` | the session link (`transcript_path`, else `session_id`), and the pane's states are precise from now on: idle, unless the agent is working or waiting (after a compaction, the link only). It prints one short text, `hookSpecificOutput.additionalContext`, which the agent adds to the model's context: who the agent is in MoltenTerm (it has a first name, which `molten agent whoami` prints, and it signs its commits and pull requests, see pr-signature.md) at every start (`source` `startup`, `resume`, `clear` or `compact`), and after a compaction or a resume (`compact` or `resume`) also a reminder to set the plan again (see agent-plan.md). This is how an agent that never opens a page learns who it is, with no MCP server and no skill to load. Kimi Code fires `SessionStart` on startup and resume only, so it gets the reminder on a resume, not after a compaction |
| `UserPromptSubmit`, `PostToolUse` | working |
| `PostToolUseFailure` | working; for Claude Code, where the launcher adds it, nothing when the call was aborted |
| `PermissionResult` (Kimi Code) | working |
| `PermissionRequest` (Kimi Code) | waiting; the event is observation-only, so MoltenTerm never answers the permission |
| `Notification` (Claude Code) | waiting, for the notifications that wait for you (see below) |
| `Stop`, `Interrupt` (Kimi Code) | done |
| `StopFailure` (Kimi Code) | error |
| `SubagentStart`, `SubagentStop` | the sub-agent (its id, type and, at its end, its transcript), for the companion, and that it runs or stopped |
| `PreToolUse` (Claude Code and Codex, `Bash` calls) | nothing reported; it prints the call back changed (`updatedInput`; Codex takes it with `permissionDecision: "allow"`, which only says the hook does not block): `molten slot run --kind <tests\|build\|e2e> [--queue] [--subagent <agent_id>] -- ` before each heavy command (a test suite, a build, a browser test; `--queue` when the shell expands a word of a test command, which is then never taken for a small run), and in a Claude Code sub-agent `--subagent <agent_id>` after each `molten agent plan <op>`, so the sub-agent's plan stays its own and its lead's is unchanged. Nothing is ever denied; `MOLTEN_SLOT_HOOK=context` asks the agent in a line instead of changing the call, `MOLTEN_SLOT_HOOK=off` changes nothing |

Any other event reports nothing. An event fired inside a sub-agent carries its `agent_id`: its `UserPromptSubmit`,
`PostToolUse` or `Stop` is the sub-agent's work, never the session's state. While the session is idle or done and
its sub-agents run, the pane shows working with "N sub-agents running", and its prompt still takes a handoff
(`send_to_agent`). A sub-agent's `Notification` that waits is the pane's waiting: its question shows in the
session's terminal. When the session's turn ends (its `Stop`, an error, an interrupt), the sub-agents it counted are
forgotten, since a finished or interrupted sub-agent does not always report its stop: one that still runs counts again
at its next tool. A command the session left running in the background keeps the pane working until it ends, except a
service (a dev server, a daemon, `tail -f`): it runs until somebody stops it, so the pane shows the agent's own state
and lists the service instead.

```
molten agent state <working|waiting|done|error|idle> [--agent <name>] [--message <text>] [--stdin]
```

For other agents' hooks, plugins or notification commands:

- It reports for the terminal it runs in (agents run their hooks in their own terminal).
- `--agent` names the agent: `claude`, `codex`, `gemini`, `opencode`, or any short lowercase name for another
  agent. It is required when MoltenTerm did not see the agent start.
- `--message` adds a short text to the notification; `--stdin` takes it from the `message` field of the JSON the
  hook receives on its standard input (Claude Code's `Notification` hook). With `waiting`, `--stdin` also reads its
  `notification_type`: a Claude Code notification that asks nothing (`idle_prompt`, `auth_success`...) reports
  nothing.
- `working` reads the JSON a hook pipes on its standard input even without `--stdin`: when it names an `agent_id`
  (a hook fired inside a Claude Code sub-agent), the report is that sub-agent's, never the session's. A session whose
  turn ended keeps its free prompt while its sub-agents work, and still takes handoffs and messages.
- `waiting` and `done` raise a notification when the state changes; MoltenTerm drops the agent's own OSC signal for
  the same moment, so you are not notified twice.
- Outside MoltenTerm, `molten` is not there: the commands below test `WAVETERM_BLOCKID` first, so the same settings
  work in any terminal.

## Claude Code

Either let Claude Code notify through the terminal (waiting only):

```
claude config set --global preferredNotifChannel iterm2
```

or, for all states, the session link and the sub-agents, add these hooks to `~/.claude/settings.json` (or a
project's `.claude/settings.json`), merged with the hooks you already have:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ],
    "PostToolUse": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ],
    "Notification": [
      { "matcher": "permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input|quota_auto_resume_stale", "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ],
    "SubagentStart": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ],
    "SubagentStop": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent claude || true" }] }
    ]
  }
}
```

`Notification` fires, for the types its matcher names, when Claude Code asks for a permission, an MCP server asks a
question, or a session waits for you to continue; `Stop` when it ends its turn; `UserPromptSubmit` when you send a
prompt; `PostToolUse` after each tool it runs, so the dot is working again once you approved a permission;
`SessionStart` when a session starts, also after `/clear`, a resume and a compaction.

A permission request that MoltenTerm holds while its dialog is open in the terminal keeps the pane waiting, whatever the
other hooks report meanwhile (a sub-agent's dialog outlives its lead's turn), until it is answered or over (#3203).

Claude Code also notifies about a minute after a turn ended ("Claude is waiting for your input", type `idle_prompt`),
after a login, or when a usage limit lets it go on. Those ask nothing: `molten agent hook` (and
`molten agent state waiting --stdin`) reads the `notification_type` of the hook's input and leaves the state as it is
for them, so a Notification hook without the matcher keeps a finished agent done rather than waiting. Without a
`notification_type` (an older Claude Code), the idle text is recognised the same way.

Hooks pasted from an earlier version of this page (`molten agent state ...`, `molten agent session ...`) keep
working, and their `PostToolUse` fired inside a sub-agent counts as that sub-agent's work, not the session's.

### Coffee approvals

While a workspace's coffee is on, MoltenTerm approves the permission requests of the Claude Code sessions in it, except
what its deny list keeps for you (deletions outside the session's folder, force pushes to main branches, credential
files), the questions only you can answer, a command that asks to run outside the agent's sandbox
(`dangerouslyDisableSandbox`), a request that may change an agent's own protections (its settings, permissions, hooks,
rules, agents, commands, skills' `SKILL.md` or MCP servers), and a tool MoltenTerm does not know that runs commands. The
autonomous mode of a session never approves those either. Every tool that runs a command is read, not only `Bash`, and a
command that only reads those files is approved. A request the hook leaves to you turns the pane waiting. `claude` started in a local MoltenTerm terminal gets this through MoltenTerm's
launcher. For a Claude Code started otherwise in a MoltenTerm terminal, add this hook:

```json
{
  "hooks": {
    "PermissionRequest": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent permission --agent claude || true", "timeout": 15 }] }
    ]
  }
}
```

With the coffee off, or for a request a coffee never approves, Claude Code asks you as usual. A `claude` that MoltenTerm's
launcher started, 2.1.358 or newer, draws its own prompt while this hook waits, so MoltenTerm also keeps the request answerable
from the companion and the conversation (Allow, Deny), whether or not a window shows the terminal, for up to 12 hours. The first
answer wins, there or in the terminal; past 12 hours the hook gives up, and the conversation shows Claude Code's own prompt instead.
What the deny list, the sandbox or the protections keep for you is allowed there in two steps, with a coffee or an autonomous
session on or not: the first shows everything it risks, the second runs it. A text longer than its box is allowed once its beginning and its end were on screen. Refusing takes one step. An older Claude Code, or one whose version
the launcher cannot read, keeps its request for the companion only while a window shows its terminal, and for 2 minutes at
most. So does a run that shows no prompt (`claude -p` and the other options for scripts, or with no terminal). In Brokk's own session MoltenTerm's launcher gives
the hook a longer timeout, and it waits for your answer in his talk window instead, so you never have to open his terminal. Every decision taken while a coffee is on is
kept in the status bar's sleep list and in `molten/coffee-approvals.jsonl` in MoltenTerm's data folder.

## Codex

Codex has the same hook events as Claude Code, with the same JSON input (but no `Notification`). Add these hooks to
`~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`, or a project's `.codex/hooks.json`), merged with the hooks you
already have, then trust them once in Codex's `/hooks`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true", "timeout": 15 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true", "timeout": 15 }] }
    ],
    "PostToolUse": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true", "timeout": 15 }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true", "timeout": 15 }] }
    ],
    "SubagentStart": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true", "timeout": 15 }] }
    ],
    "SubagentStop": [
      { "hooks": [{ "type": "command", "command": "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true", "timeout": 15 }] }
    ]
  }
}
```

Codex waits for you without a hook event of its own: its terminal notifications (`[tui] notifications`, OSC 9, which
MoltenTerm reads) and the coffee approvals' `PermissionRequest` hook below, which reports waiting when it leaves the
request to you, say so. An earlier version of this page offered a `notify` line in `config.toml` running
`molten agent state done --agent codex`: it still works, for the done state only.

In a local MoltenTerm terminal you do not need any of this: `codex` runs MoltenTerm's launcher, which adds, for that
run only:

- the hooks above, `-c hooks.<Event>=[{hooks=[{type="command",command="[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent codex || true",timeout=15}]}]`.
  Codex holds them for your review: the first time, it warns that hooks need review; type `/hooks` in Codex and trust
  `molten agent hook`. Codex keeps that trust in its own configuration against the hook's definition, which
  MoltenTerm never changes, so one trust is enough. Once trusted, the pane shows working and done from them, the
  companion links the session as soon as Codex starts, and a line typed into an idle Codex by MoltenTerm (a handoff,
  a review question) is sent with Enter. An event you already have hooks for in a `config.toml` or a `hooks.json`
  gets none of MoltenTerm's;
- `-c notify=[<molten>, "agent", "notify", "--agent", "codex", "--", <your own notify>]`, the fallback until the
  hooks are trusted: `molten agent notify` runs your own notify first, with the same JSON argument Codex gives it,
  then reports done and links the companion to the session from the payload's thread id. Once MoltenTerm's `Stop`
  hook reported a done in the pane, its done adds nothing (with your own `Stop` hook in its place, notify keeps
  saying done). Your own `-c notify=...`, a profile or a project `.codex/config.toml` that sets
  notify leave notify as you set it;
- `-c tui.notifications=["approval-requested","plan-mode-prompt","async-question"]`,
  `-c tui.notification_method="osc9"` and `-c tui.notification_condition="always"`, so an approval or a question
  turns the pane waiting even while you look at it (no trust needed). Your own `[tui]` notification settings are kept
  as you set them;
- the MoltenTerm browser server (`-c mcp_servers.molten-browser...`).

Your `config.toml` and `hooks.json` are only read, never written, and a `config.toml` that cannot be read leaves
everything out. Your own `-c hooks...`, hooks turned off (`[features] hooks = false`) or managed hooks only leave
every hook out. `molten agent integration status` shows what a run gets; `MOLTENTERM_AGENT_INTEGRATION=0 codex`
starts it with nothing added. MoltenTerm never trusts a hook for you and never passes
`--dangerously-bypass-hook-trust`.

### Coffee approvals for Codex

The launcher also gives Codex the coffee approvals' `PermissionRequest` hook, for that run only:
`-c hooks.PermissionRequest=[{hooks=[{type="command",command="[ -n \"$WAVETERM_BLOCKID\" ] && molten agent permission --agent codex || true",timeout=15}]}]`,
trusted in `/hooks` the same way as the state hooks. Until then the coffee bud lists the session as still asking.
Once trusted, while the workspace's coffee is on, Codex's approval requests (shell commands, `apply_patch`, MCP
tools) get the same answer as Claude Code's, the deny list included (for `apply_patch`, the files it deletes or
touches); with the coffee off, Codex asks you as usual. A request that leaves Codex's sandbox is never approved for you,
by a coffee or by the autonomous mode, as far as Codex says so: a command it runs outside its sandbox
(`sandbox_permissions`, from Codex 0.179.0), a command it gives a reason for (its model is asked for one only then, in
every version), a network access, input for a terminal that runs outside the sandbox, and a request for more permissions.
Codex does not say it of everything: a command without a reason that leaves the sandbox before 0.179.0, or that asks for
additional permissions, a program a running command starts, and a patch retried outside the sandbox get the same answer
as any other. MoltenTerm writes nothing in `~/.codex` and never passes `--dangerously-bypass-hook-trust`. Your own
`-c hooks...`, your own `PermissionRequest` hooks in a `config.toml`, hooks turned off (`[features] hooks = false`) or managed hooks only leave it out. Codex's own app-level approvals
(Computer Use per app, the Full Access selection) are not approval requests: they still wait for you.

## Kimi Code

Kimi Code 2.6.3 has 11 qualified lifecycle events. MoltenTerm has no Kimi launcher or per-run hook override. Instead,
the **Set up hooks** proposal and companion Integration panel can install a marked block after you approve the exact
configuration file. Kimi Code 2.7.2 is qualified (its hook contract matches 2.6.3's). On another or an undetected
version, installation, update and repair ask you to confirm the risk before writing; only a version known to be
incompatible is a read-only compatibility review. An update lists what differs between the installed hooks and the
available ones. These actions change MoltenTerm's hooks, never update the Kimi application, and apply from the next
Kimi Code start.

The managed block records MoltenTerm's definition version and canonical definition fingerprint, the qualified Kimi
version and event set. MoltenTerm also keeps installation metadata and the complete block hash in its data folder.
It preserves every byte outside the block, validates TOML before and after a proposed change, backs up an existing
file, preserves permissions and writes by same-directory atomic rename. Invalid TOML, duplicate or incomplete
markers, conflicting duplicate Molten hooks, symlinks and stale approvals fail closed. If saving installation state
fails after a config write, MoltenTerm rolls the config back and reports the backup when rollback also fails.

A changed definition, fingerprint or event set offers **Update MoltenTerm hooks**. An edited, partially deleted or
fully deleted managed block offers repair, even after hooks have reported. **Remove MoltenTerm hooks** makes a fresh
backup and deletes only the complete marked block from the current content, preserving your later edits. It remains
available for an unknown Kimi version only while that block is safely identifiable. If MoltenTerm created the file
and no user-managed content remains, removal deletes the empty file. Legacy user-authored hooks are reported as
manual configuration and are never adopted, rewritten or removed.

The manual fallback is to merge these rules into `~/.kimi-code/config.toml` (or `$KIMI_CODE_HOME/config.toml`),
keeping your existing settings and hooks. Kimi reads hooks from this user file, not from a project file:

```toml
[[hooks]]
event = "SessionStart"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "UserPromptSubmit"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "PostToolUse"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "PostToolUseFailure"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "PermissionRequest"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "PermissionResult"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "Stop"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "StopFailure"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "Interrupt"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "SubagentStart"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15

[[hooks]]
event = "SubagentStop"
command = "[ -n \"$WAVETERM_BLOCKID\" ] && molten agent hook --agent kimi || true"
timeout = 15
```

Kimi hooks carry `session_id` but no `transcript_path`: `SessionStart` links the pane through Kimi's session index.
Prompts, successful and failed tools, permission waits and results, turn ends, errors, interruptions and sub-agent
starts and stops update the live state. Unknown events do nothing and Kimi's hooks fail open. `PermissionRequest` is
observation-only: MoltenTerm shows the wait but does not auto-approve it.

The companion reads `state.json`, `session_index.jsonl` and the main and sub-agent `wire.jsonl` files read-only. It
shows the prompts, answers, model and effort, tasks, tools, file diffs, working folder and sub-agents that those
records support. Resume a selected session with `kimi --session <id>`, or the folder's latest with `kimi --continue`.
The guarded command panel offers only the commands verified on 2.6.3. Kimi's `-p --output-format stream-json` mode
uses automatic permissions and can write, so MoltenTerm does not use it for read-only tasks or review sessions.

## Gemini CLI, OpenCode and other agents

Call the same commands from whatever the agent offers: hooks, plugins (an OpenCode plugin can run
`molten agent state done --agent opencode` on `session.idle`), or a notification command. An agent with none of
these still shows working from its output activity, and its bell or OSC 9 notifications still mark it as waiting.

## The agent companion: link the session

Clicking the agent in the pane header (or `Cmd+Shift+J`) opens the **agent companion** to the right of the pane. It
reads the agent's own session transcript, in place and read-only, and shows the latest answer with a Copy button on
every code block, the earlier answers, the files changed with their diffs, the task list and a pending permission
request. MoltenTerm never writes, copies or sends the transcript anywhere. Claude Code, Codex and Kimi Code have a
companion. Kimi's internal wire format is not stable: an unknown or incompatible record makes its companion
terminal-only rather than showing guessed data. An interrupted turn (Esc, Kimi Code 2.7.2) is known: it ends the turn
and the companion keeps reading.

Without any setup, the companion looks for the session of the pane's folder started after the agent: in
`~/.claude/projects/` for Claude Code (or `$CLAUDE_CONFIG_DIR/projects/`), in `~/.codex/sessions/` for Codex (or
`$CODEX_HOME/sessions/`), and in `$KIMI_CODE_HOME/sessions/` (else `~/.kimi-code/sessions/`) for Kimi Code. A resumed session (`--resume`) started before the agent: the companion takes it when it is
the only session of the folder written since the agent started and no other terminal holds it. When two panes run
the same agent in the same folder it cannot tell their sessions apart, so it asks you to pick one, as it does when
several sessions are candidates. A hook removes the guess: the agent tells the pane which transcript is its own.

```
molten agent session [<transcript-path>] [--agent <name>] [--stdin]
```

- `--stdin` takes the path from the `transcript_path` field of the JSON the hook receives on its standard input.
- The path must be in the agent's session folder above, or in one from `agent:sessionroots`; any other file is
  refused.

A `claude` or `codex` started in a local MoltenTerm terminal already links its session through MoltenTerm's launcher.
For one started otherwise, and for Kimi Code, the `SessionStart` hook of the snippets above links it (it also runs
after `/clear` and when a session is resumed). Claude Code and Codex can instead use `molten agent session --stdin`
in a `SessionStart` hook; Kimi hooks have no transcript path and use the session id.

### Sessions in another folder

MoltenTerm does not see the variables set in your shell's startup files. If you set `CLAUDE_CONFIG_DIR` or
`CODEX_HOME` there, add the same folders to MoltenTerm's settings (`settings.json`, in MoltenTerm's configuration
folder), per agent:

```json
{
  "agent:sessionroots": {
    "claude": ["~/work/.claude"],
    "codex": ["~/work/.codex"],
    "kimi": ["~/work/.kimi-code"]
  }
}
```

The companion then also reads `projects/` (Claude Code) or `sessions/` (Codex and Kimi Code) inside each folder, for discovery and
for the paths hooks report. A folder is used only when it is an absolute path (or starts with `~/`) to an existing
folder you own that other users cannot write to; any other is ignored, and MoltenTerm's log says why.

### Agent accounts

The accounts you set up in MoltenTerm (Settings, Agents: one configuration folder per account of Claude Code, Codex or
Kimi Code, `agent:accounts`) need no entry above: their folders are session roots too, under the same checks. A
terminal of a workspace (or of a context, or opened on its own) bound to an account starts with the agent's folder
variable set to that account's folder, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `KIMI_CODE_HOME`, and with the variable
removed for the agent's default folder, so MoltenTerm sets it again after your startup files when they export their
own. `molten agent accounts` lists the accounts and changes nothing: only MoltenTerm's window adds, binds or signs in
an account, never an agent or a script in a terminal. MoltenTerm never reads or stores the agent's credentials: the
sign-in stays the agent's own.

## Checking

In a MoltenTerm terminal, `molten agent state waiting --agent claude` turns the pane's dot to waiting and raises a
notification; press Enter in the pane to go back to idle, or run `molten agent state working` to show it working.

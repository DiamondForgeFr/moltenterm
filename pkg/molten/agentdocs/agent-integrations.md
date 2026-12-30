# Agent integrations: launcher additions and managed hooks

Start Claude Code or Codex in a local MoltenTerm terminal the way you always do: `claude`, `codex`, with your own
arguments. The pane then shows the agent's precise state, the companion opens on this terminal's session, the plan
usage gauges fill and the agent can use the MoltenTerm browser, with nothing for you to copy or paste.

## How it works

In a local MoltenTerm terminal, `claude` and `codex` are MoltenTerm's launchers, first on `PATH`. A launcher finds
your real binary (the next `claude` or `codex` on `PATH`), adds MoltenTerm's integration **for that run only**
through the agent's own per-run options, and starts your binary with your arguments. **Nothing of yours is edited**:
your settings files are only read, and what is added lives in MoltenTerm's data folder (`molten/agent-launch/`).

| Agent | Added to the run | How |
| --- | --- | --- |
| Claude Code | Agent state hooks (working, waiting, done; the `Notification` hook only for the notifications that wait for you, not the idle reminder a minute after a turn ends), the session link (`SessionStart`), the sub-agents (`SubagentStart`, `SubagentStop`), a sub-agent's own `molten agent plan` and the heavy commands (`PreToolUse` on the `Bash` calls that run them: see "Heavy commands" below), the status line relay around your own status line (for the plan usage gauges), the coffee approvals hook, the MoltenTerm browser server, and the permission to read the pictures of the `molten browser` commands (one `Read` rule for their folder, `<data>/molten/browser-captures/`, which gives no write access; it joins the rules you allow) | `--settings <file>` and `--mcp-config <file>`, added before your arguments |
| Codex | The same state hooks (`SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop`, `SubagentStart`, `SubagentStop`), a `PreToolUse` hook on the shell calls that runs the heavy commands through a heavy-work slot ("Heavy commands" below) and the coffee approvals hook, which Codex runs once you trust them in `/hooks`; until then, a notify wrapper that runs your own `notify` first, then reports done and links the session; Codex's own notifications for what waits for you (approvals, questions), sent to the pane whatever the focus; the MoltenTerm browser server | `-c hooks.<Event>=...`, `-c notify=...`, `-c tui.notifications=...` and `-c mcp_servers.molten-browser...`, added before your arguments |

Codex needs no such rule: its sandbox modes read files anywhere and its approvals are for writes and commands, so a picture
of `molten browser` is read without a question.

Both agents' hooks run the same command, `molten agent hook --agent <claude|codex>`: Claude Code and Codex give a
hook the same JSON input, and the handler reads the event from it (`hook_event_name`). At each `SessionStart` it also
tells the agent who it is in MoltenTerm: that it has a first name (`molten agent whoami` prints it), and how it signs
its commits and pull requests. That does not depend on the browser server or on a skill. Codex trusts a hook against
its exact definition, which MoltenTerm never changes: trust MoltenTerm's hooks once in Codex's `/hooks` (the first
run warns that hooks need review) and every later run uses them. MoltenTerm never trusts them for you and never
passes `--dangerously-bypass-hook-trust`.

**Heavy commands.** A full test suite, a build or a browser test takes every core it is given, and the guides ask an agent to
run them through `molten slot run` (`molten docs`, "heavy-work"). The `PreToolUse` hook does it for the agent, in Claude
Code and in Codex: it hands the agent's `Bash` call back with `molten slot run --kind <tests|build|e2e> --` before each
command it recognises (`go test`, `vitest` and `npx vitest`, `npm|pnpm|yarn|bun test` and `run test*`, `playwright test`,
`task test*`, `build*`, `package*` and `perf*`) and, in a sub-agent, `--subagent <its id>`: the sub-agent's shell is its lead's,
so only the hook can say which of them runs the command. `molten slot run` then tells a run on one or two test files, which
waits for no slot; when the shell expands a word of a test command (a variable, a glob), the hook adds `--queue` and the run
takes its turn. Nothing else of the line changes, quotes, pipes, redirections and a
`cd` that the agent's shell keeps for its next call included; a line the hook cannot read with certainty, a service
(`npm run dev`, `vitest --watch`), `molten ci run` and a line that already runs `molten slot` are left as they are. Nothing is
refused: `MOLTEN_SLOT_HOOK=context` in the agent's environment makes the hook ask the agent, in a line it reads, to run the
command through `molten slot run` instead of changing the call, and `MOLTEN_SLOT_HOOK=off` leaves it alone. A call inside a
slot (`MOLTEN_SLOT` set) or where `molten` is not on the `PATH` is left alone too. Claude Code evaluates your permission rules
against the changed call, which has `molten slot run` before the command: an allow, ask or deny rule written for `go test` no
longer matches it. Codex takes the hook
only once you trust it in `/hooks` (it is `PreToolUse` on `^Bash$`), and an event you have hooks of your own for gets none
of MoltenTerm's, as for the others.

The MoltenTerm browser server also carries `list_agents` and `send_to_agent`: tell an agent "send this to Jérôme"
and it hands its work to the agent of that first name with a brief (goal, context, files, links) written in
MoltenTerm's data folder, after you allow it. Its instructions tell the agent its own first name. From a shell, the
same is `molten agent list --active` and `molten agent send <name> --goal "..."`.

The browser is driven from the command line first, and needs no MCP server: every tool of the browser server is a `molten
browser` command (`list`, `open`, `read`, `find`, `click`, `type`, `screenshot`, `forget`...) with the same rules (the
first action on a site asks you, a tab you stopped or took over is refused), so an agent whose server MoltenTerm does not
start, Kimi Code included, or whose server dropped (a stdio server that stopped is not restarted), opens a page in the
panel next to its terminal, drives it and reads it. A screenshot is a file in a folder MoltenTerm keeps for the session
and deletes by itself (the agent forgets it once read, else MoltenTerm deletes it after 10 minutes, at the session's end
and at start). The `mt-browser` skill, installed in every agent, teaches the commands, the agent's first name and how it
signs its work, so an agent without the server knows them as well as one with it. If you stopped an agent's browser server
from the terminal's connections menu, its commands are refused too. To know what MoltenTerm added to an agent's run, run
`molten agent integration status`: it reads the launcher's own report, which an agent's own list of servers (that starts
each server to test it) does not know. See `pages.md` and `mt-browser.md` in the folder `molten docs` prints.

A first name can be locked for a project, from the agent's Connections: a new agent started in that project gets the
name back, and no agent of another project gets it. `list_agents` lists a locked name no agent holds as "locked for
<project>, not running", and a hand-off to it is refused with that reason: MoltenTerm never starts an agent for it, so
ask the developer to start one in that project.

A project can have a folder for its context (a client's documents, mails, specs) and a code repository inside it,
chosen in the Project sheet. Started from a terminal that sits in the project folder or in a folder inside it, the
agent gets the project folder as an extra working directory (`--add-dir`, for Claude Code and Codex alike) and a short
start note telling it where the context and the code are (`--append-system-prompt` for Claude Code,
`-c developer_instructions=...` for Codex); started from the project folder itself, it starts in the repository. Your
own `--add-dir` for that folder, your own `--append-system-prompt` or `developer_instructions` are left alone and
listed as such. A project whose folder is its repository, or a terminal outside the project folder, gets nothing.

Which MoltenTerm feature works with which agent, and why one does not: `molten agent list --features` (one line per
feature, one column per agent: N native, A adapted, P process only, - none, then the reasons), `--features --json`
for the data. Check it before relying on a feature with an agent other than Claude Code or Codex.

What you already have is left alone and listed as such: your own hooks for a state, your own `SessionStart` hook
running `molten agent session` or `molten agent hook`, your own `-c notify=...`, your own `molten-browser` server,
`--strict-mcp-config`. For Codex, an event you already have hooks for (in a `config.toml` or a `hooks.json`) gets
none of MoltenTerm's, your own `-c hooks...`, hooks turned off or managed hooks only leave every hook out, and your
own `[tui]` notification settings stay as you set them. Claude Code with `disableAllHooks` gets nothing.

Nothing is added outside a MoltenTerm terminal (another terminal app, SSH, WSL), inside an agent's own tools (a
`claude -p` that Claude Code runs), for commands that start no session (`claude --version`, `codex login`), or when
MoltenTerm cannot read your settings in time: the launcher never keeps the agent from starting and, on any doubt,
adds nothing.

## Kimi Code: approved persistent hooks, no per-run launcher

Kimi Code 2.6.3 is detected and has a read-only session companion, session resume and guarded commands. MoltenTerm
does not put a `kimi` launcher on `PATH`, inject per-run hooks or update the Kimi application. Instead, the pane's
**Set up hooks** offer and the companion Integration panel open one approval dialog naming
`$KIMI_CODE_HOME/config.toml` (else `~/.kimi-code/config.toml`). **Install MoltenTerm hooks** writes only a marked
managed block after that explicit approval. The dialog shows the backup and next-start behavior before the write;
copying the documented `[[hooks]]` TOML recipe of `agent-states.md` remains a manual fallback and does not mark setup
installed or active.

Kimi Code 2.7.2 is the qualified version. Another or an undetected version is not blocked: the dialog says the version
is not qualified yet, what that risks (hooks that do not fire or report nothing until removed), and writes only once
you confirm. Only a version whose hook contract is known to be incompatible is a read-only compatibility review; an
existing complete managed block can still be removed safely in that state. When the installed block differs from the
one this version ships, the dialog lists the changed events, commands, timeouts and versions, and offers **Update
MoltenTerm hooks**.
Every existing-file mutation creates a backup, preserves permissions and uses a same-directory atomic write. Every
byte outside the managed block is retained. Invalid TOML, marker conflicts, duplicate unmanaged Molten hooks,
symlinks and stale dialog digests fail closed; installation-state failure rolls the configuration back where
possible. Removal takes a fresh backup and removes only the identifiable block from current content, never an old
whole-file backup over newer user edits.

Integration distinguishes installed/restart-required from active/reporting. The ordinary setup proposal disappears
only after hooks report; **Update MoltenTerm hooks**, managed-block repair and compatibility review remain visible
after reports and take precedence over earlier dismissal or seen state. Update dismissal is revision-specific and
never removes Integration management. All install, update, repair and removal changes apply from the next Kimi Code
start. Legacy manual hooks are detected as manual configuration and are never adopted or rewritten.

The 11 qualified hooks link sessions by `session_id` and report working, permission waits, done, errors,
interruptions and sub-agents.

Kimi's `PermissionRequest` event is observation-only, so neither coffee approvals nor the companion's Allow, Deny and
automatic approval (FR-SHELL-018) answer it: its permission block stays terminal-only. No status-line relay,
per-run MoltenTerm MCP server, briefing, mod parts or automatic headless runner is wired by this integration. In
particular, `kimi -p --output-format stream-json` follows automatic permissions and can write: MoltenTerm's read-only
`PrintArgv`, `QuickPrintArgv` and review-session flows never launch it.

### Experimental managed plan usage

Managed plan usage needs both `companion:usagegauges` to contain `kimi` and `companion:usagekimioauth` to be on. The
experimental source is Kimi Code's official but undocumented managed-usage endpoint, verified against Kimi Code 2.6.3
at source revision `3cc88fad51f53796fa8db5db59cd283bc0de57db`. It reads the five-hour, weekly and calendar-month
windows, plus booster balance and monthly spending together. The month follows calendar resets, not a fixed 30 days.

The official `.com` and `.ai` file-backed managed sign-ins are supported. After checking the managed configuration and
its matching regional hosts, MoltenTerm reads only the credential file selected by its OAuth key, shared or scoped to an
environment, under `$KIMI_CODE_HOME/credentials` (else `~/.kimi-code/credentials`). It reads just `access_token` and the
Unix-seconds `expires_at`. It never refreshes or writes credentials, persists the token, follows redirects, or exposes
the token to logs, RPC or storage. Keyring storage, custom providers or base URLs, arbitrary hosts and API-key-only
configurations are unsupported. MoltenTerm never enumerates credential files or tries another region's endpoint.

## Your SaaSFoundryAI identity

A SaaSFoundryAI project asks a session for its coding-agent identity, the id `saasfoundryai agents route --provider`
takes. SaaSFoundryAI accepts only the ids of its agent catalog (`saasfoundryai agents catalog --json`) and refuses every
other name, so MoltenTerm hands each agent its id explicitly instead of letting it guess one from its name or folders:

| Agent | SaaSFoundryAI identity |
| --- | --- |
| Claude Code | `claude-code` |
| Codex | `codex` |
| Kimi Code | `kimi` (never `kimi-code`, which is only the name of its folders) |
| Gemini CLI | `gemini-cli` |
| Qwen Code | `qwen-code` |

The other agents have no SaaSFoundryAI profile. The ids come from SaaSFoundryAI's catalog when it is installed (read at
each MoltenTerm start and saved in `molten/sf-agents.json` of MoltenTerm's data folder), else from the table above.
MoltenTerm's own agent names (`claude`, `codex`, `kimi` in `molten agent list`, the hooks' `--agent`) are not these
ids: never pass them to SaaSFoundryAI.

- **`MOLTENTERM_SF_AGENT`** holds the identity in the agent's environment, and so in every command it runs: the
  `claude` and `codex` launchers set it on the run (even one that gets nothing else added), and a terminal MoltenTerm
  opens to start an agent (Restart work, a hand-off, a lead) has it for that agent. An agent started by another
  agent's shell gets its own, never the other one's.
- **`molten agent identity`** prints it for any agent, Kimi Code included (it has no launcher): it finds the agent
  among the command's parent processes, else reads `MOLTENTERM_SF_AGENT`. `--json` adds the agent, where the answer
  comes from and which catalog gave the id. It fails, saying so, when no agent runs it or the agent has no profile:
  then ask the user.

So in a session: `saasfoundryai agents route --task <kind> --provider "$(molten agent identity)"`.

## The `molten` command inside the agent's sandbox

The `molten` command the guides name (`molten agent send`, `molten worktree link`, `molten ci run`...) talks to
MoltenTerm through a local socket, `wave.sock`. Codex's `workspace-write` sandbox, and Claude Code's when you turn it
on, refuse that socket like any network. MoltenTerm does **not** open it to the sandbox: the terminal's token is in
the agent's environment, so every sandboxed command (a test script, an install hook) would then reach all of
MoltenTerm, not only the `molten` command the agent meant to run.

Instead the agent uses its own escalation, which asks you: it reruns that one `molten` command outside the
sandbox. Codex shows the command with a one-line reason and a suggested rule naming only that subcommand (for
example `molten agent send`); keep the rule in Codex's prompt to stop being asked for it. Claude Code asks to run the
command outside its sandbox; to stop being asked, add the command to the sandbox's `excludedCommands` in your own
settings. The guides MoltenTerm installs tell the agent to do this, and only for `molten` commands.

## A skill or a server turned off for one agent

The companion's **Context** block (also opened from the context figure of the conversation's message field) shows what fills
the agent's context, and has a switch on each skill and each MCP server the agent can start without. A switch is a choice for
the agent of **that terminal only, at its next start**: the block says the change waits, and offers to restart the agent and
resume its conversation, or to undo. The choice stays until the developer switches the part on again or closes the terminal.

Nothing of yours is edited. The choice is a file of names in MoltenTerm's data folder (`molten/agent-choices/`), and the
launcher hands it to the run through the agent's own per-run options, as arguments and never through a shell:

| Agent | A skill | An MCP server |
| --- | --- | --- |
| Claude Code | `skillOverrides` set to `off` in the generated `--settings` file, beside your own overrides | `deniedMcpServers` in the same file |
| Codex | a `skills.config` rule with `enabled=false` (`-c`) | `enabled=false` in `mcp_servers`, or in the plugin's own entry (`-c`) |
| Kimi Code and the others | no per-run option: the block says so and has no switch | the same |

A part that a start had to keep is said with its reason: your own flag sets it, your organization's settings keep it on, or it
is no longer in the configuration. Claude Code cannot turn off one skill of a plugin, and a part your own configuration turns
off stays off. The command, address, environment and headers of a server are never shown, kept or repeated: only its name, how
it is reached and its state. Only the developer can use the switches, from MoltenTerm's window: an agent has no command for it.
`molten agent integration status` lists what the run was started without.

## Seeing what was added

- **The companion**: an integrated session's bar says **Hooked up by MoltenTerm**. Click it for what this run got,
  what was left alone because you already had it, this guide, and the switches to turn the integration off.
- **The terminal**: `molten agent integration status` prints, for each agent, the real binary and what a session
  started now would get, or why nothing. Run inside an integrated agent (its tools' shell), it prints what that run
  got.

## Turning it off

From the next launch, without restarting MoltenTerm (`settings.json` in MoltenTerm's configuration folder, the
Settings screen under Agents, or the companion's settings):

```json
{
  "agent:integrate": false
}
```

turns it off for every agent, and

```json
{
  "agent:integrateoff": ["codex"]
}
```

for some agents only (`claude`, `codex`; other ids are ignored, and `molten agent integration status` names them).
For one command only: `MOLTENTERM_AGENT_INTEGRATION=0 claude`.

Nothing needs cleaning up afterwards, since nothing of yours was written. Without the integration, the pane header
offers **Set up hooks** again for Claude Code and Codex, and `agent-states.md` has the hooks to add yourself. That is
also the way for Gemini CLI, OpenCode, an agent started by its full path, or one started by another program.

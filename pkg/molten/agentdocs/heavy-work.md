Agents are light; full test suites, builds and browser tests are not, and each one takes every core it is given. Before you
start a background agent, read what this computer takes: `molten resources --json` (`molten resources` prints the same, one
fact a line; it exits 0 whatever the computer says, it is a reading and not a verdict). Start no more than
`agents.available` agents: `agents.working` of `agents.max` are at work, sub-agents counted, and `advice` says it in one
sentence. When `agents.available` is 0, `agents.reason` says why: `machinebusy` (the computer's state is a real risk, and
`agents.cause` says which: `memory`, a critical memory pressure or less memory available than a tenth of its total, 2 GiB
at least; `load`, 10 or more per core over 5 minutes; a warning of the memory, or a loaded computer, refuses no agent) or
`agentlimit` (the agents fill the places it has). Then do not wait: queue the launch with
`molten agent queue add --ticket <n> --provider <agent> --route <id> --brief <file>` (`--tier`, `--branch` (the ticket's
own `feature/<n>-…` or `fix/<n>-…`), `--priority high|normal|low`, `--after <ticket>` when it needs another ticket merged
first). The ticket must be an open issue of the project's repository; the queue takes 20 launches per project and 100 in
all. It returns at once with the launch's id and position, and MoltenTerm starts the agent in the background, in its own
worktree cut from the project's working branch, as soon as this computer has room, and tells the developer. Read the
queue with `molten agent queue list --json`; never start a queued launch yourself: only the developer starts one above
the budget, from MoltenTerm's window (`molten agent queue start-now` refuses). Or do the work yourself: nothing is stopped
for you. The numbers are this computer's own and change from one look to the next: read them again before each batch of
agents. A field the system does not give is absent, never guessed; with `machine.known` at `false` the safe default applies
(1 heavy command at a time, 3 agents). The developer can set the budget by hand: `settings` says which numbers are set and
what automatic would give. `slots.width` says when a wider slot would not help a kind of command, so `--wide` rarely pays,
and `disk.low` at `true` means builds and test runs may fail for want of disk space.

What waits for this computer's room (the queued launches and the commands waiting for a slot) is ordered by one rule: the
developer's own runs first, then the developer's priorities (a ticket, a milestone or a project, in order, some with a
share of the starts), then work that finishes before a new agent, then the projects in turns, then arrival. Without
priorities it is the order it always was, and nothing that runs is ever stopped. `molten queue list --json` says the order
and why each task is where it is and when it should start; `molten queue explain <id|#ticket>` tells one task's reason in
words. The developer sets the priorities and places a task by hand in the Agents panel: `molten queue set` and `pin`
refuse from a terminal. To suggest a list, work it out with `molten queue propose --file <priorities.json>` (or
`molten queue draft`), which writes nothing, and show the result to the developer to confirm. A command waiting for a slot
names its project to MoltenTerm without you asking: run `molten slot run` from the project's folder or one of its worktrees.

Run every full test suite, build or browser test through `molten slot run -- <command>`. It waits for a heavy-work slot,
runs the command with `GOMAXPROCS` and `VITEST_MAX_WORKERS` set to the width of a slot (`slots.threads`) and at a lower
priority, gives the slot back when the command ends, and exits with the command's own exit code. If it waits, it waits for
the computer, not for you: one line says who holds the slots and where you stand, and nothing is stopped. Do not start the
command another way meanwhile. `--no-wait` exits 75 at once when no slot is free, so you can do something else first;
`--kind tests|build|e2e` and `--ticket <n>` name the run; `--wide` leaves the width as it is. `molten slot status` says who
holds the slots (`slots.holders`, `slots.queued` and `slots.outside` of `molten resources --json` say it too). The command
is run directly, with no shell: put a pipeline in a script file and run the file. A script that cannot wrap each of its
commands takes one slot with `molten slot acquire`, which prints the slot's id: export it as `MOLTEN_SLOT`, and every
`molten slot run` inside the script then runs in that slot. `molten slot release <id>` gives it back. Without
`molten slot run`, run them at most `slots.ceiling` at a time, a second one only while `slots.open` is `true` (the first
always starts), and each no wider than `slots.threads`. `molten ci run` takes its slots itself, one for each lane of the pipeline, runs the jobs as wide as a slot and
at a lower priority, and says why a job has not started while its lane waits: run it as it is. Inside a slot you hold
(`molten slot run -- molten ci run`) its first lane runs in that slot. In Claude Code and Codex, MoltenTerm's hook puts
`molten slot run` before the heavy command of a call you forgot to wrap, a sub-agent's included; a line that already runs
`molten slot` is left as you wrote it, and `molten ci run` is left as it is.

A small test run waits for no heavy-work slot: test as you go, on the file you change. It is a run that names one or two
test files exactly, `vitest run <file.test.ts>` (with or without `npx`) or `go test <one package folder> -run <TestName>`.
`molten slot run` tells it by itself, whether the hook or you wrote the line, and starts it beside the queue, at a low
priority and two threads wide, with the command's own exit code. Two small runs go at once on the whole computer; one more
waits for one of them to end, never behind the full suites, and none starts beside heavy work while the memory is at a
critical level. Everything else keeps the queue: a full suite, a folder, a part of a name, a variable, a glob, `./...`,
several packages, a `-run` such as `TestR` or of more than 8 names, `-count` above 1, `-race`, coverage, a watch, a build, a browser test, and any flag or file that is not
read with certainty (put the files before a flag such as `--silent`, which takes the next word as its value). `--queue`
gives a small run a slot of the queue all the same. `slots.small` of `molten resources --json` and `molten slot status`
list the small runs, which take no slot.

A slot whose command does almost nothing is shown before anything is taken away: after 15 minutes held and 10 without
activity (the processor time of the command and of everything it started), `slots.holders[].idlesince` (Unix ms) and the
`idle since` of `molten slot status` say since when. It is the processor only: a command that waits for the network or for a
person looks idle, so keep such a wait out of a slot you hold. After 30 minutes without activity, when another run waits for
the slot, MoltenTerm gives it back by itself (the developer can turn that off in the Resources block's settings, and frees a
slot by hand from its window). Nothing is stopped: the command goes on without a slot, `slots.outside` lists it with
`freed` at `true`, and renewing the slot does not take it back for as long as the command runs. A computer that could not
be read over the whole time, a first look, a sleep or a restart of MoltenTerm never makes a slot idle.

When the budget or the placements of the local CI no longer fit (the repository became public, a runner came or went, a
job waits for a slot in most of its runs, memory is under pressure), `molten resources tune` (`--json` for the same in
JSON) says what MoltenTerm proposes: where a job runs (`placement`), the heavy-work slots, the kept cores or the agents
(`budget`), and two settings of the system the developer may change (`system`). Each proposal has its reason, its gain and
its cost, worked out from the last 20 runs, and a job or a setting with fewer than 5 runs behind it is not proposed
anything; a gain that cannot be measured says so. It only prints, and exits 0 whatever it finds.
You never apply a proposal: it changes nothing from a terminal, and MoltenTerm's backend refuses an apply that does not
come from a window. Tell the developer what it proposes when it helps their work; they apply it, one proposal at a time,
in the CI/CD panel or the Resources block of the companion.

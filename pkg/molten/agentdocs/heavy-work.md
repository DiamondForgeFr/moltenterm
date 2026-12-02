Agents are light; full test suites, builds and browser tests are not, and each one takes every core it is given. Before you
start a background agent, read what this computer takes: `molten resources --json` (`molten resources` prints the same, one
fact a line; it exits 0 whatever the computer says, it is a reading and not a verdict). Start no more than
`agents.available` agents: `agents.working` of `agents.max` are at work, sub-agents counted, and `advice` says it in one
sentence. When `agents.available` is 0, `agents.reason` says why: `machinebusy` (the computer is loaded or short of
memory) or `agentlimit` (the agents fill the places it has). Do the work yourself or wait and ask again: nothing is stopped
for you. Run full test suites, builds and browser tests at most `slots.ceiling` at a time, none while `slots.open` is
`false`, and each no wider than `slots.threads` (set `GOMAXPROCS` and `VITEST_MAX_WORKERS` to it). The numbers are this
computer's own and change from one look to the next: read them again before each batch of agents. A field the system does
not give is absent, never guessed; with `machine.known` at `false` the safe default applies (1 heavy command at a time,
3 agents).

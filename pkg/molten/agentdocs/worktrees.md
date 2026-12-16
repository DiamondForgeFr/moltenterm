# Worktrees: tell MoltenTerm which worktree a terminal works in

When several tasks run in parallel in one workspace, an agent may give its task a git worktree so the tasks do not
collide. MoltenTerm shows, in the header of every terminal, the tree its folder is in:

- **main tree**: the repository's own checkout (no worktree);
- **the worktree's name and branch**, with a colour of its own: two terminals in the same worktree show the same
  marker;
- **missing worktree**: the terminal was linked to a worktree that was removed outside MoltenTerm.

The status bar shows the same for the focused pane, and the tab's tooltip lists the trees of its terminals.

Worktrees stay optional. MoltenTerm never creates one, never asks for one, and a terminal that stays in the main tree
gets no offer.

## Linking a worktree to its terminal

A terminal **linked** to a worktree owns it: when the terminal closes, MoltenTerm offers to remove the worktree.
When a terminal's folder enters a worktree it is not linked to, its header offers the link (Link / Not now). An agent
that created the worktree for its task links it itself, without a prompt:

```
git fetch origin
git worktree add ../myproject-feature-42 -b feature/42-thing origin/<working branch>
cd ../myproject-feature-42
molten worktree link
```

Start the branch from the remote working branch, fetched just before, never from the local one or from the current
`HEAD`: pull requests are merged on the forge, so the local working branch may be many commits behind and a branch
made from it starts from stale code. `<working branch>` is the project's own: `molten project show` prints it (the
trunk) and where it was read: `.molten/project.json` or `.saasfoundry.json` (`workflow.workingBranch`) when one of
them declares it, else git itself (origin's default branch, or a branch with a usual trunk name). Never assume a
name: run `molten project show`.

**A ticket of a frozen milestone** is built from its release line, not from the working branch (FR-REL-008). Run
`molten release line --ticket <N>` first: it prints `base` (the branch to start the worktree from, `origin/rc-X.Y.Z`
for a ticket whose milestone is the frozen version, else the working branch) and `target` (the branch the pull request
goes into). Use both in place of `<working branch>` above and of the pull request's base. When the fix merges into the
line, MoltenTerm carries it to the trunk by a pull request of its own: do not open that one by hand.

```
molten worktree link [folder]   # the worktree holding the folder (default: the terminal's folder)
molten worktree show            # the terminal's link and the tree of its folder
molten worktree unlink          # forget the link; the worktree is not touched
```

- The command links the terminal it runs in. Run it from the agent's own terminal (agents run their tools there).
- `link` accepts only a linked worktree: the main checkout, a submodule or a folder outside git are refused.
- `--json` prints the result as JSON.
- Outside MoltenTerm `molten` is not there: test `WAVETERM_BLOCKID` first
  (`[ -n "$WAVETERM_BLOCKID" ] && molten worktree link`).
- The link survives `cd`: the terminal still owns its worktree when the agent goes back to the main tree.

## Closing the terminal

Closing a terminal linked to a worktree shows the plan first: the path, the branch, the uncommitted changes, the
commits no remote has, whether the branch is merged into the trunk, the ignored files that would go with it, and the
other open terminals using the worktree. Then: **Remove**, **Keep** or **Cancel**.

- Keep is the default when another terminal uses the worktree.
- Uncommitted changes, unpushed commits, ignored files (a `.env`) or another terminal using it need a second,
  explicit confirmation; only then is git forced, and only if nothing was added since the user confirmed. Commits on
  no remote of a branch whose content is already on the trunk (merged by squash, remote branch deleted) are not at
  risk: they need no second confirmation.
- The branch is kept unless the user asks to delete it, and it is deleted only when its content is on the trunk.
- Nothing of this can be triggered from a terminal: only the user, in a MoltenTerm window, removes a worktree. An
  agent that wants its worktree gone removes it with git itself.

Every way of closing the terminal asks the same: the close button, its menu, Cmd+W, Ctrl+Shift+X. Closing a whole tab
asks once for all its worktrees, one row each, Keep selected. A terminal that goes without a window asking (its shell
exits with `cmd:closeonexit`, `wsh deleteblock`, its window or workspace closes) keeps its worktree, and the
notification center says so once per worktree, with a "Review and remove…" action. Quitting MoltenTerm says nothing.

A worktree removed outside MoltenTerm (`git worktree remove`, the folder deleted) shows as **missing worktree** in the
header; closing the terminal then asks nothing.

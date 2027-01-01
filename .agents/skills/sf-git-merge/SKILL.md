---
name: sf-git-merge
description: "Bring the current ticket branch up to date with the project's pull request target branch (workflow.prTargetBranch) and resolve the conflicts that have a deterministic answer. Use before opening a pull request or when it reports conflicts. Not for merging a pull request, which a human does on the forge."
---

## Execution capabilities

A skill may name tools or hooks that another host lacks: read them as capabilities, and do not
assume Claude Code hooks, tool permissions or credentials transfer. Run preconditions
explicitly, and stop to report a missing capability when no equivalent exists. Delegate natively
when the host can and delegation is authorized, otherwise execute the same steps sequentially: a
sequential self-review is not an independent review, so report that limitation and retain any
required human review. The
project manifest and workflow rules take precedence over generic skill examples, including branch
names, commit formats, staging, pushing and approval requirements. When a guard refuses a
command, report it and ask: an escape hatch is the developer's to apply, and a hook refuses an
agent call that sets one (`escape-hatches.md` of the workflow skill lists them).

Before you delegate or open a worktree, follow "Session orchestration and delegated ticket delivery" and "Parallel implementation and Git worktrees" in the project instructions (`AGENTS.md`), and read the `delegation:` line of `sf status --agent-friendly --no-network`.

# Merge

Rebase the ticket branch on the pull request target branch, resolve what has one right answer, and hand back everything else.

## Context

- Current branch: run `git branch --show-current` and read its output
- Working tree status: run `git status --short` and read its output
- Target branch: run `jq -r '.workflow.prTargetBranch // .workflow.workingBranch // empty' .saasfoundry.json 2>/dev/null` and read its output

## Workflow

1. **Check**: the working tree is clean and the current branch is a ticket branch, not the target branch itself. Otherwise stop and say why.
2. **Target**: for a ticket branch, the branch its pull request targets: `.claude/skills/sf-workflow/workflow-cli.sh base-branch <ticket>` (the line of the ticket's stream or milestone, else the PR target); otherwise `jq -r '.workflow.prTargetBranch // .workflow.workingBranch // empty' .saasfoundry.json` (the Context above already printed it). That branch is `<target>` below: a shell variable does not carry over from one call to the next, so write the branch name out in each command. Without a manifest, ask which branch to target; never assume `main`.
3. **Fetch and rebase**, one command per call: `git fetch origin <target>`, then `git rebase origin/<target>`.
4. **For each conflicted file** (`git diff --name-only --diff-filter=U`), apply the first rule that fits:
   - **Lockfile** (`package-lock.json`): take the target's version with `git checkout --ours -- package-lock.json` (during a rebase, _ours_ is the target and _theirs_ the commit being replayed), then `npm install --package-lock-only`, then `git add`.
   - **Generated file** the project can rebuild (a codegen output, a built client): take the target's version with `git checkout --ours -- <file>`, rerun its generator, then `git add`.
   - **Both sides add distinct entries** to the same list (imports, exports, routes, translation keys) with no overlapping line edited: keep both, then `git add`.
   - **Anything else**: stop. Run `git rebase --abort`, list the conflicted files with the two competing versions of each hunk, and hand back to the developer.
5. **Verify**: no conflict marker remains (`git diff --check`), then `git rebase --continue` until the rebase ends.
6. **Publish**: `git push --force-with-lease`. Never a plain `--force`.

## Rules

- Never merge a pull request, and never push to the target branch.
- Never resolve a conflict in source code by picking a side: that is the developer's call.
- Never stage a file that still holds conflict markers.
- One rebase attempt. If it has to be aborted, report and stop; do not retry with other strategies.

User: the current user request

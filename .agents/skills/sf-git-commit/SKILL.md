---
name: sf-git-commit
description: "Quick commit and push, with a message in the project's commit format (workflow.commitFormat in .saasfoundry.json)"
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

# Commit

Quick commit in the project's commit format, then push.

## Context

- Git state: run `git status` and read its output
- Staged changes: run `git diff --cached --stat` and read its output
- Unstaged changes: run `git diff --stat` and read its output
- Recent commits: run `git log --oneline -5` and read its output
- Current branch: run `git branch --show-current` and read its output
- Commit format: run `node -p "JSON.stringify((require('./.saasfoundry.json').workflow || {}).commitFormat || null)" 2>/dev/null || echo null` and read its output

## Workflow

1. **Analyze**: Review git status
   - Nothing staged but unstaged changes exist: `git add .`
   - Nothing to commit: inform user and exit

2. **Generate commit message** from the commit format above:
   - **Configured** (an object is printed): follow its `pattern` exactly and use only its `types`. With the default pattern `type(#N): description`, the scope is the ticket number, never a module name.
   - **Ticket number**: when `requireTicket` is true, take it from the branch (`feature/<N>-…`, `fix/<N>-…`) or from the ticket being worked on. If neither gives one, stop and say that the format requires a ticket: never invent one, never drop the `(#N)`. With the pattern `type(N): description` the ticket is a key, without `#`: `feature/PROJ-12-…` gives `feat(PROJ-12): …`.
   - **Not configured** (`null`): conventional commits, `type(scope): description`, types `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `revert`
   - Under 72 chars, imperative mood, lowercase after colon
   - Example on branch `feature/42-version-endpoint` with the default format: `feat(#42): add the version endpoint`

3. **Commit**: `git commit -m "message"`

4. **Push**: `git push`

## Rules

- SPEED OVER PERFECTION: Generate one good message and commit
- NO INTERACTION: Never ask questions - analyze and commit. The one stop: a required ticket number that cannot be found
- PROJECT FORMAT FIRST: The commit format of `.saasfoundry.json` wins over the conventional default
- AUTO-STAGE: If nothing staged, stage everything
- AUTO-PUSH: Always push after committing
- IMPERATIVE MOOD: "add", "update", "fix" not past tense

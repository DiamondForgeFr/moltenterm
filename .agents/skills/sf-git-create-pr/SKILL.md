---
name: sf-git-create-pr
description: "Create and push PR with auto-generated title and description"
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

# Create PR

Create pull request with concise, meaningful description.

## Context

- Current branch: run `git branch --show-current` and read its output
- Working tree status: run `git status --short` and read its output
- Recent commits: run `git log --oneline -5` and read its output
- Remote tracking: run `git rev-parse --abbrev-ref @{upstream} 2>/dev/null || echo "none"` and read its output

## Configured SaaSFoundry workflow

When `.saasfoundry.json` configures a workflow, read `sf-workflow` and use its guarded CLI: `create-pr <ticket> --draft` for Human Testing, then `ready-pr <ticket>` after approval and required tests. Internal/solo routes can create a ready PR directly. Follow configured branch names. The generic flow below only applies without a configured workflow.

## Workflow

1. **Verify**: Check `git status` and current branch
2. **Branch Safety**: **CRITICAL** - If on main/master, create descriptive branch from changes
3. **Push**: `git push -u origin HEAD`
4. **Base branch**: for a ticket branch, read it with `.claude/skills/sf-workflow/workflow-cli.sh base-branch <ticket>` (the line of the ticket's stream or milestone, else the PR target); otherwise with `jq -r '.workflow.prTargetBranch // .workflow.workingBranch // empty' .saasfoundry.json`; without a manifest, read it with `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`. The result is `<base>` below: a shell variable does not carry over from one call to the next, so write the branch name out in each command.
5. **Analyze**: `git diff "origin/<base>...HEAD" --stat`
6. **Generate PR**:
   - Title: One-line summary (max 72 chars)
   - Body: Bullet points of key changes, written to a file with the Write tool
7. **Submit**: `gh pr create --base <base> --title "..." --body-file <file>`
8. **Return**: Display PR URL

## PR Format

```markdown
## Summary

• [Main change or feature]
• [Secondary changes]
• [Any fixes included]

## Type

[feat/fix/refactor/docs/chore]
```

## Rules

- NO verbose descriptions
- NO "Generated with" signatures
- Target `$BASE` from step 4, never a hardcoded `main`
- Use HEREDOC for multi-line body
- If PR exists, return existing URL

User: the current user request

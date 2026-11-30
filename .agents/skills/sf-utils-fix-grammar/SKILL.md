---
name: sf-utils-fix-grammar
description: "Fix grammar and spelling errors in one or multiple files while preserving formatting"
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

# Fix Grammar

Fix grammar and spelling errors in files while preserving formatting and meaning.

## Workflow

1. **PARSE FILES**: Split arguments into individual file paths
   - **STOP** if no files specified - ask user for file paths

2. **DETERMINE STRATEGY**:
   - **Single file**: Process directly
   - **Multiple files**: Launch parallel fix-grammar agents

3. **SINGLE FILE MODE**:
   - `Read` the file completely
   - Apply grammar and spelling corrections
   - `Edit` to update file with corrections

4. **MULTIPLE FILES MODE**:
   - Use native delegation when available (otherwise execute the same work sequentially) to launch fix-grammar agent for each file
   - Process all files simultaneously
   - Wait for all agents to complete

5. **REPORT**: Show files processed and confirm corrections

## Correction Rules

- Fix ONLY spelling and grammar errors
- **DO NOT** change meaning or word order
- **DO NOT** translate anything
- **DO NOT** modify special tags (MDX, custom syntax, code blocks)
- **PRESERVE**: All formatting, structure, technical terms
- Remove any `"""` markers if present
- Keep the same language used in each sentence
- Handle multilingual content (keep anglicisms, technical terms)

## Output Format

```
✓ Fixed grammar in [filename]
- [number] corrections made
```

## Rules

- ONLY spelling and grammar corrections
- PARALLEL processing for multiple files
- PRESERVE everything: formatting, structure, technical terms
- MINIMAL changes - corrections only, no improvements
- Never add explanations or commentary to file content

User: the current user request

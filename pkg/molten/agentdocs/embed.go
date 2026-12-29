// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentdocs holds the documentation coding agents read to build mods (DS-MORPH-006): the mod format, the
// mt-morph guide, and complete example mods; and to connect projects to Mission Control (FR-MC-008): the
// mt-pipeline guide and the pipeline format. It is embedded in wsh, so `molten` always gives the documentation
// of its own version, offline.
//
// A guide is a skill that `molten agent install` writes into every coding agent, and its name starts with `mt-`, as
// SaaSFoundryAI's skills start with `sf-` (#2796): the name of its file here is the same name plus `.md`. A new guide
// takes the prefix, and the list of pkg/molten/agents.go (AgentGuides) is guarded by a test.
package agentdocs

import "embed"

// The copy box example must stay identical to frontend/molten/builtin/copy-box/ (checked by pkg/molten tests).
// agent-states.md tells how to wire an agent's hooks to `molten agent state` (FR-SHELL-011) and to
// `molten agent session` for the agent companion (FR-SHELL-018).
// worktrees.md tells how an agent links the worktree of its task to its terminal (FR-SHELL-016).
// mt-bug.md is the guide for reporting a MoltenTerm bug (FR-MORPH-011).
// mt-browser.md is the guide that teaches an agent to drive MoltenTerm's browser from the command line (`molten browser`),
// whatever its CLI and whether or not its MCP server runs (#3044, FR-BRW-029). Its list of commands is written from the
// bindings of pkg/molten/mcpbrowser ({{BROWSER_COMMANDS}}).
// local-ci-rule.md is the rule "run the local CI through `molten ci run`", written once: the mt-pipeline guide
// includes it ({{LOCAL_CI_RULE}}), and the briefing a run appends for an agent (#180) takes it from here.
// sandbox-rule.md tells an agent what to do when its sandbox blocks the molten command (#989): the mt-morph,
// mt-pipeline and mt-bug guides include it ({{SANDBOX_RULE}}).
// claude-code-parts.md and examples/test-band/ document the Claude Code part of a mod (FR-MORPH-010); `all:` keeps
// the part's `.claude-plugin/` folder, which embed would skip as hidden.
// language-pack.md is the first preconfigured morph: translate MoltenTerm or change its texts (FR-I18N-002).
// review.md is the guide a review session's agent gets as its system prompt (FR-REV-004, DS-REV-006).
// pr-signature.md tells agents how to sign their commits and pull requests (#847).
// pipeline-writing-guide.md is how the AI speaks in the pipeline setup, and the brief of the setup tab's agent (#1152).
// pipeline-setup-agent.md teaches the pipeline tab's agent the `molten pipeline setup` commands (FR-MC-045, #1163).
// materials.md tells agents to declare what they produce for the developer with `molten material add` (FR-MAT-001).
// files.md tells agents to show what they searched for in their tab's file panel with `molten files` (FR-FILE-002).
// pages.md tells agents to open the pages they show the developer in MoltenTerm's browser, not the system's (#1812).
// bookmarks.md tells agents to read the web page bookmarks visible from their terminal (the app's, the context's, the
// workspace's and the project's) with `molten bookmarks list` (FR-BRW-020).
// learning.md tells agents to read what a guided workflow learned of the developer and to record their adjustments
// with `molten learn` (FR-LRN-002).
// morph-design.md teaches the agent that /mt-morph runs the `molten morph design` commands that keep the mod design view's
// panel in step with the conversation (FR-MORPH-019).
// agent-decisions.md tells a lead to settle the stop of an agent whose question it decided, with `molten agent
// decision settle` (#1876, FR-REV-022 AC20).
// agent-plan.md tells an agent to publish its plan with `molten agent plan`, shown in the companion (#2430).
// sf-identity-rule.md tells an agent its SaaSFoundryAI identity (#2514): the mt-pipeline guide includes it
// ({{SF_IDENTITY_RULE}}), with each agent's own id.
// heavy-work.md tells an agent to read `molten resources --json` before it starts a background agent and to run heavy
// commands within what this computer takes (#2766, FR-SHELL-161): local-ci-rule.md includes it ({{HEAVY_WORK_RULE}}), so
// the mt-pipeline guide holds it too.
// work-folder.md tells an agent to keep what the developer may want to see again in the project's work folder, whose path
// `molten work path` prints (#2969, FR-MAT-001): the mt-pipeline guide includes it ({{WORK_FOLDER_RULE}}), so every agent
// kind is told, and `molten docs` writes it.
// ci-runner.md is the guide of a machine of the project's own as a runner of its remote CI (#2982, FR-MC-051): the security
// notes, how the developer registers it with their own `gh`, and what its state does. The CI/CD panel opens the same guide.
//
//go:embed mod-format.md mt-morph.md language-pack.md mt-pipeline.md mt-bug.md mt-browser.md local-ci-rule.md heavy-work.md sandbox-rule.md sf-identity-rule.md work-folder.md ci-runner.md pipeline-format.md agent-states.md agent-integrations.md worktrees.md claude-code-parts.md review.md pr-signature.md pipeline-writing-guide.md pipeline-setup-agent.md materials.md files.md pages.md bookmarks.md learning.md morph-design.md agent-decisions.md agent-plan.md all:examples
var Files embed.FS

const ReviewGuideFile = "review.md"

const PipelineWritingGuideFile = "pipeline-writing-guide.md"

const GuideFile = "mt-morph.md"
const PipelineGuideFile = "mt-pipeline.md"
const BugGuideFile = "mt-bug.md"
const BrowserGuideFile = "mt-browser.md"
const LocalCiRuleFile = "local-ci-rule.md"
const HeavyWorkRuleFile = "heavy-work.md"
const SandboxRuleFile = "sandbox-rule.md"
const SfIdentityRuleFile = "sf-identity-rule.md"
const WorkFolderRuleFile = "work-folder.md"

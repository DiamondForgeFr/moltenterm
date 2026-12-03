// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The names of the guides molten installs into every coding agent (#2796). Every skill MoltenTerm installs starts with
// "mt-", as SaaSFoundryAI's start with "sf-", so a user sees where a slash command comes from. These must match
// AgentGuideName, PipelineGuideName and BugGuideName in pkg/molten/agents.go (guide-names.test.ts reads that file).
export const GuideNamePrefix = "mt-";
export const MorphGuideName = "mt-morph";
export const PipelineGuideName = "mt-pipeline";
export const BugGuideName = "mt-bug";

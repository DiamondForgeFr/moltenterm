// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The chunk of the account surfaces (FR-ACCT-015, #2906, FR-PERF-007): what the startup JavaScript does not carry, since it
// shows only while an agent has two accounts. settings/agent-accounts-lazy.tsx is the one file that imports it, and does it
// dynamically; nothing else may import this file, nor the ones it names, from the entry's graph (build/entry-guard.ts).

export { HeaderAccount } from "../header/header-account";
export { AgentAccountSlot, AgentReopenLink, AgentStateLine } from "../sidebar/sidebar-agent-account";
export { AccountNamed } from "../suite/account-tag";
export { AgentAccountScope } from "./agent-accounts-view";

// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

// The one error record of an agent that says its sign-in was refused (FR-BOSS-018, AC-2). Claude Code's StopFailure hook
// carries the error's type in its input's `error` field, and its documentation lists authentication_failed among the
// types (https://code.claude.com/docs/en/hooks, "StopFailure", read 2026-12-26). Another type, such as oauth_org_not_allowed
// or account_on_hold, is not a sign-in that signing in again would mend, and is not taken for one.
//
// Codex: its protocol names an `unauthorized` error (codex-rs protocol.rs, CodexErrorInfo), but its wire form in a hook
// or a rollout was not measured on a real session, so nothing is read for it: its evidence is its status command.
// Kimi Code has a StopFailure hook with no documented error type. No format is guessed for either.

const claudeAuthenticationFailed = "authentication_failed"

// SignInRefused tells whether a StopFailure input of the agent says its sign-in was refused. kind is the input's error
// field; an agent whose record is not documented is never taken for signed out.
func SignInRefused(agent string, kind string) bool {
	return agent == "claude" && kind == claudeAuthenticationFailed
}

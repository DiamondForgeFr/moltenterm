// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

// A key or a token in the environment outranks the sign-in of a folder: an agent started with one runs on that key,
// whatever account the terminal names. Slice 1 does not clear them (FR-ACCT-012); the Accounts block says once that
// wavesrv's own environment holds one. Only the names are looked up: whether the variable is set, never what it holds.
var credentialVars = []string{"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"}

// CredentialVars lists the names among those that outrank a folder's sign-in which the environment sets. lookup is
// os.LookupEnv: its value is dropped on the spot.
func CredentialVars(lookup func(string) (string, bool)) []string {
	var rtn []string
	for _, name := range credentialVars {
		if _, set := lookup(name); set {
			rtn = append(rtn, name)
		}
	}
	return rtn
}

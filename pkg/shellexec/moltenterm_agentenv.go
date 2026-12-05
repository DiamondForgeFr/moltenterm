// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package shellexec

import (
	"os"
	"runtime"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/agentconfig"
	"github.com/wavetermdev/waveterm/pkg/molten/agentparts"
	"github.com/wavetermdev/waveterm/pkg/util/envutil"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

// localShellBaseEnv is the environment a local shell starts from: wavesrv's own, without the session markers of an
// agent that launched MoltenTerm (#106), with the Claude Code slots of the mods (FR-MORPH-010) and with BROWSER
// pointing to molten-open (FR-BRW-007).
func localShellBaseEnv() []string {
	env := stripAccountPins(envutil.StripAgentSessionMarkers(os.Environ()))
	if value, set := moltenAgentPartsEnv(); set {
		env = replaceEnvVar(env, agentparts.PluginDirsVarName, value)
	}
	if value := moltenBrowserEnv(); value != "" {
		env = replaceEnvVar(env, shellutil.BrowserVarName, value)
	}
	return env
}

// stripAccountPins drops the pins a MoltenTerm that started this one left in its environment: a terminal's pins come from
// its own swap token, so a terminal bound to no account never puts back an account of another terminal (#2687).
func stripAccountPins(env []string) []string {
	kept := make([]string, 0, len(env))
	for _, kv := range env {
		if strings.HasPrefix(kv, agentconfig.PinPrefix) || strings.HasPrefix(kv, agentconfig.PinnedVar+"=") {
			continue
		}
		kept = append(kept, kv)
	}
	return kept
}

// localShellEnv is the environment a local shell or command starts from, with what the swap token says of the accounts
// (#2687): the variables it removes (the default account of an agent is its folder variable removed, whatever the wavesrv
// that started the shell inherited) and the folders it sets. The folders are set here as well as by the token's own
// exports: a shell with no integration (sh, ksh, nu) never runs the token, and the terminal would otherwise start on the
// account it records and use another.
func localShellEnv(token *shellutil.TokenSwapEntry) []string {
	env := localShellBaseEnv()
	if token == nil {
		return env
	}
	for _, name := range token.UnsetEnv {
		env = replaceEnvVar(env, name, "")
	}
	for name, value := range accountEnvOf(token) {
		env = replaceEnvVar(env, name, value)
	}
	return env
}

// accountEnvOf is the account variables of a swap token (#2687): the pinned variables it sets. A command that a job runs
// gets no swap token, so these are its only part of the token's environment.
func accountEnvOf(token *shellutil.TokenSwapEntry) map[string]string {
	rtn := map[string]string{}
	if token == nil {
		return rtn
	}
	for _, name := range strings.Fields(token.Env[agentconfig.PinnedVar]) {
		if value := token.Env[name]; value != "" {
			rtn[name] = value
		}
	}
	return rtn
}

// replaceEnvVar drops every inherited entry of name, then sets it to value; an empty value leaves it unset.
func replaceEnvVar(env []string, name string, value string) []string {
	kept := make([]string, 0, len(env)+1)
	prefix := name + "="
	for _, kv := range env {
		if strings.HasPrefix(kv, prefix) {
			continue
		}
		kept = append(kept, kv)
	}
	if value == "" {
		return kept
	}
	return append(kept, prefix+value)
}

// moltenBrowserEnv is BROWSER for a local shell: molten-open's absolute path, or "" when it is not installed (the
// inherited value is then kept). It is set in the shell's process environment, not in the swap token: every shell
// startup file (~/.zshenv, ~/.zshrc, ~/.bash_profile, config.fish, which fish reads before the token) and the block's
// cmd:env (applied through the token) run after it, so a value the user sets there wins.
func moltenBrowserEnv() string {
	return shellutil.MoltenOpenPath()
}

// commandBlockEnv is what a local command panel gets of its swap token (#2176): an interactive shell swaps the token in
// its integration script, a command run with -c has none, so its pane identity (WAVETERM_TABID, WAVETERM_BLOCKID) and
// its cmd:env (an agent sign-in's PATH) never reached it, and molten-open could not find the pane's tab. The wsh token
// stays out: it is added only for cmd:jwt, as before.
func commandBlockEnv(tokenEnv map[string]string) map[string]string {
	rtn := make(map[string]string, len(tokenEnv))
	for k, v := range tokenEnv {
		if k == wavebase.WaveJwtTokenVarName || v == "" {
			continue
		}
		rtn[k] = v
	}
	return rtn
}

// moltenAgentPartsEnv is CLAUDE_CODE_PLUGIN_DIRS for a local shell. set is false when the shell can keep the
// inherited value as it is (nothing inherited and no slot); an empty value with set means "unset it", for a value
// holding only the slots of a MoltenTerm that started this one.
func moltenAgentPartsEnv() (string, bool) {
	inherited := os.Getenv(agentparts.PluginDirsVarName)
	safeMode := os.Getenv(agentparts.SafeModeVarName) == "1"
	value := agentparts.PluginDirsValue(inherited, wavebase.GetWaveDataDir(), safeMode, runtime.GOOS)
	return value, value != inherited
}

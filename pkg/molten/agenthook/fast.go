// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"fmt"
	"io"
	"strings"
	"time"
)

// must match pkg/wshutil.WaveJwtTokenVarName
const jwtVarName = "WAVETERM_JWT"

const stateTimeout = 5 * time.Second

// Env is what a hook run reads and writes.
type Env struct {
	Getenv func(string) string
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	// CacheDir: where the status line relay remembers its hand-offs (StatusLineCacheDir), "" for none.
	CacheDir string
	// LookPath finds a program on the PATH, as the agent's shell would (os/exec.LookPath when nil): the PreToolUse hook
	// runs a heavy command through `molten slot run` only where the agent's shell finds molten (#2772).
	LookPath func(string) (string, error)
}

// StateArgs are the arguments of `molten agent state` (cmd/wsh/cmd/wshcmd-molten-agentstate.go).
type StateArgs struct {
	State   string
	Agent   string
	Message string
	Stdin   bool
}

// RunFast runs `molten agent state`, `molten agent hook` and `molten agent statusline` (args: what follows `molten`).
// handled is false for anything else, and for any form of these the small program does not read exactly as wsh does
// (help, an unknown flag, a mistake to report): wsh runs those.
func RunFast(args []string, env Env) (handled bool, code int) {
	if len(args) < 2 || args[0] != "agent" {
		return false, 0
	}
	switch args[1] {
	case "hook":
		ha, ok := ParseHookArgs(args[2:])
		if !ok {
			return false, 0
		}
		return runHook(ha, env)
	case "state":
		sa, ok := ParseStateArgs(args[2:])
		if !ok {
			return false, 0
		}
		return runState(sa, env)
	case "statusline":
		rest := args[2:]
		if len(rest) > 0 && (rest[0] == "-h" || rest[0] == "--help") {
			return false, 0
		}
		if len(rest) > 0 && rest[0] == "--" {
			rest = rest[1:]
		}
		return true, RunStatusLineRelay(env.Stdin, env.Stdout, env.Stderr, rest, MakeStatusLineSender(env.Getenv, env.CacheDir))
	}
	return false, 0
}

// ParseStateArgs reads `<state> [payload] [--agent a] [--message m] [--stdin]` as cobra does, flags anywhere; ok is
// false for anything else or for values wsh reports as mistakes.
func ParseStateArgs(args []string) (StateArgs, bool) {
	var sa StateArgs
	var positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "" || arg[0] != '-' || arg == "-" {
			positional = append(positional, arg)
			continue
		}
		name, value, hasValue := strings.Cut(arg, "=")
		switch name {
		case "--agent", "--message":
			if !hasValue {
				if i+1 >= len(args) {
					return sa, false
				}
				i++
				value = args[i]
			}
			if name == "--agent" {
				sa.Agent = value
			} else {
				sa.Message = value
			}
		case "--stdin":
			switch {
			case !hasValue || value == "true":
				sa.Stdin = true
			case value == "false":
				sa.Stdin = false
			default:
				return sa, false
			}
		default:
			return sa, false
		}
	}
	if len(positional) < 1 || len(positional) > 2 {
		return sa, false
	}
	sa.State = positional[0]
	if !ValidAgentState(sa.State) || (sa.Agent != "" && !ValidAgentId(sa.Agent)) {
		return sa, false
	}
	return sa, true
}

func runState(sa StateArgs, env Env) (bool, int) {
	token := env.Getenv(jwtVarName)
	if token == "" {
		return false, 0
	}
	blockId := env.Getenv("WAVETERM_BLOCKID")
	if claims, err := ParseTokenClaims(token); err == nil && claims.BlockId != "" {
		blockId = claims.BlockId
	}
	if blockId == "" {
		return false, 0
	}
	req, send := StateArgsRequest(sa, blockId, env.Stdin, env.Getenv)
	if !send {
		return true, 0
	}
	if err := SendAgentState(token, req); err != nil {
		fmt.Fprintf(env.Stderr, "molten: %v\n", err)
		return true, 1
	}
	return true, 0
}

// StateArgsRequest is the report `molten agent state` sends for its arguments in the pane blockId; send false when it
// reports nothing (StateRequestFrom).
func StateArgsRequest(sa StateArgs, blockId string, stdin io.Reader, getenv func(string) string) (AgentStateRequest, bool) {
	f, send := StateRequestFrom(sa.State, sa.Message, sa.Stdin, stdin)
	if !send {
		return AgentStateRequest{}, false
	}
	return AgentStateRequest{BlockId: blockId, State: sa.State, Agent: sa.Agent, Message: f.Message, Subagent: f.Subagent,
		WaitFor: f.WaitFor, Transcript: f.Transcript, Provider: ProviderHostFor(sa.Agent, getenv)}, true
}

// SendAgentState reports a state on its own connection.
func SendAgentState(token string, req AgentStateRequest) error {
	deadline := time.Now().Add(stateTimeout)
	c, err := Dial(token, deadline)
	if err != nil {
		return err
	}
	defer c.Close()
	_, err = c.Call(AgentStateSetCommand, AgentStatesRoute, req, deadline)
	return err
}

// handOffTimeout is StatusLineSendTimeout, the deadline of a hand-off's connection and call. A hand-off cut short by it
// records nothing, so the next run hands the windows over again: a test that counts connections lifts it out of reach,
// like relaySendTimeout, or it would count how loaded the machine is (#2134).
var handOffTimeout = StatusLineSendTimeout

// statusLineNow is the clock of the resend check; a test freezes it so that StatusLineResendAfter cannot pass between
// two runs of a slow machine (#2134).
var statusLineNow = time.Now

// MakeStatusLineSender hands the windows to the companion of the terminal the relay runs in, at most once for the same
// windows (statuslinecache.go); nil outside MoltenTerm.
func MakeStatusLineSender(getenv func(string) string, cacheDir string) StatusLineSender {
	token := getenv(jwtVarName)
	blockId := getenv("WAVETERM_BLOCKID")
	if token == "" || blockId == "" {
		return nil
	}
	provider := ProviderHost(getenv)
	return func(req AgentStatusLineRequest) {
		req.BlockId = blockId
		req.Provider = provider
		if claims, err := ParseTokenClaims(token); err == nil && claims.BlockId != "" {
			req.BlockId = claims.BlockId
		}
		if !StatusLineSendDue(cacheDir, req, statusLineNow()) {
			return
		}
		deadline := time.Now().Add(handOffTimeout)
		c, err := Dial(token, deadline)
		if err != nil {
			return
		}
		defer c.Close()
		data, err := c.Call(AgentStatusLineCommand, CompanionRoute, req, deadline)
		if err != nil {
			return
		}
		RecordStatusLineSent(cacheDir, req, StatusLineKept(data), statusLineNow())
	}
}

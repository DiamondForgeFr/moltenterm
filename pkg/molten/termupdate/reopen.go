// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/reopen"
)

// A view put away with its agent comes back with it (FR-SHELL-088): before a terminal closes, the reopen stack notes
// the agent it runs and the command that resumes its session, through the agent's adapter, whatever its provider. A
// close must not wait: the companion is only asked what it already knows (no transcript is opened); without a sure
// session the command resumes the agent's last session in the folder. The options that command does not repeat are read
// from the agent's own process, which still runs (#3177): one read by its pid, never the process table.

// AgentResume reads the agent running in a terminal and the command line that starts it again on its session.
func AgentResume(blockId string) (reopen.ResumeAgent, bool) {
	run, ok := attention.AgentRun(blockId)
	if !ok {
		return reopen.ResumeAgent{}, false
	}
	return resumeOf(run, companion.KnownResumeSession, readProcessArgs, attention.AgentIntegration)
}

func resumeOf(run molten.AgentRunInfo, known func(blockId string, agent string) companion.ResumeSession, readArgs func(pid int32) (string, []string),
	integration func(blockId string) (molten.AgentIntegrationReport, bool)) (reopen.ResumeAgent, bool) {
	if !run.Running || run.Agent == "" {
		return reopen.ResumeAgent{}, false
	}
	adapter := agentcontinuity.Find(run.Agent)
	if adapter == nil {
		return reopen.ResumeAgent{}, false
	}
	command, guessed := ResumeCommand(adapter, run.Agent, known(run.BlockId, run.Agent))
	losses, lossesText := ResumeLosses(adapter.Name(), startFlags(run.BlockId, run.Agent, run.Pid, readArgs, integration))
	name := strings.TrimSpace(run.FirstName)
	if name == "" {
		name = adapter.Name()
	}
	return reopen.ResumeAgent{Agent: run.Agent, Name: name, Command: command, Guessed: guessed, Losses: losses, LossesText: lossesText}, true
}

// StartReopenAgents lets the reopen stack read the agents, and notes the options of those that run; wavesrv calls it once.
func StartReopenAgents() {
	reopen.SetAgentResume(AgentResume)
	go defaultOptionNotes.loop()
}

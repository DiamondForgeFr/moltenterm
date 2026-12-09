// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

// A lead's own background commands at work only on evidence (#2902). The agent states count a command a Claude Code lead
// left running from its report until its transcript names its end, read when the lead's turn ends
// (attention/backgroundcommands.go). An end that is never read (a turn that ended through no hook, a transcript that
// changed, a shell Claude Code lost) kept the lead "at work" with "2 background tasks running" for a day, and every pull
// request it was placed on in progress. Claude Code writes a background command's output to <task id>.output from a
// process of its own: a command none of the lead's processes writes any more has ended, as a sub-agent's does
// (workEvidence.outputsAlive, #2783). Without the lead's process tree there is no evidence either way, and the count
// stays the transcript's.

// LeadCommand is a command a lead left running, as the agent states hold it: its task id and since when (Unix ms).
type LeadCommand struct {
	Id    string
	Since int64
}

// settleLeadCommands ends the lead's commands whose output no process of the lead writes any more, and tells whether
// some are left, which keeps the lead's reads going. A command reported less than evidenceSlack ago is left alone: its
// process may not show yet.
func (m *Manager) settleLeadCommands(blockId string) bool {
	if m.leadCommands == nil || m.endLeadCommands == nil {
		return false
	}
	commands := m.leadCommands(blockId)
	if len(commands) == 0 {
		return false
	}
	e := m.leadEvidence(blockId)
	if e == nil {
		return true
	}
	var ended []string
	for _, c := range commands {
		if c.Since > 0 && e.now-c.Since < evidenceSlack.Milliseconds() {
			continue
		}
		if !e.outputsAlive([]string{c.Id}) {
			ended = append(ended, c.Id)
		}
	}
	if len(ended) > 0 {
		m.endLeadCommands(blockId, ended)
	}
	return len(ended) < len(commands)
}

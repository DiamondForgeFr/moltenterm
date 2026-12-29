// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

// StartAdvice answers "may one more agent start?" for what MoltenTerm starts itself (#2770, FR-SHELL-161): the companion's
// Start, the review session, the agents of Restart work and of the Integration panel, the release's agent. It is advice,
// never a verdict: past the budget a window asks the developer once and starts the agent when they answer Start anyway
// ("never block, confirm instead"). The JSON is what the windows read (`moltenagentstartadvice`).
type StartAdvice struct {
	// Past: one more agent goes past what this computer takes now.
	Past bool `json:"past"`
	// Reason says why, when Past: ReasonAgentLimit (the agents at work fill the places) or ReasonMachineBusy (the computer's
	// state is a real risk: a critical memory pressure, the memory available under its floor, an extreme load). A code,
	// which the window words.
	Reason string `json:"reason,omitempty"`
	// Cause says which limit, with ReasonMachineBusy: CauseMemory or CauseLoad (Agents.Cause).
	Cause string `json:"cause,omitempty"`
	// Working, Max and Available are the agents' count of the budget the advice comes from.
	Working   int `json:"working"`
	Max       int `json:"max"`
	Available int `json:"available"`
}

// AgentStartAdvice is the advice the budget of one look gives. It is pure, so a computer whose reading is unknown (the safe
// default of 3 agents) and one that is read completely answer by the same rule.
func AgentStartAdvice(v View) StartAdvice {
	a := v.Agents
	advice := StartAdvice{Working: a.Working, Max: a.Max, Available: a.Available}
	if a.Available > 0 {
		return advice
	}
	advice.Past = true
	advice.Reason, advice.Cause = a.Reason, a.Cause
	if advice.Reason == "" {
		advice.Reason = ReasonAgentLimit
	}
	return advice
}

// OverBudget says whether more agents work than this computer takes: the ones MoltenTerm started past a confirmation, and
// the ones an agent started by itself (its sub-agents, a hand-off), which nothing asks about.
func OverBudget(v View) bool {
	return v.Agents.Working > v.Agents.Max
}

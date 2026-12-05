// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"testing"
	"time"
)

// #2773 on macOS and Linux: the memory of an agent is measured from a real process tree, the way the system tells it, and
// learned from it. The wrapper of helper_test.go is the agent and the command it runs is its tool: two real processes.

func TestTheMemoryOfAnAgentIsMeasuredFromARealProcessTree(t *testing.T) {
	t.Parallel()
	w := startWrapper(t, "sleep", 3)
	reader := MakeReader()
	sample := reader.SampleAgents([]AgentRun{{Pid: w.pid, PidStartMs: w.start, Working: true}})
	if sample.Working != 1 || sample.Measured != 1 || len(sample.Trees) != 1 {
		t.Fatalf("the agent's tree was measured: %+v", sample)
	}
	child, ok := systemRss(w.child)
	if !ok || child <= 0 {
		t.Fatalf("the command's memory is read: %d %v", child, ok)
	}
	own, ok := systemRss(w.pid)
	if !ok || own <= 0 {
		t.Fatalf("the wrapper's memory is read: %d %v", own, ok)
	}
	// The tree is the agent and what it started: more than either of them. Both took some memory since, so the sum is not
	// exact, and the least it can be is the command and half of the wrapper.
	if tree := sample.Trees[0]; tree <= child || tree < child+own/2 {
		t.Errorf("the tree of %d bytes is the wrapper (%d) and its command (%d)", tree, own, child)
	}
	if sample.Mem != sample.Trees[0] {
		t.Errorf("one tree is all the memory the agents take: %+v", sample)
	}

	// Looks of that tree teach the learner what an agent takes, as the budget will read it.
	learner := MakeLearner(func() string { return "" }, time.Now)
	for i := int64(0); i < MemLooksNeeded; i++ {
		learner.Note(Look{At: start + i*MemLookEveryMs, Working: 1, Trees: sample.Trees})
	}
	shares := learner.Shares(start + hour)
	if shares.PerAgentMem != sample.Trees[0] || shares.MemLooks != MemLooksNeeded {
		t.Errorf("an agent takes what its tree took: %+v", shares)
	}
}

// An agent whose process is gone, or is another one by now, has no tree: nothing is measured, nothing is learned.
func TestAnAgentThatEndedHasNoTreeToLearnFrom(t *testing.T) {
	t.Parallel()
	w := startWrapper(t, "sleep", 3)
	reader := MakeReader()
	sample := reader.SampleAgents([]AgentRun{{Pid: w.pid, PidStartMs: w.start + 3_600_000, Working: true}})
	if sample.Measured != 0 || len(sample.Trees) != 0 || sample.Working != 1 {
		t.Errorf("a pid with another start time is another process: %+v", sample)
	}
}

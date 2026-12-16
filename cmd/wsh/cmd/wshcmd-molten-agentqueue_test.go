// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
)

// #2985: `molten agent queue`, on a fake MoltenTerm that answers each command.

type fakeQueueAsk struct {
	commands []string
	requests []any
	answer   any
	err      error
}

func (f *fakeQueueAsk) ask(command string, data any, timeoutMs int, out any) error {
	f.commands = append(f.commands, command)
	f.requests = append(f.requests, data)
	if f.err != nil {
		return f.err
	}
	raw, _ := json.Marshal(f.answer)
	return json.Unmarshal(raw, out)
}

func TestMoltenQueueAddSaysWhereTheLaunchWaits(t *testing.T) {
	t.Parallel()
	launch := agentqueue.Launch{Id: "q0123456789", Ticket: 42, Branch: "feature/42-x"}
	fake := &fakeQueueAsk{answer: agentqueue.AddAnswer{Id: launch.Id, Position: 3, ProjectPosition: 1, Launch: agentqueue.Row{Launch: launch}}}
	var out bytes.Buffer
	req := agentqueue.AddRequest{Dir: "/p", Ticket: 42, Provider: "claude", Route: "r", Brief: "b"}
	if err := runMoltenQueueAdd(fake.ask, req, false, &out); err != nil {
		t.Fatal(err)
	}
	if fake.commands[0] != agentqueue.AddCommand || fake.requests[0].(agentqueue.AddRequest).Ticket != 42 {
		t.Fatalf("asked %v %v", fake.commands, fake.requests)
	}
	for _, want := range []string{"q0123456789", "#42", "position 3", "1 in its project", "never start it yourself"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("%q lacks %q", out.String(), want)
		}
	}
	out.Reset()
	if err := runMoltenQueueAdd(fake.ask, req, true, &out); err != nil {
		t.Fatal(err)
	}
	var answer agentqueue.AddAnswer
	if err := json.Unmarshal(out.Bytes(), &answer); err != nil || answer.Id != launch.Id || answer.Position != 3 {
		t.Fatalf("json %q: %v", out.String(), err)
	}
}

func TestMoltenQueueBriefIsReadFromItsFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "brief.md")
	os.WriteFile(path, []byte("Build #42."), 0600)
	if brief, err := readMoltenQueueBrief(path); err != nil || brief != "Build #42." {
		t.Fatalf("brief %q %v", brief, err)
	}
	if _, err := readMoltenQueueBrief(""); err == nil {
		t.Fatalf("no --brief was accepted")
	}
	if _, err := readMoltenQueueBrief(filepath.Join(dir, "none.md")); err == nil {
		t.Fatalf("a missing brief was accepted")
	}
	big := filepath.Join(dir, "big.md")
	os.WriteFile(big, bytes.Repeat([]byte("x"), agentqueue.MaxBriefBytes+1), 0600)
	if _, err := readMoltenQueueBrief(big); err == nil {
		t.Fatalf("a brief over the limit was accepted")
	}
}

func TestMoltenQueueListShowsEachLaunchAndWhyItWaits(t *testing.T) {
	t.Parallel()
	snap := agentqueue.Snapshot{Available: 0, Reason: agentqueue.WhyLoaded, Launches: []agentqueue.Row{
		{Launch: agentqueue.Launch{Id: "q0000000001", Dir: "/x/alpha", Ticket: 1, Title: "First", Provider: "claude", Priority: "high", State: agentqueue.StateWaiting},
			Position: 1, Why: agentqueue.WhyLoaded},
		{Launch: agentqueue.Launch{Id: "q0000000002", Dir: "/x/alpha", Ticket: 2, Provider: "codex", Priority: "normal", State: agentqueue.StateWaiting, After: 1},
			Position: 2, Why: agentqueue.WhyAfter, WaitingFor: 1},
		{Launch: agentqueue.Launch{Id: "q0000000003", Dir: "/x/beta", Ticket: 3, Provider: "claude", Priority: "normal", State: agentqueue.StateHeld, Tries: 3, Error: "no workspace"},
			Why: agentqueue.WhyFailed},
		{Launch: agentqueue.Launch{Id: "q0000000004", Dir: "/x/beta", Ticket: 4, Provider: "claude", Priority: "normal", State: agentqueue.StateStarted, Worktree: "/trees/4"}},
	}}
	fake := &fakeQueueAsk{answer: snap}
	var out bytes.Buffer
	if err := runMoltenQueueList(fake.ask, agentqueue.ListRequest{}, false, &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	want := []string{
		"Agent queue: 2 waiting, none may start now (loaded).",
		"1. q0000000001 #1 First [alpha, claude, high] waiting: this computer is loaded",
		"2. q0000000002 #2 [alpha, codex, normal] waiting: waiting for #1 to be merged",
		"- q0000000003 #3 [beta, claude, normal] held: failed to start 3 times, waits for the developer: no workspace",
		"- q0000000004 #4 [beta, claude, normal] started: started in /trees/4",
	}
	if strings.Join(lines, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got\n%s\nwant\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
	out.Reset()
	if err := runMoltenQueueList(fake.ask, agentqueue.ListRequest{Dir: "/x/alpha"}, true, &out); err != nil {
		t.Fatal(err)
	}
	var back agentqueue.Snapshot
	if err := json.Unmarshal(out.Bytes(), &back); err != nil || len(back.Launches) != 4 || back.Launches[1].WaitingFor != 1 || back.Launches[0].Position != 1 {
		t.Fatalf("json %q: %v", out.String(), err)
	}
	if fake.requests[1].(agentqueue.ListRequest).Dir != "/x/alpha" {
		t.Fatalf("the project was not passed: %v", fake.requests[1])
	}
}

func TestMoltenQueueMoveAndRemove(t *testing.T) {
	t.Parallel()
	row := agentqueue.Row{Launch: agentqueue.Launch{Id: "q0000000001", Ticket: 1, Priority: "high"}, Position: 1, ProjectPosition: 1}
	fake := &fakeQueueAsk{answer: row}
	var out bytes.Buffer
	if err := runMoltenQueueMove(fake.ask, row.Id, "TOP", false, &out); err != nil {
		t.Fatal(err)
	}
	if req := fake.requests[0].(agentqueue.MoveRequest); req.Where != agentqueue.MoveTop || req.Id != row.Id {
		t.Fatalf("move %+v", req)
	}
	if !strings.Contains(out.String(), "position 1") {
		t.Fatalf("out %q", out.String())
	}
	if err := runMoltenQueueMove(fake.ask, row.Id, "left", false, &out); err == nil || len(fake.commands) != 1 {
		t.Fatalf("an unknown move was sent: %v", err)
	}
	out.Reset()
	if err := runMoltenQueueRemove(fake.ask, row.Id, false, &out); err != nil || !strings.Contains(out.String(), "Removed q0000000001") {
		t.Fatalf("remove %q %v", out.String(), err)
	}
	fake.err = errors.New("the launch is being started")
	if err := runMoltenQueueRemove(fake.ask, row.Id, false, &out); err == nil {
		t.Fatalf("MoltenTerm's refusal was lost")
	}
}

func TestMoltenQueueStartNowNeedsTheConfirmationPastTheBudget(t *testing.T) {
	t.Parallel()
	fake := &fakeQueueAsk{answer: agentqueue.StartNowAnswer{Status: agentqueue.StartNowConfirm, Reason: agentqueue.WhyLoaded, Message: "this computer is loaded"}}
	var out bytes.Buffer
	err := runMoltenQueueStartNow(fake.ask, "q0000000001", false, false, &out)
	if err == nil || !strings.Contains(err.Error(), "--yes-loaded") {
		t.Fatalf("err %v", err)
	}
	launch := agentqueue.Row{Launch: agentqueue.Launch{Id: "q0000000001", Ticket: 1, AgentName: "Claude Code", Worktree: "/trees/1", Over: true}}
	fake.answer = agentqueue.StartNowAnswer{Status: agentqueue.StartNowStarted, Launch: &launch}
	if err := runMoltenQueueStartNow(fake.ask, "q0000000001", true, false, &out); err != nil {
		t.Fatal(err)
	}
	if req := fake.requests[1].(agentqueue.StartNowRequest); !req.Confirmed {
		t.Fatalf("the confirmation was not passed: %+v", req)
	}
	if !strings.Contains(out.String(), "Started q0000000001") {
		t.Fatalf("out %q", out.String())
	}
	fake.answer = agentqueue.StartNowAnswer{Status: agentqueue.StartNowFailed, Message: "no workspace"}
	if err := runMoltenQueueStartNow(fake.ask, "q0000000001", true, true, &out); err == nil {
		t.Fatalf("a failed start reads as a success")
	}
}

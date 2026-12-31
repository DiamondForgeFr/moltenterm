// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/reopen"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// An agent resumed once its terminal closed, or once it no longer runs, tells which of its options are lost (#3177).

func noSession(string, string) companion.ResumeSession { return companion.ResumeSession{} }

func TestAClosedTerminalNotesTheOptionsItsAgentLoses(t *testing.T) {
	for _, tc := range []struct {
		name    string
		agent   string
		pid     int32
		args    []string
		command string
		codes   string
		told    string
	}{
		{"no option", "claude", 200, []string{"claude"}, "claude --continue", "", ""},
		{"only its conversation", "codex", 200, []string{"codex", "resume", "--last"}, "codex resume --last", "", ""},
		{"a limit", "claude", 200, []string{"claude", "--disallowedTools", startSecret}, "claude --continue", "resume.onlylimit restart.optionsonly",
			"The resume command does not repeat --disallowedTools: Claude Code may then do more than before."},
		{"two limits", "codex", 200, []string{"codex", "--sandbox", "read-only", "-a", "untrusted"}, "codex resume --last", "resume.onlylimits restart.optionsonly",
			"does not repeat --sandbox or -a: Codex may then do more than before."},
		{"a limit and unknown ones", "claude", 200, []string{"claude", "--fence", startSecret, "--tools", "Read"}, "claude --continue", "resume.onlylimitsmore restart.optionsonly", "(1)"},
		{"a limit among others", "claude", 200, []string{"claude", "--strict-mcp-config", "--mcp-config", startSecret}, "claude --continue",
			"resume.options resume.limits restart.optionsonly", "--strict-mcp-config can limit what Claude Code may do: once resumed, it may do more than before."},
		{"no limit", "kimi", 200, []string{"kimi", "--model", startSecret}, "kimi --continue", "resume.options restart.optionsonly", "--model"},
		{"known and unknown ones", "claude", 200, []string{"claude", "--fence", startSecret, "--model", "opus"}, "claude --continue", "resume.optionsmore restart.optionsonly", "may limit"},
		{"only unknown ones", "claude", 200, []string{"claude", "--fence=" + startSecret}, "claude --continue", "resume.optionsunknown restart.optionsonly", "may limit"},
		{"its process cannot be read", "claude", 200, nil, "claude --continue", "resume.optionsunread", "could not read which options"},
		{"its process is not known", "claude", 0, []string{"claude"}, "claude --continue", "resume.optionsunread", "could not read which options"},
	} {
		run := molten.AgentRunInfo{BlockId: "b1", Agent: tc.agent, Running: true, Pid: tc.pid}
		got, ok := resumeOf(run, noSession, func(int32) (string, []string) { return "/opt/" + tc.agent, tc.args }, nil)
		if !ok || got.Command != tc.command {
			t.Errorf("%s: %+v %v", tc.name, got, ok)
			continue
		}
		if codes := codesOf(got.LossesText); codes != tc.codes || !strings.Contains(got.Losses, tc.told) || (got.Losses == "") != (tc.codes == "") {
			t.Errorf("%s: codes %q, says %q", tc.name, codes, got.Losses)
		}
		raw, err := json.Marshal(reopen.ResumeAgentMeta(got))
		if err != nil || strings.Contains(string(raw), "made-up") {
			t.Errorf("%s: a value is kept: %s %v", tc.name, raw, err)
		}
		var meta any
		if err := json.Unmarshal(raw, &meta); err != nil {
			t.Fatal(err)
		}
		if back, ok := reopen.ReadResumeAgent(waveobj.MetaMapType{reopen.ResumeAgentMetaKey: meta}); !ok || !reflect.DeepEqual(back, got) {
			t.Errorf("%s: read back as %+v, want %+v", tc.name, back, got)
		}
	}
}

// optionNotesFixture is one terminal whose agent, first name and meta the test drives.
type optionNotesFixture struct {
	notes   *optionNotes
	runs    []molten.AgentRunInfo
	args    []string
	meta    waveobj.MetaMapType
	saves   int
	saveErr error
	now     int64
}

func makeOptionNotesFixture() *optionNotesFixture {
	f := &optionNotesFixture{now: 1000, meta: waveobj.MetaMapType{molten.AgentFirstNameAtMetaKey: float64(900)},
		runs: []molten.AgentRunInfo{{BlockId: "b1", Agent: "claude", Running: true, Pid: 200, PidStartMs: 4000, FirstName: "Arthur"}},
		args: []string{"claude", "--tools", startSecret}}
	f.notes = &optionNotes{
		runs:     func() []molten.AgentRunInfo { return f.runs },
		readArgs: func(int32) (string, []string) { return "/opt/claude", f.args },
		save: func(_ context.Context, blockId string, meta waveobj.MetaMapType) error {
			if f.saveErr != nil {
				return f.saveErr
			}
			f.saves++
			f.meta = waveobj.MergeMeta(f.meta, meta, false)
			return nil
		},
		now: func() time.Time { return time.UnixMilli(f.now) },
	}
	return f
}

func (f *optionNotesFixture) pass(times int) {
	for range times {
		f.now += 100
		f.notes.pass(context.Background())
	}
}

func TestARunningAgentsOptionsAreNotedOnceForWhenItIsGone(t *testing.T) {
	f := makeOptionNotesFixture()
	unread := agentlaunch.StartFlags{Unread: true}
	tools := agentlaunch.StartFlags{Names: []string{"--tools"}, Limits: []string{"--tools"}}
	if got := NotedOptions(f.meta, "claude"); !reflect.DeepEqual(got, unread) {
		t.Fatalf("nothing noted yet is unknown, never none: %+v", got)
	}
	f.pass(1)
	if f.saves != 0 {
		t.Fatal("noted before its first name is saved")
	}
	f.saveErr = errors.New("busy")
	f.pass(1)
	f.saveErr = nil
	f.pass(3)
	if f.saves != 1 {
		t.Fatalf("noted %d times", f.saves)
	}
	if raw, _ := json.Marshal(f.meta); strings.Contains(string(raw), "made-up") {
		t.Fatalf("a value is kept: %s", raw)
	}
	if got := NotedOptions(f.meta, "claude"); !reflect.DeepEqual(got, tools) {
		t.Fatalf("noted: %+v", got)
	}
	if got := NotedOptions(f.meta, "codex"); !reflect.DeepEqual(got, unread) {
		t.Fatalf("another agent's: %+v", got)
	}

	f.runs = nil
	f.pass(2)
	if got := NotedOptions(f.meta, "claude"); !reflect.DeepEqual(got, tools) {
		t.Fatalf("kept once it is gone: %+v", got)
	}
	// A later run too short to be noted: the note is not its own.
	f.meta[molten.AgentFirstNameAtMetaKey] = float64(f.now + 50)
	if got := NotedOptions(f.meta, "claude"); !reflect.DeepEqual(got, unread) {
		t.Fatalf("a later run's: %+v", got)
	}

	f.args = []string{"claude"}
	f.runs = []molten.AgentRunInfo{{BlockId: "b1", Agent: "claude", Running: true, Pid: 201, PidStartMs: 9000, FirstName: "Arthur"}}
	f.pass(2)
	if got := NotedOptions(f.meta, "claude"); f.saves != 2 || !reflect.DeepEqual(got, agentlaunch.StartFlags{}) {
		t.Fatalf("a new run without options: %d saves, %+v", f.saves, got)
	}
	if text, coded := ResumeLosses("Claude Code", NotedOptions(f.meta, "claude")); text != "" || coded != nil {
		t.Fatalf("nothing lost asks nothing: %q", text)
	}

	f.args = nil
	f.runs[0].Pid = 202
	f.pass(2)
	if got := NotedOptions(f.meta, "claude"); !reflect.DeepEqual(got, unread) {
		t.Fatalf("one that could not be read: %+v", got)
	}
}

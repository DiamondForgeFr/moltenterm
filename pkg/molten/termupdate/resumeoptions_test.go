// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/reopen"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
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

// optionNotesFixture is one real terminal of the store: its runs start and end by what its shell prints, through the app's
// own agent states. Only the process behind a run is the test's (pid 0: none is found, as in tmux).
type optionNotesFixture struct {
	t       *testing.T
	blockId string
	notes   *optionNotes
	pid     int32
	args    []string
	saves   int
	saveErr error
}

func makeOptionNotesFixture(t *testing.T) *optionNotesFixture {
	dataDir := t.TempDir()
	saved := wavebase.DataHome_VarCache
	wavebase.DataHome_VarCache = dataDir
	t.Cleanup(func() { wavebase.DataHome_VarCache = saved })
	if err := os.MkdirAll(filepath.Join(dataDir, wavebase.WaveDBDir), 0700); err != nil {
		t.Fatal(err)
	}
	if err := wstore.InitWStore(); err != nil {
		t.Fatal(err)
	}
	f := &optionNotesFixture{t: t, blockId: "notes-" + t.Name()}
	block := &waveobj.Block{OID: f.blockId, Meta: waveobj.MetaMapType{waveobj.MetaKey_View: "term",
		molten.AgentFirstNameMetaKey: "Arthur", molten.AgentFirstNameAtMetaKey: 900}}
	if err := wstore.DBInsert(context.Background(), block); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { attention.ForgetBlock(f.blockId) })
	f.notes = makeOptionNotes()
	f.notes.integration = nil
	f.notes.readArgs = func(int32) (string, []string) { return "/opt/claude", f.args }
	f.notes.run = func(blockId string) (molten.AgentRunInfo, bool) {
		run, ok := attention.AgentRun(blockId)
		run.Pid = f.pid
		return run, ok
	}
	save := f.notes.save
	f.notes.save = func(ctx context.Context, blockId string, meta waveobj.MetaMapType) error {
		if f.saveErr != nil {
			return f.saveErr
		}
		f.saves++
		return save(ctx, blockId, meta)
	}
	return f
}

func (f *optionNotesFixture) start(pid int32, args ...string) {
	f.pid, f.args = pid, args
	cmd := base64.StdEncoding.EncodeToString([]byte("claude"))
	attention.ScanTerminalOutput(f.blockId, []byte(fmt.Sprintf("\x1b]16162;C;{\"cmd64\":\"%s\"}\x07", cmd)))
}

func (f *optionNotesFixture) exit() {
	attention.ScanTerminalOutput(f.blockId, []byte("\x1b]16162;D;{\"exitcode\":0}\x07\x1b]16162;A\x07"))
}

func (f *optionNotesFixture) pass(times int) {
	for range times {
		f.notes.pass(context.Background())
	}
}

func (f *optionNotesFixture) meta() waveobj.MetaMapType {
	f.t.Helper()
	block, err := wstore.DBMustGet[*waveobj.Block](context.Background(), f.blockId)
	if err != nil {
		f.t.Fatal(err)
	}
	return block.Meta
}

func (f *optionNotesFixture) wants(what string, saves int, want agentlaunch.StartFlags) {
	f.t.Helper()
	if got := NotedOptions(f.meta(), "claude"); f.saves != saves || !reflect.DeepEqual(got, want) {
		f.t.Fatalf("%s: %d writes, %+v, want %d and %+v", what, f.saves, got, saves, want)
	}
}

var (
	notedUnread = agentlaunch.StartFlags{Unread: true}
	notedNone   = agentlaunch.StartFlags{}
	notedTools  = agentlaunch.StartFlags{Names: []string{"--tools"}, Limits: []string{"--tools"}}
)

func TestARunningAgentsOptionsAreNotedOnceForWhenItIsGone(t *testing.T) {
	f := makeOptionNotesFixture(t)
	f.wants("nothing noted yet is unknown, never none", 0, notedUnread)
	f.start(200, "claude", "--tools", startSecret)
	f.saveErr = errors.New("busy")
	f.pass(1)
	f.saveErr = nil
	f.pass(3)
	f.wants("noted once", 1, notedTools)
	if raw, _ := json.Marshal(f.meta()); strings.Contains(string(raw), "made-up") {
		t.Fatalf("a value is kept: %s", raw)
	}
	if got := NotedOptions(f.meta(), "codex"); !reflect.DeepEqual(got, notedUnread) {
		t.Fatalf("another agent's: %+v", got)
	}
	f.exit()
	f.pass(2)
	f.wants("kept once it is gone", 1, notedTools)
}

// A second run in the same pane keeps its first name and that name's time: only the run itself tells the notes apart.
func TestASecondRunNeverPassesForTheFirst(t *testing.T) {
	for _, tc := range []struct {
		name  string
		run   func(f *optionNotesFixture)
		saves int
		want  agentlaunch.StartFlags
	}{
		{"seen by one pass", func(f *optionNotesFixture) {
			f.start(201, "claude", "--tools", startSecret)
			f.pass(1)
			f.exit()
			f.pass(2)
		}, 2, notedTools},
		{"over before any pass", func(f *optionNotesFixture) {
			f.start(201, "claude", "--tools", startSecret)
			f.exit()
			f.pass(2)
		}, 2, notedUnread},
		{"no process found, as in tmux", func(f *optionNotesFixture) {
			f.start(0)
			f.pass(3)
		}, 2, notedUnread},
		{"no process found, seen by one pass", func(f *optionNotesFixture) {
			f.start(0)
			f.pass(1)
			f.exit()
			f.pass(2)
		}, 2, notedUnread},
		{"its process found a moment later", func(f *optionNotesFixture) {
			f.start(0)
			f.pass(1)
			f.pid, f.args = 201, []string{"claude", "--tools", startSecret}
			f.pass(2)
		}, 2, notedTools},
		{"its process could not be read", func(f *optionNotesFixture) {
			f.start(201)
			f.pass(2)
		}, 2, notedUnread},
		{"the same options", func(f *optionNotesFixture) {
			f.start(201, "claude")
			f.pass(2)
		}, 1, notedNone},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := makeOptionNotesFixture(t)
			f.start(200, "claude")
			f.pass(2)
			f.exit()
			f.pass(1)
			f.wants("the first run", 1, notedNone)
			if text, coded := ResumeLosses("Claude Code", NotedOptions(f.meta(), "claude")); text != "" || coded != nil {
				t.Fatalf("nothing lost asks nothing: %q", text)
			}
			tc.run(f)
			f.wants("the second run", tc.saves, tc.want)
		})
	}
}

func TestANoteIsCurrentOnlyForTheLastRun(t *testing.T) {
	f := makeOptionNotesFixture(t)
	current := func(what string, want bool) {
		t.Helper()
		if got := f.notes.current(f.blockId); got != want {
			t.Fatalf("%s: current %v", what, got)
		}
	}
	current("no run since the launch", true)
	f.start(200, "claude")
	current("a run not noted yet", false)
	f.pass(1)
	f.exit()
	current("noted, then gone", true)
	f.start(0)
	current("a second run", false)
	f.pass(1)
	current("a second run whose process is not found yet", false)
	f.pass(1)
	current("noted as unread", true)
}

// A terminal deleted without its close event is still among the runs: it is not tried again at each pass.
func TestADeletedTerminalIsNotNotedForEver(t *testing.T) {
	f := makeOptionNotesFixture(t)
	f.start(200, "claude")
	if err := wstore.DBDelete(context.Background(), waveobj.OType_Block, f.blockId); err != nil {
		t.Fatal(err)
	}
	f.pass(3)
	if f.saves != 1 {
		t.Fatalf("tried %d times", f.saves)
	}
}

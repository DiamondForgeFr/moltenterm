// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3104: the state of a Codex pane from the turn records of its rollout, hooked or not (with the hooks:
// codexturns_test.go). The records are invented, in the shapes codex-cli 0.167.0 wrote in the real trial; the rollouts
// live in temporary folders.

const codexTestPid = 4242

// codexRollout is a synthetic rollout in a temporary home.
type codexRollout struct {
	t    *testing.T
	path string
}

func makeCodexRollout(t *testing.T) *codexRollout {
	t.Helper()
	dir := filepath.Join(t.TempDir(), ".codex", "sessions", "2026", "12", "01")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return &codexRollout{t: t, path: filepath.Join(dir, "rollout-2026-12-01T10-00-00-0199c0de-0000-7000-8000-000000003104.jsonl")}
}

func (r *codexRollout) write(lines ...string) {
	r.t.Helper()
	f, err := os.OpenFile(r.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		r.t.Fatal(err)
	}
	defer f.Close()
	for _, line := range lines {
		if _, err := f.WriteString(line + "\n"); err != nil {
			r.t.Fatal(err)
		}
	}
}

func codexEvent(at time.Time, kind string, turn string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":%q,"turn_id":%q,"started_at":%d}}`, stamp(at), kind, turn, at.Unix())
}

func codexAborted(at time.Time, turn string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"turn_aborted","turn_id":%q,"reason":"interrupted"}}`, stamp(at), turn)
}

// The records the trial measured around a turn, which say nothing of its state.
func codexTurnNoise(at time.Time) []string {
	return []string{
		fmt.Sprintf(`{"timestamp":%q,"type":"turn_context","payload":{"cwd":"/tmp/demo","model":"gpt-demo"}}`, stamp(at)),
		fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"date > second.txt"}]}}`, stamp(at)),
		fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","info":null}}`, stamp(at)),
	}
}

// codexPane: a Codex run the process tree found in b1, whose hooks have not reported, and the rollout its process holds open.
func codexPane(t *testing.T) (*agentHarness, *codexRollout) {
	t.Helper()
	h := makeAgentHarness()
	r := makeCodexRollout(t)
	h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
	r.write(fmt.Sprintf(`{"timestamp":%q,"type":"session_meta","payload":{"id":"0199c0de-0000-7000-8000-000000003104","cwd":"/tmp/demo"}}`, stamp(h.clock)))
	h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, h.clock.UnixMilli(), r.path)
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateIdle {
		t.Fatalf("a session that has done nothing is at rest: %q", got)
	}
	return h, r
}

// Escape at Codex's permission ends the turn (turn_aborted), with no hook and no signal: the pane is at rest at once.
func TestCodexRefusedPermissionSettlesIdle(t *testing.T) {
	h, r := codexPane(t)
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-1"))
	r.write(codexTurnNoise(h.clock.Add(300 * time.Millisecond))...)
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a turn that started is at work: %q", got)
	}
	h.out("b1", "\x1b]9;Approval requested: date > second.txt\x07")
	r.write(fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"custom_tool_call","name":"exec","call_id":"call_1","input":"…"}}`, stamp(h.clock)),
		fmt.Sprintf(`{"timestamp":%q,"type":"token_usage_record","payload":{}}`, stamp(h.clock)))
	for range 5 {
		h.settle(time.Second)
	}
	if got := h.state("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("an open permission waits, though its turn runs: %q", got)
	}
	h.states.input("b1", []byte{0x1b})
	h.clock = h.clock.Add(200 * time.Millisecond)
	r.write(fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"call_1","output":"aborted by user after 6.7s"}}`, stamp(h.clock)),
		fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"<turn_aborted>…</turn_aborted>"}]}}`, stamp(h.clock)),
		codexAborted(h.clock, "turn-1"))
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateIdle {
		t.Fatalf("a refused permission leaves the pane at rest within a tick: %q", got)
	}
	run, _ := h.states.runOf("b1")
	if run.StateByHook {
		t.Error("the rollout's rest is not a hook's")
	}
}

// A turn is at work from its start, whatever its output, and only its end ends it.
func TestCodexTurnWorksFromItsStart(t *testing.T) {
	h, r := codexPane(t)
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-1"))
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("working from the turn's start, before any output: %q", got)
	}
	h.states.input("b1", []byte{0x1b})
	for range 12 {
		h.settle(time.Second)
	}
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("quiet output or Escape does not end a turn the rollout follows: %q", got)
	}
	r.write(codexEvent(h.clock, "task_complete", "turn-1"))
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateIdle {
		t.Fatalf("the turn's end ends it: %q", got)
	}
	// Codex's notify said done before the end record was written: the turn's start is no news then.
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-2"))
	h.clock = h.clock.Add(time.Second)
	if _, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateDone, Agent: molten.AgentIdCodex, TurnEnd: true}); err != nil {
		t.Fatal(err)
	}
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateDone {
		t.Fatalf("a rest newer than the turn's start stands: %q", got)
	}
	r.write(codexEvent(h.clock, "task_complete", "turn-2"))
	for range 5 {
		h.settle(time.Second)
	}
	if got := h.state("b1"); got != molten.AgentStateDone {
		t.Fatalf("once its turn's end is read, it stands for good: %q", got)
	}
}

// A working state the output guessed ends on a turn's end dated after it.
func TestCodexGuessedWorkEndsOnTheTurnsEnd(t *testing.T) {
	h, r := codexPane(t)
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-1"), codexEvent(h.clock.Add(time.Second), "task_complete", "turn-1"))
	h.settle(time.Second)
	h.clock = h.clock.Add(5 * time.Second)
	h.stream("b1", 100*time.Millisecond, 3*time.Second)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("the output guessed a turn: %q", got)
	}
	h.settle(0)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("an end dated before the guess does not end it: %q", got)
	}
	r.write(codexEvent(h.clock, "task_started", "turn-2"), codexEvent(h.clock.Add(time.Second), "task_complete", "turn-2"))
	h.clock = h.clock.Add(time.Second)
	h.states.settleRollouts()
	if got := h.state("b1"); got != molten.AgentStateIdle {
		t.Fatalf("an end dated after the guess ends it: %q", got)
	}
}

// A wait ends only on its own turn's end, dated at or after it.
func TestCodexWaitEndsOnlyOnItsOwnTurn(t *testing.T) {
	h, r := codexPane(t)
	h.clock = h.clock.Add(5 * time.Second)
	turnStart := h.clock
	r.write(codexEvent(turnStart, "task_started", "turn-1"))
	h.settle(time.Second)
	h.out("b1", "\x1b]9;Approval requested\x07")
	waitAt := h.clock
	// An end of another turn, and the end of its own written before the wait (a signal that came late).
	r.write(codexEvent(waitAt.Add(time.Second), "task_complete", "turn-0"), codexEvent(waitAt.Add(-500*time.Millisecond), "task_complete", "turn-1"))
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("only the end of its own turn after it ends a wait: %q", got)
	}
}

func TestCodexWaitOfAnUnknownTurnStands(t *testing.T) {
	h, r := codexPane(t)
	h.clock = h.clock.Add(5 * time.Second)
	h.out("b1", "\x1b]9;Approval requested\x07")
	// The turn's start was never read: its end proves nothing of the wait.
	r.write(codexAborted(h.clock.Add(time.Second), "turn-1"))
	h.settle(2 * time.Second)
	if got := h.state("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a wait whose turn is not known stands: %q", got)
	}
	// A turn that runs is no proof that nothing waits.
	r.write(codexEvent(h.clock, "task_started", "turn-2"))
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a turn's start never takes a wait to working: %q", got)
	}
}

// Never at work at rest: a finished turn, an old turn of a resumed session, another session's rollout, a dead process.
func TestCodexNeverWorksAtRest(t *testing.T) {
	t.Run("an old turn of a resumed session", func(t *testing.T) {
		h := makeAgentHarness()
		r := makeCodexRollout(t)
		r.write(codexEvent(h.clock.Add(-time.Hour), "task_started", "turn-old"))
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
		h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, h.clock.UnixMilli(), r.path)
		for range 2 * int(rolloutRestGrace/time.Second) {
			h.settle(time.Second)
		}
		if got := h.state("b1"); got != molten.AgentStateIdle {
			t.Fatalf("a turn begun before the run is not its work, however long it stays open: %q", got)
		}
	})
	t.Run("another session's rollout", func(t *testing.T) {
		h := makeAgentHarness()
		mine, theirs := makeCodexRollout(t), makeCodexRollout(t)
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
		h.states.processAgent("b2", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid + 1, StartMs: h.clock.UnixMilli()}, true)
		h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, h.clock.UnixMilli(), mine.path)
		h.states.setRollout("b2", molten.AgentIdCodex, codexTestPid+1, h.clock.UnixMilli(), theirs.path)
		// A rollout named for a process that is not the pane's is no proof, and takes nothing of the pane's own.
		h.states.setRollout("b2", molten.AgentIdCodex, codexTestPid, h.clock.UnixMilli(), mine.path)
		h.states.setRollout("b2", molten.AgentIdCodex, codexTestPid+1, h.clock.UnixMilli()+1, mine.path)
		h.clock = h.clock.Add(5 * time.Second)
		mine.write(codexEvent(h.clock, "task_started", "turn-1"))
		h.settle(time.Second)
		if h.state("b1") != molten.AgentStateWorking || h.state("b2") != molten.AgentStateIdle {
			t.Fatalf("each pane reads its own rollout: %q %q", h.state("b1"), h.state("b2"))
		}
		theirs.write(codexEvent(h.clock, "task_started", "turn-9"))
		h.settle(time.Second)
		if h.state("b2") != molten.AgentStateWorking {
			t.Fatalf("the other pane reads its own: %q", h.state("b2"))
		}
	})
	// This one held before #3104 as well: the record goes with the process, whatever its rollout says. It pins that the
	// rollout never brings a record back.
	t.Run("a dead process, which ends the record whatever the rollout says", func(t *testing.T) {
		h, r := codexPane(t)
		h.clock = h.clock.Add(5 * time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-1"))
		h.states.processAgent("b1", molten.AgentProcess{}, false)
		h.settle(time.Second)
		if got := h.state("b1"); got != "" {
			t.Fatalf("a dead process with an unfinished turn is not at work: %q", got)
		}
	})
	t.Run("a new process in the pane", func(t *testing.T) {
		h, r := codexPane(t)
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid + 7, StartMs: h.clock.UnixMilli() + 5}, true)
		h.clock = h.clock.Add(5 * time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-1"))
		h.settle(time.Second)
		if got := h.state("b1"); got != molten.AgentStateIdle {
			t.Fatalf("the rollout of the previous process says nothing of this one: %q", got)
		}
	})
}

// A hooked pane still reads its rollout: a hook that reported is no proof that the hooks tell the turns (the trial's
// PostToolUse trusted, UserPromptSubmit not).
func TestCodexHookedPaneStillReadsItsRollout(t *testing.T) {
	h, r := codexPane(t)
	if err := h.report("b1", molten.AgentStateIdle, molten.AgentIdCodex); err != nil {
		t.Fatal(err)
	}
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-1"))
	h.settle(time.Second)
	if got := h.state("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a turn's start gives working, hooked or not: %q", got)
	}
}

// What a read cannot trust is never a turn: a broken record, a record still being written, a file that shrank or grew
// past the bound.
func TestCodexRolloutReadsAreBounded(t *testing.T) {
	t.Run("broken records", func(t *testing.T) {
		h, r := codexPane(t)
		h.clock = h.clock.Add(5 * time.Second)
		r.write(`{"type":"event_msg","payload":{"type":"task_started","turn_id":"no-date"}}`,
			fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"task_started"}}`, stamp(h.clock)),
			fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"task_started","turn_id":"t"}}`, stamp(h.clock)),
			fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"task_started","turn_id":%q}}`, stamp(h.clock), strings.Repeat("x", rolloutTurnIdMax+1)),
			`{"timestamp":"never","type":"event_msg","payload":{"type":"task_started","turn_id":"bad-date"}}`,
			`not json "event_msg" "task_started"`)
		h.settle(time.Second)
		if got := h.state("b1"); got != molten.AgentStateIdle {
			t.Fatalf("a broken record is no turn: %q", got)
		}
	})
	t.Run("a record being written", func(t *testing.T) {
		h, r := codexPane(t)
		h.clock = h.clock.Add(5 * time.Second)
		line := codexEvent(h.clock, "task_started", "turn-1")
		f, err := os.OpenFile(r.path, os.O_APPEND|os.O_WRONLY, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		f.WriteString(line[:len(line)/2])
		h.settle(time.Second)
		if got := h.state("b1"); got != molten.AgentStateIdle {
			f.Close()
			t.Fatalf("half a record is none: %q", got)
		}
		f.WriteString(line[len(line)/2:] + "\n")
		f.Close()
		h.settle(time.Second)
		if got := h.state("b1"); got != molten.AgentStateWorking {
			t.Fatalf("the record, once whole: %q", got)
		}
	})
	t.Run("a file that shrank", func(t *testing.T) {
		h, r := codexPane(t)
		h.clock = h.clock.Add(5 * time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-1"))
		h.settle(time.Second)
		if err := os.WriteFile(r.path, nil, 0o644); err != nil {
			t.Fatal(err)
		}
		h.settle(time.Second)
		run, _ := h.states.runOf("b1")
		h.states.lock.Lock()
		fromRollout := h.states.records["b1"].fromRollout
		h.states.lock.Unlock()
		if run.State == molten.AgentStateWorking && fromRollout {
			t.Fatal("a turn read from another file is left to the output")
		}
		for range 6 {
			h.settle(time.Second)
		}
		if got := h.state("b1"); got != molten.AgentStateIdle {
			t.Fatalf("then quiet output ends it: %q", got)
		}
	})
	t.Run("past the bound", func(t *testing.T) {
		h, r := codexPane(t)
		h.clock = h.clock.Add(5 * time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-1"))
		h.settle(time.Second)
		big := fmt.Sprintf(`{"timestamp":%q,"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":%q}]}}`, stamp(h.clock), strings.Repeat("o", 1024))
		lines := make([]string, rolloutReadMax/len(big)+2)
		for i := range lines {
			lines[i] = big
		}
		r.write(lines...)
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		if got := h.state("b1"); got != molten.AgentStateIdle {
			t.Fatalf("an end read past a skipped stretch still ends its turn: %q", got)
		}
	})
}

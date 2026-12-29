// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

const (
	claudeSessionFile = "11111111-2222-3333-4444-555555555555.jsonl"
	claudeUserLine    = `{"type":"user","message":{"role":"user","content":"a question"},"sessionId":"s1","cwd":"/work/demo","timestamp":"2026-10-04T10:00:00.000Z"}` + "\n"
	claudeAnswerLine  = `{"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"An answer."}]},"sessionId":"s1","timestamp":"2026-10-04T10:00:01.000Z"}` + "\n"
	claudeTurnEndLine = `{"type":"system","subtype":"turn_duration","durationMs":1000,"sessionId":"s1","timestamp":"2026-10-04T10:00:02.000Z"}` + "\n"
)

// carriedFixture is the answer reader of a wavesrv that just restarted: the companion links no transcript to the terminal
// (the hook's report is forgotten), and the stop carried one.
type carriedFixture struct {
	reader *answerReader
	block  string
	root   string
	path   string
}

func makeCarriedFixture(t *testing.T, block string, content string) *carriedFixture {
	t.Helper()
	root := t.TempDir()
	path := filepath.Join(root, "-work-demo", claudeSessionFile)
	writeTranscript(t, path, content)
	adapter := companion.MakeClaudeAdapter([]string{root})
	f := &carriedFixture{block: block, root: root, path: path}
	f.reader = &answerReader{
		carried: map[string]carriedTranscript{block: {agent: "claude", path: path}},
		link:    func(string) (string, string, bool) { return "", "", false },
		verify: func(_ string, agent string, carried string) (string, bool) {
			return carried, agent == "claude"
		},
		open: func(_ string, opened string) (*companion.SessionReader, error) {
			return companion.OpenAdapterSessionReader(adapter, opened)
		},
	}
	t.Cleanup(func() { f.reader.forget(block) })
	return f
}

func (f *carriedFixture) append(t *testing.T, line string) {
	t.Helper()
	file, err := os.OpenFile(f.path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString(line); err != nil {
		t.Fatal(err)
	}
}

// #3108 (trial round 3): after an orderly restart the companion knows no transcript for the terminal left, and discovery cannot
// pick one among the sessions of his shared folder. The transcript the stop carried is read, so that an agent that ended its
// last turn before the stop is at rest, and the terminal can close.
func TestACarriedTranscriptShowsTheAgentAtRestAfterARestart(t *testing.T) {
	t.Parallel()
	f := makeCarriedFixture(t, "b-carried-rest", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
	if got := f.reader.agentBusy(f.block); got != "" {
		t.Fatalf("busy %q: the transcript shows the last turn ended", got)
	}
	if !f.reader.atRest(f.block) {
		t.Errorf("the agent is not at rest")
	}
}

// #3108 (trial round 3): a carried transcript says what it says: a turn not ended is a busy agent, and the reason is not the
// one of a transcript that was not found.
func TestACarriedTranscriptWithATurnNotEndedShowsTheAgentBusy(t *testing.T) {
	t.Parallel()
	f := makeCarriedFixture(t, "b-carried-busy", claudeUserLine+claudeAnswerLine)
	busy := f.reader.agentBusy(f.block)
	if busy == "" || busy == BusyNoTranscript {
		t.Fatalf("busy %q, want the reason of a turn that did not end", busy)
	}
	f.append(t, claudeTurnEndLine)
	if got := f.reader.agentBusy(f.block); got != "" {
		t.Errorf("busy %q once the turn ended", got)
	}
}

// #3108 (trial round 3): a transcript that cannot be checked again is used for nothing, and the reason tells it was not found,
// never that its turn did not end.
func TestATranscriptThatIsNotFoundIsToldApartFromATurnThatDidNotEnd(t *testing.T) {
	t.Parallel()
	t.Run("the carried one does not hold", func(t *testing.T) {
		t.Parallel()
		f := makeCarriedFixture(t, "b-carried-refused", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
		f.reader.verify = func(string, string, string) (string, bool) { return "", false }
		if got := f.reader.agentBusy(f.block); got != BusyNoTranscript {
			t.Errorf("busy %q, want %q", got, BusyNoTranscript)
		}
		if f.reader.atRest(f.block) {
			t.Errorf("a transcript that was not found shows the agent at rest")
		}
	})
	t.Run("nothing is carried and nothing is linked", func(t *testing.T) {
		t.Parallel()
		f := makeCarriedFixture(t, "b-carried-none", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
		f.reader.carried = nil
		if got := f.reader.agentBusy(f.block); got != BusyNoTranscript {
			t.Errorf("busy %q, want %q", got, BusyNoTranscript)
		}
	})
	t.Run("it is carried for another terminal", func(t *testing.T) {
		t.Parallel()
		f := makeCarriedFixture(t, "b-carried-other", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
		if got := f.reader.agentBusy("b-another-terminal"); got != BusyNoTranscript {
			t.Errorf("busy %q, want %q", got, BusyNoTranscript)
		}
	})
	t.Run("the terminal is let go", func(t *testing.T) {
		t.Parallel()
		f := makeCarriedFixture(t, "b-carried-gone", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
		f.reader.forget(f.block)
		if got := f.reader.agentBusy(f.block); got != BusyNoTranscript {
			t.Errorf("busy %q, want %q: a terminal let go keeps no transcript", got, BusyNoTranscript)
		}
	})
	if BusyNoTranscript == "its transcript does not show its last turn ended" {
		t.Errorf("the two reasons are the same text")
	}
}

// #3108 (trial round 3): the carried transcript is only the fallback: what the companion links is read, as before.
func TestWhatTheCompanionLinksIsReadBeforeWhatWasCarried(t *testing.T) {
	t.Parallel()
	f := makeCarriedFixture(t, "b-carried-linked", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
	linked := filepath.Join(f.root, "-work-demo", "22222222-3333-4444-5555-666666666666.jsonl")
	writeTranscript(t, linked, claudeUserLine+claudeAnswerLine)
	f.reader.link = func(string) (string, string, bool) { return "claude", linked, true }
	busy := f.reader.agentBusy(f.block)
	if busy == "" || busy == BusyNoTranscript {
		t.Errorf("busy %q: the linked transcript has a turn that did not end", busy)
	}
}

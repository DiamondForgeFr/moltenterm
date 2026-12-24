// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

type availabilityFixture struct {
	m   *Manager
	env *fakeEnv
	// dir is the session folder of the block's working folder, cwd that folder.
	dir string
	cwd string
}

// makeAvailabilityFixture is the block b1 with an agent of the given kind running in a folder of its own, and no
// session linked yet.
func makeAvailabilityFixture(t *testing.T, agent string) *availabilityFixture {
	t.Helper()
	root := t.TempDir()
	cwd := t.TempDir()
	dir := filepath.Join(root, ClaudeSlug(cwd))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	env := &fakeEnv{
		runs:  map[string]molten.AgentRunInfo{"b1": {BlockId: "b1", Agent: agent, Started: time.Now().Add(-time.Second).UnixMilli(), Running: true}},
		cwds:  map[string]string{"b1": cwd},
		views: map[string]CompanionView{},
	}
	f := &availabilityFixture{m: makeTestManager(env, root), env: env, dir: dir, cwd: cwd}
	t.Cleanup(func() {
		for _, id := range f.m.OpenBlocks() {
			f.m.ForgetBlock(id)
		}
		f.m.running.Wait()
	})
	return f
}

func (f *availabilityFixture) session(t *testing.T, name string) string {
	t.Helper()
	path := filepath.Join(f.dir, name+".jsonl")
	copyConversationFixture(t, "claude-turns.jsonl", path)
	return path
}

func (f *availabilityFixture) ask(t *testing.T) ConversationAvailability {
	t.Helper()
	a, err := f.m.ConversationAvailable("b1")
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestConversationAvailableWhenTheSessionIsLinked(t *testing.T) {
	f := makeAvailabilityFixture(t, "claude")
	path := f.session(t, "s1")
	if err := f.m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: path}); err != nil {
		t.Fatal(err)
	}
	a := f.ask(t)
	if a.Status != ConvAvailable || a.MessageText != nil || a.Message != "" || a.Choose {
		t.Fatalf("a linked session: %+v", a)
	}
	// The probe reads nothing of the session: no companion, no lease, no follower of the transcript.
	if w := f.m.watcher("b1"); w != nil {
		t.Fatal("asking whether the conversation is available opened a watcher")
	}
	if tr := f.m.transcripts.peek(MakeClaudeAdapter(nil), canonicalPath(path)); tr != nil {
		t.Fatal("asking whether the conversation is available followed the transcript")
	}
}

func TestConversationAvailableSaysWhyNot(t *testing.T) {
	t.Run("no agent runs", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "claude")
		delete(f.env.runs, "b1")
		if a := f.ask(t); a.Status != ConvNoAgent || a.MessageText == nil || a.Choose {
			t.Fatalf("no run: %+v", a)
		}
	})
	t.Run("the agent has stopped", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "claude")
		path := f.session(t, "s1")
		if err := f.m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: path}); err != nil {
			t.Fatal(err)
		}
		run := f.env.runs["b1"]
		run.Running = false
		f.env.runs["b1"] = run
		if a := f.ask(t); a.Status != ConvNoAgent {
			t.Fatalf("a run that ended keeps its session, and shows no switch: %+v", a)
		}
	})
	t.Run("an agent the view does not read", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "codex")
		a := f.ask(t)
		if a.Status != ConvAgentUnread || a.MessageText == nil || a.MessageText.Code != "conversation.agent" || a.Choose {
			t.Fatalf("codex: %+v", a)
		}
	})
	t.Run("a remote terminal", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "claude")
		f.m.blockInfo = func(string) (blockInfo, error) { return blockInfo{remote: true, term: true}, nil }
		a := f.ask(t)
		if a.Status != ConvRemote || a.MessageText == nil || a.MessageText.Code != "conversation.remote" || a.Choose {
			t.Fatalf("remote: %+v", a)
		}
	})
	t.Run("the session is not found yet", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "claude")
		a := f.ask(t)
		if a.Status != ConvSearching || a.MessageText == nil || a.MessageText.Code != "conversation.searching" || !a.Choose {
			t.Fatalf("searching: %+v", a)
		}
	})
	t.Run("more than one session could be the terminal's", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "claude")
		now := time.Now()
		writeSessionAt(t, filepath.Join(f.dir, "s1.jsonl"), f.cwd, "one", now, now)
		writeSessionAt(t, filepath.Join(f.dir, "s2.jsonl"), f.cwd, "two", now, now)
		a := f.ask(t)
		if a.Status != ConvGuessed || a.MessageText == nil || a.MessageText.Code != "conversation.guessed" || !a.Choose {
			t.Fatalf("ambiguous sessions are never taken for the terminal's: %+v", a)
		}
	})
	t.Run("the transcript is gone", func(t *testing.T) {
		f := makeAvailabilityFixture(t, "claude")
		path := f.session(t, "s1")
		if err := f.m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: path}); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		a := f.ask(t)
		if a.Status != ConvGone || a.MessageText == nil || a.MessageText.Code != "companion.transcriptgone" || !a.Choose {
			t.Fatalf("gone: %+v", a)
		}
	})
}

func TestConversationAvailableNeedsABlock(t *testing.T) {
	f := makeAvailabilityFixture(t, "claude")
	if _, err := f.m.ConversationAvailable(""); err == nil {
		t.Fatal("a question about no block is refused")
	}
}

// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

func (e *fakeEnv) lastAbout(t *testing.T) agentrequest.Request {
	t.Helper()
	lines := e.typedLines()
	if len(lines) == 0 {
		t.Fatal("nothing was typed")
	}
	return lines[len(lines)-1].about
}

// An agent's request keeps its own words, and names its files as the receiver's project does, never by a path of this
// computer (FR-CONV-007, AC-1).
func TestAHandoffSaysWhoAsksInItsOwnWords(t *testing.T) {
	m, env, _, projB := makeFixture(t)
	answerWith(m, env, DecisionOnce)
	path := filepath.Join(projB, "docs", "promo.md")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("one\ntwo\n"), 0600); err != nil {
		t.Fatal(err)
	}
	res, err := m.Send(context.Background(), SendRequest{Token: "tokA", To: "jerome", Brief: Brief{Goal: "Check the promo page.",
		Context: "It was rewritten.", Reply: true, Files: []FileRef{{Path: path, Lines: "1-2", Note: "the new text"}},
		Links: []LinkRef{{Url: "https://github.com/acme/app/pull/51", Title: "Promo"}}}})
	if err != nil || res.Status != StatusDelivered {
		t.Fatalf("result: %+v %v", res, err)
	}
	got := env.lastAbout(t)
	if got.Kind != agentrequest.KindAgent || got.Params["text"] != "Check the promo page." || !got.Reply || got.Click || got.BriefPath != res.BriefPath || got.OutcomePath != "" {
		t.Fatalf("the hand-off is described as %+v", got)
	}
	if got.From == nil || got.From.Name != "Camille" || got.From.AgentName != "Claude Code" || got.From.Project == "" {
		t.Fatalf("its sender is %+v", got.From)
	}
	want := []agentrequest.Mark{{Kind: agentrequest.MarkFile, Label: "docs/promo.md", Title: "1-2"}, {Kind: agentrequest.MarkPr, Label: "#51", Title: "Promo"}}
	if !reflect.DeepEqual(got.Marks, want) || got.Whole.Context != "It was rewritten." || got.Whole.Files[0].Note != "the new text" {
		t.Fatalf("its marks are %+v, its whole %+v", got.Marks, got.Whole)
	}
}

func TestAFileOutsideTheReceiversProjectIsABareName(t *testing.T) {
	to := Party{ProjectDir: "/work/shop", Folder: "/work/shop/web"}
	for path, want := range map[string]string{"/work/shop/web/a.ts": "a.ts", "/work/shop/docs/b.md": "docs/b.md", "/home/someone/secret/c.txt": "c.txt"} {
		if got := receiverName(path, to); got != want {
			t.Errorf("%s is named %q, want %q", path, got, want)
		}
	}
}

// The description goes with the request through the queue, and the outcome line is read only when the brief asks for it.
func TestAnAppRequestKeepsItsDescription(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	about := agentrequest.Request{Kind: agentrequest.KindPageComments, Click: true, Params: map[string]string{"count": "1"},
		Whole:    &agentrequest.Detail{Comments: []agentrequest.Comment{{N: 1, Text: "Bigger."}}},
		Pictures: []agentrequest.Picture{{N: 1, Ext: ".png", Data: []byte("a picture")}}}
	env.setState("blockB", molten.AgentStateWorking)
	sent, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Address the comments.", About: about})
	if err != nil || sent.Status != StatusQueued {
		t.Fatalf("queued: %+v %v", sent, err)
	}
	env.setState("blockB", molten.AgentStateIdle)
	waitFor(t, "the queued request typed", func() bool { return len(env.typedLines()) == 1 })
	got := env.lastAbout(t)
	if got.Kind != agentrequest.KindPageComments || got.BriefPath != sent.BriefPath || got.OutcomePath != sent.OutcomePath || got.Whole.Comments[0].Picture != "pictures/1.png" {
		t.Fatalf("the request is described as %+v", got)
	}
	if data, err := os.ReadFile(filepath.Join(filepath.Dir(sent.BriefPath), "pictures", "1.png")); err != nil || string(data) != "a picture" {
		t.Fatalf("the picture is not kept with the request: %q %v", data, err)
	}
	if about.Whole.Comments[0].Picture != "" {
		t.Fatal("the caller's own description was changed")
	}

	ctx := agentrequest.With(context.Background(), agentrequest.Request{Kind: agentrequest.KindPrResume, Click: true})
	sent, err = m.SendFromApp(ctx, AppRequest{ToBlockId: "blockA", Goal: "Resume PR #7.", Closing: "Say so in one line."})
	if err != nil {
		t.Fatal(err)
	}
	if got := env.lastAbout(t); got.Kind != agentrequest.KindPrResume || got.OutcomePath != "" || got.BriefPath != sent.BriefPath {
		t.Fatalf("the context's request is %+v", got)
	}
	if _, err = m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockA", Goal: "Do it.", Context: "Because."}); err != nil {
		t.Fatal(err)
	}
	if got := env.lastAbout(t); got.Kind != agentrequest.KindPlain || got.Whole.Asked != "Do it." || got.Whole.Context != "Because." {
		t.Fatalf("a request nobody described is %+v", got)
	}
}

// MoltenTerm's line to a sender it answered late says what became of its hand-off.
func TestAReceiptSaysWhatBecameOfAHandoff(t *testing.T) {
	from, to := Party{FirstName: "Camille"}, Party{FirstName: "Jérôme"}
	got := aboutReceipt(agentrequest.KindSentAllowed, from, to)
	if got.Kind != agentrequest.KindSentAllowed || got.Params["to"] != "Jérôme" || got.Params["from"] != "Camille" || got.From != nil {
		t.Fatalf("the receipt is %+v", got)
	}
}

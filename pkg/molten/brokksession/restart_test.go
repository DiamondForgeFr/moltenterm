// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

func sessionBlock(id string, meta waveobj.MetaMapType) *waveobj.Block {
	return &waveobj.Block{OID: id, Meta: meta}
}

// #3106: of the terminals marked as his, the lookup takes the one started last and never a retired one, whatever order
// the store lists them in, so that it never moves from one to the other.
func TestPickSessionGivesOneAnswerForGood(t *testing.T) {
	old := sessionBlock("b-old", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(100)})
	retired := sessionBlock("b-retired", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(300), RetiredMetaKey: true})
	latest := sessionBlock("b-new", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(200)})
	before := sessionBlock("b-before", waveobj.MetaMapType{BlockMetaKey: true})
	other := sessionBlock("b-other", waveobj.MetaMapType{StartedMetaKey: float64(900)})
	orders := [][]*waveobj.Block{
		{old, retired, latest, before, other},
		{other, before, latest, retired, old},
		{latest, nil, old, other, retired, before},
	}
	for i, blocks := range orders {
		if got := pickSession(blocks, ""); got == nil || got.OID != "b-new" {
			t.Errorf("order %d: got %v, want the session started last that is not retired", i, got)
		}
	}
	a := sessionBlock("b-a", waveobj.MetaMapType{BlockMetaKey: true})
	b := sessionBlock("b-b", waveobj.MetaMapType{BlockMetaKey: true})
	for _, blocks := range [][]*waveobj.Block{{a, b}, {b, a}} {
		if got := pickSession(blocks, ""); got == nil || got.OID != "b-a" {
			t.Errorf("two sessions from before #3106: got %v, want the smaller id each time", got)
		}
	}
	if got := pickSession([]*waveobj.Block{retired, other}, ""); got != nil {
		t.Errorf("only a retired terminal: got %v, want none, so that a new session starts", got)
	}
}

// #3108 (AC-1): the ordinary talk and a brainstorm have a session each; a lookup of one kind never takes the other's,
// whatever order the store lists them in, and a block with no kind is the ordinary talk's (every session of an earlier
// version was).
func TestPickSessionKeepsTheKindsApart(t *testing.T) {
	t.Parallel()
	main := sessionBlock("b-main", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(100)})
	unkinded := sessionBlock("b-unkinded", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(50)})
	brainstorm := sessionBlock("b-brainstorm", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(300), KindMetaKey: KindBrainstorm})
	retiredBrainstorm := sessionBlock("b-old-brainstorm", waveobj.MetaMapType{BlockMetaKey: true, StartedMetaKey: float64(400), KindMetaKey: KindBrainstorm, RetiredMetaKey: true})
	for i, blocks := range [][]*waveobj.Block{
		{main, unkinded, brainstorm, retiredBrainstorm},
		{retiredBrainstorm, brainstorm, unkinded, main},
	} {
		if got := pickSession(blocks, KindMain); got == nil || got.OID != "b-main" {
			t.Errorf("order %d: the ordinary talk got %v, want its own session", i, got)
		}
		if got := pickSession(blocks, ""); got == nil || got.OID != "b-main" {
			t.Errorf("order %d: no kind got %v, want the ordinary talk's", i, got)
		}
		if got := pickSession(blocks, KindBrainstorm); got == nil || got.OID != "b-brainstorm" {
			t.Errorf("order %d: the brainstorm got %v, want its own session, never a retired one", i, got)
		}
	}
	if got := pickSession([]*waveobj.Block{main, unkinded}, KindBrainstorm); got != nil {
		t.Errorf("no brainstorm session: got %v, want none, so that his first message starts one", got)
	}
	if got := pickSession([]*waveobj.Block{brainstorm}, KindMain); got != nil {
		t.Errorf("only a brainstorm session: the ordinary talk got %v, want none", got)
	}
}

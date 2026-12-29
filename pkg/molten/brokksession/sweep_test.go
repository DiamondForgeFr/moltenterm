// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

func alwaysReady() bool { return true }

func sortedCopy(names []string) []string {
	rtn := append([]string{}, names...)
	slices.Sort(rtn)
	return rtn
}

func (w *world) snapshot() string {
	w.lock.Lock()
	defer w.lock.Unlock()
	return fmt.Sprintf("ends %v, closed %v, released %v, watched %d, unwatched %d", w.ends, w.closed, w.released, w.watched, w.unwatched)
}

func ownBlock(id string, kind string, extra waveobj.MetaMapType) *waveobj.Block {
	meta := waveobj.MetaMapType{BlockMetaKey: true, KindMetaKey: kind, StartedMetaKey: float64(100)}
	for k, v := range extra {
		meta[k] = v
	}
	return &waveobj.Block{OID: id, Meta: meta}
}

// #3108 (second review, pile-up): at the orderly stop, once no more input can be accepted, each terminal of his where no
// human typed gets the clean mark; any other terminal, a non-session block and a failed write get none.
func TestTheStopMarksCleanOnlyTheTerminalsWhereNoHumanTyped(t *testing.T) {
	t.Parallel()
	blocks := []*waveobj.Block{
		ownBlock("b-clean", KindMain, nil),
		ownBlock("b-retired", KindBrainstorm, waveobj.MetaMapType{RetiredMetaKey: true}),
		ownBlock("b-typed", KindMain, nil),
		ownBlock("b-unwritable", KindMain, nil),
		{OID: "b-ordinary", Meta: waveobj.MetaMapType{StartedMetaKey: float64(100)}},
		nil,
	}
	typed := map[string]bool{"b-typed": true}
	written := map[string]cleanMark{}
	var order []string
	marked := markClean(blocks,
		func(blockId string, openedAt int64) bool { return openedAt == 100 && !typed[blockId] },
		func(blockId string) transcriptStamp {
			if blockId == "b-clean" {
				return transcriptStamp{Agent: "claude", Path: "/sessions/one.jsonl", Size: 900, Mtime: 4_000}
			}
			return transcriptStamp{}
		},
		func() time.Time { return time.UnixMilli(5_000) },
		func(blockId string, mark cleanMark) error {
			if blockId == "b-unwritable" {
				return errors.New("the store did not answer")
			}
			written[blockId] = mark
			order = append(order, blockId)
			return nil
		},
	)
	if want := []string{"b-clean", "b-retired"}; !slices.Equal(marked, want) || !slices.Equal(order, want) {
		t.Errorf("marked %v, written %v, want %v: the ones where no human typed, never a block that is no session of his", marked, order, want)
	}
	if got := written["b-clean"]; got != (cleanMark{At: 5_000, Agent: "claude", Path: "/sessions/one.jsonl", Size: 900, Mtime: 4_000}) {
		t.Errorf("the mark of a terminal whose transcript is known: %+v, want the stop time and how the file stood", got)
	}
	if got := written["b-retired"]; got != (cleanMark{At: 5_000}) {
		t.Errorf("the mark of a terminal whose transcript is not known: %+v, want the stop time alone", got)
	}
}

// #3108: the start carries the proof of the terminals marked clean into the input watch and removes the mark, so that it
// says nothing of the run that follows; it lists every terminal of his, and never a block that is none.
func TestTheStartTakesUpTheProofOfTheTerminalsMarkedClean(t *testing.T) {
	t.Parallel()
	blocks := []*waveobj.Block{
		ownBlock("b-clean", KindMain, waveobj.MetaMapType{CleanMetaKey: stopMark(5_000)}),
		ownBlock("b-crashed", KindBrainstorm, nil),
		ownBlock("b-clean-too", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: stopMark(5_000), RetiredMetaKey: true}),
		{OID: "b-ordinary", Meta: waveobj.MetaMapType{CleanMetaKey: stopMark(5_000)}},
		nil,
	}
	var carried, unmarked []string
	run := takeUpEarlierRun(blocks, earlierHooks{
		carryProof: func(ids []string) { carried = append(carried, ids...) },
		unmark: func(blockId string) error {
			unmarked = append(unmarked, blockId)
			return nil
		},
		unchanged: func(cleanMark) bool { return true },
	})
	want := []string{"b-clean", "b-clean-too"}
	if !slices.Equal(carried, want) || !slices.Equal(unmarked, want) {
		t.Errorf("carried %v, unmarked %v, want %v", carried, unmarked, want)
	}
	if len(run.blocks) != 3 || !run.clean["b-clean"] || !run.clean["b-clean-too"] || run.clean["b-crashed"] || run.clean["b-ordinary"] {
		t.Errorf("the earlier run: %d terminals, clean %v", len(run.blocks), run.clean)
	}
}

// #3108: the start looks once at the terminals of the run before. A clean one ends by the rule (closed once its agent is at
// rest), any other, a crash's or one a human typed in, is given back as an ordinary terminal, whatever its agent does; both
// are retired first, so that no message reaches them, and it waits for the input watch to run.
func TestTheSweepEndsTheCleanTerminalsAndGivesBackTheOthers(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	defer func() {
		if t.Failed() {
			t.Logf("the world: %s", w.snapshot())
		}
	}()
	env := w.env()
	var asleep struct {
		sync.Mutex
		waits int
	}
	runs := false
	env.Sleep = func(context.Context, time.Duration) bool {
		asleep.Lock()
		defer asleep.Unlock()
		asleep.waits++
		if asleep.waits >= 3 {
			runs = true
		}
		return true
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	blocks := []*waveobj.Block{
		ownBlock("b-clean", KindMain, nil),
		ownBlock("b-working", KindBrainstorm, nil),
		ownBlock("b-crashed", KindBrainstorm, nil),
		ownBlock("b-retired", KindMain, waveobj.MetaMapType{RetiredMetaKey: true}),
	}
	w.mutex(func() {
		for _, block := range blocks {
			w.sessions = append(w.sessions, &worldSession{kind: kindOfBlock(block.Meta), retired: block.Meta.GetBool(RetiredMetaKey, false), found: Found{BlockId: block.OID, TabId: "tab-" + block.OID, Started: 100}})
		}
	})
	agents := map[string]string{"b-clean": "rest", "b-working": "working", "b-retired": "rest"}
	var agentLock sync.Mutex
	w.mutex(func() {
		w.endOutcome = func(found Found) string {
			agentLock.Lock()
			agent, ok := agents[found.BlockId]
			agentLock.Unlock()
			outcome, _ := endVerdict(endProbe{
				NoHumanInput: func() bool { return ok },
				HumanTyped:   func() bool { return false },
				Busy: func() string {
					if agent != "rest" {
						return agent
					}
					return ""
				},
			})
			if outcome == EndClosed {
				return w.close(found.BlockId)
			}
			return outcome
		}
	})
	clean := map[string]bool{"b-clean": true, "b-working": true, "b-retired": true}
	s.sweep(earlierRun{blocks: blocks, clean: clean}, func() bool {
		asleep.Lock()
		defer asleep.Unlock()
		return runs
	}, alwaysReady)
	asleep.Lock()
	waits := asleep.waits
	asleep.Unlock()
	if waits != 3 {
		t.Errorf("waited %d times, want it to wait until the input watch runs", waits)
	}
	if got := w.releasedBlocks(); !slices.Equal(got, []string{"b-crashed"}) {
		t.Errorf("released %v, want only the terminal whose proof is not there", got)
	}
	if got := w.retiredBlocks(); !slices.Equal(sortedCopy(got), sortedCopy([]string{"b-clean", "b-working", "b-retired"})) {
		t.Errorf("retired %v: every terminal of the run before is retired first (b-crashed went back to the developer)", got)
	}
	eventually(t, "the clean terminals whose agent is at rest close", func() bool {
		return slices.Equal(sortedCopy(w.closedBlocks()), sortedCopy([]string{"b-clean", "b-retired"}))
	})
	if got := w.closedBlocks(); slices.Contains(got, "b-working") {
		t.Fatalf("closed %v: a working agent is never closed over", got)
	}
	// The retry asks once by itself before it waits: its agent is still working then.
	eventually(t, "the retry that waits for his agent asked once", func() bool {
		w.lock.Lock()
		defer w.lock.Unlock()
		return len(slices.DeleteFunc(slices.Clone(w.ends), func(id string) bool { return id != "b-working" })) >= 2
	})
	// Its agent comes to rest: the retry that waits closes it.
	agentLock.Lock()
	agents["b-working"] = "rest"
	agentLock.Unlock()
	w.change(t)
	eventually(t, "the terminal whose agent worked closes once it is at rest", func() bool { return slices.Contains(w.closedBlocks(), "b-working") })
	s.waitNoRetry(t)
	if typed := w.typedLines(); len(typed) != 0 {
		t.Errorf("typed %v: nothing is typed into a terminal of the run before", typed)
	}
}

// #3108: a restart that cannot say what a terminal is (it does not answer) leaves it as it is: neither closed nor given back.
func TestTheSweepLeavesWhatItCannotFind(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	env := w.env()
	env.FindBlock = func(context.Context, string) (Found, bool, error) {
		return Found{}, false, errors.New("the store did not answer")
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	block := ownBlock("b-unknown", KindMain, nil)
	s.sweep(earlierRun{blocks: []*waveobj.Block{block}, clean: map[string]bool{"b-unknown": true}}, alwaysReady, alwaysReady)
	if len(w.closedBlocks()) != 0 || len(w.releasedBlocks()) != 0 || w.endCount() != 0 {
		t.Errorf("closed %v, released %v, asked %d times", w.closedBlocks(), w.releasedBlocks(), w.endCount())
	}
}

// #3108 (fourth read): a terminal closed before the job controller listens for the closing of blocks has no one to end its job,
// whose processes would run on with no terminal. The sweep looks at nothing, retires nothing, gives nothing back and closes
// nothing until it does; each poll of its wait reads the signal again, and nothing is waited for by a fixed time.
func TestTheSweepActsOnNothingBeforeTheJobControllerListensAndEndsTheTerminalsOnceItDoes(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	env := w.env()
	var polls atomic.Int64
	var listening atomic.Bool
	env.Sleep = func(context.Context, time.Duration) bool {
		if polls.Add(1) >= 4 {
			listening.Store(true)
		}
		return true
	}
	var early struct {
		sync.Mutex
		acts []string
	}
	note := func(what string, blockId string) {
		if listening.Load() {
			return
		}
		early.Lock()
		defer early.Unlock()
		early.acts = append(early.acts, what+" "+blockId)
	}
	findBlock, retire, end, release := env.FindBlock, env.Retire, env.End, env.Release
	env.FindBlock = func(ctx context.Context, blockId string) (Found, bool, error) {
		note("looked at", blockId)
		return findBlock(ctx, blockId)
	}
	env.Retire = func(ctx context.Context, blockId string) error {
		note("retired", blockId)
		return retire(ctx, blockId)
	}
	env.End = func(ctx context.Context, found Found) string {
		note("ended", found.BlockId)
		return end(ctx, found)
	}
	env.Release = func(ctx context.Context, found Found) error {
		note("released", found.BlockId)
		return release(ctx, found)
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	blocks := []*waveobj.Block{ownBlock("b-clean", KindMain, nil), ownBlock("b-crashed", KindBrainstorm, nil)}
	w.mutex(func() {
		w.closes = true
		for _, block := range blocks {
			w.sessions = append(w.sessions, &worldSession{kind: kindOfBlock(block.Meta), found: Found{BlockId: block.OID, TabId: "tab-" + block.OID, Started: 100}})
		}
	})
	s.sweep(earlierRun{blocks: blocks, clean: map[string]bool{"b-clean": true}}, alwaysReady, func() bool { return listening.Load() })
	early.Lock()
	acts := slices.Clone(early.acts)
	early.Unlock()
	if len(acts) != 0 {
		t.Errorf("before the job controller listened: %v", acts)
	}
	if got := polls.Load(); got != 4 {
		t.Errorf("waited %d times, want it to wait until the job controller listens", got)
	}
	if got := w.releasedBlocks(); !slices.Equal(got, []string{"b-crashed"}) {
		t.Errorf("released %v, want the terminal whose proof is not there, once the job controller listens", got)
	}
	eventually(t, "the clean terminal closes once the job controller listens", func() bool { return slices.Equal(w.closedBlocks(), []string{"b-clean"}) })
	s.waitNoRetry(t)
}

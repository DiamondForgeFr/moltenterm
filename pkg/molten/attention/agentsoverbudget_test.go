// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// #2770: one notice when the agents go over what this computer takes, driven by explicit counts: no clock, no sleep. A
// wait ends on a channel; its deadline only bounds a run that fails.

const overTestDeadline = time.Minute

// overFakes is a computer that takes 6 agents (10 cores, 64 GiB) with a count of agents at work the test sets.
type overFakes struct {
	lock      sync.Mutex
	count     int
	// critical: the computer's memory pressure is critical, a real risk; loaded: it is loaded, which alone is no risk (#3066).
	critical  bool
	loaded    bool
	views     int
	published []molten.NotificationInput
	resolved  []string
}

func (f *overFakes) setCount(count int) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.count = count
}

func (f *overFakes) env() overBudgetEnv {
	return overBudgetEnv{
		Count: func() int {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.count
		},
		View: func() resources.View {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.views++
			machine := resources.Machine{
				System: "test", Known: true, Cores: 10, PerfCores: 10, MemTotal: 64 * resources.GiB,
				Pressure: resources.PressureNormal, Loaded: f.loaded,
			}
			if f.critical {
				machine.Pressure = resources.PressureCritical
			}
			return resources.Budget(resources.Inputs{Machine: machine, Agents: resources.AgentSample{Working: f.count}})
		},
		Publish: func(_ context.Context, input molten.NotificationInput) error {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.published = append(f.published, input)
			return nil
		},
		Resolve: func(_ context.Context, key string) error {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.resolved = append(f.resolved, key)
			return nil
		},
	}
}

func (f *overFakes) told() (published int, resolved int, views int) {
	f.lock.Lock()
	defer f.lock.Unlock()
	return len(f.published), len(f.resolved), f.views
}

func TestAgentsOverNoticeWordsTheCountAndTheReason(t *testing.T) {
	t.Parallel()
	machine := resources.Machine{System: "test", Known: true, Cores: 10, PerfCores: 10, MemTotal: 64 * resources.GiB, Pressure: resources.PressureNormal}
	over := resources.Budget(resources.Inputs{Machine: machine, Agents: resources.AgentSample{Working: 8}})
	input := agentsOverNotice(over)
	if input.Key != AgentsOverNoticeKey || input.Source != "agent" || input.Kind != "info" {
		t.Fatalf("notice = %+v: one keyed info of the agents' subject", input)
	}
	if input.BlockId != "" || input.TabId != "" || input.Quiet {
		t.Fatalf("notice = %+v: it names no terminal and is no quiet note: background work notifies", input)
	}
	if input.TitleText == nil || input.TitleText.Code != "notif.resources.overTitle" {
		t.Fatalf("title = %+v", input.TitleText)
	}
	wantText := uimsg.Make("notif.resources.over", "count", "8", "max", "6")
	if input.MessageText == nil || input.MessageText.Code != wantText.Code || !slices.Equal(varsOf(input.MessageText), varsOf(wantText)) {
		t.Fatalf("message = %+v, want %+v", input.MessageText, wantText)
	}
	if input.Message == "" || input.Title == "" {
		t.Fatalf("the English stays beside the code: %+v", input)
	}

	machine.Loaded = true
	loaded := agentsOverNotice(resources.Budget(resources.Inputs{Machine: machine, Agents: resources.AgentSample{Working: 7}}))
	if loaded.MessageText == nil || loaded.MessageText.Code != "notif.resources.over" {
		t.Fatalf("a loaded computer alone is no risk and says the plain count: %+v", loaded.MessageText)
	}

	machine.Loaded, machine.Pressure = false, resources.PressureWarn
	warn := agentsOverNotice(resources.Budget(resources.Inputs{Machine: machine, Agents: resources.AgentSample{Working: 7}}))
	if warn.MessageText == nil || warn.MessageText.Code != "notif.resources.over" {
		t.Fatalf("a warning alone says the plain count: %+v", warn.MessageText)
	}

	machine.Pressure = resources.PressureCritical
	busy := agentsOverNotice(resources.Budget(resources.Inputs{Machine: machine, Agents: resources.AgentSample{Working: 7}}))
	if busy.MessageText == nil || busy.MessageText.Code != "notif.resources.overBusy" {
		t.Fatalf("a computer at a critical pressure says so: %+v", busy.MessageText)
	}
}

func varsOf(text *uimsg.Text) []string {
	var rtn []string
	for _, name := range []string{"count", "max"} {
		rtn = append(rtn, name+"="+text.Vars[name])
	}
	return rtn
}

func TestOverBudgetWatcherTellsOnceOnCrossingAndAgainAfterComingBack(t *testing.T) {
	t.Parallel()
	f := &overFakes{}
	w := makeOverBudgetWatcher(f.env())
	type step struct {
		count     int
		published int
		resolved  int
	}
	// 6 is the most the computer takes. The first look closes a notice an earlier run left; 7 tells; 8 and 9 say nothing;
	// back at 6 closes it; 7 tells again.
	steps := []step{{0, 0, 1}, {3, 0, 1}, {6, 0, 1}, {7, 1, 1}, {8, 1, 1}, {9, 1, 1}, {6, 1, 2}, {4, 1, 2}, {7, 2, 2}, {7, 2, 2}, {2, 2, 3}}
	for _, s := range steps {
		f.setCount(s.count)
		w.look()
		if published, resolved, _ := f.told(); published != s.published || resolved != s.resolved {
			t.Fatalf("at %d agents: %d told and %d closed, want %d and %d", s.count, published, resolved, s.published, s.resolved)
		}
	}
	for _, key := range f.resolved {
		if key != AgentsOverNoticeKey {
			t.Fatalf("closed %q, want the notice's own key", key)
		}
	}
	if f.published[0].MessageText.Vars["count"] != "7" || f.published[1].MessageText.Vars["count"] != "7" {
		t.Fatalf("each notice carries the count it was told at: %+v", f.published)
	}
}

func TestOverBudgetWatcherLooksAtTheComputerOnlyWhenTheCountMoved(t *testing.T) {
	t.Parallel()
	f := &overFakes{}
	w := makeOverBudgetWatcher(f.env())
	for _, count := range []int{4, 4, 4, 5, 5, 5, 5, 4} {
		f.setCount(count)
		w.look()
	}
	if _, _, views := f.told(); views != 3 {
		t.Fatalf("the computer was read %d times, want 3: the first look, and each move of the count", views)
	}
}

func TestOverBudgetWatcherNeverTellsOfAnAgentCountThatStaysUnderTheBudgetWhateverTheState(t *testing.T) {
	t.Parallel()
	f := &overFakes{critical: true}
	w := makeOverBudgetWatcher(f.env())
	for _, count := range []int{1, 2, 4, 6} {
		f.setCount(count)
		w.look()
	}
	if published, _, _ := f.told(); published != 0 {
		t.Fatal("a computer at risk whose agents are within the budget is not over it, yet it was told")
	}
}

func TestOverBudgetWatcherSaysTheStrainWhenTheComputerIsAtRiskToo(t *testing.T) {
	t.Parallel()
	f := &overFakes{critical: true}
	w := makeOverBudgetWatcher(f.env())
	f.setCount(9)
	w.look()
	if len(f.published) != 1 || f.published[0].MessageText.Code != "notif.resources.overBusy" {
		t.Fatalf("published = %+v, want one notice that says the computer is under strain", f.published)
	}
}

func TestOverBudgetWatcherLooksOnItsOwnGoroutineWhenPoked(t *testing.T) {
	t.Parallel()
	f := &overFakes{}
	f.setCount(7)
	w := makeOverBudgetWatcher(f.env())
	w.poke()
	w.runs.Wait()
	if published, _, _ := f.told(); published != 1 {
		t.Fatalf("%d notices after a poke at 7 agents, want 1", published)
	}
}

func TestOverBudgetWatcherMakesOneMoreLookOfThePokesThatCameWhileItLooked(t *testing.T) {
	t.Parallel()
	f := &overFakes{}
	f.setCount(7)
	env := f.env()
	read := env.View
	entered := make(chan struct{})
	release := make(chan struct{})
	var views atomic.Int32
	env.View = func() resources.View {
		view := read()
		if views.Add(1) == 1 {
			close(entered)
			<-release
		}
		return view
	}
	w := makeOverBudgetWatcher(env)
	w.poke()
	select {
	case <-entered:
	case <-time.After(overTestDeadline):
		t.Fatal("the watcher never looked")
	}
	f.setCount(3)
	for range 5 {
		w.poke()
	}
	close(release)
	w.runs.Wait()
	if got := views.Load(); got != 2 {
		t.Fatalf("the computer was read %d times, want 2: the look that was running and one more for the five pokes", got)
	}
	if published, resolved, _ := f.told(); published != 1 || resolved != 1 {
		t.Fatalf("%d told and %d closed, want one of each: over at 7, back under at 3", published, resolved)
	}
}

func TestOverBudgetWatcherKeepsLookingAfterAFailedLook(t *testing.T) {
	t.Parallel()
	f := &overFakes{}
	f.setCount(7)
	env := f.env()
	read := env.View
	var views atomic.Int32
	env.View = func() resources.View {
		if views.Add(1) == 1 {
			panic("a look that fails")
		}
		return read()
	}
	w := makeOverBudgetWatcher(env)
	w.poke()
	w.runs.Wait()
	f.setCount(8)
	w.poke()
	w.runs.Wait()
	if published, _, _ := f.told(); published != 1 {
		t.Fatalf("%d notices after a failed look and a good one, want 1", published)
	}
}

func TestAgentStartAdviceIsAskedByTheWindowsOnly(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, agentRoute)
	if err != nil {
		t.Fatal(err)
	}
	routetest.MustRefuse(t, link, e.NonLocal(), molten.AgentStartAdviceCommand, nil)
	routetest.MustRefuse(t, link, []routetest.From{e.Terminal()}, molten.AgentStartAdviceCommand, nil)
	for _, from := range []routetest.From{e.Window(), e.Electron()} {
		answer, errStr := routetest.Ask(t, link, from, molten.AgentStartAdviceCommand, nil)
		if errStr != "" {
			t.Errorf("the advice for %s: %s", from.Name, errStr)
			continue
		}
		fields, ok := answer.(map[string]any)
		if !ok {
			t.Errorf("the advice for %s is an object: %T", from.Name, answer)
			continue
		}
		for _, name := range []string{"past", "working", "max", "available"} {
			if _, has := fields[name]; !has {
				t.Errorf("the advice for %s lacks %q: %v", from.Name, name, fields)
			}
		}
	}
}

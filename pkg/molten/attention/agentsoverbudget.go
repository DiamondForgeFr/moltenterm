// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"fmt"
	"log"
	"strconv"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// The agents over this computer's budget (#2770, FR-SHELL-161). MoltenTerm asks before it starts an agent past the budget
// (the windows, through AgentStartAdvice), but agents also start others: a sub-agent, a hand-off, an agent the developer
// launched in a terminal of their own. Nothing is refused, so one notice says it when more agents work than the computer
// takes: once on crossing, never as a stream, and again only after the count came back under.

const (
	// AgentsOverNoticeKey is the one situation the notice tells about: it is open while the agents are over the budget.
	AgentsOverNoticeKey = "molten:resources:agents"
	// agentsOverSource is the agents' subject of the notification center: the developer's choice for agents (notify,
	// quiet, off) applies to it. It is an info, which fades like any other, and names no terminal.
	agentsOverSource  = "agent"
	agentsOverTimeout = 10 * time.Second
)

// AgentStartAdvice says whether one more agent may start now without going past what this computer takes: the windows ask
// it before they start an agent and ask the developer when it is Past. The budget is the one `molten resources` gives.
func AgentStartAdvice() resources.StartAdvice {
	return resources.AgentStartAdvice(ResourcesView())
}

// agentsOverNotice is the notice of a budget the agents went over: how many work, how many the computer takes, and that the
// computer is under strain when its state refuses an agent too (a critical memory pressure, the memory under its floor, an
// extreme load: #3066).
func agentsOverNotice(v resources.View) molten.NotificationInput {
	count := strconv.Itoa(v.Agents.Working)
	most := strconv.Itoa(v.Agents.Max)
	input := molten.NotificationInput{
		Key:       AgentsOverNoticeKey,
		Source:    agentsOverSource,
		Kind:      "info",
		Title:     "More agents work than this computer takes",
		TitleText: uimsg.Make("notif.resources.overTitle"),
	}
	if v.Agents.Reason == resources.ReasonMachineBusy {
		input.Message = fmt.Sprintf("%s agents work and this computer takes %s, and it is under heavy strain now. Nothing is stopped; let some of them finish before you start more.", count, most)
		input.MessageText = uimsg.Make("notif.resources.overBusy", "count", count, "max", most)
		return input
	}
	input.Message = fmt.Sprintf("%s agents work and this computer takes %s. Nothing is stopped; let some of them finish before you start more.", count, most)
	input.MessageText = uimsg.Make("notif.resources.over", "count", count, "max", most)
	return input
}

// overBudgetEnv is what the watcher reads and writes: wavesrv's own in the app, the test's in tests.
type overBudgetEnv struct {
	// Count is how many agents work now (the agents and their live sub-agents): a read of the agent states in memory.
	Count func() int
	// View is the budget, which reads this computer.
	View    func() resources.View
	Publish func(ctx context.Context, input molten.NotificationInput) error
	Resolve func(ctx context.Context, key string) error
}

// overBudgetWatcher tells the developer once when the agents cross the budget. It takes no timer: the agent states poke it
// when they change, and it looks at the computer only when the count of agents at work is not the one it saw last, on a
// goroutine of its own so that the states never wait for it. Pokes that come while it looks make one more look.
type overBudgetWatcher struct {
	env   overBudgetEnv
	watch resources.OverWatch
	// runs counts the goroutine that looks, so a test can wait for it.
	runs    sync.WaitGroup
	lock    sync.Mutex
	running bool
	again   bool
	seen    bool
	last    int
}

func makeOverBudgetWatcher(env overBudgetEnv) *overBudgetWatcher {
	return &overBudgetWatcher{env: env}
}

var defaultOverBudget = makeOverBudgetWatcher(overBudgetEnv{
	Count:   func() int { return resources.Working(resourceRuns(AgentRuns())) },
	View:    ResourcesView,
	Publish: PublishNotification,
	Resolve: ResolveNotification,
})

func (w *overBudgetWatcher) poke() {
	w.lock.Lock()
	defer w.lock.Unlock()
	if w.running {
		w.again = true
		return
	}
	w.running = true
	w.runs.Add(1)
	go w.run()
}

func (w *overBudgetWatcher) run() {
	defer w.runs.Done()
	defer func() {
		recovered := recover()
		if recovered == nil {
			return
		}
		panichandler.PanicHandler("molten:attention:overBudget", recovered)
		w.stop()
	}()
	for {
		w.look()
		if !w.takeAgain() {
			return
		}
	}
}

func (w *overBudgetWatcher) takeAgain() bool {
	w.lock.Lock()
	defer w.lock.Unlock()
	if w.again {
		w.again = false
		return true
	}
	w.running = false
	return false
}

func (w *overBudgetWatcher) stop() {
	w.lock.Lock()
	defer w.lock.Unlock()
	w.running, w.again = false, false
}

// look takes one look and tells what crossed. The first look also closes a notice an earlier run of MoltenTerm left open,
// since this run starts under the budget.
func (w *overBudgetWatcher) look() {
	count := w.env.Count()
	w.lock.Lock()
	first := !w.seen
	unchanged := w.seen && count == w.last
	w.seen, w.last = true, count
	w.lock.Unlock()
	if unchanged {
		return
	}
	view := w.env.View()
	ctx, cancel := context.WithTimeout(context.Background(), agentsOverTimeout)
	defer cancel()
	crossing := w.watch.Look(view)
	switch {
	case crossing == resources.CrossUp:
		if err := w.env.Publish(ctx, agentsOverNotice(view)); err != nil {
			log.Printf("molten: telling the agents are over the budget: %v\n", err)
		}
	case crossing == resources.CrossDown || first:
		if err := w.env.Resolve(ctx, AgentsOverNoticeKey); err != nil {
			log.Printf("molten: closing the agents' budget notice: %v\n", err)
		}
	}
}

// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"fmt"
	"math/rand"
	"slices"
	"strings"
	"testing"
	"time"
)

// #3250: random sequences of dialogs, Escapes, interruptions written at once or late, and hooks, on the test's own clock. Two
// things hold in each: a dialog that is open stays in flight, and once the last one is interrupted, nothing does.

const (
	playSeeds = 1000
	playSteps = 25
)

type interruptPlay struct {
	*interruptedGate
	rand *rand.Rand
	log  []string
	// open: the calls whose dialogs are on the screen. unwritten: an Escape closed them, and its record is still to come.
	open      []string
	asked     int
	unwritten bool
	interrupt time.Time
}

func (p *interruptPlay) note(format string, args ...any) {
	p.log = append(p.log, fmt.Sprintf("%d ", p.r.Now().UnixMilli()%1_000_000)+fmt.Sprintf(format, args...))
}

func (p *interruptPlay) flying() []string {
	p.s.gate.RequestInFlight("block-1")
	p.s.gate.lock.Lock()
	defer p.s.gate.lock.Unlock()
	f := p.s.gate.flights["block-1"]
	if f == nil {
		return nil
	}
	var calls []string
	for _, e := range f.entries {
		calls = append(calls, e.call)
	}
	return calls
}

func (p *interruptPlay) asks() {
	if p.rand.Intn(3) == 0 && !p.unwritten && len(p.open) == 0 {
		p.note("a prompt")
		p.write("Now the receipts")
		p.prompt()
	}
	p.asked++
	command := fmt.Sprintf("make part-%d", p.asked)
	p.note("dialog %s", command)
	req := besideRequest(command)
	req.ToolCall, req.HoldMs = callOf(command), 0
	p.answerNow(req)
	p.open = append(p.open, command)
	if p.rand.Intn(3) > 0 {
		p.note("its wait is reported")
		p.waits()
	}
}

// escape types the key as the terminal does, without letting the states read the transcript.
func (p *interruptPlay) escape() {
	p.r.Input("block-1", []byte("\x1b"))
	p.s.gate.SettleBlock("block-1")
}

func (p *interruptPlay) writesInterruption() {
	p.note("the interruption is written")
	p.unwritten = false
	p.writeAt(p.path, interruptedForTool, p.interrupt)
}

func (p *interruptPlay) step() {
	switch k := p.rand.Intn(12); {
	case k < 3:
		p.asks()
	case k < 5 && len(p.open) > 0 && !p.unwritten:
		p.note("Escape closes %v", p.open)
		p.escape()
		p.open, p.unwritten = nil, true
		p.interrupt = p.r.Now().Add(time.Millisecond)
		p.pass(time.Millisecond)
		if p.rand.Intn(2) == 0 {
			p.writesInterruption()
		}
		if p.rand.Intn(3) == 0 {
			p.pass(time.Millisecond)
			p.note("Escape again")
			p.escape()
		}
	case k < 7:
		p.note("a tool beside them ends")
		p.toolEnd("ls")
	case k == 7 && p.unwritten:
		p.writesInterruption()
	case k == 8 && len(p.open) > 0 && !p.unwritten:
		p.note("%s is allowed and ends", p.open[0])
		p.toolEnd(p.open[0])
		p.open = p.open[1:]
	default:
		p.pass(time.Duration(1+p.rand.Intn(1400)) * time.Millisecond)
		p.s.gate.SettleBlock("block-1")
	}
}

func (p *interruptPlay) play(seed int) {
	for range playSteps {
		p.step()
		flying := p.flying()
		for _, command := range p.open {
			if !slices.Contains(flying, callOf(command)) {
				p.t.Fatalf("seed %d: %s is open and not in flight\n%s", seed, command, strings.Join(p.log, "\n"))
			}
		}
	}
	if p.unwritten {
		p.writesInterruption()
	}
	p.pass(1500 * time.Millisecond)
	p.note("the last Escape")
	p.escape()
	p.pass(time.Millisecond)
	p.refused()
	for range 3 {
		p.tick()
	}
	if p.inFlight() {
		p.t.Fatalf("seed %d: no dialog is open and %v is in flight\n%s", seed, p.flying(), strings.Join(p.log, "\n"))
	}
}

func TestStatesRandomInterruptions(t *testing.T) {
	t.Parallel()
	for group := range 10 {
		t.Run(fmt.Sprintf("group %d", group), func(t *testing.T) {
			t.Parallel()
			for seed := group; seed < playSeeds; seed += 10 {
				p := &interruptPlay{interruptedGate: makeInterruptedGate(t), rand: rand.New(rand.NewSource(int64(seed)))}
				p.prompt()
				p.play(seed)
			}
		})
	}
}

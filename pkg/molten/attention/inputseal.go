// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// Every input that reaches a terminal goes through blockcontroller.SendInput, which asks this gate first (#3108). At its
// orderly stop wavesrv seals the gate: the inputs being delivered finish and are seen by the observers, and every later one
// is refused. What the observers saw is then the whole of what a terminal received, and what wavesrv writes about it as it
// stops (brokksession's clean mark) stays true until the next start, since no input can reach a terminal while wavesrv is
// down.

type inputGate struct {
	lock   sync.RWMutex
	sealed bool
}

var terminalInputGate = &inputGate{}

func (g *inputGate) begin() bool {
	g.lock.RLock()
	if g.sealed {
		g.lock.RUnlock()
		return false
	}
	return true
}

func (g *inputGate) end() {
	g.lock.RUnlock()
}

func (g *inputGate) seal(wait time.Duration) bool {
	done := make(chan struct{})
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:attention:inputseal", recover())
		}()
		defer close(done)
		g.lock.Lock()
		defer g.lock.Unlock()
		g.sealed = true
	}()
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-done:
		return true
	case <-timer.C:
		return false
	}
}

// BeginTerminalInput asks to deliver an input; false when wavesrv stopped accepting any. A caller that got true calls
// EndTerminalInput once the input was delivered (or refused by the terminal).
func BeginTerminalInput() bool {
	return terminalInputGate.begin()
}

func EndTerminalInput() {
	terminalInputGate.end()
}

// SealTerminalInput refuses every input from now on, once the ones being delivered are over. false: they were not over
// within wait, so nothing can be said of what the terminals received.
func SealTerminalInput(wait time.Duration) bool {
	return terminalInputGate.seal(wait)
}

// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobcontroller

import "sync"

// startedSignal is given once, by InitJobController, when its listeners are subscribed: the closing of a block is then
// heard, and ends the job attached to it. A surface that closes terminals at the start (Brokk's sweep, #3108) waits for it:
// a terminal closed before has no listener, and its job's processes would run on with no terminal.
type startedSignal struct {
	once sync.Once
	done chan struct{}
}

func makeStartedSignal() *startedSignal {
	return &startedSignal{done: make(chan struct{})}
}

func (s *startedSignal) give() {
	s.once.Do(func() { close(s.done) })
}

func (s *startedSignal) given() bool {
	select {
	case <-s.done:
		return true
	default:
		return false
	}
}

var started = makeStartedSignal()

// Started tells whether InitJobController ran to its end, so that a block closed from now on ends its job.
func Started() bool {
	return started.given()
}

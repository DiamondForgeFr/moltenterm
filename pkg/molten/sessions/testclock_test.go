// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package sessions

import (
	"sync"
	"testing"
	"time"
)

// testClock is a clock the test moves by hand: a timer fires only when advance passes its time, so a test says how
// long the model waited without waiting.
type testClock struct {
	lock   sync.Mutex
	now    time.Time
	timers []*testTimer
	fired  int
}

type testTimer struct {
	at time.Time
	// every is the period of a ticker, 0 for a one-shot timer.
	every   time.Duration
	c       chan time.Time
	stopped bool
}

func makeTestClock() *testClock {
	return &testClock{now: time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC)}
}

func (c *testClock) Now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.now
}

func (c *testClock) arm(d time.Duration, every time.Duration) *testTimer {
	c.lock.Lock()
	defer c.lock.Unlock()
	t := &testTimer{at: c.now.Add(d), every: every, c: make(chan time.Time, 1)}
	c.timers = append(c.timers, t)
	return t
}

func (c *testClock) After(d time.Duration) <-chan time.Time {
	return c.arm(d, 0).c
}

func (c *testClock) NewTicker(d time.Duration) (<-chan time.Time, func()) {
	t := c.arm(d, d)
	return t.c, func() {
		c.lock.Lock()
		defer c.lock.Unlock()
		t.stopped = true
	}
}

// advance moves the clock forward by d and fires, in order of time, every timer that falls due on the way. A fire that
// finds its channel full is lost, as a real ticker's is.
func (c *testClock) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	end := c.now.Add(d)
	for {
		var next *testTimer
		for _, t := range c.timers {
			if t.stopped || t.at.After(end) {
				continue
			}
			if next == nil || t.at.Before(next.at) {
				next = t
			}
		}
		if next == nil {
			break
		}
		c.now = next.at
		c.fired++
		select {
		case next.c <- next.at:
		default:
		}
		if next.every > 0 {
			next.at = next.at.Add(next.every)
		} else {
			next.stopped = true
		}
	}
	c.now = end
}

func (c *testClock) firedCount() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.fired
}

// waiting counts the timers armed and not fired yet: the ticker, and the wait of a trigger being merged.
func (c *testClock) waiting() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	n := 0
	for _, t := range c.timers {
		if !t.stopped {
			n++
		}
	}
	return n
}

// eventually polls cond until it holds. The deadline only bounds a failing run.
func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("never happened: %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

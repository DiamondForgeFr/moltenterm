// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package sessions

import (
	"context"
	"log"
	"reflect"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	// Events close together (a tab closing sends several) make one build.
	triggerCoalesce = 300 * time.Millisecond
	// Events rebuild the list. This tick only bounds how long goes unseen what raises none: a session no pane shows
	// exiting, its last output, its processes. A build costs a database read, a stat per session and a read of the
	// process table, so an idle wavesrv builds twice a minute.
	safetyTick = 30 * time.Second
	// Builds caused by events are at least this far apart (a burst of meta updates while a shell changes folder).
	minBuildInterval = time.Second
	// A last output that moved less than this is not news: the view shows ages by the minute.
	outputSlack = 30 * time.Second
)

// clock is the time Run waits on; the tests drive their own.
type clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
	// NewTicker returns the channel of the ticks and the function that stops them.
	NewTicker(d time.Duration) (<-chan time.Time, func())
}

type systemClock struct{}

func (systemClock) Now() time.Time {
	return time.Now()
}

func (systemClock) After(d time.Duration) <-chan time.Time {
	return time.After(d)
}

func (systemClock) NewTicker(d time.Duration) (<-chan time.Time, func()) {
	ticker := time.NewTicker(d)
	return ticker.C, ticker.Stop
}

// Model keeps the last list. A build reads everything again (one database read, one read of the process table);
// the list is published only when it changed, with a version that only grows, so a window that took a snapshot
// while an event travelled keeps the newer one.
type Model struct {
	// buildLock serializes builds, so two publishes never go out of order.
	buildLock sync.Mutex
	lock      sync.Mutex
	data      molten.DurableSessionsData
	built     bool

	build    func() (molten.DurableSessionsData, error)
	publish  func(molten.DurableSessionsData)
	trigger  chan struct{}
	clock    clock
	coalesce time.Duration
	tick     time.Duration
	minGap   time.Duration
}

func MakeModel(build func() (molten.DurableSessionsData, error), publish func(molten.DurableSessionsData)) *Model {
	return &Model{
		build:    build,
		publish:  publish,
		trigger:  make(chan struct{}, 1),
		clock:    systemClock{},
		coalesce: triggerCoalesce,
		tick:     safetyTick,
		minGap:   minBuildInterval,
	}
}

func (m *Model) current() (molten.DurableSessionsData, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	return m.data, m.built
}

// sameSessions compares two lists, last outputs within outputSlack of each other counting as equal: a terminal
// printing would otherwise make every tick publish the whole list to every window.
func sameSessions(a []molten.DurableSession, b []molten.DurableSession) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		x, y := a[i], b[i]
		diff := x.LastOutputAt - y.LastOutputAt
		if diff < 0 {
			diff = -diff
		}
		if diff >= outputSlack.Milliseconds() {
			return false
		}
		x.LastOutputAt, y.LastOutputAt = 0, 0
		if !reflect.DeepEqual(x, y) {
			return false
		}
	}
	return true
}

// store keeps the new list and reports whether it differs from the last one (the version aside).
func (m *Model) store(next molten.DurableSessionsData) (molten.DurableSessionsData, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if m.built && m.data.RunningAgents == next.RunningAgents && sameSessions(m.data.Sessions, next.Sessions) {
		return m.data, false
	}
	next.Version = m.data.Version + 1
	m.data = next
	m.built = true
	return next, true
}

// Rebuild builds the list now and publishes it when it changed.
func (m *Model) Rebuild() (molten.DurableSessionsData, error) {
	m.buildLock.Lock()
	defer m.buildLock.Unlock()
	next, err := m.build()
	if err != nil {
		data, _ := m.current()
		return data, err
	}
	data, changed := m.store(next)
	if changed && m.publish != nil {
		m.publish(data)
	}
	return data, nil
}

// Snapshot is the last list; the first call builds it.
func (m *Model) Snapshot() (molten.DurableSessionsData, error) {
	if data, built := m.current(); built {
		return data, nil
	}
	return m.Rebuild()
}

// Trigger asks for a build soon; triggers within the coalescing window make one.
func (m *Model) Trigger() {
	select {
	case m.trigger <- struct{}{}:
	default:
	}
}

func (m *Model) rebuildLogged() {
	if _, err := m.Rebuild(); err != nil {
		log.Printf("molten: sessions not built: %v\n", err)
	}
}

// Run builds on triggers and on the safety tick until ctx ends.
func (m *Model) Run(ctx context.Context) {
	defer func() {
		panichandler.PanicHandler("molten:sessions:run", recover())
	}()
	ticks, stopTicks := m.clock.NewTicker(m.tick)
	defer stopTicks()
	var last time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticks:
			m.rebuildLogged()
			last = m.clock.Now()
		case <-m.trigger:
			wait := max(m.coalesce, m.minGap-m.clock.Now().Sub(last))
			select {
			case <-ctx.Done():
				return
			case <-m.clock.After(wait):
			}
			// Triggers that came during the wait are covered by this build.
			select {
			case <-m.trigger:
			default:
			}
			m.rebuildLogged()
			last = m.clock.Now()
		}
	}
}

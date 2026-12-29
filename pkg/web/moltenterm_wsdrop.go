// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package web

import (
	"log"
	"sync"
	"time"
)

// Chromium drops every open connection of its renderers, local ones included, without a close frame when the
// computer's network changes (ERR_NETWORK_CHANGED: an address change, a Wi-Fi or VPN switch, a wake from sleep).
// Each tab's WSControl reconnects within milliseconds with the same stableid, so the 1006 that ends its old socket is
// no fault. A drop is held for wsDropGracePeriod: a connection of the same stableid within it turns it into one
// "ReadPump dropped … reconnected" line, and only a drop nobody comes back for is logged as "ReadPump error".
const wsDropGracePeriod = 30 * time.Second

var globalWsDrops = makeWsDropTracker(wsDropGracePeriod, startRealDropTimer)

// Returns the function that stops the timer, true when it stopped it before it fired.
type wsDropTimerStarter func(d time.Duration, fire func()) func() bool

func startRealDropTimer(d time.Duration, fire func()) func() bool {
	return time.AfterFunc(d, fire).Stop
}

type wsPendingDrop struct {
	routeId string
	err     error
	at      time.Time
	stop    func() bool
}

// The drops are counted per stableid, oldest first: one tab can have two live views (two windows), and one view
// coming back must not hide the other view's lost socket.
type wsDropTracker struct {
	lock       sync.Mutex
	grace      time.Duration
	startTimer wsDropTimerStarter
	now        func() time.Time
	pending    map[string][]*wsPendingDrop
}

func makeWsDropTracker(grace time.Duration, startTimer wsDropTimerStarter) *wsDropTracker {
	return &wsDropTracker{
		grace:      grace,
		startTimer: startTimer,
		now:        time.Now,
		pending:    map[string][]*wsPendingDrop{},
	}
}

func (dt *wsDropTracker) dropped(stableId string, err error) {
	dt.lock.Lock()
	defer dt.lock.Unlock()
	drop := &wsPendingDrop{routeId: stableId, err: err, at: dt.now()}
	dt.pending[stableId] = append(dt.pending[stableId], drop)
	// The timer is started under the lock, so its callback, which takes the lock too, always finds drop.stop set.
	drop.stop = dt.startTimer(dt.grace, func() { dt.expire(stableId, drop) })
}

// #3056: the tab's new socket can be up before the read of its old one ends (the old one is dead on the network, its
// read only notices later), so connected() found nothing to match and the 1006 would wait for a reconnection that
// already happened. A 1006 whose stableid holds a newer connection, registered within the grace period, is a
// recovered drop at once. The age bound keeps a second live view (registered long before) from hiding this view's
// loss. GlobalLock is held across the check and dropped(), and HandleWsInternal calls connected() after registerConn,
// so a reconnection racing this drop is seen by one side or the other.
func holdOrRecoverDrop(stableId string, connId string, err error, dt *wsDropTracker) {
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	if hasNewerConnLocked(stableId, connId, dt.now().Add(-dt.grace)) {
		log.Printf("[websocket] ReadPump dropped (%s), already reconnected: %v\n", stableId, err)
		return
	}
	dt.dropped(stableId, err)
}

func hasNewerConnLocked(stableId string, connId string, since time.Time) bool {
	cur := RouteToConnMap[stableId]
	if cur == nil || connId == "" || cur.ConnId == connId {
		return false
	}
	return !cur.RegisteredAt.Before(since)
}

func (dt *wsDropTracker) connected(stableId string) {
	drop := dt.takeOldest(stableId)
	if drop == nil {
		return
	}
	log.Printf("[websocket] ReadPump dropped (%s), reconnected in %d ms: %v\n", drop.routeId, dt.now().Sub(drop.at).Milliseconds(), drop.err)
}

func (dt *wsDropTracker) takeOldest(stableId string) *wsPendingDrop {
	dt.lock.Lock()
	defer dt.lock.Unlock()
	drops := dt.pending[stableId]
	if len(drops) == 0 {
		return nil
	}
	drop := drops[0]
	dt.setPendingLocked(stableId, drops[1:])
	drop.stop()
	return drop
}

func (dt *wsDropTracker) expire(stableId string, drop *wsPendingDrop) {
	if !dt.remove(stableId, drop) {
		return
	}
	log.Printf("[websocket] ReadPump error (%s): %v\n", drop.routeId, drop.err)
}

// False when a reconnection took the drop first: its timer fired while connected held the lock.
func (dt *wsDropTracker) remove(stableId string, drop *wsPendingDrop) bool {
	dt.lock.Lock()
	defer dt.lock.Unlock()
	drops := dt.pending[stableId]
	for i, d := range drops {
		if d != drop {
			continue
		}
		rest := make([]*wsPendingDrop, 0, len(drops)-1)
		rest = append(rest, drops[:i]...)
		rest = append(rest, drops[i+1:]...)
		dt.setPendingLocked(stableId, rest)
		return true
	}
	return false
}

func (dt *wsDropTracker) setPendingLocked(stableId string, drops []*wsPendingDrop) {
	if len(drops) == 0 {
		delete(dt.pending, stableId)
		return
	}
	dt.pending[stableId] = drops
}

func (dt *wsDropTracker) pendingCount(stableId string) int {
	dt.lock.Lock()
	defer dt.lock.Unlock()
	return len(dt.pending[stableId])
}

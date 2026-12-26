// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import "sync"

// blockWatches tells the callers that wait for a terminal's agent that something about it changed: the state, the run, what
// its sub-agents work on. A call is told once per publication of the block, and a change nobody had waited for yet is kept,
// so that no change between two waits is lost.
type blockWatches struct {
	lock    sync.Mutex
	watches map[string]map[*blockWatch]bool
}

type blockWatch struct {
	changed chan struct{}
}

// watch starts telling the caller when the agent of blockId changes: the channel holds at most one pending change. stop lets
// the watch go.
func (w *blockWatches) watch(blockId string) (<-chan struct{}, func()) {
	watch := &blockWatch{changed: make(chan struct{}, 1)}
	w.lock.Lock()
	defer w.lock.Unlock()
	if w.watches == nil {
		w.watches = map[string]map[*blockWatch]bool{}
	}
	if w.watches[blockId] == nil {
		w.watches[blockId] = map[*blockWatch]bool{}
	}
	w.watches[blockId][watch] = true
	return watch.changed, func() { w.stop(blockId, watch) }
}

func (w *blockWatches) stop(blockId string, watch *blockWatch) {
	w.lock.Lock()
	defer w.lock.Unlock()
	delete(w.watches[blockId], watch)
	if len(w.watches[blockId]) == 0 {
		delete(w.watches, blockId)
	}
}

func (w *blockWatches) notify(blockId string) {
	w.lock.Lock()
	defer w.lock.Unlock()
	for watch := range w.watches[blockId] {
		select {
		case watch.changed <- struct{}{}:
		default:
		}
	}
}

// WatchAgentState tells the caller each time the agent of a terminal changes (its state, its run, its sub-agents' work),
// for the ones that wait for it to come to rest (Brokk's sessions left, #3108). The channel keeps one change not read yet;
// stop lets the watch go.
func WatchAgentState(blockId string) (<-chan struct{}, func()) {
	return defaultAgentStates.watches.watch(blockId)
}

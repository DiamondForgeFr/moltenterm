// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"slices"
	"sync"
)

const (
	// maxOps bounds the operations the engine remembers: a caller gives one Op to the entries of a paste or a drop, which
	// are over in a moment, and the oldest one is forgotten when this many are known.
	maxOps = 128
	// maxOpNames bounds the names one operation remembers. Past it the operation stops recording, which only makes it
	// forget some names: a name it forgot is treated as any other name that is taken.
	maxOpNames = 100000
)

// opNames remembers, for each operation, the paths its entries wrote, so that a later entry of the same operation never
// replaces one of them: when two entries of a paste have the same name (Readme.md and README.md, one folder's file and
// another's), replace would let the second erase the first, whose source a move has already removed.
//
// The paths are kept as they were written and grouped by their folded form, which is only a hint of which names the
// destination may take for one (Engine.heldByOp has the last word, by the file each name reaches).
type opNames struct {
	mu    sync.Mutex
	ops   map[string]*opState
	clock uint64
}

type opState struct {
	names map[string][]string
	count int
	used  uint64
}

func makeOpNames() *opNames {
	return &opNames{ops: map[string]*opState{}}
}

// candidates are the paths of the operation that fold to the same name as path (compared without case, in Unicode form
// C): the names the destination may take for the one that is asked.
func (o *opNames) candidates(op string, path string) []string {
	if op == "" {
		return nil
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	state := o.ops[op]
	if state == nil {
		return nil
	}
	return append([]string(nil), state.names[foldPath(path)]...)
}

func (o *opNames) record(op string, path string) {
	if op == "" || path == "" {
		return
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.clock++
	state := o.ops[op]
	if state == nil {
		if len(o.ops) >= maxOps {
			o.forgetOldest()
		}
		state = &opState{names: map[string][]string{}}
		o.ops[op] = state
	}
	state.used = o.clock
	key := foldPath(path)
	if slices.Contains(state.names[key], path) || state.count >= maxOpNames {
		return
	}
	state.names[key] = append(state.names[key], path)
	state.count++
}

func (o *opNames) forgetOldest() {
	oldest, found := "", false
	for op, state := range o.ops {
		if !found || state.used < o.ops[oldest].used {
			oldest, found = op, true
		}
	}
	if found {
		delete(o.ops, oldest)
	}
}

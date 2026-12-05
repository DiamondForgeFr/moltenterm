// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package perfcounters is what the performance harness reads of wavesrv's own work, next to the programs
// pkg/molten/spawns counts (#2856): how often the process table was read, how many transcript bytes were read, how many
// snapshots were published and how big they were. A counter is a name and a number that only grows, so the harness reads
// it twice and divides the difference by the time between.
//
// The package counts nothing by itself. A part adds its own counts (Add, CountPublish), or hands over a reader of the
// counts it already keeps (UseProvider): the shared process table and the shared transcript readers keep theirs, and
// register them from pkg/blockcontroller, where the parts that cannot import each other are wired.
package perfcounters

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// must match scripts/perf/lib/counters.mjs
const (
	RouteId         = "molten:perf"
	CountersCommand = "moltenperfcounters"

	// SizesEnv asks for the size of what is published: measuring it encodes each snapshot a second time, which an app
	// nobody measures must not pay.
	SizesEnv = "MOLTENTERM_PERF_SIZES"

	// The Mission collector's snapshots, sent to the windows (pkg/molten/mission).
	MissionPrefix       = "mission"
	MissionPublishes    = MissionPrefix + ".publishes"
	MissionPublishBytes = MissionPrefix + ".publishbytes"
)

type Stats struct {
	// Since is when the counting started (wavesrv's start), in Unix milliseconds.
	Since int64 `json:"since"`
	At    int64 `json:"at"`
	// Sizes says whether the sizes of what is published were measured: when false, the "bytes" counters are absent.
	Sizes  bool             `json:"sizes"`
	Counts map[string]int64 `json:"counts"`
}

var lock sync.Mutex
var counts = map[string]int64{}
var providers = map[string]func() map[string]int64{}
var since = time.Now()
var sizes = os.Getenv(SizesEnv) == "1"

// Add counts n more of the named counter.
func Add(name string, n int64) {
	if n <= 0 {
		return
	}
	lock.Lock()
	defer lock.Unlock()
	counts[name] += n
}

// CountPublish counts one publication of an event named prefix, and its encoded size when sizes are measured.
func CountPublish(prefix string, data any) {
	Add(prefix+".publishes", 1)
	if !sizesMeasured() {
		return
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return
	}
	Add(prefix+".publishbytes", int64(len(encoded)))
}

func sizesMeasured() bool {
	lock.Lock()
	defer lock.Unlock()
	return sizes
}

// UseProvider registers the reader of counts a part keeps itself, under its own id (a second registration of the same
// id replaces the first). Its names must not repeat another's: on a clash the provider's value wins.
func UseProvider(id string, read func() map[string]int64) {
	lock.Lock()
	defer lock.Unlock()
	providers[id] = read
}

func providerList() []func() map[string]int64 {
	lock.Lock()
	defer lock.Unlock()
	rtn := make([]func() map[string]int64, 0, len(providers))
	for _, read := range providers {
		rtn = append(rtn, read)
	}
	return rtn
}

func ownCounts() (map[string]int64, int64, bool) {
	lock.Lock()
	defer lock.Unlock()
	rtn := make(map[string]int64, len(counts))
	for name, n := range counts {
		rtn[name] = n
	}
	return rtn, since.UnixMilli(), sizes
}

// Snapshot reads every counter. The providers run outside the lock: they take their own.
func Snapshot() Stats {
	own, start, measured := ownCounts()
	rtn := Stats{Since: start, At: time.Now().UnixMilli(), Sizes: measured, Counts: own}
	for _, read := range providerList() {
		for name, n := range read() {
			rtn.Counts[name] = n
		}
	}
	return rtn
}

// Reset clears the counts and the providers, and sets whether sizes are measured (tests).
func Reset(measureSizes bool) {
	lock.Lock()
	defer lock.Unlock()
	counts = map[string]int64{}
	providers = map[string]func() map[string]int64{}
	since = time.Now()
	sizes = measureSizes
}

type routeLink struct{}

// route: the counters are read by MoltenTerm's own surfaces only (a window, Electron main), as the performance harness
// does from a page; an agent or a remote host reads nothing.
func (l *routeLink) route() localroute.Route {
	return localroute.Route{
		Id:     RouteId,
		Policy: localroute.Policy{Default: localroute.AllowUi},
		Handler: func(_ context.Context, command string, _ localroute.Caller, _ any) (any, error) {
			if command != CountersCommand {
				return nil, fmt.Errorf("unknown perf command %q", command)
			}
			return Snapshot(), nil
		},
	}
}

var startOnce sync.Once

// StartRoute registers the route; wavesrv calls it once, with Mission Control.
func StartRoute() {
	startOnce.Do(func() {
		if _, err := localroute.Register(wshutil.DefaultRouter, (&routeLink{}).route()); err != nil {
			log.Printf("molten: perf counters route not started: %v\n", err)
		}
	})
}

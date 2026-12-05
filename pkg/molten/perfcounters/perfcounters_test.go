// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package perfcounters

import (
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
)

// The package keeps process-wide counts, so its tests run one after the other.

type snapshotLike struct {
	Name string `json:"name"`
	Rows []int  `json:"rows"`
}

func TestAddCountsAndIgnoresWhatIsNotACount(t *testing.T) {
	Reset(false)
	Add("a", 2)
	Add("a", 3)
	Add("a", 0)
	Add("a", -4)
	Add("b", 1)
	got := Snapshot()
	if got.Counts["a"] != 5 || got.Counts["b"] != 1 || len(got.Counts) != 2 {
		t.Fatalf("counts: %+v", got.Counts)
	}
	if got.Since == 0 || got.At < got.Since {
		t.Fatalf("times: since %d at %d", got.Since, got.At)
	}
}

func TestSnapshotIsACopy(t *testing.T) {
	Reset(false)
	Add("a", 1)
	first := Snapshot()
	first.Counts["a"] = 99
	Add("a", 1)
	if got := Snapshot().Counts["a"]; got != 2 {
		t.Fatalf("a snapshot changed the counts: %d", got)
	}
}

func TestPublishesAreCountedAndTheirSizesOnlyWhenAsked(t *testing.T) {
	data := snapshotLike{Name: "snap", Rows: []int{1, 2, 3}}
	encoded := `{"name":"snap","rows":[1,2,3]}`

	Reset(false)
	CountPublish(MissionPrefix, data)
	CountPublish(MissionPrefix, data)
	got := Snapshot()
	if got.Sizes || got.Counts[MissionPublishes] != 2 {
		t.Fatalf("without sizes: %+v", got)
	}
	if _, ok := got.Counts[MissionPublishBytes]; ok {
		t.Fatalf("a size was measured without being asked: %+v", got.Counts)
	}

	Reset(true)
	CountPublish(MissionPrefix, data)
	CountPublish(MissionPrefix, data)
	got = Snapshot()
	if !got.Sizes || got.Counts[MissionPublishes] != 2 || got.Counts[MissionPublishBytes] != int64(2*len(encoded)) {
		t.Fatalf("with sizes: %+v (one publication is %d bytes)", got, len(encoded))
	}
}

func TestAPublicationThatCannotBeEncodedIsStillCounted(t *testing.T) {
	Reset(true)
	CountPublish(MissionPrefix, make(chan int))
	got := Snapshot()
	if got.Counts[MissionPublishes] != 1 {
		t.Fatalf("publishes: %+v", got.Counts)
	}
	if _, ok := got.Counts[MissionPublishBytes]; ok {
		t.Fatalf("a size came out of what cannot be encoded: %+v", got.Counts)
	}
}

func TestProvidersAddTheirCountsAndTheLastOfAnIdWins(t *testing.T) {
	Reset(false)
	Add("own", 1)
	UseProvider("table", func() map[string]int64 { return map[string]int64{"proctree.reads": 4} })
	UseProvider("table", func() map[string]int64 { return map[string]int64{"proctree.reads": 7, "proctree.lastminute": 2} })
	UseProvider("files", func() map[string]int64 { return map[string]int64{"transcript.bytes": 100} })
	got := Snapshot().Counts
	want := map[string]int64{"own": 1, "proctree.reads": 7, "proctree.lastminute": 2, "transcript.bytes": 100}
	if len(got) != len(want) {
		t.Fatalf("counts: %+v, want %+v", got, want)
	}
	for name, n := range want {
		if got[name] != n {
			t.Fatalf("%s is %d, want %d (%+v)", name, got[name], n, got)
		}
	}
}

func TestAProviderMayReadTheCountersItself(t *testing.T) {
	Reset(false)
	UseProvider("reader", func() map[string]int64 {
		Add("seen", 1)
		return map[string]int64{"x": 1}
	})
	if got := Snapshot().Counts; got["x"] != 1 {
		t.Fatalf("counts: %+v", got)
	}
}

func routeEnv(t *testing.T) (*routetest.Env, *localroute.Link) {
	t.Helper()
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, (&routeLink{}).route())
	if err != nil {
		t.Fatal(err)
	}
	return e, link
}

func TestRouteAnswersTheWindowsAndElectronAndNobodyElse(t *testing.T) {
	Reset(false)
	Add("a", 3)
	e, link := routeEnv(t)
	for _, from := range []routetest.From{e.Window(), e.Electron()} {
		data, errStr := routetest.Ask(t, link, from, CountersCommand, nil)
		if errStr != "" {
			t.Fatalf("%s: %s", from.Name, errStr)
		}
		var got Stats
		if err := utilfn.ReUnmarshal(&got, data); err != nil || got.Counts["a"] != 3 {
			t.Fatalf("%s read %+v (%v)", from.Name, got, err)
		}
	}
	routetest.MustRefuse(t, link, append([]routetest.From{e.Terminal()}, e.Forged()...), CountersCommand, nil)
}

func TestRouteRefusesAnotherCommand(t *testing.T) {
	Reset(false)
	e, link := routeEnv(t)
	if _, errStr := routetest.Ask(t, link, e.Window(), "moltenperfreset", nil); !strings.Contains(errStr, "unknown perf command") {
		t.Fatalf("answer: %q", errStr)
	}
}

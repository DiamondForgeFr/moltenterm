// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
)

// #2766: the JSON of a View is the contract of `molten resources --json`. The tickets after this one add rows to its lists
// and never change what a field means: a field named here is a field the next tickets read.

func keysOf(object map[string]any) []string {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func decodeObject(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var object map[string]any
	if err := json.Unmarshal(raw, &object); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return object
}

func TestTheJsonOfAViewKeepsItsShape(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	m.PerfCores, m.Load1, m.Load5, m.PerCore, m.CpuBusy = 8, ptr(7.8), ptr(6.1), ptr(0.78), ptr(0.71)
	m.MemAvailable, m.SwapUsed, m.CpuPressure = ptr(28*GiB), ptr(int64(0)), ptr(12.5)
	view := Budget(Inputs{At: 1764673200000, Machine: m, Agents: AgentSample{Working: 4, Measured: 2, Mem: 8 * GiB, PerAgentMem: 4 * GiB}})
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	top := decodeObject(t, raw)
	if got, want := keysOf(top), []string{"advice", "agents", "at", "disk", "machine", "reserve", "settings", "slots"}; !slices.Equal(got, want) {
		t.Errorf("the view's fields: %v, want %v", got, want)
	}
	groups := map[string][]string{
		"machine":  {"cores", "cpubusy", "cpupressure", "known", "load1", "load5", "loaded", "memavailable", "memtotal", "percore", "perfcores", "pressure", "swapused", "system"},
		"reserve":  {"cores", "mem"},
		"slots":    {"ceiling", "holders", "inuse", "max", "open", "outside", "queued", "small", "threads", "width"},
		"agents":   {"available", "max", "measured", "mem", "permem", "permemfrom", "perslot", "perslotfrom", "working"},
		"settings": {"agents", "freeidle", "reservecores", "reservemem", "slots"},
		"disk":     {"low"},
	}
	for group, want := range groups {
		if got := keysOf(top[group].(map[string]any)); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", group, got, want)
		}
	}
	for _, name := range []string{"holders", "queued", "outside", "width"} {
		if rows, ok := top["slots"].(map[string]any)[name].([]any); !ok || len(rows) != 0 {
			t.Errorf("slots.%s is an empty list, never null: %v", name, top["slots"].(map[string]any)[name])
		}
	}
	for name, setting := range top["settings"].(map[string]any) {
		if got, want := keysOf(setting.(map[string]any)), []string{"auto", "set", "value"}; !slices.Equal(got, want) {
			t.Errorf("settings.%s: %v, want %v", name, got, want)
		}
	}
	if !strings.Contains(string(raw), `"at":1764673200000`) {
		t.Errorf("the time is in unix milliseconds: %s", raw)
	}
}

// What the system does not give is absent from the JSON; what is always told is always there.
func TestTheJsonOfAnUnreadableComputerKeepsWhatIsAlwaysTold(t *testing.T) {
	t.Parallel()
	view := Budget(Inputs{Machine: Machine{System: "test", Cores: 4, PerfCores: 4, Pressure: PressureUnknown}})
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	machine := decodeObject(t, raw)["machine"].(map[string]any)
	if got, want := keysOf(machine), []string{"cores", "known", "loaded", "perfcores", "pressure", "system"}; !slices.Equal(got, want) {
		t.Errorf("an unreadable computer tells only what it knows: %v, want %v", got, want)
	}
	if machine["pressure"] != PressureUnknown || machine["known"] != false {
		t.Errorf("unknown is said, not guessed: %v", machine)
	}
	agents := decodeObject(t, raw)["agents"].(map[string]any)
	if _, has := agents["mem"]; has {
		t.Errorf("no agent measured, no memory told: %v", agents)
	}
}

func TestAViewSurvivesItsJson(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	m.Load1, m.CpuBusy, m.MemAvailable = ptr(7.8), ptr(0.5), ptr(30*GiB)
	m.Loaded = true
	view := Budget(Inputs{
		At:      1764673200000,
		Machine: m,
		Agents:  AgentSample{Working: 2, Measured: 2, Mem: 4 * GiB, PerAgentMem: 2 * GiB},
		Heavy: HeavyWork{
			Holders: []HeavyRun{{Id: "s7", Agent: "Hilda", Ticket: 2758, Kind: "vitest", Branch: "fix/2758-x", Since: 1764672960000, Cores: 2.9, Mem: 2 * GiB}},
			Queued:  []HeavyRun{{Agent: "Sven", Ticket: 2761, Kind: "gotest", Position: 1, Since: 1764673000000}},
			Outside: []HeavyRun{{Agent: "Ingrid", Ticket: 2770, Kind: "build", Cores: 1.6}},
		},
	})
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	var back View
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(view, back) {
		t.Errorf("a view answered over the route is the view:\n got %+v\nwant %+v", back, view)
	}
}

// The lowercase rule of the project (no underscore, no capital in a field name), checked on every field of the contract.
func TestEveryFieldNameIsLowercaseWithoutUnderscore(t *testing.T) {
	t.Parallel()
	var walk func(rt reflect.Type)
	seen := map[reflect.Type]bool{}
	walk = func(rt reflect.Type) {
		for rt.Kind() == reflect.Pointer || rt.Kind() == reflect.Slice {
			rt = rt.Elem()
		}
		if rt.Kind() != reflect.Struct || seen[rt] {
			return
		}
		seen[rt] = true
		for i := 0; i < rt.NumField(); i++ {
			field := rt.Field(i)
			name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
			if name == "" || name != strings.ToLower(name) || strings.Contains(name, "_") {
				t.Errorf("%s.%s: json name %q", rt.Name(), field.Name, name)
			}
			walk(field.Type)
		}
	}
	walk(reflect.TypeOf(View{}))
	if len(seen) < 6 {
		t.Errorf("the walk reached %d types, the view has more", len(seen))
	}
}

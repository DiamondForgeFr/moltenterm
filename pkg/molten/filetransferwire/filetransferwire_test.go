// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransferwire

import (
	"context"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/molten/paralleltest"
)

// A deadline only bounds a failing run: the tests wait for the signal they expect.
const waitLimit = time.Minute

func TestEveryTestRunsInParallelOrSaysWhy(t *testing.T) {
	t.Parallel()
	paralleltest.EveryTestChoosesParallelism(t, nil, nil)
}

func waitDone(t *testing.T, ctx context.Context, what string) {
	t.Helper()
	select {
	case <-ctx.Done():
	case <-time.After(waitLimit):
		t.Fatalf("%s: the context did not end", what)
	}
}

func TestACallerThatCancelsEndsTheWork(t *testing.T) {
	t.Parallel()
	var canceled atomic.Bool
	ctx, stop := withCancelWhen(t.Context(), func(context.Context) bool { return canceled.Load() }, time.Millisecond)
	defer stop()
	if ctx.Err() != nil {
		t.Fatal("the context ended before the caller cancelled")
	}
	canceled.Store(true)
	waitDone(t, ctx, "a cancel flag")
}

func TestTheEndOfTheCallEndsTheWork(t *testing.T) {
	t.Parallel()
	parent, end := context.WithCancel(t.Context())
	ctx, stop := withCancelWhen(parent, func(context.Context) bool { return false }, time.Millisecond)
	defer stop()
	end()
	waitDone(t, ctx, "the call's context")
}

func TestStoppingTheWorkEndsItsPoll(t *testing.T) {
	t.Parallel()
	ctx, stop := WithRpcCancel(t.Context())
	stop()
	waitDone(t, ctx, "stop")
}

func TestTheRegistryRefusesAUsedTokenAndCancelsByToken(t *testing.T) {
	t.Parallel()
	reg := MakeRegistry()
	var cancelled atomic.Int32
	remove, ok := reg.Add("t1", func() { cancelled.Add(1) })
	if !ok {
		t.Fatal("a free token was refused")
	}
	if _, ok := reg.Add("t1", func() {}); ok {
		t.Fatal("a token in flight was given twice")
	}
	if reg.Cancel("other") {
		t.Fatal("a token nobody uses was cancelled")
	}
	if !reg.Cancel("t1") || cancelled.Load() != 1 {
		t.Fatalf("the transfer was not cancelled (%d)", cancelled.Load())
	}
	remove()
	if reg.Cancel("t1") {
		t.Fatal("a finished transfer was cancelled")
	}
	if _, ok := reg.Add("t1", func() {}); !ok {
		t.Fatal("the token was not freed")
	}
}

func TestPathsOfAHostAsItWritesThem(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ goos, in, want string }{
		{"linux", "/home/dev/a b/c.txt", "/home/dev/a b/c.txt"},
		{"darwin", "/Users/dev/C:/x", "/Users/dev/C:/x"},
		{"windows", "/C:/Users/dev/a.txt", `C:\Users\dev\a.txt`},
		{"windows", "C:/Users/dev", `C:\Users\dev`},
		{"windows", "/Users/dev", `\Users\dev`},
	} {
		if got := pathForOS(c.goos, c.in); got != c.want {
			t.Errorf("%s %q: %q, want %q", c.goos, c.in, got, c.want)
		}
	}
}

// Every field of a result reaches the wire: a field added to one and not to the other would be lost silently.
func TestEveryFieldOfAResultReachesTheWire(t *testing.T) {
	t.Parallel()
	res := filetransfer.Result{
		Status: "s", Code: "c", Message: "m", Path: "p", Dest: "d", Method: "me", Merged: true, ClashKind: "ck",
		Files: 1, Folders: 2, Links: 3, Bytes: 4, Skipped: []string{"a"}, SkippedCount: 5, Leftovers: []string{"b"}, LeftoverCount: 6,
		Warnings: []string{"c"}, WarningCount: 7,
	}
	wire := ResultToWire(res)
	rv := reflect.ValueOf(res)
	for i := 0; i < rv.NumField(); i++ {
		if rv.Field(i).IsZero() {
			t.Fatalf("the test sets no value for the field %s", rv.Type().Field(i).Name)
		}
	}
	if wire.Status != "s" || wire.Code != "c" || wire.Message != "m" || wire.Path != "p" || wire.DestPath != "d" || wire.Method != "me" ||
		!wire.Merged || wire.ClashKind != "ck" || wire.Files != 1 || wire.Folders != 2 || wire.Links != 3 || wire.Bytes != 4 ||
		!reflect.DeepEqual(wire.Skipped, []string{"a"}) || wire.SkippedCount != 5 || !reflect.DeepEqual(wire.Leftovers, []string{"b"}) ||
		wire.LeftoverCount != 6 || !reflect.DeepEqual(wire.Warnings, []string{"c"}) || wire.WarningCount != 7 {
		t.Fatalf("%+v", wire)
	}
	if got := reflect.TypeOf(*wire).NumField(); got != rv.NumField() {
		t.Fatalf("the wire result has %d fields and the engine's has %d", got, rv.NumField())
	}
}

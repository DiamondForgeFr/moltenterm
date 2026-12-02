// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package telemetry

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// a fixed instant: the tests never read the wall clock (#2758)
var testNow = time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

func initTEventStore(t *testing.T, maxRows int, batchRows int) {
	t.Helper()
	dataDir := t.TempDir()
	saved := wavebase.DataHome_VarCache
	wavebase.DataHome_VarCache = dataDir
	savedMax, savedBatch, savedReclaim, savedHook := tEventMaxRows, tEventBatchRows, tEventReclaimMinBytes, onTEventBatch
	tEventMaxRows, tEventBatchRows = maxRows, batchRows
	t.Cleanup(func() {
		wavebase.DataHome_VarCache = saved
		tEventMaxRows, tEventBatchRows, tEventReclaimMinBytes, onTEventBatch = savedMax, savedBatch, savedReclaim, savedHook
	})
	if err := os.MkdirAll(filepath.Join(dataDir, wavebase.WaveDBDir), 0700); err != nil {
		t.Fatal(err)
	}
	if err := wstore.InitWStore(); err != nil {
		t.Fatal(err)
	}
}

type testTEvent struct {
	ts        time.Time
	event     string
	panicType string
}

func insertTEvents(t *testing.T, events []testTEvent) {
	t.Helper()
	padding := strings.Repeat("x", 400)
	err := wstore.WithTx(context.Background(), func(tx *wstore.TxWrap) error {
		for _, e := range events {
			props := fmt.Sprintf(`{"action:type":%q}`, padding)
			if e.panicType != "" {
				props = fmt.Sprintf(`{"debug:panictype":%q,"action:type":%q}`, e.panicType, padding)
			}
			tx.Exec(`INSERT INTO db_tevent (uuid, ts, tslocal, event, props) VALUES (?, ?, ?, ?, ?)`,
				uuid.New().String(), e.ts.UnixMilli(), e.ts.Format(time.RFC3339), e.event, props)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func countTEvents(t *testing.T, where string, args ...any) int {
	t.Helper()
	n, err := wstore.WithTxRtn(context.Background(), func(tx *wstore.TxWrap) (int, error) {
		return tx.GetInt(`SELECT count(*) FROM db_tevent WHERE `+where, args...), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func TestPanicInALoopRecordsABoundedNumberOfEvents(t *testing.T) {
	initTEventStore(t, 10000, 2000)
	now := testNow
	l := makePanicLimiter(func() time.Time { return now })
	for i := 0; i < 10000; i++ {
		recordPanicWith(l, "WshRpcProxy.SendRpcMessage:link")
	}
	recordPanicWith(l, "other")
	if n := countTEvents(t, "event = ?", PanicEventName); n != 2 {
		t.Fatalf("10000 panics of one type and 1 of another recorded %d events, want 2", n)
	}

	now = now.Add(PanicRecordInterval)
	recordPanicWith(l, "WshRpcProxy.SendRpcMessage:link")
	if n := countTEvents(t, "event = ?", PanicEventName); n != 3 {
		t.Fatalf("a panic after the interval: %d events, want 3", n)
	}
	held := countTEvents(t, `event = ? AND json_extract(props, '$."debug:paniccount"') = 10000`, PanicEventName)
	if held != 1 {
		t.Fatalf("the event after the interval must carry the 9999 held back and itself")
	}
	first := countTEvents(t, `event = ? AND json_extract(props, '$."debug:paniccount"') = 1`, PanicEventName)
	if first != 2 {
		t.Fatalf("the first panic of each type is recorded at once with a count of 1, got %d", first)
	}
}

func TestPanicLimiterBoundsItsTypes(t *testing.T) {
	now := testNow
	l := makePanicLimiter(func() time.Time { return now })
	recorded := 0
	for i := 0; i < PanicLimiterMaxTypes+50; i++ {
		if _, ok := l.take(fmt.Sprintf("type-%d", i)); ok {
			recorded++
		}
	}
	if len(l.types) > PanicLimiterMaxTypes+1 {
		t.Fatalf("the limiter holds %d types", len(l.types))
	}
	if recorded != PanicLimiterMaxTypes+1 {
		t.Fatalf("%d recorded, want one per type and one for the others", recorded)
	}
}

func TestCleanupOnALargeTableRunsInWindows(t *testing.T) {
	const batch = 50
	initTEventStore(t, 10000, batch)
	var events []testTEvent
	old := testNow.Add(-48 * time.Hour)
	for i := 0; i < 3000; i++ {
		events = append(events, testTEvent{ts: old, event: "app:counts"})
	}
	for i := 0; i < 100; i++ {
		events = append(events, testTEvent{ts: testNow, event: "app:counts"})
	}
	insertTEvents(t, events)

	windows := 0
	onTEventBatch = func(removed int64) {
		windows++
		if removed > batch {
			t.Errorf("one window removed %d rows, more than its %d", removed, batch)
		}
	}
	res, err := MaintainTEvents(context.Background(), testNow)
	if err != nil {
		t.Fatal(err)
	}
	if res.Old != 3000 || res.Flood != 0 || res.OverCap != 0 {
		t.Fatalf("result %+v, want 3000 old", res)
	}
	if windows < 3000/batch {
		t.Fatalf("%d windows for 3000 rows by %d", windows, batch)
	}
	if n := countTEvents(t, "1"); n != 100 {
		t.Fatalf("%d rows left, want the 100 recent", n)
	}
}

func TestCleanupKeepsTheTableUnderItsCap(t *testing.T) {
	initTEventStore(t, 100, 30)
	var events []testTEvent
	for i := 0; i < 350; i++ {
		events = append(events, testTEvent{ts: testNow, event: fmt.Sprintf("app:e%d", i)})
	}
	insertTEvents(t, events)
	res, err := MaintainTEvents(context.Background(), testNow)
	if err != nil {
		t.Fatal(err)
	}
	if res.OverCap != 250 {
		t.Fatalf("result %+v, want 250 over the cap", res)
	}
	if n := countTEvents(t, "1"); n != 100 {
		t.Fatalf("%d rows left, want 100", n)
	}
	if n := countTEvents(t, "event = ?", "app:e349"); n != 1 {
		t.Fatalf("the newest event must stay")
	}
	if n := countTEvents(t, "event = ?", "app:e249"); n != 0 {
		t.Fatalf("an event beyond the cap must go")
	}
}

func TestRepairRemovesTheFloodAndKeepsTheOtherEvents(t *testing.T) {
	initTEventStore(t, 100, 40)
	tEventReclaimMinBytes = 1
	const flood = "WshRpcProxy.SendRpcMessage:link"
	var events []testTEvent
	for i := 0; i < 2000; i++ {
		events = append(events, testTEvent{ts: testNow, event: PanicEventName, panicType: flood})
		if i%40 == 0 {
			events = append(events, testTEvent{ts: testNow, event: "app:counts"})
		}
		if i%700 == 0 {
			events = append(events, testTEvent{ts: testNow, event: PanicEventName, panicType: "rare"})
		}
	}
	insertTEvents(t, events)
	before, err := wstore.GetDBSpace(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if before.AutoVacuum == wstore.AutoVacuumIncremental {
		t.Fatalf("a new database starts without incremental auto_vacuum, as the developers' do")
	}

	if err := RepairTEvents(context.Background(), testNow); err != nil {
		t.Fatal(err)
	}
	panicType := `event = ? AND json_extract(props, '$."debug:panictype"') = ?`
	if n := countTEvents(t, panicType, PanicEventName, flood); n != TEventPanicKeepPerType {
		t.Fatalf("%d flood events left, want %d", n, TEventPanicKeepPerType)
	}
	if n := countTEvents(t, panicType, PanicEventName, "rare"); n != 3 {
		t.Fatalf("%d rare panics left, want the 3", n)
	}
	if n := countTEvents(t, "event = ?", "app:counts"); n != 50 {
		t.Fatalf("%d other events left, want the 50", n)
	}
	after, err := wstore.GetDBSpace(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if after.AutoVacuum != wstore.AutoVacuumIncremental {
		t.Fatalf("the repair switches the database to incremental auto_vacuum, got %d", after.AutoVacuum)
	}
	if after.Bytes() >= before.Bytes()/2 || after.FreePages != 0 {
		t.Fatalf("the space was not given back: %d -> %d bytes, %d free pages", before.Bytes(), after.Bytes(), after.FreePages)
	}

	res, err := MaintainTEvents(context.Background(), testNow)
	if err != nil {
		t.Fatal(err)
	}
	if res.Total() != 0 {
		t.Fatalf("a second run found more to remove: %+v", res)
	}
}

func TestCleanupReclaimsIncrementallyOnceSwitched(t *testing.T) {
	initTEventStore(t, 100, 40)
	tEventReclaimMinBytes = 1
	if err := wstore.ReclaimDBSpace(context.Background()); err != nil {
		t.Fatal(err)
	}
	var events []testTEvent
	for i := 0; i < 600; i++ {
		events = append(events, testTEvent{ts: testNow.Add(-72 * time.Hour), event: "app:counts"})
	}
	insertTEvents(t, events)
	before, err := wstore.GetDBSpace(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// CleanOldTEvents reads the wall clock: the rows are three days older than testNow, so older than any retention
	// the moment the test runs.
	if err := CleanOldTEvents(context.Background()); err != nil {
		t.Fatal(err)
	}
	after, err := wstore.GetDBSpace(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if n := countTEvents(t, "1"); n != 0 {
		t.Fatalf("%d rows left", n)
	}
	if after.FreePages != 0 || after.PageCount >= before.PageCount {
		t.Fatalf("incremental reclaim: %d -> %d pages, %d free", before.PageCount, after.PageCount, after.FreePages)
	}
}

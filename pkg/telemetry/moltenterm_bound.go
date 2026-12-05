// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package telemetry

import (
	"context"
	"fmt"
	"log"
	"math"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/telemetry/telemetrydata"
	"github.com/wavetermdev/waveterm/pkg/util/dbutil"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// #2758: a panic in a loop wrote 3.4 million debug:panic events in three days, and the cleanup, one DELETE under a
// two-second deadline, never got through them. Panics are now recorded at most once per type and interval, with
// their count; the table is kept under a row cap and a retention, by deletes in small windows that each finish
// quickly; and a flood already in the table is removed after the start, then its space given back.
const (
	PanicEventName          = "debug:panic"
	PanicRecordInterval     = time.Minute
	PanicLimiterMaxTypes    = 256
	PanicLimiterOtherType   = "(other)"
	TEventPanicKeepPerType  = 5
	TEventBatchTimeout      = 10 * time.Second
	TEventRepairWait        = 30 * time.Second
	TEventReclaimTimeout    = 2 * time.Minute
	TEventRetentionDays     = 1
	TEventRetentionDaysSent = 7
)

// the table's row cap, the rows one window spans, and the free space worth a reclaim: variables so that tests use
// small ones
var tEventMaxRows = 10000
var tEventBatchRows = 2000
var tEventReclaimMinBytes int64 = 32 << 20

// onTEventBatch is called after each committed window, for tests
var onTEventBatch func(removed int64)

var tEventMaintenanceLock sync.Mutex

type panicTypeState struct {
	lastRecorded time.Time
	pending      int
}

type panicLimiter struct {
	lock  sync.Mutex
	now   func() time.Time
	types map[string]*panicTypeState
}

func makePanicLimiter(now func() time.Time) *panicLimiter {
	return &panicLimiter{now: now, types: make(map[string]*panicTypeState)}
}

var defaultPanicLimiter = makePanicLimiter(time.Now)

// take counts one panic of the type and says whether it is recorded now, with the panics it stands for (the ones held
// back since the last recorded one, and itself).
func (l *panicLimiter) take(panicType string) (int, bool) {
	l.lock.Lock()
	defer l.lock.Unlock()
	now := l.now()
	st := l.types[panicType]
	if st == nil {
		if len(l.types) >= PanicLimiterMaxTypes {
			panicType = PanicLimiterOtherType
			st = l.types[panicType]
		}
		if st == nil {
			st = &panicTypeState{}
			l.types[panicType] = st
			st.pending = 1
			st.lastRecorded = now
			return takePending(st), true
		}
	}
	st.pending++
	if now.Sub(st.lastRecorded) < PanicRecordInterval {
		return 0, false
	}
	st.lastRecorded = now
	return takePending(st), true
}

func takePending(st *panicTypeState) int {
	count := st.pending
	st.pending = 0
	return count
}

// RecordPanic is the telemetry of a panic: the day's panic count and a debug:panic event, at most once per type and
// PanicRecordInterval.
func RecordPanic(panicType string) {
	recordPanicWith(defaultPanicLimiter, panicType)
}

func recordPanicWith(l *panicLimiter, panicType string) {
	count, ok := l.take(panicType)
	if !ok {
		return
	}
	ctx, cancelFn := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelFn()
	if err := UpdateActivity(ctx, wshrpc.ActivityUpdate{NumPanics: count}); err != nil {
		log.Printf("error updating activity (panic telemetry): %v\n", err)
	}
	event := telemetrydata.MakeTEvent(PanicEventName, telemetrydata.TEventProps{PanicType: panicType, PanicCount: count})
	if err := RecordTEvent(ctx, event); err != nil {
		log.Printf("error recording panic telemetry: %v\n", err)
	}
}

type TEventCleanResult struct {
	Flood   int64
	Old     int64
	OverCap int64
}

func (r TEventCleanResult) Total() int64 {
	return r.Flood + r.Old + r.OverCap
}

func tEventRetention() time.Duration {
	days := TEventRetentionDays
	if IsTelemetryEnabled() {
		days = TEventRetentionDaysSent
	}
	return time.Duration(days) * 24 * time.Hour
}

// MaintainTEvents bounds db_tevent: a panic flood is cut down to the newest events of each type when the table is
// over its cap, then the events older than the retention and the oldest beyond the cap are deleted. Every step runs
// in windows of tEventBatchRows rows, one short transaction each, so other writers get the database between them and
// no window can reach its deadline. A run already in progress makes this one return at once.
func MaintainTEvents(ctx context.Context, now time.Time) (TEventCleanResult, error) {
	var res TEventCleanResult
	if !tEventMaintenanceLock.TryLock() {
		return res, nil
	}
	defer tEventMaintenanceLock.Unlock()
	over, err := tEventCapRowid(ctx)
	if err != nil {
		return res, err
	}
	if over > 0 {
		res.Flood, err = removePanicFlood(ctx)
		if err != nil {
			return res, err
		}
	}
	res.Old, err = deleteTEventWindows(ctx, 0, "ts < ?", now.Add(-tEventRetention()).UnixMilli())
	if err != nil {
		return res, err
	}
	over, err = tEventCapRowid(ctx)
	if err != nil || over == 0 {
		return res, err
	}
	res.OverCap, err = deleteTEventWindows(ctx, over, "1")
	return res, err
}

func withTEventBatch(ctx context.Context, fn func(tx *wstore.TxWrap) error) error {
	batchCtx, cancelFn := context.WithTimeout(ctx, TEventBatchTimeout)
	defer cancelFn()
	return wstore.WithTx(batchCtx, fn)
}

func batchDone(removed int64) {
	if onTEventBatch != nil {
		onTEventBatch(removed)
	}
}

// tEventCapRowid is the rowid of the newest row beyond tEventMaxRows (the rows at or below it are over the cap), 0
// when the table is within it. It walks tEventMaxRows index entries, whatever the table's size.
func tEventCapRowid(ctx context.Context) (int64, error) {
	var rowid int64
	err := withTEventBatch(ctx, func(tx *wstore.TxWrap) error {
		if !tx.Get(&rowid, `SELECT rowid FROM db_tevent ORDER BY rowid DESC LIMIT 1 OFFSET ?`, tEventMaxRows) {
			rowid = 0
		}
		return nil
	})
	return rowid, err
}

// deleteTEventWindows deletes the rows that match where, oldest first, up to the rowid upTo (0: the whole table).
// Each window spans tEventBatchRows rows by rowid, so a window costs the same whether its rows match or not.
func deleteTEventWindows(ctx context.Context, upTo int64, where string, args ...any) (int64, error) {
	var total int64
	cursor := int64(math.MinInt64)
	for {
		var removed int64
		last := false
		err := withTEventBatch(ctx, func(tx *wstore.TxWrap) error {
			hi := int64(math.MaxInt64)
			var end int64
			if tx.Get(&end, `SELECT rowid FROM db_tevent WHERE rowid >= ? ORDER BY rowid LIMIT 1 OFFSET ?`, cursor, tEventBatchRows) {
				hi = end
			} else {
				last = true
			}
			if upTo > 0 && hi > upTo {
				hi = upTo + 1
				last = true
			}
			query := `DELETE FROM db_tevent WHERE rowid >= ? AND rowid < ? AND (` + where + `)`
			res := tx.Exec(query, append([]any{cursor, hi}, args...)...)
			if res != nil {
				removed, _ = res.RowsAffected()
			}
			cursor = hi
			return nil
		})
		if err != nil {
			return total, err
		}
		total += removed
		batchDone(removed)
		if last {
			return total, nil
		}
	}
}

type panicRow struct {
	Rowid     int64  `db:"rowid"`
	PanicType string `db:"panictype"`
}

// removePanicFlood keeps the TEventPanicKeepPerType newest debug:panic events of each type and deletes the others,
// newest windows first, the other events untouched.
func removePanicFlood(ctx context.Context) (int64, error) {
	var total int64
	seen := make(map[string]int)
	cursor := int64(math.MaxInt64)
	for {
		var removed int64
		last := false
		err := withTEventBatch(ctx, func(tx *wstore.TxWrap) error {
			var lo int64
			if !tx.Get(&lo, `SELECT rowid FROM db_tevent WHERE rowid < ? ORDER BY rowid DESC LIMIT 1 OFFSET ?`, cursor, tEventBatchRows-1) {
				lo = math.MinInt64
				last = true
			}
			var rows []panicRow
			tx.Select(&rows, `SELECT rowid, COALESCE(json_extract(props, '$."debug:panictype"'), '') AS panictype
			                    FROM db_tevent WHERE rowid >= ? AND rowid < ? AND event = ? ORDER BY rowid DESC`,
				lo, cursor, PanicEventName)
			var drop []int64
			for _, r := range rows {
				seen[r.PanicType]++
				if seen[r.PanicType] > TEventPanicKeepPerType {
					drop = append(drop, r.Rowid)
				}
			}
			if len(drop) > 0 {
				res := tx.Exec(`DELETE FROM db_tevent WHERE rowid IN (SELECT value FROM json_each(?))`, dbutil.QuickJson(drop))
				if res != nil {
					removed, _ = res.RowsAffected()
				}
			}
			cursor = lo
			return nil
		})
		if err != nil {
			return total, err
		}
		total += removed
		batchDone(removed)
		if last {
			return total, nil
		}
	}
}

// CleanOldTEvents bounds the table (MaintainTEvents) and gives the freed pages back when the database already
// reclaims incrementally. The VACUUM that switches an older database to it belongs to RepairTEvents.
func CleanOldTEvents(ctx context.Context) error {
	res, err := MaintainTEvents(ctx, time.Now())
	if err != nil {
		return err
	}
	if res.Total() == 0 {
		return nil
	}
	space, err := wstore.GetDBSpace(ctx)
	if err != nil || space.AutoVacuum != wstore.AutoVacuumIncremental || space.FreePages == 0 {
		return err
	}
	return wstore.ReclaimDBSpace(ctx)
}

// GoRepairTEvents runs RepairTEvents in the background once the start has settled.
func GoRepairTEvents() {
	go func() {
		defer func() {
			panichandler.PanicHandlerNoTelemetry("GoRepairTEvents", recover())
		}()
		time.Sleep(TEventRepairWait)
		if err := RepairTEvents(context.Background(), time.Now()); err != nil {
			log.Printf("telemetry repair: %v\n", err)
		}
	}()
}

// RepairTEvents removes a flood left by an earlier version (MaintainTEvents), then gives the free space back when it
// is worth it, and logs one line when it did anything. On a bounded table it reads a few pages and stops.
func RepairTEvents(ctx context.Context, now time.Time) error {
	before, err := wstore.GetDBSpace(ctx)
	if err != nil {
		return err
	}
	res, err := MaintainTEvents(ctx, now)
	if err != nil {
		return err
	}
	space, err := wstore.GetDBSpace(ctx)
	if err != nil {
		return err
	}
	reclaimed := false
	if space.FreeBytes() >= tEventReclaimMinBytes {
		if space.AutoVacuum != wstore.AutoVacuumIncremental {
			log.Printf("telemetry repair: compacting the database to give back %s, it is busy until done\n", formatBytes(space.FreeBytes()))
		}
		reclaimCtx, cancelFn := context.WithTimeout(ctx, TEventReclaimTimeout)
		defer cancelFn()
		if err := wstore.ReclaimDBSpace(reclaimCtx); err != nil {
			return err
		}
		reclaimed = true
	}
	if res.Total() == 0 && !reclaimed {
		return nil
	}
	after, err := wstore.GetDBSpace(ctx)
	if err != nil {
		return err
	}
	log.Printf("telemetry repair: removed %d events (%d panic flood, %d old, %d over the cap), database %s -> %s\n",
		res.Total(), res.Flood, res.Old, res.OverCap, formatBytes(before.Bytes()), formatBytes(after.Bytes()))
	return nil
}

func formatBytes(n int64) string {
	if n >= 1<<20 {
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	}
	return fmt.Sprintf("%d KB", n/(1<<10))
}

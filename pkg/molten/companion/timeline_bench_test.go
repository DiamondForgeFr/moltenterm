// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"runtime/metrics"
	"strings"
	"sync"
	"testing"
	"time"
)

// The measure of R8 (FR-CONV-002): a session of 100 MB. It builds the file, so it runs only when asked for:
//
//	go test -run '^$' -bench BenchmarkConversationLongSession -benchtime 1x ./pkg/molten/companion/
//
// It reports the time of the first draw (the transcript read from its tail, the newest turns encoded as the window gets
// them), the memory that stays, the highest the memory reached, and the same for a page of earlier turns and for paging
// all the way back to the start of the file.

const longSessionBytes = 100 * 1024 * 1024

// writeLongSession writes records like a working session's: a question, a few lines of the agent, a shell call with a
// long output, an edit with its patch and an answer, until the file holds size bytes. It returns where each turn begins.
func writeLongSession(b *testing.B, path string, size int64) []int64 {
	b.Helper()
	file, err := os.Create(path)
	if err != nil {
		b.Fatal(err)
	}
	defer file.Close()
	out := bufio.NewWriterSize(file, 1<<20)
	var offsets []int64
	var written int64
	write := func(format string, args ...any) {
		n, err := fmt.Fprintf(out, format, args...)
		if err != nil {
			b.Fatal(err)
		}
		written += int64(n)
	}
	const session = "c0000030-0000-0000-0000-000000000030"
	shell := strings.Repeat("ok  \tdemo/pkg\t0.012s\\n", 1500)
	narration := strings.Repeat("I read the file, then I change it. ", 40)
	for i := 0; written < size; i++ {
		offsets = append(offsets, written)
		stamp := fmt.Sprintf("2026-12-04T%02d:%02d:", (i/60)%24, i%60)
		write(`{"type":"user","message":{"role":"user","content":"question %d about the parser"},"uuid":"u%d","sessionId":"%s","timestamp":"%s00.000Z"}`+"\n", i, i, session, stamp)
		write(`{"type":"assistant","message":{"id":"m%d","role":"assistant","content":[{"type":"text","text":"%s"}]},"uuid":"a%d","sessionId":"%s","timestamp":"%s01.000Z"}`+"\n", i, narration, i, session, stamp)
		write(`{"type":"assistant","message":{"id":"m%d","role":"assistant","content":[{"type":"tool_use","id":"toolu_sh%d","name":"Bash","input":{"command":"go test ./...","description":"Run the tests"}}]},"uuid":"b%d","sessionId":"%s","timestamp":"%s02.000Z"}`+"\n", i, i, i, session, stamp)
		write(`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_sh%d","content":"%s"}]},"toolUseResult":{"stdout":"ok"},"uuid":"r%d","sessionId":"%s","timestamp":"%s03.000Z"}`+"\n", i, shell, i, session, stamp)
		write(`{"type":"assistant","message":{"id":"m%d","role":"assistant","content":[{"type":"tool_use","id":"toolu_ed%d","name":"Edit","input":{"file_path":"/work/demo/f.go","old_string":"a","new_string":"b"}}]},"uuid":"c%d","sessionId":"%s","timestamp":"%s04.000Z"}`+"\n", i, i, i, session, stamp)
		write(`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_ed%d","content":"updated"}]},"toolUseResult":{"filePath":"/work/demo/f.go","structuredPatch":[{"oldStart":1,"oldLines":2,"newStart":1,"newLines":3,"lines":[" a","-b","+c","+d"]}]},"uuid":"e%d","sessionId":"%s","timestamp":"%s05.000Z"}`+"\n", i, i, session, stamp)
		write(`{"type":"assistant","message":{"id":"m%d","role":"assistant","content":[{"type":"text","text":"Done with question %d."}]},"uuid":"d%d","sessionId":"%s","timestamp":"%s06.000Z"}`+"\n", i, i, i, session, stamp)
		write(`{"type":"system","subtype":"turn_duration","durationMs":1000,"uuid":"s%d","sessionId":"%s","timestamp":"%s07.000Z"}`+"\n", i, session, stamp)
	}
	if err := out.Flush(); err != nil {
		b.Fatal(err)
	}
	return offsets
}

// heapPeak samples the heap while a measure runs.
type heapPeak struct {
	stop chan struct{}
	done sync.WaitGroup
	peak uint64
}

func startHeapPeak() *heapPeak {
	p := &heapPeak{stop: make(chan struct{})}
	sample := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	p.done.Add(1)
	go func() {
		defer p.done.Done()
		for {
			metrics.Read(sample)
			if v := sample[0].Value.Uint64(); v > p.peak {
				p.peak = v
			}
			select {
			case <-p.stop:
				return
			case <-time.After(2 * time.Millisecond):
			}
		}
	}()
	return p
}

func (p *heapPeak) end() uint64 {
	close(p.stop)
	p.done.Wait()
	return p.peak
}

func liveHeap() uint64 {
	runtime.GC()
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapAlloc
}

func megabytes(n uint64) float64 {
	return float64(n) / (1024 * 1024)
}

func BenchmarkConversationLongSession(b *testing.B) {
	dir := b.TempDir()
	path := filepath.Join(dir, "long.jsonl")
	offsets := writeLongSession(b, path, longSessionBytes)
	info, err := os.Stat(path)
	if err != nil {
		b.Fatal(err)
	}
	adapter := MakeClaudeAdapter([]string{"/nowhere"})
	b.Logf("the session: %.0f MB, %d turns", megabytes(uint64(info.Size())), len(offsets))

	for i := 0; i < b.N; i++ {
		base := liveHeap()
		hub := makeTranscriptHub()
		handle, err := hub.acquire(adapter, path, false, false)
		if err != nil {
			b.Fatal(err)
		}
		afterAcquire := liveHeap()

		// The first draw: the tail of the transcript read into the timeline, and what the window is sent at its first look.
		peak := startHeapPeak()
		started := time.Now()
		if err := handle.holdTimeline(); err != nil {
			b.Fatal(err)
		}
		built := time.Since(started)
		tr := handle.t
		tr.lock.Lock()
		turns, keys, cut := tr.session.Timeline().Turns(0, convReplyBytes)
		earlierHeld := tr.session.Timeline().Earlier()
		tr.lock.Unlock()
		encoded, err := json.Marshal(ConversationView{Status: ConvStatusReady, Turns: turns, Keys: keys, Earlier: cut || earlierHeld})
		if err != nil {
			b.Fatal(err)
		}
		firstDraw := time.Since(started)
		firstPeak := peak.end()
		kept := liveHeap()
		b.Logf("first draw: %v (timeline built in %v), %d turns held, %.1f MB sent; the memory that stays: +%.1f MB (the reader alone: +%.1f MB); the highest it reached: +%.1f MB",
			firstDraw.Round(time.Millisecond), built.Round(time.Millisecond), len(turns), megabytes(uint64(len(encoded))),
			megabytes(kept-afterAcquire), megabytes(afterAcquire-base), megabytes(firstPeak-min(firstPeak, afterAcquire)))
		b.ReportMetric(firstDraw.Seconds(), "first-draw-s")
		b.ReportMetric(megabytes(kept-afterAcquire), "kept-MB")
		b.ReportMetric(megabytes(firstPeak-min(firstPeak, afterAcquire)), "peak-MB")
		if len(turns) == 0 || !earlierHeld {
			b.Fatalf("a transcript read from its tail has turns before: %d held, earlier %v", len(turns), earlierHeld)
		}

		// One page of earlier turns, then every page back to the start of the file.
		before, _ := turnOffset(turns[0].Key)
		peak = startHeapPeak()
		started = time.Now()
		page, err := readTurnsBefore(path, adapter, before)
		if err != nil {
			b.Fatal(err)
		}
		onePage := time.Since(started)
		pagePeak := peak.end()
		b.Logf("one page: %v, %d turns; the highest the memory reached: +%.1f MB", onePage.Round(time.Millisecond), len(page.Turns), megabytes(pagePeak-min(pagePeak, kept)))
		b.ReportMetric(onePage.Seconds(), "page-s")
		b.ReportMetric(megabytes(pagePeak-min(pagePeak, kept)), "page-peak-MB")

		peak = startHeapPeak()
		started = time.Now()
		pages, held := 0, 0
		for {
			pages++
			held += len(page.Turns)
			if !page.Earlier || len(page.Turns) == 0 {
				break
			}
			before, _ = turnOffset(page.Turns[0].Key)
			if page, err = readTurnsBefore(path, adapter, before); err != nil {
				b.Fatal(err)
			}
		}
		walk := time.Since(started)
		walkPeak := peak.end()
		b.Logf("all the way back: %d pages, %d turns (%d held at first), %v; the highest the memory reached: +%.1f MB",
			pages, held, len(turns), walk.Round(time.Millisecond), megabytes(walkPeak-min(walkPeak, kept)))
		b.ReportMetric(megabytes(walkPeak-min(walkPeak, kept)), "walk-peak-MB")
		handle.release()
	}
}

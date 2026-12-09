// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The cost of following a run's log (#819), on invented logs of 1, 10 and 100 MiB: the first read of a log (a run
// followed again after a restart), a poll that finds no new output, and a poll after a 4 KiB append. B/op is what one
// update allocates, read-B/op the log bytes it reads.
//
//	go test -run '^$' -bench 'RunLog' -benchmem -benchtime 20x ./pkg/molten/mission/

var benchLogSizes = []int{1 << 20, 10 << 20, 100 << 20}

const benchAppend = 4 << 10

func benchLine(i int) string {
	if i%5000 == 0 {
		return fmt.Sprintf("▶ phase: step %d\n", i/5000)
	}
	return fmt.Sprintf("%08d compiling a source file of the invented project, with a long enough line of output\n", i)
}

// writeBenchLog writes a log of at least size bytes for rec and returns the line count.
func writeBenchLog(b *testing.B, r *Runs, rec RunRecord, size int) int {
	b.Helper()
	path := r.logFile(rec.storageProject(), rec.Id)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		b.Fatal(err)
	}
	file, err := os.Create(path)
	if err != nil {
		b.Fatal(err)
	}
	defer file.Close()
	out := bufio.NewWriterSize(file, 1<<20)
	written, lines := 0, 0
	for written < size {
		n, _ := out.WriteString(benchLine(lines))
		written += n
		lines++
	}
	if err := out.Flush(); err != nil {
		b.Fatal(err)
	}
	return lines
}

func appendBenchLog(b *testing.B, r *Runs, rec RunRecord, chunk string) {
	b.Helper()
	file, err := os.OpenFile(r.logFile(rec.storageProject(), rec.Id), os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		b.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString(chunk); err != nil {
		b.Fatal(err)
	}
}

func benchRun(b *testing.B, id string) (*Runs, RunRecord) {
	b.Helper()
	r := MakeRuns(b.TempDir(), nil, nil)
	return r, RunRecord{Id: id, Dir: b.TempDir(), State: RunStateRunning, Phases: []string{}}
}

func benchSizeName(size int) string {
	return fmt.Sprintf("%dMiB", size>>20)
}

func reportLogRead(b *testing.B, r *Runs, before int64) {
	b.ReportMetric(float64(logBytesRead(r)-before)/float64(b.N), "read-B/op")
}

func BenchmarkRunLogFirstRead(b *testing.B) {
	for _, size := range benchLogSizes {
		b.Run(benchSizeName(size), func(b *testing.B) {
			r, rec := benchRun(b, "first")
			writeBenchLog(b, r, rec, size)
			read := logBytesRead(r)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				fresh := rec
				fresh.Phases = []string{}
				r.dropLogCursor(rec.Id)
				r.readOutput(&fresh)
			}
			reportLogRead(b, r, read)
		})
	}
}

func BenchmarkRunLogIdlePoll(b *testing.B) {
	for _, size := range benchLogSizes {
		b.Run(benchSizeName(size), func(b *testing.B) {
			r, rec := benchRun(b, "idle")
			writeBenchLog(b, r, rec, size)
			r.readOutput(&rec)
			read := logBytesRead(r)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				r.readOutput(&rec)
			}
			reportLogRead(b, r, read)
		})
	}
}

func BenchmarkRunLogAppendPoll(b *testing.B) {
	for _, size := range benchLogSizes {
		b.Run(benchSizeName(size), func(b *testing.B) {
			r, rec := benchRun(b, "append")
			lines := writeBenchLog(b, r, rec, size)
			r.readOutput(&rec)
			var chunk strings.Builder
			for chunk.Len() < benchAppend {
				chunk.WriteString(benchLine(lines + 1))
			}
			text := chunk.String()[:benchAppend]
			read := logBytesRead(r)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				b.StopTimer()
				appendBenchLog(b, r, rec, text)
				b.StartTimer()
				r.readOutput(&rec)
			}
			reportLogRead(b, r, read)
		})
	}
}

// Four runs of 10 MiB followed together, each polled once per op with no new output.
func BenchmarkRunLogIdlePollFourRuns(b *testing.B) {
	r := MakeRuns(b.TempDir(), nil, nil)
	var recs []RunRecord
	for i := 0; i < 4; i++ {
		rec := RunRecord{Id: fmt.Sprintf("run-%d", i), Dir: b.TempDir(), State: RunStateRunning, Phases: []string{}}
		writeBenchLog(b, r, rec, 10<<20)
		r.readOutput(&rec)
		recs = append(recs, rec)
	}
	read := logBytesRead(r)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for j := range recs {
			r.readOutput(&recs[j])
		}
	}
	reportLogRead(b, r, read)
}

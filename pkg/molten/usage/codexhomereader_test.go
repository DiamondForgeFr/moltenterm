// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package usage

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The global Codex pass reads only what was appended since the previous one (#2841). The reading a reader that lives
// across passes gives must be the reading a fresh read of the folder gives: each test compares the two.

func appendToRollout(t *testing.T, path string, modified time.Time, lines ...string) int {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	data := strings.Join(lines, "\n") + "\n"
	if _, err := f.WriteString(data); err != nil {
		f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modified, modified); err != nil {
		t.Fatal(err)
	}
	return len(data)
}

func sameAsFreshRead(t *testing.T, r *CodexHomeReader, home string) CodexTranscriptLimits {
	t.Helper()
	got, ok := r.Read(home)
	want, wantOk := ReadCodexHomeLimits(home)
	if ok != wantOk || !reflect.DeepEqual(got, want) {
		t.Fatalf("a reader that lives across passes reads %v %+v, a fresh read %v %+v", ok, got, wantOk, want)
	}
	return got
}

func usedPercent(t *testing.T, lim CodexTranscriptLimits, limitId string) float64 {
	t.Helper()
	for _, rec := range lim.Records {
		if rec.LimitId == limitId {
			return looseObject(rec.RateLimits, "primary")["used_percent"].(float64)
		}
	}
	t.Fatalf("no record for %q in %+v", limitId, lim)
	return 0
}

func bucketLine(at time.Time, limitId string, percent float64, resets time.Time) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":%q,`+
		`"primary":{"used_percent":%g,"window_minutes":300,"resets_at":%d}}}}`,
		at.UTC().Format(time.RFC3339Nano), limitId, percent, resets.Unix())
}

func TestCodexHomeReaderReadsOnlyWhatWasAppended(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(3 * 24 * time.Hour)
	home := t.TempDir()
	path := writeRollout(t, home, "sessions/2026/11/06/rollout-a.jsonl", now.Add(-time.Minute),
		conversationLine, proLiteLine(now.Add(-10*time.Minute), 9, resets), conversationLine)
	size := fileSize(t, path)
	r := MakeCodexHomeReader()
	lim := sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "codex") != 9 {
		t.Fatalf("first pass: %+v", lim)
	}
	if st := r.Stats(); st.Bytes != size || st.Opened != 1 {
		t.Fatalf("the first pass reads the rollout whole: %+v for %d bytes", st, size)
	}

	// Nothing was appended: the rollout is not opened again.
	before := r.Stats()
	sameAsFreshRead(t, r, home)
	if st := r.Stats(); st.Bytes != before.Bytes || st.Opened != before.Opened || st.Skipped != before.Skipped+1 {
		t.Fatalf("an unchanged rollout costs a stat: before %+v, after %+v", before, st)
	}

	// A token_count and some conversation were appended: those bytes, and no others.
	before = r.Stats()
	added := appendToRollout(t, path, now, conversationLine, proLiteLine(now.Add(-time.Minute), 12, resets), conversationLine)
	lim = sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "codex") != 12 {
		t.Fatalf("the appended record wins: %+v", lim)
	}
	if st := r.Stats(); st.Bytes-before.Bytes != int64(added) {
		t.Fatalf("a pass reads what was appended (%d bytes), read %d", added, st.Bytes-before.Bytes)
	}
}

func fileSize(t *testing.T, path string) int64 {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Size()
}

func TestCodexHomeReaderKeepsTheLatestRecordOfEachBucket(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(2 * time.Hour)
	home := t.TempDir()
	path := writeRollout(t, home, "sessions/2026/11/06/rollout-a.jsonl", now.Add(-time.Hour),
		bucketLine(now.Add(-50*time.Minute), "codex", 10, resets), bucketLine(now.Add(-49*time.Minute), "codex_other", 5, resets))
	r := MakeCodexHomeReader()
	sameAsFreshRead(t, r, home)

	// A record with an older time written later does not win over the newer one, as in a read of everything.
	appendToRollout(t, path, now.Add(-40*time.Minute),
		bucketLine(now.Add(-55*time.Minute), "codex", 99, resets),
		bucketLine(now.Add(-30*time.Minute), "codex_other", 7, resets),
		`{"timestamp":"2026-11-06T00:00:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":null}}`)
	lim := sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "codex") != 10 || usedPercent(t, lim, "codex_other") != 7 || !lim.NoLimits {
		t.Fatalf("latest of each bucket, and the key without limits noted: %+v", lim)
	}
}

func TestCodexHomeReaderWaitsForTheEndOfALine(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(2 * time.Hour)
	home := t.TempDir()
	path := writeRollout(t, home, "sessions/2026/11/06/rollout-a.jsonl", now.Add(-time.Hour), bucketLine(now.Add(-time.Hour), "codex", 10, resets))
	r := MakeCodexHomeReader()
	sameAsFreshRead(t, r, home)

	line := bucketLine(now.Add(-time.Minute), "codex", 33, resets)
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(line[:len(line)/2])
	f.Close()
	os.Chtimes(path, now, now)
	lim := sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "codex") != 10 {
		t.Fatalf("half a record is not a record: %+v", lim)
	}

	f, err = os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(line[len(line)/2:] + "\n")
	f.Close()
	os.Chtimes(path, now.Add(time.Second), now.Add(time.Second))
	lim = sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "codex") != 33 {
		t.Fatalf("the completed record: %+v", lim)
	}
}

func TestCodexHomeReaderReadsAReplacedRolloutFromItsStart(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(2 * time.Hour)
	home := t.TempDir()
	path := writeRollout(t, home, "sessions/2026/11/06/rollout-a.jsonl", now.Add(-time.Hour),
		conversationLine, conversationLine, bucketLine(now.Add(-time.Hour), "codex", 70, resets))
	r := MakeCodexHomeReader()
	sameAsFreshRead(t, r, home)

	writeRollout(t, home, "sessions/2026/11/06/rollout-a.jsonl", now, bucketLine(now.Add(-time.Minute), "codex", 4, resets))
	lim := sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "codex") != 4 {
		t.Fatalf("a shorter rollout is another file: %+v", lim)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if lim, ok := r.Read(home); ok || len(lim.Records) != 0 {
		t.Fatalf("no rollout left: %v %+v", ok, lim)
	}
}

func TestCodexHomeReaderFollowsTheNewestRollouts(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(2 * time.Hour)
	home := t.TempDir()
	var paths []string
	for i := 0; i < codexHomeFiles+2; i++ {
		at := now.Add(time.Duration(i-10) * time.Minute)
		paths = append(paths, writeRollout(t, home, fmt.Sprintf("sessions/2026/11/0%d/rollout-%d.jsonl", i+1, i), at,
			bucketLine(at, fmt.Sprintf("limit%d", i), float64(i), resets)))
	}
	r := MakeCodexHomeReader()
	lim := sameAsFreshRead(t, r, home)
	if len(lim.Records) != codexHomeFiles {
		t.Fatalf("only the newest %d rollouts count: %+v", codexHomeFiles, lim)
	}
	// The oldest one is resumed: it is among the newest now, and an older one leaves.
	appendToRollout(t, paths[0], now, bucketLine(now, "limit0", 50, resets))
	lim = sameAsFreshRead(t, r, home)
	if usedPercent(t, lim, "limit0") != 50 {
		t.Fatalf("a resumed old rollout counts: %+v", lim)
	}
	if len(r.files) != codexHomeFiles {
		t.Fatalf("what left the newest is forgotten: %d kept", len(r.files))
	}
}

func TestCodexHomeReaderReadsATailOnce(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(3 * 24 * time.Hour)
	filler := `{"timestamp":"2026-11-06T00:00:00Z","type":"response_item","payload":{"type":"message","content":"` +
		strings.Repeat("x", 1024*1024) + `"}}`
	lines := []string{proLiteLine(now.Add(-time.Hour), 77, resets)}
	for range 9 {
		lines = append(lines, filler)
	}
	lines = append(lines, proLiteLine(now.Add(-2*time.Minute), 12, resets))
	home := t.TempDir()
	path := writeRollout(t, home, "sessions/2026/11/06/rollout-big.jsonl", now.Add(-time.Minute), lines...)
	r := MakeCodexHomeReader()
	lim, ok := r.Read(home)
	if !ok || usedPercent(t, lim, "codex") != 12 {
		t.Fatalf("the tail only: %v %+v", ok, lim)
	}
	if st := r.Stats(); st.Bytes != codexHomeTailBytes {
		t.Fatalf("the first pass reads the last %d bytes, read %d", codexHomeTailBytes, st.Bytes)
	}
	before := r.Stats()
	added := appendToRollout(t, path, now, proLiteLine(now.Add(-time.Second), 13, resets))
	lim, _ = r.Read(home)
	if usedPercent(t, lim, "codex") != 13 || r.Stats().Bytes-before.Bytes != int64(added) {
		t.Fatalf("the next pass reads %d appended bytes, read %d: %+v", added, r.Stats().Bytes-before.Bytes, lim)
	}
}

// A line still being written that is longer than the window the first pass reads: its rest is passed over when it ends,
// and the records after it are read.
func TestCodexHomeReaderPassesOverALineLongerThanItsWindow(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(3 * 24 * time.Hour)
	huge := `{"timestamp":"2026-11-06T00:00:00Z","type":"response_item","payload":{"type":"message","content":"` +
		strings.Repeat("x", codexHomeTailBytes+1024)
	home := t.TempDir()
	path := filepath.Join(home, "sessions", "2026", "11", "06", "rollout-huge.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(huge), 0o644); err != nil {
		t.Fatal(err)
	}
	r := MakeCodexHomeReader()
	if _, ok := r.Read(home); !ok {
		t.Fatal("the folder holds a rollout")
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(`"}}` + "\n")
	f.Close()
	appendToRollout(t, path, now, proLiteLine(now, 21, resets))
	lim, _ := r.Read(home)
	if usedPercent(t, lim, "codex") != 21 {
		t.Fatalf("the record after the long line: %+v", lim)
	}
}

// The global pass walks the whole folder for its newest rollouts (an old one resumed is the newest again) but reads
// only the appended bytes of those: a tree of 2,000 rollouts costs a walk, not 32 MB.
func TestCodexHomeReaderOnATreeOfManyRollouts(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(2 * time.Hour)
	home := t.TempDir()
	const rollouts = 2000
	var newest string
	for i := 0; i < rollouts; i++ {
		at := now.Add(-time.Duration(rollouts-i) * time.Minute)
		newest = writeRollout(t, home, fmt.Sprintf("sessions/2026/%02d/%02d/rollout-%04d.jsonl", 1+i/400, 1+(i/20)%20, i), at,
			conversationLine, bucketLine(at, "codex", float64(i%100), resets))
	}
	r := MakeCodexHomeReader()
	sameAsFreshRead(t, r, home)
	first := r.Stats()
	if first.Walked < rollouts {
		t.Fatalf("the walk visits every entry of the tree: %+v", first)
	}
	if first.Opened != codexHomeFiles {
		t.Fatalf("only the newest %d rollouts are opened: %+v", codexHomeFiles, first)
	}

	added := appendToRollout(t, newest, now, bucketLine(now, "codex", 55, resets))
	before := r.Stats()
	lim, _ := r.Read(home)
	if usedPercent(t, lim, "codex") != 55 {
		t.Fatalf("the appended record: %+v", lim)
	}
	if st := r.Stats(); st.Bytes-before.Bytes != int64(added) || st.Opened-before.Opened != 1 || st.Skipped-before.Skipped != codexHomeFiles-1 {
		t.Fatalf("a pass reads %d appended bytes of one rollout: %+v then %+v", added, before, st)
	}
}

func TestCodexUsageGlobalReadKeepsItsOffsets(t *testing.T) {
	t.Parallel()
	now := time.Now()
	resets := now.Add(3 * 24 * time.Hour)
	home := t.TempDir()
	path := writeRollout(t, home, "sessions/2026/11/06/rollout-a.jsonl", now.Add(-time.Minute), proLiteLine(now.Add(-10*time.Minute), 9, resets))
	cu := homeUsage(now, nil)
	if _, err := cu.ReadGlobal(WithoutProcess(WithFetch(context.Background(), false)), home); err != nil {
		t.Fatal(err)
	}
	first := cu.HomeStats()
	added := appendToRollout(t, path, now, proLiteLine(now.Add(-5*time.Minute), 11, resets))
	snap, err := cu.ReadGlobal(WithoutProcess(WithFetch(context.Background(), false)), home)
	if err != nil || snap.Windows[0].UsedPercent != 11 {
		t.Fatalf("%+v %v", snap, err)
	}
	if got := cu.HomeStats().Bytes - first.Bytes; got != int64(added) {
		t.Fatalf("the second global pass reads the %d appended bytes, read %d", added, got)
	}
}

func BenchmarkCodexHomePass(b *testing.B) {
	now := time.Now()
	resets := now.Add(2 * time.Hour)
	home := b.TempDir()
	const rollouts = 2000
	big := `{"timestamp":"2026-11-06T00:00:00Z","type":"response_item","payload":{"type":"message","content":"` +
		strings.Repeat("x", 4096) + `"}}`
	var newest []string
	for i := 0; i < rollouts; i++ {
		at := now.Add(-time.Duration(rollouts-i) * time.Minute)
		lines := []string{conversationLine, bucketLine(at, "codex", float64(i%100), resets)}
		if i >= rollouts-codexHomeFiles {
			lines = lines[:0]
			// 9 MB of conversation with a token_count after every reply: more than the 8 MB window.
			for k := 0; k < 2300; k++ {
				lines = append(lines, big, bucketLine(at, "codex", float64(k%100), resets))
			}
		}
		path := filepath.Join(home, "sessions", fmt.Sprintf("2026/%02d/%02d", 1+i/400, 1+(i/20)%20), fmt.Sprintf("rollout-%04d.jsonl", i))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			b.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
			b.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			b.Fatal(err)
		}
		if i >= rollouts-codexHomeFiles {
			newest = append(newest, path)
		}
	}
	grow := func(i int) {
		at := now.Add(time.Duration(i) * time.Second)
		f, err := os.OpenFile(newest[len(newest)-1], os.O_APPEND|os.O_WRONLY, 0)
		if err != nil {
			b.Fatal(err)
		}
		f.WriteString(bucketLine(at, "codex", float64(i%100), resets) + "\n" + big + "\n")
		f.Close()
		os.Chtimes(newest[len(newest)-1], at, at)
	}
	report := func(b *testing.B, bytesRead int64) {
		b.ReportMetric(float64(bytesRead)/float64(b.N), "bytes-read/pass")
	}
	b.Run("every-pass-reads-the-tails", func(b *testing.B) {
		var total int64
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			grow(i)
			r := MakeCodexHomeReader()
			r.Read(home)
			total += r.Stats().Bytes
		}
		report(b, total)
	})
	b.Run("one-reader-reads-the-appended", func(b *testing.B) {
		r := MakeCodexHomeReader()
		r.Read(home)
		start := r.Stats().Bytes
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			grow(i)
			r.Read(home)
		}
		report(b, r.Stats().Bytes-start)
	})
}

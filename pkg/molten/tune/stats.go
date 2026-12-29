// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"fmt"
	"strconv"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// The arithmetic of the proposals, on the runs they are given: every figure a proposal says is one of these.

// jobStats are what the window says of a job that ran on this computer.
type jobStats struct {
	// Runs is how many runs of the window ran the job here, MeanMs how long they took on average.
	Runs   int
	MeanMs int64
	// Recorded is how many of them recorded how long the lane waited for a place; Waited how many of those waited at least
	// WaitFloorMs, and WaitMeanMs how long the ones that waited waited, on average. WaitAllMs is the mean over every recorded run.
	Recorded   int
	Waited     int
	WaitMeanMs int64
	WaitAllMs  int64
}

func statsOf(runs []Run, job string) jobStats {
	var s jobStats
	var total, waits, all int64
	for _, run := range runs {
		for _, one := range run.Jobs {
			if one.Name != job || one.DurationMs <= 0 {
				continue
			}
			s.Runs++
			total += one.DurationMs
			if one.WaitedMs < 0 {
				continue
			}
			s.Recorded++
			all += one.WaitedMs
			if one.WaitedMs >= WaitFloorMs {
				s.Waited++
				waits += one.WaitedMs
			}
		}
	}
	if s.Runs > 0 {
		s.MeanMs = total / int64(s.Runs)
	}
	if s.Waited > 0 {
		s.WaitMeanMs = waits / int64(s.Waited)
	}
	if s.Recorded > 0 {
		s.WaitAllMs = all / int64(s.Recorded)
	}
	return s
}

// waitsMost: the job waited for a place in most of the runs that recorded it, over at least MinRuns of them.
func (s jobStats) waitsMost() bool {
	return s.Recorded >= MinRuns && mostOf(s.Waited, s.Recorded)
}

// mostOf: n is more than half of m.
func mostOf(n int, m int) bool {
	return m > 0 && float64(n) > float64(m)*MostShare
}

// minutes is a duration in whole minutes, at least one: a job under a minute is not proposed, and a figure never says 0.
func minutes(ms int64) int64 {
	return max((ms+30*1000)/(60*1000), 1)
}

func percent(n int, m int) int {
	if m <= 0 {
		return 0
	}
	return int(float64(n)/float64(m)*100 + 0.5)
}

// tenths is a share rounded to a tenth, 0 to 10: the figures a "not now" is kept with must not move with every run.
func tenths(n int, m int) int {
	if m <= 0 {
		return 0
	}
	return int(float64(n)/float64(m)*10 + 0.5)
}

func itoa(n int64) string {
	return strconv.FormatInt(n, 10)
}

func ntoa(n int) string {
	return strconv.Itoa(n)
}

// oneDecimal writes a number with one decimal, as English does.
func oneDecimal(v float64) string {
	return strconv.FormatFloat(v, 'f', 1, 64)
}

// gigabytes writes bytes as gigabytes with one decimal ("1.9").
func gigabytes(bytes int64) string {
	return oneDecimal(float64(bytes) / float64(1<<30))
}

// loadStats are what the window says of the machine while the runs ran.
type loadStats struct {
	// Looks counts the runs that recorded a reading of the machine, Known those whose memory pressure could be read.
	Looks int
	Known int
	// Pressured counts the runs under memory pressure (warn or critical); Side those of them with two or more heavy runs
	// side by side; Overlap every run with two or more side by side.
	Pressured int
	Side      int
	Overlap   int
	// Loaded counts the loaded runs, and PerCore is the highest load per core seen.
	Loaded  int
	PerCore float64
	// Scanned counts the runs that took the process looks, Malware and Indexing those where a class of scanner was among
	// the ten heaviest processes.
	Scanned  int
	Malware  int
	Indexing int
}

// resourcesPressured is the memory pressure that hurts: the system's own warning or worse.
func resourcesPressured(pressure string) bool {
	return pressure == resources.PressureWarn || pressure == resources.PressureCritical
}

func resourcesPressureKnown(pressure string) bool {
	return pressure == resources.PressureNormal || resourcesPressured(pressure)
}

func loadOf(runs []Run) loadStats {
	var s loadStats
	for _, run := range runs {
		l := run.Load
		if l == nil {
			continue
		}
		s.Looks++
		if resourcesPressureKnown(l.Pressure) {
			s.Known++
			if resourcesPressured(l.Pressure) {
				s.Pressured++
				if l.Held >= 2 {
					s.Side++
				}
			}
		}
		if l.Held >= 2 {
			s.Overlap++
		}
		if l.Loaded {
			s.Loaded++
		}
		s.PerCore = max(s.PerCore, l.PerCore)
		if !l.Scanned {
			continue
		}
		s.Scanned++
		for _, class := range l.Slowed {
			switch class {
			case ScanMalware:
				s.Malware++
			case ScanIndexing:
				s.Indexing++
			}
		}
	}
	return s
}

// since keeps the runs that started at or after at: what a developer's answer was given on is not asked again from the
// runs it was given on.
func since(runs []Run, at int64) []Run {
	if at <= 0 {
		return runs
	}
	var rtn []Run
	for _, run := range runs {
		if run.At >= at {
			rtn = append(rtn, run)
		}
	}
	return rtn
}

func figuresOf(parts ...any) string {
	text := ""
	for i, part := range parts {
		if i > 0 {
			text += "|"
		}
		text += fmt.Sprint(part)
	}
	return text
}

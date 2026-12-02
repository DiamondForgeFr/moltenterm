// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"fmt"
	"strings"
)

// The words of `molten resources` stay English, whatever the interface language is: an agent parses them.

// Advice is the one sentence a session acts on: how many more agents it may start and what to do with heavy commands.
// It names no system.
func Advice(v View) string {
	a, s, m := v.Agents, v.Slots, v.Machine
	if !m.Known {
		return fmt.Sprintf("This computer's resources cannot be read well enough, so the safe default applies: %s at a time, at most %s (%d working). You can start %s.",
			count(s.Max, "heavy command"), count(a.Max, "agent"), a.Working, count(a.Available, "more agent"))
	}
	if !s.Open {
		return fmt.Sprintf("Do not start another agent now: %s. Wait until it calms down; nothing is stopped.", busyCause(m))
	}
	if a.Available == 0 {
		return fmt.Sprintf("Do not start another agent: %d are working and this computer takes %d.", a.Working, a.Max)
	}
	rule := fmt.Sprintf("Run at most %s at once (full test suites, builds, browser tests), each at most %d threads wide.", count(s.Ceiling, "heavy command"), s.Threads)
	if s.Ceiling < s.Max {
		rule = fmt.Sprintf("Other work takes the computer: run at most %s at once (full test suites, builds, browser tests), each at most %d threads wide.", count(s.Ceiling, "heavy command"), s.Threads)
	}
	rule += " Run them through `molten slot run -- <command>`, which waits for its turn and sets the width."
	if s.InUse > 0 || len(s.Queued) > 0 {
		rule += fmt.Sprintf(" Places in use now: %d of %d, %d waiting.", s.InUse, s.Ceiling, len(s.Queued))
	}
	if len(s.Outside) > 0 {
		rule += fmt.Sprintf(" Outside the queue now: %s. They count against the ceiling; nothing is stopped.", runsWords(s.Outside))
	}
	return fmt.Sprintf("You can start %s (%d working of %d). %s", count(a.Available, "more agent"), a.Working, a.Max, rule)
}

// runsWords names heavy commands the way the waiting line does, one after the other.
func runsWords(runs []HeavyRun) string {
	words := make([]string, 0, len(runs))
	for _, run := range runs {
		words = append(words, RunWords(run))
	}
	return strings.Join(words, ", ")
}

// busyCause says why nothing new starts: the load, the memory, or both.
func busyCause(m Machine) string {
	var causes []string
	if m.Loaded {
		if m.PerCore != nil {
			causes = append(causes, fmt.Sprintf("this computer is loaded (%.1f per core)", *m.PerCore))
		} else {
			causes = append(causes, "this computer is loaded")
		}
	}
	if m.Pressure == PressureWarn || m.Pressure == PressureCritical {
		causes = append(causes, fmt.Sprintf("its memory is under pressure (%s)", m.Pressure))
	}
	if len(causes) == 0 {
		return "this computer is busy"
	}
	return strings.Join(causes, " and ")
}

func count(n int, noun string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", noun)
	}
	if rest, ok := strings.CutPrefix(noun, "more "); ok {
		return fmt.Sprintf("%d more %ss", n, rest)
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// Lines is the human answer of `molten resources`: one fact a line, `name: value`.
func Lines(v View) []string {
	m := v.Machine
	lines := []string{fmt.Sprintf("cores: %d (%d for heavy work)", m.Cores, m.PerfCores)}
	lines = append(lines, "load: "+loadWords(m))
	if m.CpuBusy != nil {
		lines = append(lines, fmt.Sprintf("cpu busy: %.0f%%", *m.CpuBusy*100))
	} else {
		lines = append(lines, "cpu busy: unknown")
	}
	if m.CpuPressure != nil {
		lines = append(lines, fmt.Sprintf("cpu pressure: %.0f%% of the last 10 s waited for a processor", *m.CpuPressure))
	}
	lines = append(lines, "memory: "+memoryWords(m))
	lines = append(lines, fmt.Sprintf("loaded: %s", yesNo(m.Loaded)))
	lines = append(lines,
		fmt.Sprintf("kept for the developer: %d cores, %s", v.Reserve.Cores, gib(v.Reserve.Mem)),
		fmt.Sprintf("heavy places: %d, ceiling %d now, %d in use, %d threads each, %s", v.Slots.Max, v.Slots.Ceiling, v.Slots.InUse, v.Slots.Threads, openWords(v.Slots)),
		fmt.Sprintf("heavy commands: %d waiting, %d outside the queue", len(v.Slots.Queued), len(v.Slots.Outside)),
	)
	lines = append(lines, slotRows(v.Slots)...)
	lines = append(lines,
		fmt.Sprintf("agents: %d working, at most %d, %d may start now%s", v.Agents.Working, v.Agents.Max, v.Agents.Available, reasonWords(v.Agents.Reason)),
		"advice: "+v.Advice,
	)
	return lines
}

func loadWords(m Machine) string {
	if m.Load1 == nil {
		return "unknown"
	}
	words := fmt.Sprintf("%.2f over 1 minute", *m.Load1)
	if m.PerCore != nil {
		words = fmt.Sprintf("%.2f per core (%s)", *m.PerCore, words)
	}
	if m.Load5 != nil {
		words += fmt.Sprintf(", %.2f over 5 minutes", *m.Load5)
	}
	return words
}

func memoryWords(m Machine) string {
	if m.MemTotal <= 0 {
		return "unknown"
	}
	words := gib(m.MemTotal)
	if m.MemAvailable != nil {
		words += ", " + gib(*m.MemAvailable) + " available"
	}
	return words + ", pressure " + m.Pressure
}

func openWords(s Slots) string {
	if s.Open {
		return "open"
	}
	return "closed (" + s.Reason + ")"
}

func reasonWords(reason string) string {
	if reason == "" {
		return ""
	}
	return " (" + reason + ")"
}

func gib(n int64) string {
	return fmt.Sprintf("%.1f GiB", float64(n)/float64(GiB))
}

func yesNo(b bool) string {
	if b {
		return "yes"
	}
	return "no"
}

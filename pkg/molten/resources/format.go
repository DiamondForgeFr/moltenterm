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
	main := adviceMain(v)
	for _, extra := range adviceExtras(v) {
		main += " " + extra
	}
	return main
}

// adviceExtras are the sentences that come after the advice on what may start: the disk, the widths that were tried, and a
// memory pressure that warns without refusing.
func adviceExtras(v View) []string {
	var extras []string
	if v.Disk.Low && v.Disk.Data != nil {
		extras = append(extras, fmt.Sprintf("Only %s are free on the volume MoltenTerm keeps its data on: builds and test runs may fail for want of space.", gib(v.Disk.Data.Free)))
	}
	for _, note := range v.Slots.Width {
		if !note.Helps {
			extras = append(extras, fmt.Sprintf("A wider slot would not help %s: %d threads took %s, %d threads %s.",
				kindWords(note.Kind), note.Wide, durationWords(note.WideMs), note.Narrow, durationWords(note.NarrowMs)))
		}
	}
	if v.Machine.Known && v.Machine.Pressure == PressureWarn && v.Agents.Reason != ReasonMachineBusy {
		warning := "Its memory is under pressure (warn): that refuses no agent."
		if v.Slots.Open {
			warning += " There is memory for a second heavy command."
		}
		extras = append(extras, warning)
	}
	return extras
}

func adviceMain(v View) string {
	a, s, m := v.Agents, v.Slots, v.Machine
	if !m.Known {
		return fmt.Sprintf("This computer's resources cannot be read well enough, so the safe default applies: %s at a time, at most %s (%d working). You can start %s.",
			count(s.Max, "heavy command"), count(a.Max, "agent"), a.Working, count(a.Available, "more agent"))
	}
	if a.Reason == ReasonMachineBusy {
		return fmt.Sprintf("Do not start another agent now: %s. Wait until it eases; nothing is stopped.", agentCauseWords(m))
	}
	if a.Available == 0 {
		return fmt.Sprintf("Do not start another agent: %d are working and this computer takes %d.", a.Working, a.Max)
	}
	rule := fmt.Sprintf("Run at most %s at once (full test suites, builds, browser tests), each at most %d threads wide.", count(s.Ceiling, "heavy command"), s.Threads)
	if s.Ceiling < s.Max {
		rule = fmt.Sprintf("Other work takes the computer: run at most %s at once (full test suites, builds, browser tests), each at most %d threads wide.", count(s.Ceiling, "heavy command"), s.Threads)
	}
	if !s.Open {
		rule = fmt.Sprintf("Run one heavy command at a time for now, since %s: a second one would wait, the first starts at once (full test suites, builds, browser tests), each at most %d threads wide.", heavyCauseWords(m), s.Threads)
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
		fmt.Sprintf("agents: %d working, at most %d, %d may start now%s", v.Agents.Working, v.Agents.Max, v.Agents.Available, reasonWords(v.Agents.Reason, v.Agents.Cause)),
	)
	lines = append(lines, settingLines(v)...)
	lines = append(lines, "advice: "+v.Advice)
	return lines
}

// settingLines are the facts the developer's numbers, what was learned, the disk and the widths add. A computer that has
// none of them says none: the lines of a computer left to automatic are the same as before.
func settingLines(v View) []string {
	var lines []string
	var set []string
	for _, entry := range []struct {
		name    string
		setting Setting
		words   func(int64) string
	}{
		{"cores kept", v.Settings.ReserveCores, func(n int64) string { return fmt.Sprintf("%d", n) }},
		{"memory kept", v.Settings.ReserveMem, gib},
		{"slots", v.Settings.Slots, func(n int64) string { return fmt.Sprintf("%d", n) }},
		{"agents", v.Settings.Agents, func(n int64) string { return fmt.Sprintf("%d", n) }},
	} {
		if entry.setting.Set {
			set = append(set, fmt.Sprintf("%s %s (automatic: %s)", entry.name, entry.words(entry.setting.Value), entry.words(entry.setting.Auto)))
		}
	}
	if len(set) > 0 {
		lines = append(lines, "set by the developer: "+strings.Join(set, ", "))
	}
	if v.Settings.FreeIdle.Set {
		lines = append(lines, "idle slots: not freed by themselves (the developer turned it off)")
	}
	var learned []string
	if v.Agents.PerMemFrom == FromLearned {
		learned = append(learned, fmt.Sprintf("%s of memory an agent", gib(v.Agents.PerMem)))
	}
	if v.Agents.PerSlotFrom == FromLearned {
		learned = append(learned, fmt.Sprintf("%d agents to a heavy place", v.Agents.PerSlot))
	}
	if len(learned) > 0 {
		lines = append(lines, "learned from this computer's use: "+strings.Join(learned, ", "))
	}
	if v.Disk.Data != nil {
		words := fmt.Sprintf("%s free of %s on the volume the data lives on", gib(v.Disk.Data.Free), gib(v.Disk.Data.Total))
		if v.Disk.Low {
			words += ", short of space"
		}
		lines = append(lines, "disk: "+words)
	}
	for _, note := range v.Slots.Width {
		verdict := "a wider place helps"
		if !note.Helps {
			verdict = "a wider place would not help"
		}
		lines = append(lines, fmt.Sprintf("width: %s took %s at %d threads and %s at %d: %s",
			kindWords(note.Kind), durationWords(note.NarrowMs), note.Narrow, durationWords(note.WideMs), note.Wide, verdict))
	}
	return lines
}

// durationWords says a run time: seconds under a minute and a half, minutes above.
func durationWords(ms int64) string {
	if ms < 90*1000 {
		return fmt.Sprintf("%.0f s", float64(ms)/1000)
	}
	return fmt.Sprintf("%.1f min", float64(ms)/60000)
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

func reasonWords(reason string, cause string) string {
	if reason == "" {
		return ""
	}
	if cause != "" {
		return " (" + reason + ": " + cause + ")"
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

// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"context"
	"math"
	"os/exec"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"
)

// What AC6 reads of the system: which processes took the most processor time while a run went on. Two looks of the
// process table (cumulative processor time of every process, root's included) give each process's time over the run; the
// names that matter are a fixed list, never read from data.

const (
	// HeaviestCount is how many processes count as "the heaviest" of a run.
	HeaviestCount = 10
	// PsTimeout bounds one look of the process table.
	PsTimeout = 5 * time.Second
)

// scanners are the system's own processes, by the class they belong to. A name is the file name of the program (the last
// part of its path); a prefix names a family (the indexer's workers).
var scanners = []struct {
	Class    string
	Names    []string
	Prefixes []string
}{
	{ScanMalware, []string{"syspolicyd", "XprotectService", "XProtect", "XProtectPluginService", "MRT"}, nil},
	{ScanIndexing, []string{"mds", "mds_stores", "fseventsd", "corespotlightd"}, []string{"mdworker"}},
}

// Proc is a process at one look: its program's file name and the processor time it has used since it started.
type Proc struct {
	Name  string
	CpuMs int64
}

// Look is the process table at one moment, by process id.
type Look map[int]Proc

// ParsePs reads the output of `ps -A -o pid=,time=,comm=`: a process id, its cumulative processor time (minutes:seconds
// with a fraction on one system, [days-]hours:minutes:seconds on the other) and the program's path, which may hold spaces.
// A line that does not read is left out.
func ParsePs(text string) Look {
	rtn := Look{}
	for _, line := range strings.Split(text, "\n") {
		rest := strings.TrimSpace(line)
		pid, rest, ok := cutField(rest)
		if !ok {
			continue
		}
		cpu, rest, ok := cutField(rest)
		if !ok {
			continue
		}
		n, err := strconv.Atoi(pid)
		ms, okTime := ParseCpuTime(cpu)
		name := path.Base(strings.TrimSpace(rest))
		if err != nil || !okTime || name == "" || name == "." || name == "/" {
			continue
		}
		rtn[n] = Proc{Name: name, CpuMs: ms}
	}
	return rtn
}

func cutField(text string) (string, string, bool) {
	text = strings.TrimLeft(text, " \t")
	field, rest, found := strings.Cut(text, " ")
	if !found || field == "" {
		return "", "", false
	}
	return field, strings.TrimLeft(rest, " "), true
}

// ParseCpuTime reads "MMM:SS.ss", "HH:MM:SS" or "DD-HH:MM:SS" as milliseconds.
func ParseCpuTime(text string) (int64, bool) {
	days := int64(0)
	if head, tail, found := strings.Cut(text, "-"); found {
		d, err := strconv.ParseInt(head, 10, 64)
		if err != nil || d < 0 {
			return 0, false
		}
		days, text = d, tail
	}
	parts := strings.Split(text, ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0, false
	}
	seconds, err := strconv.ParseFloat(parts[len(parts)-1], 64)
	if err != nil || seconds < 0 {
		return 0, false
	}
	total := seconds * 1000
	unit := int64(60 * 1000)
	for i := len(parts) - 2; i >= 0; i-- {
		n, err := strconv.ParseInt(parts[i], 10, 64)
		if err != nil || n < 0 {
			return 0, false
		}
		total += float64(n * unit)
		unit *= 60
	}
	return int64(math.Round(total)) + days*24*60*60*1000, true
}

// Heaviest are the names of the n processes that used the most processor time between two looks, heaviest first. A process
// that was not there at the first look counts for all its time; one that used none is not listed.
func Heaviest(before Look, after Look, n int) []string {
	type used struct {
		name string
		ms   int64
	}
	var list []used
	for pid, now := range after {
		spent := now.CpuMs
		if old, ok := before[pid]; ok && old.Name == now.Name {
			spent -= old.CpuMs
		}
		if spent > 0 {
			list = append(list, used{now.Name, spent})
		}
	}
	slices.SortFunc(list, func(a used, b used) int {
		switch {
		case a.ms > b.ms:
			return -1
		case a.ms < b.ms:
			return 1
		}
		return strings.Compare(a.name, b.name)
	})
	var rtn []string
	for i := 0; i < len(list) && i < n; i++ {
		rtn = append(rtn, list[i].name)
	}
	return rtn
}

// ClassesOf are the classes of system scanner among the names, each once, in the order of the list above.
func ClassesOf(names []string) []string {
	var rtn []string
	for _, class := range scanners {
		for _, name := range names {
			if !slices.Contains(class.Names, name) && !hasPrefix(class.Prefixes, name) {
				continue
			}
			rtn = append(rtn, class.Class)
			break
		}
	}
	return rtn
}

func hasPrefix(prefixes []string, name string) bool {
	for _, prefix := range prefixes {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

// ReadPs takes one look of the process table. Only the system whose scanners the list names answers; any other gives
// nothing, and a run there says it took no look (Load.Scanned false).
func ReadPs(system string) (Look, bool) {
	if system != SystemDarwin {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), PsTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ps", "-A", "-o", "pid=,time=,comm=").Output()
	if err != nil {
		return nil, false
	}
	return ParsePs(string(out)), true
}

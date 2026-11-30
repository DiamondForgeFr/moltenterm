// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"sort"
	"strconv"
	"strings"
	"time"
)

// The next runs of a workflow's cron (#2695), read in UTC as GitHub does: the Jobs tab names the next scheduled run
// of the project. Same rules as nextRuns in frontend/moltenterm-shell/mission/github.ts (lists, ranges, steps, names,
// and a day that matches the day of the month or the day of the week when both are restricted).

const (
	cronSearchDays = 800
	cronSunday     = 7
)

var cronNames = map[string]int{
	"sun": 0, "mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6,
	"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
	"jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}

type cronFields struct {
	minutes []int
	hours   []int
	// nil when the field is "*": every day of the month, every day of the week.
	days     []int
	months   []int
	weekdays []int
}

func cronValue(text string) (int, bool) {
	if value, ok := cronNames[text]; ok {
		return value, true
	}
	value, err := strconv.Atoi(text)
	return value, err == nil
}

func cronField(text string, min int, max int) ([]int, bool) {
	values := map[int]bool{}
	for _, part := range strings.Split(strings.ToLower(text), ",") {
		rangeText, stepText, hasStep := strings.Cut(part, "/")
		step := 1
		if hasStep {
			parsed, err := strconv.Atoi(stepText)
			if err != nil || parsed < 1 {
				return nil, false
			}
			step = parsed
		}
		from, to := min, max
		if rangeText != "*" {
			fromText, toText, hasTo := strings.Cut(rangeText, "-")
			var ok bool
			if from, ok = cronValue(fromText); !ok {
				return nil, false
			}
			switch {
			case hasTo:
				if to, ok = cronValue(toText); !ok {
					return nil, false
				}
			case hasStep:
				to = max
			default:
				to = from
			}
		}
		if from < min || to > max || from > to {
			return nil, false
		}
		for value := from; value <= to; value += step {
			values[value] = true
		}
	}
	rtn := make([]int, 0, len(values))
	for value := range values {
		rtn = append(rtn, value)
	}
	sort.Ints(rtn)
	return rtn, true
}

func parseCron(expression string) (cronFields, bool) {
	parts := strings.Fields(expression)
	if len(parts) != 5 {
		return cronFields{}, false
	}
	var cron cronFields
	var ok bool
	if cron.minutes, ok = cronField(parts[0], 0, 59); !ok {
		return cronFields{}, false
	}
	if cron.hours, ok = cronField(parts[1], 0, 23); !ok {
		return cronFields{}, false
	}
	if parts[2] != "*" {
		if cron.days, ok = cronField(parts[2], 1, 31); !ok {
			return cronFields{}, false
		}
	}
	if cron.months, ok = cronField(parts[3], 1, 12); !ok {
		return cronFields{}, false
	}
	if parts[4] != "*" {
		weekdays, ok := cronField(parts[4], 0, cronSunday)
		if !ok {
			return cronFields{}, false
		}
		seen := map[int]bool{}
		for _, day := range weekdays {
			if !seen[day%7] {
				seen[day%7] = true
				cron.weekdays = append(cron.weekdays, day%7)
			}
		}
		sort.Ints(cron.weekdays)
	}
	return cron, true
}

func containsInt(values []int, value int) bool {
	for _, v := range values {
		if v == value {
			return true
		}
	}
	return false
}

func (cron cronFields) dayMatches(date time.Time) bool {
	dom := containsInt(cron.days, date.Day())
	dow := containsInt(cron.weekdays, int(date.Weekday()))
	switch {
	case cron.days != nil && cron.weekdays != nil:
		return dom || dow
	case cron.days != nil:
		return dom
	case cron.weekdays != nil:
		return dow
	}
	return true
}

// nextCronRuns lists the next count runs of the cron after from; none when the expression is not a cron.
func nextCronRuns(expression string, from time.Time, count int) []time.Time {
	cron, ok := parseCron(expression)
	if !ok || count < 1 {
		return nil
	}
	from = from.UTC()
	start := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	var runs []time.Time
	for day := 0; day < cronSearchDays && len(runs) < count; day++ {
		date := start.AddDate(0, 0, day)
		if !containsInt(cron.months, int(date.Month())) || !cron.dayMatches(date) {
			continue
		}
		for _, hour := range cron.hours {
			for _, minute := range cron.minutes {
				at := time.Date(date.Year(), date.Month(), date.Day(), hour, minute, 0, 0, time.UTC)
				if at.After(from) && len(runs) < count {
					runs = append(runs, at)
				}
			}
		}
	}
	return runs
}

// nextCronRun is the soonest next run among several crons, 0 when none is readable.
func nextCronRun(crons []string, from time.Time) int64 {
	var soonest time.Time
	for _, expression := range crons {
		runs := nextCronRuns(expression, from, 1)
		if len(runs) == 1 && (soonest.IsZero() || runs[0].Before(soonest)) {
			soonest = runs[0]
		}
	}
	if soonest.IsZero() {
		return 0
	}
	return soonest.UnixMilli()
}

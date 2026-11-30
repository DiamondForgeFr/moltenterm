// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"
	"time"
)

func cronTimes(t *testing.T, expression string, from time.Time, count int) []string {
	t.Helper()
	var rtn []string
	for _, at := range nextCronRuns(expression, from, count) {
		rtn = append(rtn, at.Format(time.RFC3339))
	}
	return rtn
}

func TestNextCronRunsReadsUtcLikeGithub(t *testing.T) {
	t.Parallel()
	from := time.Date(2026, 11, 30, 21, 0, 0, 0, time.UTC)
	cases := []struct {
		expression string
		want       []string
	}{
		{"0 3 * * *", []string{"2026-12-01T03:00:00Z", "2026-12-02T03:00:00Z"}},
		{"*/15 21 * * *", []string{"2026-11-30T21:15:00Z", "2026-11-30T21:30:00Z"}},
		{"30 4 * * 1", []string{"2026-12-07T04:30:00Z", "2026-12-14T04:30:00Z"}},
		{"30 4 * * mon", []string{"2026-12-07T04:30:00Z", "2026-12-14T04:30:00Z"}},
		{"0 0 * * 7", []string{"2026-12-06T00:00:00Z", "2026-12-13T00:00:00Z"}},
		{"0 12 1,15 jan *", []string{"2027-01-01T12:00:00Z", "2027-01-15T12:00:00Z"}},
		{"0 8 10-12/2 * *", []string{"2026-12-10T08:00:00Z", "2026-12-12T08:00:00Z"}},
	}
	for _, c := range cases {
		got := cronTimes(t, c.expression, from, len(c.want))
		if !sameStrings(got, c.want) {
			t.Errorf("%q: %v, want %v", c.expression, got, c.want)
		}
	}
}

// Cron's rule: when both the day of the month and the day of the week are restricted, either one makes a day.
func TestNextCronRunsEitherDayWhenBothAreRestricted(t *testing.T) {
	t.Parallel()
	from := time.Date(2026, 11, 30, 21, 0, 0, 0, time.UTC)
	got := cronTimes(t, "0 6 2 * 3", from, 3)
	want := []string{"2026-12-02T06:00:00Z", "2026-12-09T06:00:00Z", "2026-12-16T06:00:00Z"}
	if !sameStrings(got, want) {
		t.Fatalf("the 2nd or a Wednesday: %v, want %v", got, want)
	}
}

func TestNextCronRunsRefusesWhatIsNotACron(t *testing.T) {
	t.Parallel()
	from := time.Date(2026, 11, 30, 21, 0, 0, 0, time.UTC)
	for _, expression := range []string{"", "* * * *", "61 * * * *", "0 24 * * *", "0 0 32 * *", "0 0 * 13 *", "0 0 * * 8", "*/0 * * * *", "a b c d e", "5-1 * * * *"} {
		if got := nextCronRuns(expression, from, 3); len(got) != 0 {
			t.Errorf("%q is no cron: %v", expression, got)
		}
	}
}

func TestNextCronRunIsTheSoonestOfSeveral(t *testing.T) {
	t.Parallel()
	from := time.Date(2026, 11, 30, 21, 0, 0, 0, time.UTC)
	want := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC).UnixMilli()
	if got := nextCronRun([]string{"0 4 * * *", "bad", "0 3 * * *"}, from); got != want {
		t.Fatalf("soonest run: %d, want %d", got, want)
	}
	if got := nextCronRun([]string{"bad"}, from); got != 0 {
		t.Fatalf("no readable cron: %d", got)
	}
}

// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestCpuTimeReadsBothSystemsFormats(t *testing.T) {
	t.Parallel()
	cases := map[string]int64{
		"0:00.00":    0,
		"0:12.34":    12_340,
		"123:45.67":  (123*60+45)*1000 + 670,
		"01:02:03":   (1*3600 + 2*60 + 3) * 1000,
		"2-01:02:03": (2*24*3600 + 3600 + 2*60 + 3) * 1000,
	}
	for text, want := range cases {
		got, ok := ParseCpuTime(text)
		if !ok || got != want {
			t.Fatalf("%q = %d, %v; want %d", text, got, ok, want)
		}
	}
	for _, text := range []string{"", "12", "a:b", "1:2:3:4", "-1:00", "x-1:00:00", "1:xx"} {
		if _, ok := ParseCpuTime(text); ok {
			t.Fatalf("%q is not a processor time", text)
		}
	}
}

const psSample = `    1   0:12.34 /sbin/launchd
  101   3:04.50 /usr/libexec/syspolicyd
  202  10:00.00 /System/Library/Frameworks/CoreServices.framework/Frameworks/Metadata.framework/Versions/A/Support/mds_stores
  303   0:01.00 /System/Library/Frameworks/CoreServices.framework/Frameworks/Metadata.framework/Versions/A/Support/mdworker_shared
  404   0:00.50 /Applications/Some App.app/Contents/MacOS/Some App
  505   not-a-time /bin/zsh
  garbage
`

func TestPsLinesAreReadWithSpacesInThePathAndBadLinesLeftOut(t *testing.T) {
	t.Parallel()
	look := ParsePs(psSample)
	if len(look) != 5 {
		t.Fatalf("look = %+v", look)
	}
	if look[101].Name != "syspolicyd" || look[101].CpuMs != 184_500 {
		t.Fatalf("101 = %+v", look[101])
	}
	if look[404].Name != "Some App" {
		t.Fatalf("a path with a space keeps the program's whole name: %+v", look[404])
	}
}

func TestTheHeaviestProcessesAreTheOnesThatUsedTheMostBetweenTwoLooks(t *testing.T) {
	t.Parallel()
	before := Look{1: {"launchd", 1000}, 2: {"mds_stores", 5000}, 3: {"syspolicyd", 9000}, 4: {"idle", 100}}
	after := Look{1: {"launchd", 1500}, 2: {"mds_stores", 8000}, 3: {"syspolicyd", 9000}, 4: {"idle", 100}, 5: {"vitest", 4000}, 6: {"launchd", 700}}
	got := Heaviest(before, after, 3)
	want := []string{"vitest", "mds_stores", "launchd"}
	if !slices.Equal(got, want) {
		t.Fatalf("heaviest = %v, want %v", got, want)
	}
	if got := Heaviest(before, before, 3); len(got) != 0 {
		t.Fatalf("nothing used any time: %v", got)
	}
}

func TestAReusedProcessIdOfAnotherProgramCountsAllItsTime(t *testing.T) {
	t.Parallel()
	before := Look{7: {"old", 9000}}
	after := Look{7: {"new", 400}}
	if got := Heaviest(before, after, 1); !slices.Equal(got, []string{"new"}) {
		t.Fatalf("heaviest = %v", got)
	}
}

func TestScannerClassesAreAFixedListOfNames(t *testing.T) {
	t.Parallel()
	cases := []struct {
		names []string
		want  []string
	}{
		{[]string{"vitest", "go"}, nil},
		{[]string{"syspolicyd"}, []string{ScanMalware}},
		{[]string{"XprotectService", "go"}, []string{ScanMalware}},
		{[]string{"mdworker_shared", "mds"}, []string{ScanIndexing}},
		{[]string{"fseventsd", "syspolicyd", "mds_stores"}, []string{ScanMalware, ScanIndexing}},
		{[]string{"mdworkerish-not-ours"}, []string{ScanIndexing}},
		{[]string{"mdsx", "syspolicydx"}, nil},
	}
	for _, c := range cases {
		if got := ClassesOf(c.names); !slices.Equal(got, c.want) {
			t.Fatalf("%v = %v, want %v", c.names, got, c.want)
		}
	}
}

func TestPsIsReadOnlyWhereTheScannersAreKnown(t *testing.T) {
	t.Parallel()
	if look, ok := ReadPs("linux"); ok || look != nil {
		t.Fatalf("a system whose scanners are not named gives no look: %v %v", look, ok)
	}
}

func TestAPaneIsOpenedOnlyFromTheFixedListOfItsSystem(t *testing.T) {
	t.Parallel()
	var opened []string
	opener := func(address string) error {
		opened = append(opened, address)
		return nil
	}
	if err := OpenPane(SystemDarwin, PaneDevTools, opener); err != nil {
		t.Fatal(err)
	}
	if len(opened) != 1 || !strings.HasPrefix(opened[0], "x-apple.systempreferences:") {
		t.Fatalf("opened = %v", opened)
	}
	for _, c := range []struct{ system, pane string }{
		{"linux", PaneDevTools},
		{SystemDarwin, "https://example.com"},
		{SystemDarwin, ""},
		{SystemDarwin, "x-apple.systempreferences:com.apple.preference.security"},
	} {
		if err := OpenPane(c.system, c.pane, opener); !errors.Is(err, ErrNoPane) {
			t.Fatalf("%+v: err = %v", c, err)
		}
	}
	if len(opened) != 1 {
		t.Fatalf("a refused pane opened something: %v", opened)
	}
	if err := OpenPane(SystemDarwin, PaneIndexing, nil); err == nil {
		t.Fatal("nothing can open a pane without an opener")
	}
}
